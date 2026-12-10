// The caption tools: how the captions look and where they sit. Like the rest of the executor
// (`agent-tools.ts` routes these names here) there is no IPC; the only disk read is the shipped
// font files, through `text-measure.ts` (applyLookToGraphics measures titles with them).
//
// The writes are the Captions pane's own (`useCaptions`): `patchCaptionSettings` at the
// document's output aspect. The transcript is never touched. There is no translation tool: a
// project made before the looks may still hold a translation in its file and show it, but nothing
// reads one for a caller or writes one.
//
// Looks are the pane's too: `setCaptionSettings` with `look` chooses one (`withLook`), and the
// other fields then Customize it (`patchCaptionSettings` writes a look-owned key into the look);
// `saveCaptionLook` is "Save as my look". The file of the owner's own looks is not read here: the
// async wrapper (`runDocumentTool`) reads it and hands the list down, and performs the one save.
//
// The caption LINE tools (`cutCaptionLine`, `joinCaptionLines`, `hideCaptionWords`,
// `fixCaptionWords`, `matchCaptionScript`, `setCaptionScript`) are the line list's own actions,
// for Claude: each applies exactly one pure operation of `captions/wordEdits.ts`, so the tool
// and the pane cannot disagree. They change how the captions group and spell the words, never
// the film; a no-op returns no document, so there is nothing to save.

import { z } from "zod";
import {
	CAPTION_FONT_SIZE_MAX,
	CAPTION_FONT_SIZE_MIN,
	CAPTION_INSET_X_MAX,
	CAPTION_INSET_Y_MAX,
	CAPTION_PLATE_OPACITY_MAX,
	CAPTION_PLATE_OPACITY_MIN,
	type CaptionSettings,
	type CaptionSettingsPatch,
	captionPlateOf,
	captionPlatePatch,
	captionStyleOf,
	getCaptionSettings,
	patchCaptionSettings,
} from "../../src/lib/ai-edition/captions";
import { setCaptionsUp } from "../../src/lib/ai-edition/captions/captionsUp";
import {
	captionLanePlacements,
	captionLinesByAsset,
	captionPhrases,
} from "../../src/lib/ai-edition/captions/cues";
import { captionDoubts } from "../../src/lib/ai-edition/captions/doubts";
import { EMPHASIS_PACKS } from "../../src/lib/ai-edition/captions/emphasis/kinds";
import { EMPHASIS_TEXT_MAX, readEmphasis } from "../../src/lib/ai-edition/captions/emphasis/model";
import {
	keepCaptionEmphasis,
	removeCaptionEmphasis,
	setCaptionEmphasis,
	suggestCaptionEmphasis,
} from "../../src/lib/ai-edition/captions/emphasis/ops";
import {
	GRAPHIC_WORDS,
	REQUIRED_GRAPHIC_FIELD,
} from "../../src/lib/ai-edition/captions/graphics/kinds";
import {
	GRAPHIC_KINDS,
	GRAPHIC_NAME_MAX,
	GRAPHIC_ROWS_MAX,
	GRAPHIC_TEXT_MAX,
	type GraphicEntry,
	type GraphicKind,
	graphicWordIds,
	readGraphics,
} from "../../src/lib/ai-edition/captions/graphics/model";
import {
	removeSpeechGraphic,
	removeStepsRow,
	setSpeechGraphic,
} from "../../src/lib/ai-edition/captions/graphics/ops";
import { drawnGraphics } from "../../src/lib/ai-edition/captions/graphics/resolve";
import { planGraphics } from "../../src/lib/ai-edition/captions/graphics/timing";
import { captionRows } from "../../src/lib/ai-edition/captions/rows";
import {
	CAPTION_SCRIPT_MAX,
	ownWordsOf,
	planScriptMatch,
	scriptTextOf,
	splitScriptBox,
} from "../../src/lib/ai-edition/captions/scriptMatch";
import {
	CAPTION_MAX_CHARS_PER_LINE_MAX,
	CAPTION_MAX_CHARS_PER_LINE_MIN,
	resolveCaptionLane,
} from "../../src/lib/ai-edition/captions/settings";
import {
	cutCaptionLineAfter,
	fixCaptionWords,
	joinCaptionGap,
	keepCaptionWordsOnOneLine,
	setCaptionWordsHidden,
	withCaptionScript,
	withScriptMatched,
} from "../../src/lib/ai-edition/captions/wordEdits";
import {
	CAPTION_WORDS_PER_LINE_MAX,
	CAPTION_WORDS_PER_LINE_MIN,
} from "../../src/lib/ai-edition/captions/wordsPerLine";
import { resolveAspectRatioValue } from "../../src/lib/ai-edition/document/outputFormat";
import { VOCABULARY_MAX_CHARS, withVocabulary } from "../../src/lib/ai-edition/document/transcript";
import { dressGraphicsWithLook } from "../../src/lib/ai-edition/looks/applyToGraphics";
import { BUILT_IN_LOOKS } from "../../src/lib/ai-edition/looks/catalog";
import {
	fontNameOf,
	LOOK_FONT_NAME_MAX,
	lookFontName,
} from "../../src/lib/ai-edition/looks/fontName";
import { cleanLookName, LOOK_ID_MAX, LOOK_NAME_MAX } from "../../src/lib/ai-edition/looks/mine";
import {
	EMPHASIS_KINDS,
	type EmphasisKind,
	emphasisKindsOf,
	greekFontFamilies,
	type Look,
} from "../../src/lib/ai-edition/looks/model";
import { withLook, withLookEmphasis } from "../../src/lib/ai-edition/looks/project";
import { readProjectLook } from "../../src/lib/ai-edition/looks/read";
import type { AxcutDocument, AxcutTranscript, AxcutWord } from "../../src/lib/ai-edition/schema";
import { getEditorSettings } from "../../src/lib/ai-edition/store/editorSettings";
import { lanePlacements } from "../../src/lib/ai-edition/timeline/aggregated-transcript";
import { isGeneratedAssetId } from "../../src/lib/ai-edition/timeline/clip-parts";
import { transcriptHasSpeech } from "../../src/lib/ai-edition/transcription/status";
import { TEXT_FONT_FAMILIES } from "../../src/lib/textFonts";
import type { AgentToolExecution } from "./agent-tools";
import { findLook, lookChoices, lookToSave } from "./look-tools";
import { measureTextInShippedFonts } from "./text-measure";

/** What the caption tools are told about the owner's own looks. */
export interface CaptionToolOptions {
	/** The owner's own looks, as the runtime read them. Absent: none were given, there are none. */
	myLooks?: readonly Look[];
	/** Why they could not be read, when the runtime tried and failed: the tools say so rather than
	 *  call an own look unknown, or save a name that may be taken. */
	myLooksError?: string;
}

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "a #rrggbb colour");
const wordsPerLine = z
	.number()
	.int()
	.min(CAPTION_WORDS_PER_LINE_MIN)
	.max(CAPTION_WORDS_PER_LINE_MAX);

/** The most caption lines one `getCaptions` answers with: a long take has thousands. */
export const CAPTION_LINES_MAX = 300;

export const getCaptionsArgs = z.object({
	// A window of the ruler, in seconds: the lines that play any of it.
	fromSec: z.number().min(0).optional(),
	toSec: z.number().min(0).optional(),
});

