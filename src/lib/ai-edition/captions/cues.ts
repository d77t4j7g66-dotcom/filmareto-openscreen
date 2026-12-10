// Caption cues, derived from the transcript.
//
// Captions are a *view* over `document.transcripts` — nothing here is stored.
// The transcript owns the words and their timings (source time, per asset); the
// clips decide which of those survive and where they land on the ruler; the
// caption settings decide how many words share a line. Change any of the three
// and the cues follow on the next render, with no regeneration step and no
// stale copy to reconcile.
//
// Two coordinate systems meet here:
//   - transcript words / segments: SOURCE seconds, per asset.
//   - cues:                        VIRTUAL (timeline) ms, what the preview uses.
// The export path takes the same virtual cues and projects them back to source
// through `projectRegionsToSourceTime`, exactly like annotations, so preview and
// export cannot drift apart.

import type { AnnotationRegion, AnnotationTextAnimation } from "@/components/video-editor/types";
import {
	dedupeAdjacentCaptionRepeats,
	finalizeCaptionSegmentsForPlayback,
	groupTimedCaptionWordsIntoLines,
	isLittleCaptionWord,
	splitMergedCaptionsByWordBounds,
} from "@/lib/captioning/annotationsFromCaptions";
import type { CaptionSegment } from "@/lib/captioning/transcribe";
import { hookAside, mergeAside } from "../hooks/model";
import { PORTRAIT_FRAME } from "../looks/model";
import { lookKindForAspect } from "../looks/read";
import type { AxcutDocument, AxcutTranscript } from "../schema";
import { lanePlacements, type TranscriptPlacement } from "../timeline/aggregated-transcript";
import { type RemovedRawSpan, removedRawSpans } from "../timeline/programme-time";
import {
	type BlockWord,
	type EmphasisBlock,
	type EmphasisPiece,
	HOOK_WITHIN_MS,
	planEmphasis,
	stayEnd,
} from "./emphasis/blocks";
import { drawnEmphasis, emphasisGlue } from "./emphasis/resolve";
import type { CaptionPlace } from "./faceSafe";
import { coveredByAside, stepAside } from "./graphics/aside";
import { deriveSpeechGraphics, type SpeechGraphics } from "./graphics/derive";
import { upCaptionSettings } from "./graphics/places";
import { drawnGraphics } from "./graphics/resolve";
import { getCaptionInsights, insightKey } from "./insights";
import { emPerLetter } from "./letterWidth";
import {
	buildCaptionLines,
	type CaptionLine,
	displayWords,
	type LineWord,
	shownWordText,
} from "./lines";
import { splitScriptBox } from "./scriptMatch";
import {
	type CaptionAnchorV,
	type CaptionFx,
	type CaptionSettings,
	captionBackgroundCss,
	captionBoxRect,
	captionShown,
	captionUsesLineEngine,
	captionUsesWordTimes,
	resolveCaptionLane,
} from "./settings";
import { sourceSpanToTimelineSpans, wordStartOnSpanMs } from "./spanMapping";
import { type CaptionTranslations, captionTranslationUnits } from "./translations";

export { sourceSpanToTimelineSpans, wordStartOnSpanMs };

/** One on-screen caption line, in whichever time base the producer documented. */
export interface CaptionCue {
	id: string;
	startMs: number;
	endMs: number;
	text: string;
	/** Each word, on the ruler. Only for a look that needs them (`captionUsesWordTimes`). */
	words?: Array<{
		text: string;
		startMs: number;
		endMs: number;
		key?: boolean;
		/** A Key word in line (emphasis): drawn in the emphasis style inside the line. */
		inline?: true;
	}>;
	/** Indexes into the line's shown words (the words of `text`) that are Key words in line.
	 *  Only on a cue that has one. */
	inlineAt?: number[];
	/** The emoji Claude gave this phrase. */
	emoji?: string;
	/** The id of the cue this one carries on. A line is one cue for each stretch of the ruler it
	 *  lands on, so a clip seam in the middle of a line makes two cues with the same text: the
	 *  second names the first here. Two lines that merely follow each other name nothing. */
	continuesFrom?: string;
	/** "Captions up here": the line's first shown word carries the flag, so the line sits at the
	 *  top of the frame (`captionCuesToTextRegions`). Absent for every project that never set it. */
	up?: true;
}

/** Captions draw above every user annotation so a blur or a sticker can't bury
 *  the subtitle. Well clear of the annotation z-range, which counts up from 1. */
export const CAPTION_Z_INDEX_BASE = 100_000;

/** A gap this short is a breath: the caption stays instead of blinking off and on. */
const CAPTION_BREATH_MS = 500;

function toCaptionSegments(transcript: AxcutTranscript): CaptionSegment[] {
	return transcript.words
		.filter((word) => word.text.trim().length > 0)
		.map((word) => ({ startSec: word.startSec, endSec: word.endSec, text: word.text }));
}

function segmentWordsAsCaptionSegments(
	transcript: AxcutTranscript,
	segmentId: string,
): CaptionSegment[] {
	const segment = transcript.segments.find((s) => s.id === segmentId);
	if (!segment) return [];
	const byId = new Map(transcript.words.map((w) => [w.id, w]));
	return segment.wordIds
		.map((id) => byId.get(id))
		.filter((w): w is NonNullable<typeof w> => w !== undefined && w.text.trim().length > 0)
		.map((w) => ({ startSec: w.startSec, endSec: w.endSec, text: w.text }));
}

/**
 * Spread a piece of text across a span as one entry per word, timed by character
 * weight. This is how translated text gets timings: a translation has its own
 * word count and word order, so the source's per-word timestamps cannot carry
 * over — but the span it was spoken in can, and does.
 */
function textAsPseudoWords(startSec: number, endSec: number, text: string): CaptionSegment[] {
	const trimmed = text.trim();
	if (!trimmed) return [];
	return splitMergedCaptionsByWordBounds([{ startSec, endSec, text: trimmed }], 1, 1);
}

/**
 * One asset's caption lines in SOURCE seconds. A project on the plugin line rules showing the
 * original language gets the line engine's lines (`engineLines`); every other project, and every
 * translation, gets the legacy grouping (`legacyLines`).
 */
export function captionLinesForAsset(
	transcript: AxcutTranscript,
	settings: CaptionSettings,
	translations: CaptionTranslations,
	/** Names and fixed phrases the engine must not split across two lines. */
	phrases: readonly string[] = [],
): CaptionSegment[] {
	if (captionUsesLineEngine(settings)) {
		return engineLines(transcript, settings, phrases).map(({ startSec, endSec, text }) => ({
			startSec,
			endSec,
			text,
		}));
	}
	return legacyLines(transcript, settings, translations);
}

/**
 * One asset's caption lines as `CaptionLine`s, in SOURCE seconds: what the line list in the pane
 * reads. Only the engine path carries the words each line is made of. A project on the legacy
 * rules, or one showing a translation, gets its legacy lines with `words: []`: those lines are
 * made of a word stream that no longer matches the transcript word for word, so there are no
 * words to hand out. (Translation is removed in part 2; this is only meaningful on the engine
 * path.)
 */
export function captionLineObjectsForAsset(
	transcript: AxcutTranscript,
	settings: CaptionSettings,
	phrases: readonly string[] = [],
): CaptionLine[] {
	return captionLineObjects(transcript, settings, {}, phrases);
}

function captionLineObjects(
	transcript: AxcutTranscript,
	settings: CaptionSettings,
	translations: CaptionTranslations,
	phrases: readonly string[],
	glue?: ReadonlySet<string>,
): CaptionLine[] {
	if (captionUsesLineEngine(settings)) return engineLines(transcript, settings, phrases, glue);
	return legacyLines(transcript, settings, translations).map((line) => ({ ...line, words: [] }));
}

/** The words as they are shown and how the engine reads them: see `shownWordText`. */
export function shownOptionsOf(settings: CaptionSettings) {
	return { keepPunctuation: settings.keepPunctuation, upperCase: settings.textCase === "upper" };
}

function engineLines(
	transcript: AxcutTranscript,
	settings: CaptionSettings,
	phrases: readonly string[],
	glue?: ReadonlySet<string>,
): CaptionLine[] {
	const words = engineWords(transcript);
	// An emphasised range stays on one line: its words (but the last) are joined to the next.
	if (glue && glue.size > 0) {
		for (const word of words) if (glue.has(word.wordId)) word.noBreak = true;
	}
	return buildCaptionLines(words, {
		maxWords: settings.maxWordsPerLine,
		maxChars: settings.maxCharsPerLine,
		breakAtPunctuation: settings.breakAtPunctuation,
		...shownOptionsOf(settings),
		phrases,
	});
}

/** The transcript's words as the engine reads them. */
function engineWords(transcript: AxcutTranscript): LineWord[] {
	if (transcript.words.length > 0) return displayWords(transcript.words);
	// A transcript with segments but no words at all (hand-authored / imported) still deserves
	// captions, as it always did: each segment's text spread across its span. These words are not
	// in the transcript, so their ids are made up: `"<segmentId>:<index>"`. A caller that wants to
	// find a transcript word by `wordId` (the line list) must expect a miss for them.
	return transcript.segments.flatMap((segment) =>
		textAsPseudoWords(segment.startSec, segment.endSec, segment.text).map((word, i) => ({
			wordId: `${segment.id}:${i}`,
			...word,
		})),
	);
}

/**
 * The legacy grouping of one asset's caption lines in SOURCE seconds.
 *
 * Both languages go through the SAME final step — a stream of timed single words
 * fed to `groupTimedCaptionWordsIntoLines`. That is the whole point: line layout
 * (words per line, breaking on real pauses) must not depend on which language is
 * showing. Only where the words come from differs:
 *
 *   - original:   the transcript's own word timestamps.
 *   - translated: each translation unit's text spread across the unit's span,
 *                 falling back to the original words for units not translated
 *                 yet, so a partial translation still plays.
 *
 * Grouping into units before translating also matters upstream: a Whisper
 * transcript stores one segment per word, so translating per segment would have
 * translated word by word.
 */
function legacyLines(
	transcript: AxcutTranscript,
	settings: CaptionSettings,
	translations: CaptionTranslations,
): CaptionSegment[] {
	const minWords = settings.minWordsPerLine;
	const maxWords = settings.maxWordsPerLine;
	const stream = captionWordStream(transcript, settings, translations);

	// Whisper repeats a phrase across chunk boundaries often enough that raw lines
	// would stutter on screen; the dedupe + overlap trim are the same pass the old
	// caption generator ran before writing annotations, kept because the artefact
	// is in the transcript, not in how it used to be stored.
	const polish = (lines: CaptionSegment[]) =>
		finalizeCaptionSegmentsForPlayback(dedupeAdjacentCaptionRepeats(lines));

	if (stream.length === 0) return [];
	return polish(groupTimedCaptionWordsIntoLines(stream, minWords, maxWords));
}

function captionWordStream(
	transcript: AxcutTranscript,
	settings: CaptionSettings,
	translations: CaptionTranslations,
): CaptionSegment[] {
	return settings.language === null
		? originalWordStream(transcript)
		: translatedWordStream(transcript, translations, settings.language);
}

/**
 * A caption line's words with their times. The transcript's own when they match the line one for
 * one, spread by length when a pass before this one merged or trimmed some.
 */
function timedWordsOfLine(line: CaptionSegment, stream: CaptionSegment[]): CaptionSegment[] {
	const tokens = line.text.trim().split(/\s+/).filter(Boolean);
	const heard = stream.filter(
		(word) =>
			word.text.trim() && word.startSec >= line.startSec - 0.02 && word.startSec < line.endSec,
	);
	if (heard.length === tokens.length) {
		return heard.map((word, i) => ({
			startSec: word.startSec,
			endSec: word.endSec,
			text: tokens[i],
		}));
	}
	const letters = tokens.reduce((sum, token) => sum + token.length, 0) || 1;
	let at = line.startSec;
	return tokens.map((text) => {
		const startSec = at;
		at += ((line.endSec - line.startSec) * text.length) / letters;
		return { startSec, endSec: at, text };
	});
}

function originalWordStream(transcript: AxcutTranscript): CaptionSegment[] {
	const words = toCaptionSegments(transcript);
	if (words.length > 0) return words;
	// A transcript with segments but no words (hand-authored / imported) still
	// deserves captions — spread each segment's own text across its span.
	return transcript.segments.flatMap((s) => textAsPseudoWords(s.startSec, s.endSec, s.text));
}