export const setCaptionSettingsArgs = z.object({
	enabled: z.boolean().optional(),
	// An id from getCaptions' choices.looks. Chosen first: the fields below then Customize it.
	look: z.string().min(1).max(LOOK_ID_MAX).optional(),
	// A shipped family, or on a project with a look the name of a font installed on this Mac. The
	// name is cleaned and judged in `fontToWrite`: a bound here only keeps a runaway string out.
	fontFamily: z.string().min(1).max(LOOK_FONT_NAME_MAX).optional(),
	fontWeight: z.enum(["normal", "bold"]).optional(),
	fontSize: z.number().min(CAPTION_FONT_SIZE_MIN).max(CAPTION_FONT_SIZE_MAX).optional(),
	color: hexColor.optional(),
	plate: z.enum(["none", "dark", "light"]).optional(),
	plateOpacity: z.number().min(CAPTION_PLATE_OPACITY_MIN).max(CAPTION_PLATE_OPACITY_MAX).optional(),
	anchorV: z.enum(["bottom", "top"]).optional(),
	anchorH: z.enum(["left", "center", "right"]).optional(),
	insetY: z.number().min(0).max(CAPTION_INSET_Y_MAX).optional(),
	insetX: z.number().min(0).max(CAPTION_INSET_X_MAX).optional(),
	minWordsPerLine: wordsPerLine.optional(),
	maxWordsPerLine: wordsPerLine.optional(),
	// The line rules the pane's controls set: any of the three moves the project to them.
	maxCharsPerLine: z
		.number()
		.int()
		.min(CAPTION_MAX_CHARS_PER_LINE_MIN)
		.max(CAPTION_MAX_CHARS_PER_LINE_MAX)
		.optional(),
	keepPunctuation: z.string().max(8).optional(),
	breakAtPunctuation: z.boolean().optional(),
	lane: z.enum(["recording", "voiceover"]).optional(),
	// The look's emphasis: the kinds it allows (ids from getCaptions' choices.emphasisPacks), in the
	// order the look draws them, and the accent color. Both belong to a look.
	emphasisKinds: z.array(z.string().min(1).max(32)).max(16).optional(),
	emphasisColor: hexColor.optional(),
});

/**
 * What the agent and the MCP server validate a `setCaptionSettings` call with. The same fields, but
 * an argument the tool does not know is kept instead of stripped: both of them parse the arguments
 * with the schema before the executor runs, and the executor reports the two it used to take
 * (`style`, `language`) as `ignored`, which it cannot do for a key already stripped. Not strict (an
 * extra argument never refuses a call), and nothing else changes: the executor parses with
 * `setCaptionSettingsArgs`, which drops what it does not know, so an unknown key never reaches a
 * setting. The JSON schema the model is shown lists the same properties, and says extra ones are
 * allowed (`additionalProperties: {}`, the JSON Schema default).
 */
export const setCaptionSettingsToolArgs = setCaptionSettingsArgs.loose();

export const setVocabularyArgs = z.object({ vocabulary: z.string().max(VOCABULARY_MAX_CHARS) });

/** The longest `name` saveCaptionLook takes. A name is kept to 40 characters (`cleanLookName`); this
 *  only keeps a runaway string out, and the result says the name that was kept. */
export const SAVE_LOOK_NAME_ARG_MAX = 200;

export const saveCaptionLookArgs = z.object({
	name: z.string().min(1).max(SAVE_LOOK_NAME_ARG_MAX),
});

// What a model may send to the line tools is bounded, so a runaway argument is refused by the
// schema (naming the argument and its limit) before it can reach a transcript.
/** The longest id (an assetId or a word id) the line tools take: ids are short, this is generous. */
export const CAPTION_ID_MAX = 128;
/** The most words one hideCaptionWords or fixCaptionWords call addresses. */
export const CAPTION_WORD_IDS_MAX = 500;
/** The longest `text` of fixCaptionWords: its leftover tokens become ONE transcript word. */
export const CAPTION_FIX_TEXT_MAX = 2000;
// The longest `text` of setCaptionScript is the script box's own limit (`CAPTION_SCRIPT_MAX`).
export { CAPTION_SCRIPT_MAX };

// The line tools address a transcript word by the ids getCaptions' `lines` and getTranscriptWords
// give. Plain objects, no refinement: the MCP server extends them with `projectId`.
const idArg = (name: string) =>
	z.string().min(1).max(CAPTION_ID_MAX, `${name} is at most ${CAPTION_ID_MAX} characters`);
const wordIdsArg = z
	.array(idArg("wordIds entries"))
	.min(1)
	.max(CAPTION_WORD_IDS_MAX, `wordIds takes at most ${CAPTION_WORD_IDS_MAX} entries`);

export const cutCaptionLineArgs = z.object({ assetId: idArg("assetId"), wordId: idArg("wordId") });

export const joinCaptionLinesArgs = z.object({
	assetId: idArg("assetId"),
	fromWordId: idArg("fromWordId"),
	toWordId: idArg("toWordId"),
	// true (the default): the run sits on a line of its own. false: only the gaps inside it are joined.
	alone: z.boolean().optional(),
});

export const hideCaptionWordsArgs = z.object({
	assetId: idArg("assetId"),
	wordIds: wordIdsArg,
	hidden: z.boolean(),
});

export const fixCaptionWordsArgs = z.object({
	assetId: idArg("assetId"),
	wordIds: wordIdsArg,
	text: z.string().max(CAPTION_FIX_TEXT_MAX, `text is at most ${CAPTION_FIX_TEXT_MAX} characters`),
});

export const matchCaptionScriptArgs = z.object({});

export const setCaptionScriptArgs = z.object({
	text: z.string().max(CAPTION_SCRIPT_MAX, `text is at most ${CAPTION_SCRIPT_MAX} characters`),
});

export const setCaptionEmphasisArgs = z.object({
	assetId: idArg("assetId"),
	fromWordId: idArg("fromWordId"),
	toWordId: idArg("toWordId").optional(),
	// An id from getCaptions' emphasis.kinds, or "auto" (the default): the look decides what is allowed.
	kind: z.string().min(1).max(32).optional(),
	text: z
		.string()
		.max(EMPHASIS_TEXT_MAX, `text is at most ${EMPHASIS_TEXT_MAX} characters`)
		.optional(),
});

export const removeCaptionEmphasisArgs = z.object({
	assetId: idArg("assetId"),
	entryId: idArg("entryId"),
});

export const suggestCaptionEmphasisArgs = z.object({});

export const keepCaptionEmphasisArgs = z.object({
	assetId: idArg("assetId").optional(),
	entryIds: z.array(idArg("entryIds entries")).max(CAPTION_WORD_IDS_MAX).optional(),
});

const graphicText = (name: string, max: number) =>
	z.string().max(max, `${name} is at most ${max} characters`).optional();

export const setCaptionGraphicArgs = z.object({
	assetId: idArg("assetId"),
	fromWordId: idArg("fromWordId"),
	toWordId: idArg("toWordId").optional(),
	kind: z.enum(GRAPHIC_KINDS),
	// A pill's or title's text, or a steps row's own text.
	text: graphicText("text", GRAPHIC_TEXT_MAX),
	name: graphicText("name", GRAPHIC_NAME_MAX),
	role: graphicText("role", GRAPHIC_NAME_MAX),
	tag: graphicText("tag", GRAPHIC_NAME_MAX),
});

export const removeCaptionGraphicArgs = z.object({
	assetId: idArg("assetId"),
	entryId: idArg("entryId"),
	// A steps list only: remove just the row that starts on this word.
	rowWordId: idArg("rowWordId").optional(),
});

export const listCaptionGraphicsArgs = z.object({});

export const setCaptionsUpArgs = z.object({
	assetId: idArg("assetId"),
	fromWordId: idArg("fromWordId"),
	toWordId: idArg("toWordId").optional(),
	// true (the default) puts the captions up here; false puts them back.
	up: z.boolean().optional(),
});

export const applyLookToGraphicsArgs = z.object({});

export const CAPTION_TOOL_NAMES = [
	"getCaptions",
	"setCaptionSettings",
	"setVocabulary",
	"cutCaptionLine",
	"joinCaptionLines",
	"hideCaptionWords",
	"fixCaptionWords",
	"matchCaptionScript",
	"setCaptionScript",
	"saveCaptionLook",
	"setCaptionEmphasis",
	"removeCaptionEmphasis",
	"suggestCaptionEmphasis",
	"keepCaptionEmphasis",
	"setCaptionGraphic",
	"removeCaptionGraphic",
	"listCaptionGraphics",
	"setCaptionsUp",
	"applyLookToGraphics",
] as const;

export const MUTATING_CAPTION_TOOLS = [
	"setCaptionSettings",
	"setVocabulary",
	"cutCaptionLine",
	"joinCaptionLines",
	"hideCaptionWords",
	"fixCaptionWords",
	"matchCaptionScript",
	"setCaptionScript",
	"saveCaptionLook",
	"setCaptionEmphasis",
	"removeCaptionEmphasis",
	"suggestCaptionEmphasis",
	"keepCaptionEmphasis",
	"setCaptionGraphic",
	"removeCaptionGraphic",
	"setCaptionsUp",
	"applyLookToGraphics",
] as const;

function failure(message: string): AgentToolExecution {
	return { ok: false, resultJson: JSON.stringify({ error: message }) };
}

/** The output aspect, as the Captions pane reads it: it sets the default insets. */
function aspectOf(document: AxcutDocument): number {
	return resolveAspectRatioValue(document, getEditorSettings(document).aspectRatio);
}

/** The transcripts the captions are read from: those of the media on the resolved lane. */
function captionedTranscripts(
	document: AxcutDocument,
	settings: CaptionSettings,
): AxcutTranscript[] {
	const placed = new Set(
		lanePlacements(
			resolveCaptionLane(document, settings),
			document.timeline.clips,
			document.audioTracks ?? [],
		).map((placement) => placement.assetId),
	);
	return document.transcripts.filter((t) => placed.has(t.assetId));
}

/**
 * The five settings the renderer reads that no tool can set: where the safe frame is, the face the
 * look falls back to, how wide its font measures, how the subtitle moves, and the emphasis accent.
 * Only a look gives them a value, so on an old project all five are null and are left out of a report; on a project
 * with a look they say what is drawn, and stay.
 */
const RESOLVED_ONLY_SETTINGS = ["safe", "fontFallback", "letterEm", "motion", "accent"] as const;

function reportedSettings(settings: CaptionSettings): Record<string, unknown> {
	const shown: Record<string, unknown> = { ...settings };
	for (const key of RESOLVED_ONLY_SETTINGS) if (shown[key] == null) delete shown[key];
	return shown;
}

/** The project's look as a caller picks one, and its old style when it has no look. */
function lookReport(
	document: AxcutDocument,
	settings: CaptionSettings,
): {
	look: { id: string; name: string; source: Look["source"] } | null;
	legacyStyle: string | null;
} {
	const look = readProjectLook(document);
	return {
		look: look ? { id: look.id, name: look.name, source: look.source } : null,
		legacyStyle: look ? null : (captionStyleOf(settings) ?? "custom"),
	};
}

/** The emphasis colour and the kinds the project's look allows; null with no look. */
function emphasisReport(document: AxcutDocument): { color: string; kinds: EmphasisKind[] } | null {
	const look = readProjectLook(document);
	return look ? { color: look.emphasis.color, kinds: emphasisKindsOf(look) } : null;
}

/** Everything a caller needs to read the captions back, in the editor's own terms. */
function captionsReport(document: AxcutDocument): Record<string, unknown> {
	const settings = getCaptionSettings(document, aspectOf(document));
	const transcripts = captionedTranscripts(document, settings);
	const nothingToCaption = transcripts.every((t) => !transcriptHasSpeech(t));
	return {
		settings: reportedSettings(settings),
		...lookReport(document, settings),
		plate: captionPlateOf(settings),
		resolvedLane: resolveCaptionLane(document, settings),
		captionedAssets: transcripts.map((t) => ({
			assetId: t.assetId,
			language: t.language,
			words: t.words.length,
		})),
		...(settings.enabled && nothingToCaption
			? {
					warning:
						"Captions are on, but no transcript with speech is on their lane, so nothing shows: the media needs a transcript first (assets[].hasTranscript in getCurrentDocument).",
				}
			: {}),
	};
}

function hasAnyField(data: Record<string, unknown>): boolean {
	return Object.values(data).some((value) => value !== undefined);
}

/**
 * The arguments setCaptionSettings used to take and no longer does, with the one line that says
 * what replaced each. The schema is not strict (an extra argument must not refuse a call) and strips
 * them, so a model that still passes one would believe it had been applied: they are named under
 * `ignored` instead.
 */
const REMOVED_ARGUMENTS = [
	["style", "style was removed: choose a look with look."],
	["language", "language was removed: translation is gone."],
] as const;

/** The removed arguments the raw call carried, as `[name, note]`. */
function removedArgumentsIn(args: unknown): Array<readonly [string, string]> {
	if (typeof args !== "object" || args === null) return [];
	return REMOVED_ARGUMENTS.filter(([name]) => name in args);
}

// ─── The caption lines, as getCaptions reports them ─────────────────────────

/**
 * The words worth a second look, as `${assetId}:${wordId}`: those the transcriber was unsure of
 * and those a phrase of the script nearly matched. The spell check is the editor's own (the macOS
 * dictionary behind the native bridge), so it has no say here: `misspelled` is empty.
 */
function wordDoubts(document: AxcutDocument): Set<string> {
	const scriptText = scriptTextOf(document);
	const nearMisses = new Set<string>();
	if (scriptText !== "") {
		for (const transcript of document.transcripts) {
			for (const wordId of planScriptMatch(transcript.words, scriptText).nearMisses) {
				nearMisses.add(`${transcript.assetId}:${wordId}`);
			}
		}
	}
	return captionDoubts({
		transcripts: document.transcripts,
		misspelled: new Set(),
		nearMisses,
		ownWords: ownWordsOf(scriptText, document.project.captionScript ?? ""),
	});
}

const roundSec = (ms: number): number => Math.round(ms) / 1000;

/**
 * The lines the captions play, as the pane's list has them (`captionRows`), in RULER seconds and
 * at most `CAPTION_LINES_MAX` of them: the ones that play any of `[fromSec, toSec)`.
 */
function captionLinesReport(
	document: AxcutDocument,
	settings: CaptionSettings,
	window: { fromSec?: number; toSec?: number },
): Record<string, unknown> {
	const entriesByAsset = new Map(
		document.transcripts.map((t) => [t.assetId, readEmphasis(t)] as const),
	);
	const graphicsByAsset = graphicsOfAssets(document);
	const lines = captionRows(document, settings, wordDoubts(document))
		.map((row) => ({
			startSec: roundSec(row.startMs),
			endSec: roundSec(row.endMs),
			assetId: row.assetId,
			readOnly: row.readOnly,
			words: row.words.map((word) => ({
				wordId: word.wordId,
				text: word.text,
				hidden: word.hidden,
				doubt: word.doubt,
			})),
			hiddenWords: row.hiddenWords.map((word) => ({ wordId: word.wordId, text: word.text })),
			// Only a line an emphasis touches has the key. `drawn` is false for a suggestion (the renderer skips them
			// until kept), when the look does not draw its kind, or when another entry took the line.
			...(row.emphasis && row.emphasis.length > 0
				? {
						emphasis: row.emphasis.map((touch) => {
							const whole = entriesByAsset.get(row.assetId)?.find((e) => e.id === touch.entryId);
							return {
								id: touch.entryId,
								kind: touch.kind,
								suggested: touch.suggested,
								fromWordId: whole?.fromWordId,
								toWordId: whole?.toWordId,
								drawn: !touch.suggested && touch.off === false,
							};
						}),
					}
				: {}),
			// Only a line a graphic touches has the key; `drawn` is false for an entry nothing draws (no
			// look, a kind this build does not know, or nothing to show).
			...graphicsOnLine(graphicsByAsset.get(row.assetId), row.words),
			...(row.up ? { up: true } : {}),
		}))
		.filter(
			(line) =>
				(window.fromSec === undefined || line.endSec > window.fromSec) &&
				(window.toSec === undefined || line.startSec < window.toSec),
		);
	const next = lines[CAPTION_LINES_MAX];
	return {
		lines: lines.slice(0, CAPTION_LINES_MAX),
		...(next ? { linesTruncated: true, nextFromSec: next.startSec } : {}),
		...(settings.language
			? {
					linesNote:
						"No lines while this project shows an old translation: setCaptionSettings with look shows the transcript's own words.",
				}
			: {}),
	};
}