function translatedWordStream(
	transcript: AxcutTranscript,
	translations: CaptionTranslations,
	language: string,
): CaptionSegment[] {
	const translated = translations[language]?.byAsset[transcript.assetId] ?? {};
	return captionTranslationUnits(transcript).flatMap((unit) => {
		const replacement = translated[unit.id];
		if (typeof replacement === "string" && replacement.trim()) {
			return textAsPseudoWords(unit.startSec, unit.endSec, replacement);
		}
		// Not translated yet — keep the original words, with their real timings.
		const originals = unit.segmentIds.flatMap((id) =>
			segmentWordsAsCaptionSegments(transcript, id),
		);
		return originals.length > 0
			? originals
			: textAsPseudoWords(unit.startSec, unit.endSec, unit.text);
	});
}

/**
 * The names and fixed phrases the captions must not split across two lines: the key words of the
 * script box. (Its script part and the teleprompter's scenes are what he says, not names.)
 */
export function captionPhrases(document: AxcutDocument): string[] {
	return splitScriptBox(document.project.captionScript ?? "").keywords;
}

/**
 * The lane the captions are read from, laid on the ruler, and what the film no longer contains.
 * The cues and the line list both start here, so they cannot disagree about where a line plays.
 *
 * Does not look at `settings.enabled`: the caller decides whether a layer that is off matters.
 */
export function captionLanePlacements(
	document: AxcutDocument,
	settings: CaptionSettings,
): { placements: TranscriptPlacement[]; removed: RemovedRawSpan[] } {
	// What the film no longer contains is CLIPS-derived on both lanes, deliberately: a cut
	// is authored on the film, and a take laid over it is silent through it without its own
	// span saying so. Asking the placements instead would measure the cut against the take.
	const removed = removedRawSpans(document.timeline.clips, document.timeline.trimRanges);
	// The lane the captions are read FROM — resolved, so a stored "voiceover" whose last
	// pill has been deleted falls back here rather than exporting nothing (issue #560).
	const placements = lanePlacements(
		resolveCaptionLane(document, settings),
		document.timeline.clips,
		// `?? []` because the key is additive: a document written before it — or hand-built,
		// never through the schema — simply has none.
		document.audioTracks ?? [],
		removed,
	);
	return { placements, removed };
}

/**
 * Each asset the placements draw on, with its caption lines in SOURCE seconds. A transcript is
 * only projected once per asset even when several clips draw from it (line grouping is the
 * expensive part, clipping is cheap); an asset with no transcript has no entry.
 */
export function captionLinesByAsset(
	document: AxcutDocument,
	settings: CaptionSettings,
	translations: CaptionTranslations,
	placements: readonly TranscriptPlacement[],
	phrases: readonly string[],
): Map<string, CaptionLine[]> {
	const transcripts = new Map(document.transcripts.map((t) => [t.assetId, t]));
	const linesByAsset = new Map<string, CaptionLine[]>();
	const drawn = drawnEmphasis(document);
	for (const assetId of new Set(placements.map((c) => c.assetId))) {
		const transcript = transcripts.get(assetId);
		if (!transcript) continue;
		const entries = drawn.get(assetId);
		const glue = entries ? emphasisGlue(entries, transcript) : undefined;
		linesByAsset.set(
			assetId,
			captionLineObjects(transcript, settings, translations, phrases, glue),
		);
	}
	return linesByAsset;
}

/**
 * Every caption cue for the document, in VIRTUAL (timeline) ms.
 *
 * Returns [] when the layer is off — the caller doesn't need to check twice, and
 * "hidden" costs nothing to render.
 */
export function deriveCaptionCues(
	document: AxcutDocument | null | undefined,
	settings: CaptionSettings,
	translations: CaptionTranslations,
): CaptionCue[] {
	return deriveCaptionLayers(document, settings, translations).cues;
}

/**
 * The caption cues, and the emphasis lockups the subtitle steps aside for, both on the ruler. With
 * no look or no drawn entry this is the cues it always was and no pieces.
 */
export function deriveCaptionLayers(
	document: AxcutDocument | null | undefined,
	settings: CaptionSettings,
	translations: CaptionTranslations,
): { cues: CaptionCue[]; pieces: EmphasisPiece[] } {
	const { cues, pieces } = deriveCaptionAndGraphicLayers(document, settings, translations);
	return { cues, pieces };
}

/**
 * What {@link deriveCaptionLayers} derives, and the speech graphics of the same lines, derived once.
 * The subtitle steps aside for a Title, a Lower third and a Follow card BEFORE the emphasis is
 * planned, so a graphic that takes the subtitle's place wins over an emphasis on the same words
 * (that entry is covered, not dropped without a trace). With the captions layer off the cues and
 * the lockups are empty and the graphics are still here: they play on their own.
 */