// ─── The caption line tools ─────────────────────────────────────────────────

/** Names up to five ids, and how many more there are. */
function nameIds(ids: readonly string[]): string {
	return `${ids.slice(0, 5).join(", ")}${ids.length > 5 ? ` and ${ids.length - 5} more` : ""}`;
}

/**
 * The transcript a line tool may write to, or the refusal that says why not. The pure edits throw
 * on a missing transcript or word, so everything they need is checked here and the document is
 * left as it was.
 */
function transcriptToEdit(
	document: AxcutDocument,
	assetId: string,
): { transcript: AxcutTranscript } | { refusal: AgentToolExecution } {
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) {
		const known = document.assets.some((asset) => asset.id === assetId);
		const withSpeech = document.transcripts.map((t) => t.assetId);
		return {
			refusal: failure(
				known
					? `Asset ${assetId} has no transcript yet, so there are no caption lines to edit: transcribe it first. Nothing was modified.`
					: `Unknown assetId ${assetId}. ${withSpeech.length ? `Assets with a transcript: ${nameIds(withSpeech)}.` : "No asset has a transcript yet."} Nothing was modified.`,
			),
		};
	}
	if (isGeneratedAssetId(assetId)) {
		return {
			refusal: failure(
				`Asset ${assetId} is generated media (an inserted word), not a recording: its captions cannot be edited. Nothing was modified.`,
			),
		};
	}
	return { transcript };
}

/**
 * The words to write to, in the order asked, or the refusal. One unknown id refuses them all, so
 * no write is half made; an inserted (synthesized) word is no recording's to edit.
 */
function wordsToEdit(
	transcript: AxcutTranscript,
	wordIds: readonly string[],
): { words: AxcutWord[] } | { refusal: AgentToolExecution } {
	const byId = new Map(transcript.words.map((word) => [word.id, word]));
	const unknown = wordIds.filter((id) => !byId.has(id));
	if (unknown.length > 0) {
		return {
			refusal: failure(
				`Unknown word id(s) for asset ${transcript.assetId}: ${nameIds(unknown)}. Take the ids from getCaptions (lines) or getTranscriptWords. Nothing was modified.`,
			),
		};
	}
	const words = wordIds.flatMap((id) => byId.get(id) ?? []);
	const inserted = words.find((word) => word.source === "synth");
	if (inserted) {
		return {
			refusal: failure(
				`Word ${inserted.id} was typed into the transcript (an inserted word), not heard: its captions cannot be edited. Nothing was modified.`,
			),
		};
	}
	return { words };
}

/** What every line tool answers: the line rules the project reads afterwards, and whether it moved. */
function lineEditResult(
	document: AxcutDocument,
	next: AxcutDocument,
	fields: Record<string, unknown>,
	summary: string,
	unchangedNote: string,
): AgentToolExecution {
	const changed = next !== document;
	const resultJson = JSON.stringify({
		...fields,
		changed,
		lineRules: getCaptionSettings(next).lineRules,
		...(changed ? {} : { note: unchangedNote }),
	});
	// An edit that changed nothing returns no document, so there is nothing to save.
	return changed ? { ok: true, document: next, resultJson, summary } : { ok: true, resultJson };
}

/** A pure edit's own refusal (it throws on a state it cannot read), as a refusal. */
function attempt<T>(edit: () => T): { value: T } | { refusal: AgentToolExecution } {
	try {
		return { value: edit() };
	} catch (error) {
		return { refusal: failure(error instanceof Error ? error.message : String(error)) };
	}
}

/**
 * The assets "Match the script" works on, as the pane has them: those the captions are read from,
 * on the lane they are read from, that have a transcript.
 */
function assetsToMatch(document: AxcutDocument): string[] {
	const withTranscript = new Set(document.transcripts.map((t) => t.assetId));
	const { placements } = captionLanePlacements(document, getCaptionSettings(document));
	return [...new Set(placements.map((placement) => placement.assetId))].filter((assetId) =>
		withTranscript.has(assetId),
	);
}

const quoted = (text: string): string => `"${text.trim()}"`;

/**
 * An unknown look, as a refusal: the ones to choose from (the five that ship come first, so they
 * are always named), and, when the own looks could not be read, that the one meant may be there.
 */
function unknownLook(id: string, options: CaptionToolOptions): string {
	const ids = lookChoices(options.myLooks ?? []).map((choice) => choice.id);
	return (
		`Unknown look ${JSON.stringify(id)}. Looks you can choose: ${nameIds(ids)} (choices.looks in getCaptions lists them all).` +
		(options.myLooksError
			? ` Your own looks could not be read just now (${options.myLooksError}), so the one you meant may be among them.`
			: "") +
		" Nothing was modified."
	);
}

/**
 * The font name `setCaptionSettings` writes, or the refusal. The rules are `lookFontName`'s (the
 * pane's own): trimmed, a shipped family in the app's spelling whatever case came in, and no family
 * without Greek letters on a project with a look. A project with no look keeps the old picker: only
 * a shipped family, with no Greek rule (Lora is fine there), since its settings reader would turn
 * any other name into Inter; a font from this Mac needs a look.
 */
function fontToWrite(
	input: string,
	hasLook: boolean,
): { name: string } | { refusal: AgentToolExecution } {
	const empty = failure("fontFamily is empty: pass a font name. Nothing was modified.");
	if (hasLook) {
		const font = lookFontName(input);
		if (!("refusal" in font)) return { name: font.name };
		if (font.refusal === "empty") return { refusal: empty };
		return {
			refusal: failure(
				`${font.name} has no Greek letters: pick one of choices.fonts in getCaptions. Nothing was modified.`,
			),
		};
	}
	const name = fontNameOf(input);
	if (name === "") return { refusal: empty };
	if (!(TEXT_FONT_FAMILIES as readonly string[]).includes(name)) {
		return {
			refusal: failure(
				"Choose a look first (look): a font from this Mac needs one. Nothing was modified.",
			),
		};
	}
	return { name };
}

/** How many suggested emphasis entries each transcript holds (those with none are left out). */
function suggestionCounts(document: AxcutDocument): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const transcript of document.transcripts) {
		const n = readEmphasis(transcript).filter((entry) => entry.suggested).length;
		if (n > 0) counts[transcript.assetId] = n;
	}
	return counts;
}

function suggestedCount(document: AxcutDocument): number {
	return Object.values(suggestionCounts(document)).reduce((sum, n) => sum + n, 0);
}

// ─── The speech graphics, as getCaptions and listCaptionGraphics report them ──

interface AssetGraphics {
	entries: Array<{ entry: GraphicEntry; wordIds: Set<string>; drawn: boolean }>;
}

/** The stored graphic entries of every transcript, with the ids of the words each one stands on. */
function graphicsOfAssets(document: AxcutDocument): Map<string, AssetGraphics> {
	const drawn = drawnGraphics(document);
	const byAsset = new Map<string, AssetGraphics>();
	for (const transcript of document.transcripts) {
		if (isGeneratedAssetId(transcript.assetId)) continue;
		const stored = readGraphics(transcript);
		if (stored.length === 0) continue;
		const drawnIds = new Set((drawn.get(transcript.assetId) ?? []).map((g) => g.entryId));
		byAsset.set(transcript.assetId, {
			entries: stored.map((entry) => ({
				entry,
				wordIds: new Set(
					entry.kind === "steps" && entry.rows
						? entry.rows.map((row) => row.wordId)
						: graphicWordIds(transcript, entry),
				),
				drawn: drawnIds.has(entry.id),
			})),
		});
	}
	return byAsset;
}