export function deriveCaptionAndGraphicLayers(
	document: AxcutDocument | null | undefined,
	settings: CaptionSettings,
	translations: CaptionTranslations,
): { cues: CaptionCue[]; pieces: EmphasisPiece[]; graphics: SpeechGraphics } {
	const noGraphics: SpeechGraphics = { blocks: [], pieces: [], aside: new Map() };
	if (!document) return { cues: [], pieces: [], graphics: noGraphics };
	// A project with the captions off and no graphic has nothing to derive: no lane, no lines.
	if (!settings.enabled && drawnGraphics(document).size === 0) {
		return { cues: [], pieces: [], graphics: noGraphics };
	}
	const { placements } = captionLanePlacements(document, settings);
	if (placements.length === 0) return { cues: [], pieces: [], graphics: noGraphics };

	const transcripts = new Map(document.transcripts.map((t) => [t.assetId, t]));
	const cues: CaptionCue[] = [];
	let n = 0;
	const needsWords = captionUsesWordTimes(settings);
	// Claude read the words as they were spoken: a translation has other words, in another order.
	const insights = settings.language === null ? getCaptionInsights(document) : {};

	const phrases = captionPhrases(document);
	const engine = captionUsesLineEngine(settings);
	const shownOptions = shownOptionsOf(settings);
	const shown = (word: LineWord) => shownWordText(word.text, shownOptions);
	const fullLines = captionLinesByAsset(document, settings, translations, placements, phrases);
	const graphics = deriveSpeechGraphics(document, settings, { placements, lines: fullLines });
	if (!settings.enabled) return { cues: [], pieces: [], graphics };
	// The subtitle steps aside for a hook as it does for a Title graphic.
	const aside = mergeAside(graphics.aside, hookAside(document));
	const steppedLines = new Map<string, CaptionLine[]>();
	for (const [assetId, lines] of fullLines) {
		steppedLines.set(assetId, stepAside(lines, aside.get(assetId) ?? [], shown));
	}
	const drawn = engine ? drawnEmphasis(document) : new Map();
	const planned =
		drawn.size > 0
			? planEmphasis({
					lines: steppedLines,
					drawn,
					shown,
					covered: coveredByAside(fullLines, drawn, aside),
				})
			: null;
	const linesByAsset = planned ? planned.lines : steppedLines;

	for (const [assetId, lines] of linesByAsset) {
		const transcript = transcripts.get(assetId);
		const needsTimes = needsWords || settings.emoji;
		const stream =
			needsTimes && transcript && !engine
				? captionWordStream(transcript, settings, translations)
				: [];
		const read = insights[assetId];
		for (const line of lines) {
			const text = line.text.trim();
			if (!text) continue;
			// The engine's lines know their own words, each timed on its own and shown the way the
			// line's text shows it, so the words joined by a space are the text. A word with nothing to
			// show (a mark alone) is not on screen, so it is not one of the cue's words either.
			const timed: CaptionSegment[] = !needsTimes
				? []
				: engine
					? line.words
							.map((word) => ({
								startSec: word.startSec,
								endSec: word.endSec,
								text: shownWordText(word.text, shownOptions),
							}))
							.filter((word) => word.text !== "")
					: timedWordsOfLine(line, stream);
			// A Key word in line: its index among the line's shown words.
			const marks = planned?.inline.get(assetId);
			const inlineAt: number[] = [];
			const inlineStarts = new Set<number>();
			if (marks && engine) {
				let shownIndex = 0;
				for (const word of line.words) {
					if (shownWordText(word.text, shownOptions) === "") continue;
					if (marks.has(word.wordId)) {
						inlineAt.push(shownIndex);
						inlineStarts.add(word.startSec);
					}
					shownIndex++;
				}
			}
			const keys = new Set(read?.keys ?? []);
			const emoji = settings.emoji
				? timed.map((word) => read?.emoji[insightKey(word.startSec)]).find(Boolean)
				: undefined;
			// The line is up when its first SHOWN word says so: the whole line moves, and a line that
			// starts before the stretch stays down.
			const up = engine && line.words.find((word) => shown(word) !== "")?.up === true;
			let continuesFrom: string | undefined;
			for (const span of sourceSpanToTimelineSpans(
				assetId,
				line.startSec,
				line.endSec,
				placements,
			)) {
				const startMs = Math.round(span.startSec * 1000);
				const endMs = Math.max(Math.round(span.endSec * 1000), startMs + 1);
				const words = timed.flatMap((word) => {
					const onThisSpan = sourceSpanToTimelineSpans(
						assetId,
						word.startSec,
						word.endSec,
						placements,
					).find((piece) => piece.startSec < span.endSec && piece.endSec > span.startSec);
					return onThisSpan
						? [
								{
									text: word.text,
									startMs: Math.round(onThisSpan.startSec * 1000),
									endMs: Math.round(onThisSpan.endSec * 1000),
									...(keys.has(insightKey(word.startSec)) ? { key: true } : {}),
									...(inlineStarts.has(word.startSec) ? { inline: true as const } : {}),
								},
							]
						: [];
				});
				const id = `caption-${n++}`;
				cues.push({
					id,
					startMs,
					endMs,
					text,
					...(needsWords ? { words } : {}),
					...(inlineAt.length > 0 ? { inlineAt } : {}),
					...(emoji ? { emoji } : {}),
					...(continuesFrom ? { continuesFrom } : {}),
					...(up ? { up: true as const } : {}),
				});
				continuesFrom = id;
			}
		}
	}

	// No removed-word filter. A cue inside a cut maps to source time inside frames
	// `resolvePlaybackSegments` never emits, so it is already invisible in the preview and
	// the export; dropping the words instead would re-flow every line boundary on any
	// project with a trim — a visible change to output, bought for nothing.
	cues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
	// Lines from one asset can't overlap, but two clips playing overlapping
	// source ranges can put two cues on the same instant. Keep the ruler honest
	// by ending the earlier one where the later begins.
	for (let i = 1; i < cues.length; i++) {
		const prev = cues[i - 1];
		const cur = cues[i];
		if (prev.endMs > cur.startMs) prev.endMs = Math.max(prev.startMs + 1, cur.startMs);
		else if (cur.startMs - prev.endMs < CAPTION_BREATH_MS) prev.endMs = cur.startMs;
	}
	return {
		cues,
		pieces: planned ? emphasisPieces(planned.blocks, placements, cues) : [],
		graphics,
	};
}

/** True when the second starts where the first ended (the ruler's rounding allows a millisecond). */
const abuts = (endMs: number, startMs: number) => Math.abs(startMs - endMs) <= 1;

/**
 * Each block on the ruler, like a cue: one piece for each stretch of the ruler it lands on. The
 * last piece of a block stays up by `stayEnd`, never over the next cue or piece.
 */