/** The `graphics` key of one caption line: the entries that stand on any of its words. */
function graphicsOnLine(
	assetGraphics: AssetGraphics | undefined,
	words: ReadonlyArray<{ wordId: string }>,
): Record<string, unknown> {
	if (!assetGraphics) return {};
	const touching = assetGraphics.entries.filter(({ wordIds }) =>
		words.some((word) => wordIds.has(word.wordId)),
	);
	if (touching.length === 0) return {};
	return {
		graphics: touching.map(({ entry, drawn }) => ({
			id: entry.id,
			kind: entry.kind,
			fromWordId: entry.fromWordId,
			toWordId: entry.toWordId,
			drawn,
		})),
	};
}

/** What listCaptionGraphics answers: every stored entry, in source seconds, in time order per asset. */
function graphicsReport(document: AxcutDocument): Record<string, unknown> {
	const settings = getCaptionSettings(document, aspectOf(document));
	const { placements } = captionLanePlacements(document, settings);
	const lines = captionLinesByAsset(document, settings, {}, placements, captionPhrases(document));
	const standing = graphicsOfAssets(document);
	const drawn = drawnGraphics(document);
	const round = (sec: number): number => Math.round(sec * 1000) / 1000;
	const graphics: Array<Record<string, unknown>> = [];
	for (const transcript of document.transcripts) {
		if (isGeneratedAssetId(transcript.assetId)) continue;
		const stored = readGraphics(transcript);
		if (stored.length === 0) continue;
		const assetLines = lines.get(transcript.assetId);
		const blocks = new Map(
			planGraphics({
				transcript,
				entries: assetLines ? (drawn.get(transcript.assetId) ?? []) : [],
				lines: assetLines ?? [],
			}).map((block) => [block.entryId, block] as const),
		);
		const wordsById = new Map(transcript.words.map((word) => [word.id, word] as const));
		const items = stored.map((entry) => {
			const block = blocks.get(entry.id);
			const { image, ...fields } = entry.fields;
			return {
				assetId: transcript.assetId,
				id: entry.id,
				kind: entry.kind,
				fromWordId: entry.fromWordId,
				toWordId: entry.toWordId,
				fields,
				...(image !== undefined ? { hasImage: true } : {}),
				...(entry.rows
					? {
							rows: entry.rows.map((row) => ({
								wordId: row.wordId,
								text: row.text,
								startSec: round(wordsById.get(row.wordId)?.startSec ?? 0),
							})),
						}
					: {}),
				startSec: round(block ? block.startSec : (wordsById.get(entry.fromWordId)?.startSec ?? 0)),
				endSec: round(block ? block.endSec : (wordsById.get(entry.toWordId)?.endSec ?? 0)),
				// The same predicate as getCaptions' lines[].graphics[].drawn (the entry is drawn), and the
				// asset must be on the captions lane, or nothing of it plays.
				drawn:
					assetLines !== undefined &&
					(standing.get(transcript.assetId)?.entries.find((e) => e.entry.id === entry.id)?.drawn ??
						false),
			};
		});
		items.sort((a, b) => a.startSec - b.startSec);
		graphics.push(...items);
	}
	return {
		graphics,
		...(readProjectLook(document)
			? {}
			: { note: "Choose a look first: graphics are not drawn without one." }),
	};
}

/** The entry a graphic call stored over the words, as the document now holds it. */
function storedGraphic(
	document: AxcutDocument,
	assetId: string,
	kind: GraphicKind,
	fromWordId: string,
	toWordId: string,
): GraphicEntry | undefined {
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) return undefined;
	const at = new Map(transcript.words.map((word, i) => [word.id, i] as const));
	const lo = at.get(fromWordId) ?? 0;
	const hi = at.get(toWordId) ?? 0;
	const inside = (id: string): boolean => {
		const position = at.get(id);
		return position !== undefined && position >= lo && position <= hi;
	};
	return readGraphics(transcript).find((entry) =>
		entry.kind !== kind
			? false
			: kind === "steps"
				? (entry.rows ?? []).some((row) => inside(row.wordId))
				: (at.get(entry.toWordId) ?? -1) >= lo &&
					(at.get(entry.fromWordId) ?? Number.MAX_VALUE) <= hi,
	);
}

/** What the graphic writers answer: the fields, whether the document moved, and a note when it did not. */
function graphicEditResult(
	document: AxcutDocument,
	next: AxcutDocument,
	fields: Record<string, unknown>,
	summary: string,
	unchangedNote: string,
): AgentToolExecution {
	const changed = next !== document;
	const resultJson = JSON.stringify({
		...fields,
		changed,
		...(changed ? {} : { note: unchangedNote }),
	});
	// An edit that changed nothing returns no document, so there is nothing to save.
	return changed ? { ok: true, document: next, resultJson, summary } : { ok: true, resultJson };
}