function emphasisPieces(
	blocks: readonly EmphasisBlock[],
	placements: TranscriptPlacement[],
	cues: readonly CaptionCue[],
): EmphasisPiece[] {
	const pieces: EmphasisPiece[] = [];
	for (const block of blocks) {
		const spans = sourceSpanToTimelineSpans(
			block.assetId,
			block.startSec,
			block.endSec,
			placements,
		).sort((a, b) => a.startSec - b.startSec);
		const mine: EmphasisPiece[] = [];
		for (const [index, span] of spans.entries()) {
			const startMs = Math.round(span.startSec * 1000);
			const endMs = Math.max(Math.round(span.endSec * 1000), startMs + 1);
			const startOf = (word: BlockWord | undefined): number =>
				word ? wordStartOnSpanMs(block.assetId, word, span, placements) : startMs;
			const bigStartMs = startOf(block.core[0]);
			mine.push({
				block,
				index,
				startMs,
				endMs,
				aboveStartMs: startMs,
				bigStartMs,
				belowStartMs: block.after[0] ? startOf(block.after[0]) : bigStartMs,
				entrance: true,
				exit: true,
			});
		}
		for (let i = 1; i < mine.length; i++) {
			if (abuts(mine[i - 1].endMs, mine[i].startMs)) {
				mine[i - 1].exit = false;
				mine[i].entrance = false;
			}
		}
		pieces.push(...mine);
	}
	pieces.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
	if (pieces.length === 0) return pieces;
	const firstStart = pieces[0].startMs;
	for (const piece of pieces) {
		const stays = !pieces.some((other) => other.block === piece.block && other.index > piece.index);
		if (!stays) continue;
		let nextStartMs = Number.POSITIVE_INFINITY;
		for (const cue of cues)
			if (cue.startMs >= piece.endMs) nextStartMs = Math.min(nextStartMs, cue.startMs);
		for (const other of pieces) {
			if (other !== piece && other.startMs >= piece.endMs) {
				nextStartMs = Math.min(nextStartMs, other.startMs);
			}
		}
		const hook = piece.startMs === firstStart && piece.startMs < HOOK_WITHIN_MS;
		piece.endMs = stayEnd(piece.startMs, piece.endMs, nextStartMs, hook);
	}
	return pieces;
}

/** The cue playing at `timeMs`, or null. Ties go to the one that started later,
 *  which is what "the next line has taken over" looks like. */
export function captionCueAt(cues: CaptionCue[], timeMs: number): CaptionCue | null {
	let found: CaptionCue | null = null;
	for (const cue of cues) {
		if (timeMs >= cue.startMs && timeMs < cue.endMs) found = cue;
		else if (cue.startMs > timeMs) break;
	}
	return found;
}

/**
 * A caption's region, which is an `AnnotationRegion` measured against a different box.
 *
 * The `space` marker is why this type exists instead of a field on `AnnotationRegion`:
 * an annotation is authored on top of the visible video and must keep tracking the
 * screen rect, while a caption belongs to the output frame. Widening the shared type
 * would also put a frame-space band — whose `y` legitimately goes negative when it
 * overhangs the frame edge — through `annotationRegionSchema`, which bounds position
 * to 0..100. Captions are never stored, so they never meet that schema.
 */
export type CaptionTextRegion = AnnotationRegion & {
	space: "frame";
	/** Which edge of the drawn block the compositor pins to the region's box. Carried
	 *  here rather than on `AnnotationTextStyle` for the same reason as `space`: an
	 *  annotation must keep rendering centred, and widening the shared style would put
	 *  the key in every stored annotation's payload. */
	verticalAlign: CaptionAnchorV | "center";
	/** Draws the text as a difference of what is behind it (an Invert lockup). */
	blend?: "difference";
	/** What a part of the text does differently: the word being said, the accent word. */
	runs?: CaptionTextRun[];
	stroke?: { color: string; em: number };
	shadow?: { color: string; blurEm: number; yEm: number };
	fx?: CaptionFx;
	/** The shipped family to draw when `style.fontFamily` is a font that is not installed. Only a
	 *  caption of a look carries it, so an old project's payload keeps the keys it has. */
	fontFallback?: string;
	/** How long the region takes to come in, and to go out, in milliseconds, when it fades
	 *  (`style.textAnimation: "fade"`). `0` is no motion at that end; absent is the compositor's
	 *  own length. Only a caption of an eased look carries them, so an old project's payload
	 *  keeps the keys it has. */
	animationMs?: number;
	animationOutMs?: number;
};

/** How long a region takes to come in and to go out, in milliseconds; `0` is no motion. */
interface RegionEase {
	inMs: number;
	outMs: number;
}

/**
 * What an eased look asks of one region: the entrance if it has one, the exit if it has one. A
 * region with neither, and a look that cuts (or a project with no look), has no ease.
 */
function easeOf(
	motion: CaptionSettings["motion"],
	entrance: boolean,
	exit: boolean,
): RegionEase | null {
	if (motion?.kind !== "ease") return null;
	const ease = { inMs: entrance ? motion.enterMs : 0, outMs: exit ? motion.exitMs : 0 };
	return ease.inMs > 0 || ease.outMs > 0 ? ease : null;
}

/**
 * The animation a caption region draws.
 *
 * A project with a look (`settings.motion`) gets the look's motion and nothing else: the
 * compositor's `fade`, which is `power3.out` in and the same curve played back out, over the
 * look's lengths (`easeKeys`), or no animation at all. It never gets `word-pop`, which overshoots.
 * A project with no look keeps what it always had: `word-pop` on a cue's first region when its pop
 * is on (`popping`), otherwise none.
 */
function textAnimationOf(
	settings: CaptionSettings,
	popping: boolean,
	ease: RegionEase | null,
): AnnotationTextAnimation {
	if (settings.motion) {
		if (!ease) return "none";
		return (settings.motion.entrance ?? "fade") as AnnotationTextAnimation;
	}
	// Not one of the stored animations: captions are never stored, and only the compositor reads
	// this name.
	return (popping ? "word-pop" : "none") as "none";
}

/** The two length keys of a region that has an ease, and nothing for one that has none. */
function easeKeys(
	ease: RegionEase | null,
): Pick<CaptionTextRegion, "animationMs" | "animationOutMs"> {
	return ease ? { animationMs: ease.inMs, animationOutMs: ease.outMs } : {};
}

/** A part of the text, in UTF-16 units as JS counts them. */
export interface CaptionTextRun {
	start: number;
	len: number;
	color?: string;
	pill?: string;
	fontFamily?: string;
	/** The shipped family to draw when `fontFamily` is not installed (a Key word in line). */
	fontFallback?: string;
	sizeMul?: number;
	italic?: boolean;
	glow?: string;
	/** Grows to `popPeak` for a moment, then stays at `popHold`. */
	popPeak?: number;
	popHold?: number;
	/** Not said yet: it keeps its place and does not show. */
	hide?: boolean;
	/** The pill arrives from here: `[start, len]` of the word before. */
	pillFrom?: [number, number];
}

/** The longest big word that fits at full size. */
const ACCENT_FITS_LETTERS = 11;

/** The break that leaves two lines closest in length, and not after a little word. */
function evenBreak(shown: string[]): number {
	const lettersIn = (words: string[]) => words.join(" ").length;
	const unevenness = (at: number) =>
		Math.abs(lettersIn(shown.slice(0, at)) - lettersIn(shown.slice(at))) +
		(isLittleCaptionWord(shown[at - 1]) ? 4 : 0);
	let best = 1;
	for (let at = 2; at < shown.length; at++) if (unevenness(at) < unevenness(best)) best = at;
	return best;
}

/** Whether this look changes at each word, and so has one region per word. */
function captionFollowsWords(settings: CaptionSettings): boolean {
	return (
		Boolean(settings.activeWordColor || settings.activeWordPill || settings.activeWordGlow) ||
		Boolean(settings.pastWordColor || settings.futureWordColor) ||
		settings.build ||
		settings.activeWordPop !== 1 ||
		settings.activeWordHold !== 1
	);
}

/** All captions that change at each word share one id, so they share one texture. */
const WORD_CAPTION_ID = "caption-words";

/** The words as one text, and where each landed in it. */
export function layOutCaptionWords(
	words: string[],
	settings: CaptionSettings,
	lettersAcross = Number.POSITIVE_INFINITY,
	/** The word Claude says matters, if it said. */
	keyWord: number | null = null,
): { content: string; ranges: Array<{ start: number; len: number }>; emphasized: number | null } {
	const shown = words.map((word) => captionShown(word, settings));
	const longest = shown.reduce(
		(best, word, i) => (word.length >= shown[best].length ? i : best),
		0,
	);
	// "με 3" has no word worth making big.
	const pick = keyWord ?? longest;
	const emphasized =
		settings.emphasis === "none" || (keyWord === null && isLittleCaptionWord(shown[pick]))
			? null
			: pick;
	const bigWord = settings.emphasis === "big-word" && emphasized !== null;
	const tooLong = shown.join(" ").length > lettersAcross;
	const breakAt =
		!bigWord && shown.length > 1 && (settings.twoLines || tooLong) ? evenBreak(shown) : null;
	// A thick outline and a word that grows both eat into a plain space: "TOPREMIERE".
	const wordGap =
		settings.strokeEm >= 0.04 || settings.activeWordHold > 1 || settings.activeWordPop > 1
			? "\u2002"
			: " ";
	let content = "";
	const ranges = shown.map((word, i) => {
		if (i > 0) {
			// The big word has a line of its own, with the words before and after it above and below.
			const ownLine = bigWord && (i === emphasized || i - 1 === emphasized);
			content += ownLine || i === breakAt ? "\n" : wordGap;
		}
		const start = content.length;
		content += word;
		return { start, len: word.length };
	});
	return { content, ranges, emphasized };
}

/** What the caption's size and its wrapping are measured against, in `fontSize` units. */
interface CaptionMeasure {
	settings: CaptionSettings;
	/** The caption column's width, at a 1080-high frame. */
	columnWidth: number;
	letterWidth: number;
	/** The Key words in line of the cue: a marked word counts for its letters times its size. */
	marked: CaptionTextRun[];
	shrink: number;
}

/** The font size a cue is drawn at: a long word comes down in size instead of breaking in two. */
function captionSizeFor(args: CaptionMeasure & { text: string }): number {
	const { settings, columnWidth, letterWidth, text, marked, shrink } = args;
	// Two even lines fit as lines: a title that wrapped to a third would climb up the chin.
	const parts = settings.twoLines ? text.split("\n") : text.split(/\s+/);
	let cursor = 0;
	const spans = parts.map((part) => {
		const start = part === "" ? cursor : text.indexOf(part, cursor);
		cursor = start + part.length + 1;
		return { start, len: part.length };
	});
	const lettersOf = (span: { start: number; len: number }) =>
		span.len +
		marked.reduce(
			(extra, run) =>
				run.start >= span.start && run.start < span.start + span.len
					? extra + run.len * ((run.sizeMul ?? 1) - 1)
					: extra,
			0,
		);
	const longest = Math.max(1, ...spans.map(lettersOf));
	return Math.min(settings.fontSize, columnWidth / (longest * letterWidth)) * shrink;
}

/** The drawn block's height, % of the frame: a line per break, plus what its letters wrap to. */
function captionBlockPct(
	args: CaptionMeasure & { content: string; accent: CaptionTextRun[] },
): number {
	const { columnWidth, letterWidth, content, accent } = args;
	let at = 0;
	let total = 0;
	for (const line of content.split("\n")) {
		const big = accent.find((run) => run.start >= at && run.start < at + line.length);
		const size = captionSizeFor({ ...args, text: content }) * (big?.sizeMul ?? 1);
		const across = Math.max(1, Math.ceil((line.length * letterWidth * size) / columnWidth));
		total += across * size * 1.22;
		at += line.length + 1;
	}
	return (total / 1080) * 100;
}

/**
 * The block height of a two-line cue at the settings' size, % of the frame: what a subtitle that
 * hangs from the top (or is lifted up) takes, whatever its words. Speech graphics sit under it.
 */
export function twoLineBlockPct(settings: CaptionSettings, aspectValue: number): number {
	const rect = captionBoxRect(settings, aspectValue);
	return captionBlockPct({
		settings,
		columnWidth: (rect.width / 100) * aspectValue * 1080,
		letterWidth: emPerLetter(settings),
		content: "x\nx",
		accent: [],
		marked: [],
		shrink: 1,
	});
}

/**
 * Cues as text annotation regions, so the export renderer draws captions through
 * the exact same text path as annotations (wrapping, background plate,
 * alignment) instead of a second, subtly-different implementation.
 *
 * These regions are synthetic: they are never stored in the document and carry
 * no `annotationSource` marker, because they are not annotations.
 */