export function executeCaptionTool(
	document: AxcutDocument,
	name: (typeof CAPTION_TOOL_NAMES)[number],
	args: unknown,
	options: CaptionToolOptions = {},
): AgentToolExecution {
	switch (name) {
		case "getCaptions": {
			const parsed = getCaptionsArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			const { fromSec, toSec } = parsed.data;
			if (fromSec !== undefined && toSec !== undefined && toSec <= fromSec) {
				return failure(`toSec (${toSec}) must be after fromSec (${fromSec}).`);
			}
			const settings = getCaptionSettings(document, aspectOf(document));
			return {
				ok: true,
				resultJson: JSON.stringify({
					...captionsReport(document),
					lineRules: settings.lineRules,
					maxCharsPerLine: settings.maxCharsPerLine,
					keepPunctuation: settings.keepPunctuation,
					breakAtPunctuation: settings.breakAtPunctuation,
					script: document.project.captionScript || null,
					...captionLinesReport(document, settings, { fromSec, toSec }),
					...(options.myLooksError
						? {
								ownLooksNote: `Your own looks could not be read just now (${options.myLooksError}): choices.looks lists only the ${BUILT_IN_LOOKS.length} that ship with the app.`,
							}
						: {}),
					emphasis: emphasisReport(document),
					choices: {
						emphasisPacks: EMPHASIS_PACKS,
						looks: lookChoices(options.myLooks ?? []),
						// The fonts a look may name: the shipped ones with Greek letters. A project with no
						// look may use all of them.
						fonts: readProjectLook(document) ? greekFontFamilies() : [...TEXT_FONT_FAMILIES],
						plates: ["none", "dark", "light"],
						graphics: {
							kinds: GRAPHIC_KINDS.map((kind) => ({ kind, words: [...GRAPHIC_WORDS[kind]] })),
							rowsMax: GRAPHIC_ROWS_MAX,
						},
					},
				}),
			};
		}

		case "setCaptionSettings": {
			const parsed = setCaptionSettingsArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			const {
				look: lookId,
				plate,
				plateOpacity,
				lane,
				fontFamily,
				emphasisKinds,
				emphasisColor,
				...fields
			} = parsed.data;
			if (!hasAnyField(parsed.data)) return failure("Pass at least one setting to change.");
			const aspect = aspectOf(document);
			// The pane's order: a look sets the whole subtitle (and the line rules, and where it sits),
			// a plate then recolours the text that would vanish on it, and an explicit field wins over
			// both. Everything below is judged on the project as the look leaves it, so `look` and
			// `fontFamily` in one call count as a project with a look.
			let chosen: Look | null = null;
			if (lookId !== undefined) {
				chosen = findLook(lookId, options.myLooks ?? []);
				if (!chosen) return failure(unknownLook(lookId, options));
			}
			const looked = chosen ? withLook(document, chosen) : document;
			// The look's emphasis comes after the look and before the explicit fields. The kinds keep the
			// order given (the look's own order, the only one there is); an id this build does not know
			// is dropped and named under `ignored`.
			let base = looked;
			const unknownKinds: string[] = [];
			if (emphasisKinds !== undefined || emphasisColor !== undefined) {
				if (!readProjectLook(looked)) {
					return failure(
						"Choose a look first (look): emphasis kinds and color belong to a look. Nothing was modified.",
					);
				}
				const known: readonly string[] = EMPHASIS_KINDS;
				const kept = (emphasisKinds ?? []).filter((kind) => known.includes(kind));
				for (const kind of emphasisKinds ?? []) {
					if (!known.includes(kind) && !unknownKinds.includes(kind)) unknownKinds.push(kind);
				}
				// Only unknown ids: leave the kinds as they are rather than clear them.
				const applyKinds =
					emphasisKinds !== undefined && (emphasisKinds.length === 0 || kept.length > 0);
				base = withLookEmphasis(looked, {
					...(applyKinds ? { kinds: kept } : {}),
					...(emphasisColor !== undefined ? { color: emphasisColor } : {}),
				});
			}
			const current = getCaptionSettings(base, aspect);
			const hasLook = readProjectLook(base) !== null;
			const patch: CaptionSettingsPatch = {};
			if (plate) Object.assign(patch, captionPlatePatch(current, plate));
			for (const [key, value] of Object.entries(fields)) {
				if (value !== undefined) Object.assign(patch, { [key]: value });
			}
			if (fontFamily !== undefined) {
				const font = fontToWrite(fontFamily, hasLook);
				if ("refusal" in font) return font.refusal;
				patch.fontFamily = font.name;
			}
			if (plateOpacity !== undefined) patch.backgroundOpacity = plateOpacity;
			if (lane !== undefined) patch.captionLane = lane;
			// What the pane's line controls do: a line rule means nothing to the old grouping, so
			// setting one moves the project to the new rules. The other fields never do.
			if (
				fields.maxCharsPerLine !== undefined ||
				fields.keepPunctuation !== undefined ||
				fields.breakAtPunctuation !== undefined
			) {
				patch.lineRules = "plugin";
			}
			// The old grouping reads both bounds, so a minimum above the maximum is no pair it can use. The
			// line engine reads only the maximum (the pane reaches a maximum of 1 under a stored minimum
			// of 2), so there it is no error. Judged on the rules the project reads after this call.
			const min = patch.minWordsPerLine ?? current.minWordsPerLine;
			const max = patch.maxWordsPerLine ?? current.maxWordsPerLine;
			if (min > max && (patch.lineRules ?? current.lineRules) !== "plugin") {
				return failure(
					`minWordsPerLine (${min}) cannot exceed maxWordsPerLine (${max}) on the old line rules, which read both. Nothing was modified.`,
				);
			}
			const next = patchCaptionSettings(base, patch, aspect);
			const report = captionsReport(next);
			// What was passed and not applied. A look reads the line rules, not a minimum; and a
			// removed argument is stripped by the schema: say so rather than leave either unseen.
			const removed = removedArgumentsIn(args);
			const ignored = [
				...(hasLook && fields.minWordsPerLine !== undefined ? ["minWordsPerLine"] : []),
				...removed.map(([name]) => name),
				...unknownKinds,
			];
			const notes = [
				...removed.map(([, note]) => note),
				...(unknownKinds.length > 0
					? [
							`${unknownKinds.join(", ")} ${unknownKinds.length === 1 ? "is" : "are"} no emphasis kind: choose from emphasis.kinds in getCaptions (the packs are in choices.emphasisPacks).`,
						]
					: []),
			];
			return {
				ok: true,
				document: next,
				resultJson: JSON.stringify({
					settings: report.settings,
					look: report.look,
					legacyStyle: report.legacyStyle,
					plate: report.plate,
					resolvedLane: report.resolvedLane,
					lineRules: getCaptionSettings(next, aspect).lineRules,
					...(ignored.length > 0 ? { ignored } : {}),
					...(notes.length > 0 ? { ignoredNote: notes.join(" ") } : {}),
					...(lane && lane !== report.resolvedLane
						? {
								laneNote: `The captions read the ${report.resolvedLane} lane: the project has no voiceover track to caption.`,
							}
						: {}),
					...(report.warning ? { warning: report.warning } : {}),
				}),
				summary: chosen
					? `chose the look ${chosen.name}`
					: fields.enabled === true
						? "turned the captions on"
						: fields.enabled === false
							? "turned the captions off"
							: "restyled the captions",
			};
		}

		case "saveCaptionLook": {
			const parsed = saveCaptionLookArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			if (options.myLooksError) {
				return failure(
					`Your own looks could not be read just now (${options.myLooksError}), so the name could not be checked against them. Nothing was saved.`,
				);
			}
			const planned = lookToSave(document, parsed.data.name, options.myLooks ?? []);
			if ("refusal" in planned) return failure(`${planned.refusal} Nothing was saved.`);
			const { look, replaced } = planned;
			// The name kept is the one asked for, cleaned (a name of a look that ships is numbered).
			const kept = cleanLookName(parsed.data.name);
			return {
				ok: true,
				// The document is not touched: a look is saved for later projects, not into this one.
				sideEffect: { kind: "saveLook", look },
				resultJson: JSON.stringify({
					saved: look.id,
					name: look.name,
					replaced,
					...(look.name !== kept || kept !== parsed.data.name.trim()
						? {
								note: `Saved as ${JSON.stringify(look.name)}: a name is at most ${LOOK_NAME_MAX} characters, has no line breaks, and cannot be the name of a look that ships with the app.`,
							}
						: {}),
				}),
				summary: `saved this project's look as ${look.name}`,
			};
		}

		case "setCaptionEmphasis": {
			const parsed = setCaptionEmphasisArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			const { assetId, fromWordId, text } = parsed.data;
			const toWordId = parsed.data.toWordId ?? fromWordId;
			const kind = parsed.data.kind ?? "auto";
			const target = transcriptToEdit(document, assetId);
			if ("refusal" in target) return target.refusal;
			const ends = wordsToEdit(target.transcript, [fromWordId, toWordId]);
			if ("refusal" in ends) return ends.refusal;
			// The ops throw an EmphasisError for what the look or the words cannot take: a refusal here.
			let edited: AxcutDocument;
			try {
				edited = setCaptionEmphasis(
					document,
					{ assetId, fromWordId, toWordId },
					kind as EmphasisKind | "auto",
					{ text },
				);
			} catch (error) {
				const why = error instanceof Error ? error.message : String(error);
				return failure(`${why} Nothing was modified.`);
			}
			const before = new Set(readEmphasis(target.transcript).map((e) => e.id));
			const after = edited.transcripts.find((t) => t.assetId === assetId);
			const entries = after ? readEmphasis(after) : [];
			// The entry as stored: the new one, or (nothing changed) the kept one over these words.
			const words = target.transcript.words.map((word) => word.id);
			const [lo, hi] = [words.indexOf(fromWordId), words.indexOf(toWordId)];
			const overlaps = (e: (typeof entries)[number]) =>
				words.indexOf(e.toWordId) >= lo && words.indexOf(e.fromWordId) <= hi;
			const stored =
				entries.find((e) => !before.has(e.id)) ?? entries.find((e) => !e.suggested && overlaps(e));
			return lineEditResult(
				document,
				edited,
				{
					assetId,
					id: stored?.id ?? null,
					kind: stored?.kind ?? null,
					fromWordId: stored?.fromWordId ?? fromWordId,
					toWordId: stored?.toWordId ?? toWordId,
					suggested: false,
				},
				`gave ${quoted(
					ends.words
						.map((w) => w.text)
						.join(" ")
						.trim(),
				)} an emphasis${stored ? ` (${stored.kind})` : ""}`,
				"Those words already carry that emphasis: nothing to change.",
			);
		}

		case "suggestCaptionEmphasis": {
			const parsed = suggestCaptionEmphasisArgs.safeParse(args ?? {});
			if (!parsed.success) return failure(parsed.error.message);
			let next: AxcutDocument;
			try {
				next = suggestCaptionEmphasis(document);
			} catch (error) {
				const why = error instanceof Error ? error.message : String(error);
				return failure(`${why} Nothing was modified.`);
			}
			const changed = next !== document;
			const suggestions = suggestionCounts(next);
			const total = Object.values(suggestions).reduce((sum, n) => sum + n, 0);
			const resultJson = JSON.stringify({
				suggestions,
				total,
				changed,
				note:
					total === 0
						? "Nothing to suggest: the look allows no emphasis kinds, or no word fits the rules."
						: "These are suggestions: getCaptions lists them (suggested: true, drawn: false) and keepCaptionEmphasis makes them drawn.",
			});
			return changed
				? { ok: true, document: next, resultJson, summary: "suggested caption emphasis" }
				: { ok: true, resultJson };
		}

		case "keepCaptionEmphasis": {
			const parsed = keepCaptionEmphasisArgs.safeParse(args ?? {});
			if (!parsed.success) return failure(parsed.error.message);
			const { assetId, entryIds } = parsed.data;
			if (!readProjectLook(document)) {
				return failure("Choose a look first (look): emphasis needs one. Nothing was modified.");
			}
			if (assetId !== undefined) {
				const target = transcriptToEdit(document, assetId);
				if ("refusal" in target) return target.refusal;
			}
			const next = keepCaptionEmphasis(document, assetId ?? null, entryIds);
			const changed = next !== document;
			const kept = suggestedCount(document) - suggestedCount(next);
			const resultJson = JSON.stringify({
				...(assetId !== undefined ? { assetId } : {}),
				kept,
				changed,
				...(changed
					? {}
					: { note: "No suggested emphasis to keep: suggestCaptionEmphasis makes some." }),
			});
			return changed
				? { ok: true, document: next, resultJson, summary: "kept the suggested emphasis" }
				: { ok: true, resultJson };
		}

		case "removeCaptionEmphasis": {
			const parsed = removeCaptionEmphasisArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			const { assetId, entryId } = parsed.data;
			const target = transcriptToEdit(document, assetId);
			if ("refusal" in target) return target.refusal;
			const next = removeCaptionEmphasis(document, assetId, entryId);
			const changed = next !== document;
			const resultJson = JSON.stringify({
				assetId,
				entryId,
				changed,
				...(changed
					? {}
					: {
							note: `No emphasis ${entryId} on ${assetId}: ids are lines[].emphasis[].id in getCaptions.`,
						}),
			});
			return changed
				? { ok: true, document: next, resultJson, summary: "removed an emphasis" }
				: { ok: true, resultJson };
		}

		case "setCaptionGraphic": {
			const parsed = setCaptionGraphicArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			const { assetId, fromWordId, kind, text, name: givenName, role, tag } = parsed.data;
			const toWordId = parsed.data.toWordId ?? fromWordId;
			const target = transcriptToEdit(document, assetId);
			if ("refusal" in target) return target.refusal;
			const ends = wordsToEdit(target.transcript, [fromWordId, toWordId]);
			if ("refusal" in ends) return ends.refusal;
			const given = { text, name: givenName, role, tag };
			// The ops let a blank value clear a field (the pane's own section refuses it before it gets
			// there), which would leave a graphic that draws nothing: refused here, naming the field.
			const required = REQUIRED_GRAPHIC_FIELD[kind];
			const blank = given[required];
			if (blank !== undefined && blank.trim() === "") {
				return failure(
					`A ${kind === "steps" ? "steps row" : kind} needs its ${required}: leave ${required} out to use the spoken words. Nothing was modified.`,
				);
			}
			const fields: Record<string, string> = {};
			for (const [key, value] of Object.entries(given))
				if (value !== undefined) fields[key] = value;
			let edited: AxcutDocument;
			try {
				edited = setSpeechGraphic(document, { assetId, fromWordId, toWordId }, kind, { fields });
			} catch (error) {
				const why = error instanceof Error ? error.message : String(error);
				return failure(`${why} Nothing was modified.`);
			}
			const stored = storedGraphic(edited, assetId, kind, fromWordId, toWordId);
			return graphicEditResult(
				document,
				edited,
				{
					assetId,
					id: stored?.id ?? null,
					kind,
					fromWordId: stored?.fromWordId ?? fromWordId,
					toWordId: stored?.toWordId ?? toWordId,
				},
				`gave ${quoted(
					ends.words
						.map((w) => w.text)
						.join(" ")
						.trim(),
				)} a graphic (${kind})`,
				"Those words already carry that graphic: nothing to change.",
			);
		}

		case "removeCaptionGraphic": {
			const parsed = removeCaptionGraphicArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			const { assetId, entryId, rowWordId } = parsed.data;
			const target = transcriptToEdit(document, assetId);
			if ("refusal" in target) return target.refusal;
			const next =
				rowWordId === undefined
					? removeSpeechGraphic(document, assetId, entryId)
					: removeStepsRow(document, assetId, entryId, rowWordId);
			return graphicEditResult(
				document,
				next,
				{ assetId, entryId, ...(rowWordId !== undefined ? { rowWordId } : {}) },
				rowWordId === undefined ? "removed a graphic" : "removed a row of a steps list",
				rowWordId === undefined
					? `No graphic ${entryId} on ${assetId}: ids are graphics[].id in listCaptionGraphics.`
					: `No row on ${rowWordId} in the steps list ${entryId} of ${assetId}: rows are graphics[].rows[].wordId in listCaptionGraphics.`,
			);
		}

		case "listCaptionGraphics": {
			const parsed = listCaptionGraphicsArgs.safeParse(args ?? {});
			if (!parsed.success) return failure(parsed.error.message);
			return { ok: true, resultJson: JSON.stringify(graphicsReport(document)) };
		}

		case "setCaptionsUp": {
			const parsed = setCaptionsUpArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			const { assetId, fromWordId } = parsed.data;
			const toWordId = parsed.data.toWordId ?? fromWordId;
			const up = parsed.data.up ?? true;
			const target = transcriptToEdit(document, assetId);
			if ("refusal" in target) return target.refusal;
			const ends = wordsToEdit(target.transcript, [fromWordId, toWordId]);
			if ("refusal" in ends) return ends.refusal;
			let edited: AxcutDocument;
			try {
				edited = setCaptionsUp(document, assetId, fromWordId, toWordId, up);
			} catch (error) {
				const why = error instanceof Error ? error.message : String(error);
				return failure(`${why} Nothing was modified.`);
			}
			return graphicEditResult(
				document,
				edited,
				{ assetId, fromWordId, toWordId, up },
				up ? "put the captions up here" : "put the captions back",
				up
					? "Those words already have their captions up here: nothing to change."
					: "Those words have no captions up here: nothing to change.",
			);
		}

		case "applyLookToGraphics": {
			const parsed = applyLookToGraphicsArgs.safeParse(args ?? {});
			if (!parsed.success) return failure(parsed.error.message);
			if (!readProjectLook(document)) {
				return failure(
					"Choose a look first (look): applying a look to graphics needs one. Nothing was modified.",
				);
			}
			// No canvas here: a keycap is counted in keycapsLeft, never redrawn.
			const { document: next, counts } = dressGraphicsWithLook(document, {
				measure: measureTextInShippedFonts,
			});
			const changed = next !== document;
			const resultJson = JSON.stringify({
				counts,
				changed,
				...(counts.keycapsLeft > 0
					? {
							note: "Keycaps are redrawn by the editor's Apply look to graphics button; older keycaps are never redrawn.",
						}
					: {}),
			});
			return changed
				? { ok: true, document: next, resultJson, summary: "applied the look to the graphics" }
				: { ok: true, resultJson };
		}

		case "setVocabulary": {
			const parsed = setVocabularyArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			const next = withVocabulary(document, parsed.data.vocabulary);
			const vocabulary = (next ?? document).project.vocabulary ?? "";
			const resultJson = JSON.stringify({
				vocabulary,
				note: "Whisper reads it on the next transcription. An existing transcript is unchanged: transcribe with a language redoes it.",
			});
			return next
				? { ok: true, document: next, resultJson, summary: "set the project vocabulary" }
				: { ok: true, resultJson };
		}

		case "cutCaptionLine": {
			const parsed = cutCaptionLineArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			const { assetId, wordId } = parsed.data;
			const target = transcriptToEdit(document, assetId);
			if ("refusal" in target) return target.refusal;
			const edit = wordsToEdit(target.transcript, [wordId]);
			if ("refusal" in edit) return edit.refusal;
			const done = attempt(() => cutCaptionLineAfter(document, assetId, wordId));
			if ("refusal" in done) return done.refusal;
			return lineEditResult(
				document,
				done.value,
				{ assetId, wordId },
				`ended the caption line after ${quoted(edit.words[0]?.text ?? wordId)}`,
				"That word already ends its caption line.",
			);
		}

		case "joinCaptionLines": {
			const parsed = joinCaptionLinesArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			const { assetId, fromWordId, toWordId } = parsed.data;
			const alone = parsed.data.alone ?? true;
			const target = transcriptToEdit(document, assetId);
			if ("refusal" in target) return target.refusal;
			const ends = wordsToEdit(target.transcript, [fromWordId, toWordId]);
			if ("refusal" in ends) return ends.refusal;
			const words = target.transcript.words;
			const from = words.findIndex((word) => word.id === fromWordId);
			const to = words.findIndex((word) => word.id === toWordId);
			if (from > to) {
				return failure(
					`${toWordId} comes before ${fromWordId} in the transcript: pass the first word as fromWordId and the last as toWordId. Nothing was modified.`,
				);
			}
			// Every word of the run is kept on the line, not only its two ends.
			const run = wordsToEdit(
				target.transcript,
				words.slice(from, to + 1).map((word) => word.id),
			);
			if ("refusal" in run) return run.refusal;
			if (alone) {
				const kept = attempt(() =>
					keepCaptionWordsOnOneLine(
						document,
						assetId,
						run.words.map((word) => word.id),
					),
				);
				if ("refusal" in kept) return kept.refusal;
				return lineEditResult(
					document,
					kept.value,
					{ assetId, fromWordId, toWordId, words: run.words.length, alone },
					`kept ${run.words.length} caption word${run.words.length === 1 ? "" : "s"} on one line`,
					"Those words are already on a caption line of their own.",
				);
			}
			// Only the gaps inside the run: after every word of it but the last, as the line list's "Join
			// with the next line" does for one gap. Nothing is cut at either end of the run.
			const gaps = run.words.slice(0, -1);
			const joined = attempt(() =>
				gaps.reduce((doc, word) => joinCaptionGap(doc, assetId, word.id), document),
			);
			if ("refusal" in joined) return joined.refusal;
			return lineEditResult(
				document,
				joined.value,
				{ assetId, fromWordId, toWordId, words: run.words.length, alone },
				`joined ${gaps.length} caption gap${gaps.length === 1 ? "" : "s"}`,
				gaps.length === 0
					? "A single word has no gap inside it: pass the last word of a line as fromWordId and the first word of the next line as toWordId to join them."
					: "Those words are already joined.",
			);
		}

		case "hideCaptionWords": {
			const parsed = hideCaptionWordsArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			const { assetId, wordIds, hidden } = parsed.data;
			const target = transcriptToEdit(document, assetId);
			if ("refusal" in target) return target.refusal;
			const edit = wordsToEdit(target.transcript, wordIds);
			if ("refusal" in edit) return edit.refusal;
			const done = attempt(() => setCaptionWordsHidden(document, assetId, wordIds, hidden));
			if ("refusal" in done) return done.refusal;
			const count = new Set(wordIds).size;
			return lineEditResult(
				document,
				done.value,
				{ assetId, wordIds, hidden },
				`${hidden ? "hid" : "showed"} ${count} caption word${count === 1 ? "" : "s"}`,
				`Those words are already ${hidden ? "hidden" : "shown"}.`,
			);
		}

		case "fixCaptionWords": {
			const parsed = fixCaptionWordsArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			const { assetId, wordIds, text } = parsed.data;
			const target = transcriptToEdit(document, assetId);
			if ("refusal" in target) return target.refusal;
			const edit = wordsToEdit(target.transcript, wordIds);
			if ("refusal" in edit) return edit.refusal;
			const done = attempt(() => fixCaptionWords(document, assetId, wordIds, text));
			if ("refusal" in done) return done.refusal;
			const after = done.value.transcripts.find((t) => t.assetId === assetId);
			const count = new Set(wordIds).size;
			return lineEditResult(
				document,
				done.value,
				{
					assetId,
					// What the words read now, so the caller can check the fix without another read.
					words: [...new Set(wordIds)].flatMap((id) => {
						const word = after?.words.find((candidate) => candidate.id === id);
						return word
							? [{ wordId: id, text: word.text, hidden: word.caption?.hidden === true }]
							: [];
					}),
				},
				text.trim() === ""
					? `hid ${count} caption word${count === 1 ? "" : "s"}`
					: `fixed the caption text to ${quoted(text)}`,
				"The words already read exactly that (case, tonos and punctuation count): nothing to change.",
			);
		}

		case "matchCaptionScript": {
			const parsed = matchCaptionScriptArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			const script = scriptTextOf(document);
			if (script === "") {
				return failure(
					"The project has no script to match. Set one with setCaptionScript (a line with a piece of more than five words is script; shorter pieces are key words), or write the teleprompter's scenes. Nothing was modified.",
				);
			}
			const assetIds = assetsToMatch(document);
			if (assetIds.length === 0) {
				return failure(
					"No transcript is on the captions' lane to match: the media needs a transcript first (assets[].hasTranscript in getCurrentDocument). Nothing was modified.",
				);
			}
			// The words the match rewrites, not the ones it leaves out of the captions (an edit with
			// no text), counted before they are written: as the pane counts them. A transcript the
			// match cannot read is a refusal, as for the other line tools.
			const matched = attempt(() => {
				let corrected = 0;
				let next = document;
				for (const assetId of assetIds) {
					const transcript = document.transcripts.find((t) => t.assetId === assetId);
					if (transcript) {
						corrected += planScriptMatch(transcript.words, script).edits.filter(
							(edit) => edit.text !== "",
						).length;
					}
					next = withScriptMatched(next, assetId);
				}
				return { corrected, next };
			});
			if ("refusal" in matched) return matched.refusal;
			const { corrected, next } = matched.value;
			const resultJson = JSON.stringify({ corrected });
			return next === document
				? { ok: true, resultJson }
				: {
						ok: true,
						document: next,
						resultJson,
						summary: `matched the script: ${corrected} word${corrected === 1 ? "" : "s"} corrected`,
					};
		}

		case "setCaptionScript": {
			const parsed = setCaptionScriptArgs.safeParse(args);
			if (!parsed.success) return failure(parsed.error.message);
			const next = withCaptionScript(document, parsed.data.text);
			const stored = (next ?? document).project.captionScript ?? null;
			const { script, keywords } = splitScriptBox(stored ?? "");
			const resultJson = JSON.stringify({
				changed: next !== null,
				script: stored,
				// How the box reads it: a line is script when a piece of it is longer than a name.
				scriptWords: script.split(/\s+/).filter(Boolean).length,
				keyWords: keywords,
				...(next === null
					? { note: "The script already reads exactly that: nothing to change." }
					: {}),
				...(next !== null && script !== ""
					? { next: "matchCaptionScript spells the transcript from it." }
					: {}),
			});
			return next
				? {
						ok: true,
						document: next,
						resultJson,
						summary: stored ? "set the caption script" : "cleared the caption script",
					}
				: { ok: true, resultJson };
		}
	}
}