export function captionCuesToTextRegions(
	cues: CaptionCue[],
	settings: CaptionSettings,
	aspectValue: number,
	/** Where the face allows each phrase to sit: `captionFaceGuard`. */
	guard?:
		| ((startMs: number, endMs: number, insetY: number, blockPct: number) => CaptionPlace)
		| null,
): CaptionTextRegion[] {
	const usualRect = captionBoxRect(settings, aspectValue);
	let rect = usualRect;
	let shrink = 1;
	// The bottom edge of the 9:16 safe frame, % of the frame's height, for a caption of a look that
	// sits on the bottom. A project with no look, a landscape frame and a caption pinned to the top
	// have none (null): their emoji is drawn where it always was.
	const safeBottomPct =
		settings.safe && settings.anchorV === "bottom" && lookKindForAspect(aspectValue) === "portrait"
			? (PORTRAIT_FRAME.safe.y[1] / PORTRAIT_FRAME.height) * 100
			: null;
	// In the same units as `fontSize`: pixels at a 1080-high frame.
	const columnWidth = (rect.width / 100) * aspectValue * 1080;
	const letterWidth = emPerLetter(settings);
	// The Key words in line of the cue being placed: a marked word counts for its letters times how
	// much bigger it is drawn, so the line's shrink keeps it inside the column.
	let marked: CaptionTextRun[] = [];
	// A long word comes down in size instead of breaking in two.
	const sizeFor = (text: string) =>
		captionSizeFor({ settings, columnWidth, letterWidth, text, marked, shrink });
	/** The drawn block's height, % of the frame: a line per break, plus what its letters wrap to. */
	const blockPct = (content: string, accent: CaptionTextRun[]) =>
		captionBlockPct({ settings, columnWidth, letterWidth, content, accent, marked, shrink });
	const placeFor = (
		cue: CaptionCue,
		content: string,
		accent: CaptionTextRun[],
		inline: CaptionTextRun[] = [],
	) => {
		marked = inline;
		shrink = 1;
		rect = usualRect;
		// "Captions up here": at the top, at the up inset. No face guard: nothing is above the top.
		if (cue.up) {
			rect = captionBoxRect(upCaptionSettings(settings, aspectValue), aspectValue);
			return;
		}
		if (!guard) return;
		const place = guard(
			cue.startMs,
			cue.endMs,
			settings.insetY,
			blockPct(content, [...accent, ...inline]),
		);
		shrink = place.scale;
		if (place.insetY !== settings.insetY) {
			rect = captionBoxRect({ ...settings, insetY: place.insetY }, aspectValue);
		}
	};
	const effects = {
		...(settings.strokeEm > 0
			? { stroke: { color: settings.strokeColor, em: settings.strokeEm } }
			: {}),
		...(settings.shadow
			? { shadow: { color: "rgba(0, 0, 0, 0.85)", blurEm: 0.2, yEm: 0.05 } }
			: {}),
		// Even empty: a look that follows words must draw every word the same way, or its shadow
		// changes softness between the first word and the second.
		...(settings.fx || captionFollowsWords(settings) ? { fx: settings.fx ?? {} } : {}),
	};
	const region = (
		id: string,
		startMs: number,
		endMs: number,
		content: string,
		zIndex: number,
		enter: boolean,
		runs: CaptionTextRun[] = [],
		ease: RegionEase | null = null,
	): CaptionTextRegion => ({
		space: "frame" as const,
		// The edge the compositor pins the drawn block to inside `size`. Without it the
		// rasterizers centre the block — which is what made a caption drift vertically
		// every time its text wrapped to another line.
		verticalAlign: rect.verticalAlign,
		id,
		startMs,
		endMs,
		type: "text" as const,
		content,
		position: { x: rect.x, y: rect.y },
		size: { width: rect.width, height: rect.height },
		style: {
			color: settings.color,
			backgroundColor: captionBackgroundCss(settings),
			fontSize: sizeFor(content),
			fontFamily: settings.fontFamily,
			fontWeight: settings.fontWeight,
			fontStyle: "normal" as const,
			textDecoration: "none" as const,
			// One horizontal control, not two: `anchorH` picks which edge of the block is
			// pinned to the column, and the rasterizers' plate maths already snaps the
			// plate onto that edge (`text_linux.rs` `plate_x`, and its two mirrors).
			textAlign: settings.anchorH,
			textAnimation: textAnimationOf(settings, settings.pop && enter, ease),
		},
		zIndex,
		...(runs.length > 0 ? { runs } : {}),
		...effects,
		...(settings.fontFallback ? { fontFallback: settings.fontFallback } : {}),
		...easeKeys(ease),
	});

	/** The word being said, and what the others do around it. */
	const moment = (ranges: Array<{ start: number; len: number }>, i: number): CaptionTextRun[] =>
		ranges.flatMap((range, j): CaptionTextRun[] => {
			if (j > i) {
				if (settings.build) return [{ ...range, hide: true }];
				return settings.futureWordColor ? [{ ...range, color: settings.futureWordColor }] : [];
			}
			if (j < i) return settings.pastWordColor ? [{ ...range, color: settings.pastWordColor }] : [];
			const popping = settings.activeWordPop !== 1 || settings.activeWordHold !== 1;
			return [
				{
					...range,
					...(settings.activeWordColor ? { color: settings.activeWordColor } : {}),
					...(settings.activeWordPill ? { pill: settings.activeWordPill } : {}),
					...(settings.activeWordGlow ? { glow: settings.activeWordGlow } : {}),
					...(popping
						? {
								popPeak: settings.activeWordPop,
								// A long word grows by more than the gap beside it: hold it to a fixed reach.
								popHold: Math.min(settings.activeWordHold, 1 + 0.25 / (range.len * letterWidth)),
							}
						: {}),
					...(settings.pillSlides && settings.activeWordPill && i > 0
						? { pillFrom: [ranges[i - 1].start, ranges[i - 1].len] as [number, number] }
						: {}),
				},
			];
		});
	const follows = captionFollowsWords(settings);
	/** One run for a Key word in line: the emphasis colour in the look's inline face. */
	const inlineRun = (range: { start: number; len: number }): CaptionTextRun => {
		const { color, inline } = settings.accent as NonNullable<CaptionSettings["accent"]>;
		return {
			...range,
			color,
			fontFamily: inline.fontFamily,
			sizeMul: inline.sizeMul,
			...(inline.fontFallback ? { fontFallback: inline.fontFallback } : {}),
		};
	};
	return cues.flatMap((cue, index) => {
		const zIndex = CAPTION_Z_INDEX_BASE + index;
		const words = cue.words ?? [];
		// An eased look takes a caption out soft only where it leaves into silence: when the next
		// cue starts after this one ends (the cues are sorted, `deriveCaptionCues`). A cue that is
		// followed at once by another cuts into it, because an exit between continuous lines would
		// blink: the line would fade down, and the next would start from nothing. Giving every
		// cue an exit is the one thing this rule is there to avoid.
		const next = cues[index + 1];
		const intoSilence = !next || next.startMs > cue.endMs;
		// The same goes for the way in. The second cue of a line that a clip seam cut in two starts
		// where the first ends and is the same line on the screen: it has no entrance of its own,
		// or the line, whole at the seam, would fade in again. Two different lines that follow each
		// other each come in.
		const before = cues[index - 1];
		const carriesOn =
			cue.continuesFrom !== undefined &&
			before?.id === cue.continuesFrom &&
			before.endMs >= cue.startMs;
		// A cue drawn as one region, and the emoji under any cue, come in and (into silence) go out.
		const cueEase = easeOf(settings.motion, !carriesOn, intoSilence);
		// The emoji sits under the block, so where the block is low (a Position near the bottom, a
		// face that brought it down to the floor) its box would end below the safe frame. It is
		// left out then: moving it would need the height of the block, which placement never knows.
		const withEmoji = (regions: CaptionTextRegion[]): CaptionTextRegion[] => {
			if (!cue.emoji) return regions;
			const emoji = emojiRegion(cue, settings, rect, zIndex, cueEase);
			const past =
				safeBottomPct !== null && emoji.position.y + emoji.size.height > safeBottomPct + 1e-6;
			return past ? regions : [...regions, emoji];
		};
		if (words.length === 0 || !captionUsesWordTimes(settings)) {
			const shownText = captionShown(cue.text, settings);
			// A Key word in line: where the marked words sit in the text (`inlineAt` indexes its words).
			const inlineRuns: CaptionTextRun[] = [];
			if (settings.accent && cue.inlineAt) {
				const starts: number[] = [];
				let at = 0;
				for (const word of shownText.split(" ")) {
					starts.push(at);
					at += word.length + 1;
				}
				const lens = shownText.split(" ").map((word) => word.length);
				for (const i of cue.inlineAt) {
					if (i < starts.length) inlineRuns.push(inlineRun({ start: starts[i], len: lens[i] }));
				}
			}
			placeFor(cue, shownText, [], inlineRuns);
			return withEmoji([
				region(cue.id, cue.startMs, cue.endMs, shownText, zIndex, true, inlineRuns, cueEase),
			]);
		}
		const keyWord = words.findIndex((word) => word.key);
		const { content, ranges, emphasized } = layOutCaptionWords(
			words.map((word) => word.text),
			settings,
			columnWidth / (settings.fontSize * letterWidth),
			keyWord >= 0 ? keyWord : null,
		);
		const accent: CaptionTextRun[] =
			emphasized === null
				? []
				: [
						settings.emphasis === "big-word"
							? {
									...ranges[emphasized],
									color: settings.emphasisColor,
									fontFamily: settings.emphasisFont,
									italic: settings.emphasisItalic,
									// A long word comes down to fit the frame instead of breaking in two.
									sizeMul: Math.min(
										settings.emphasisSize,
										(settings.emphasisSize * ACCENT_FITS_LETTERS) / ranges[emphasized].len,
									),
								}
							: {
									...ranges[emphasized],
									color: settings.emphasisColor,
									glow: settings.emphasisColor,
								},
					];
		// A Key word in line, after every other run: the word keeps its accent while those after it dim.
		const inlineRuns: CaptionTextRun[] = settings.accent
			? words.flatMap((word, i) => (word.inline ? [inlineRun(ranges[i])] : []))
			: [];
		placeFor(cue, content, accent, inlineRuns);
		// The word Claude says matters keeps the look's colour for the whole phrase.
		const keyLit: CaptionTextRun[] =
			keyWord >= 0 && settings.emphasis === "none" && settings.activeWordColor
				? [{ ...ranges[keyWord], color: settings.activeWordColor }]
				: [];
		if (!follows) {
			return withEmoji([
				region(
					cue.id,
					cue.startMs,
					cue.endMs,
					content,
					zIndex,
					true,
					[...accent, ...inlineRuns],
					cueEase,
				),
			]);
		}
		// One region per word said: the same text, with the next word lit. The cue comes in on its
		// first region and goes out on its last; the words between change the lit word and nothing
		// else, so a fade there would flicker the whole line.
		return withEmoji(
			words.map((_, i) => {
				const last = i === words.length - 1;
				const startMs = i === 0 ? cue.startMs : words[i].startMs;
				const nextMs = last ? cue.endMs : words[i + 1].startMs;
				return region(
					WORD_CAPTION_ID,
					startMs,
					Math.max(nextMs, startMs + 1),
					content,
					zIndex,
					i === 0,
					[...accent, ...keyLit, ...moment(ranges, i), ...inlineRuns],
					easeOf(settings.motion, i === 0 && !carriesOn, last && intoSilence),
				);
			}),
		);
	});
}

/** An emoji under the phrase, in a box of its own: the phrase's light and outline are not for it. */
function emojiRegion(
	cue: CaptionCue,
	settings: CaptionSettings,
	rect: ReturnType<typeof captionBoxRect>,
	zIndex: number,
	/** What the look asks of the cue as a whole, which is what the emoji (shown for all of it) gets. */
	ease: RegionEase | null,
): CaptionTextRegion {
	const height = (settings.fontSize * 1.8 * 100) / 1080;
	const below = rect.y + rect.height;
	return {
		space: "frame",
		verticalAlign: "top",
		id: `${cue.id}-emoji`,
		startMs: cue.startMs,
		endMs: cue.endMs,
		type: "text",
		content: cue.emoji ?? "",
		position: { x: rect.x, y: Math.min(below + 0.6, 100 - height) },
		size: { width: rect.width, height },
		style: {
			color: "#ffffff",
			backgroundColor: "transparent",
			fontSize: Math.min(settings.fontSize, 64),
			fontFamily: settings.fontFamily,
			fontWeight: "normal",
			fontStyle: "normal",
			textDecoration: "none",
			textAlign: "center",
			// The emoji pops as it always did, for a project with no look.
			textAnimation: textAnimationOf(settings, true, ease),
		},
		zIndex: zIndex + 1,
		...easeKeys(ease),
	};
}
