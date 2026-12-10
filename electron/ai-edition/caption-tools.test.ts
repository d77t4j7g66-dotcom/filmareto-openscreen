// The caption tools end to end on a document: turn them on, style and place them,
// and check the export draws what was asked.

import { describe, expect, it } from "vitest";
import { getCaptionSettings, patchCaptionSettings } from "../../src/lib/ai-edition/captions";
import {
	EMPHASIS_ASSET_ID,
	emphasisDocument,
	entry,
} from "../../src/lib/ai-edition/captions/emphasis/emphasisDocument.testutil";
import {
	graphic,
	graphicsDocument,
} from "../../src/lib/ai-edition/captions/graphics/graphicsDocument.testutil";
import { captionRows } from "../../src/lib/ai-edition/captions/rows";
import { planScriptMatch, scriptTextOf } from "../../src/lib/ai-edition/captions/scriptMatch";
import { storedCaptions } from "../../src/lib/ai-edition/captions/settings";
import {
	cutCaptionLineAfter,
	fixCaptionWords,
	joinCaptionGap,
	keepCaptionWordsOnOneLine,
	setCaptionWordsHidden,
	withCaptionScript,
	withScriptMatched,
} from "../../src/lib/ai-edition/captions/wordEdits";
import { builtInLook } from "../../src/lib/ai-edition/looks/catalog";
import { myLookFrom } from "../../src/lib/ai-edition/looks/mine";
import { greekFontFamilies, type Look } from "../../src/lib/ai-edition/looks/model";
import { withLook } from "../../src/lib/ai-edition/looks/project";
import { readProjectLook } from "../../src/lib/ai-edition/looks/read";
import {
	type AxcutDocument,
	createEmptyDocument,
	documentSchema,
} from "../../src/lib/ai-edition/schema";
import { contrastRatio, MIN_TEXT_CONTRAST } from "../../src/lib/ai-edition/textContrast";
import { TEXT_FONT_FAMILIES } from "../../src/lib/textFonts";
import { buildSceneDescription } from "../../src/native/sceneDescription";
import { type AgentToolExecution, type AgentToolOptions, executeAgentTool } from "./agent-tools";
import { CAPTION_TOOL_NAMES, MUTATING_CAPTION_TOOLS } from "./caption-tools";

function fixtureDocument(): AxcutDocument {
	const base = createEmptyDocument({
		title: "Captions",
		projectId: "proj_1",
		createdAt: "2026-01-01T00:00:00.000Z",
	});
	const words = [
		["w1", "Hello", 0, 0.4],
		["w2", "there.", 0.4, 0.8],
		["w3", "Second", 2, 2.4],
		["w4", "phrase.", 2.4, 2.8],
	] as const;
	return documentSchema.parse({
		...base,
		project: { ...base.project, primaryAssetId: "asset_1" },
		assets: [
			{ id: "asset_1", kind: "video", label: "Rec", originalPath: "/tmp/rec.mp4", durationSec: 10 },
		],
		// One segment per word, as Whisper's transcripts are stored.
		transcripts: [
			{
				assetId: "asset_1",
				language: "en",
				segments: words.map(([id, text, startSec, endSec]) => ({
					id: `seg_${id}`,
					kind: "speech",
					startSec,
					endSec,
					text,
					wordIds: [id],
				})),
				words: words.map(([id, text, startSec, endSec]) => ({
					id,
					segmentId: `seg_${id}`,
					startSec,
					endSec,
					text,
				})),
			},
		],
		timeline: {
			...base.timeline,
			clips: [
				{
					id: "clip_1",
					assetId: "asset_1",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
					wordRefs: [],
					origin: "user",
					reason: "",
				},
			],
		},
	});
}

function callWith(
	document: AxcutDocument,
	name: string,
	args: unknown = {},
	options: AgentToolOptions = {},
) {
	const execution: AgentToolExecution = executeAgentTool(
		document,
		name,
		JSON.stringify(args),
		options,
	);
	return { ...execution, result: JSON.parse(execution.resultJson) as Record<string, unknown> };
}

function call(document: AxcutDocument, name: string, args: unknown = {}) {
	return callWith(document, name, args);
}

function built(id: string): Look {
	const look = builtInLook(id);
	if (!look) throw new Error(`no built-in look ${id}`);
	return look;
}

/** The fixture with a look chosen, as the pane chooses one. */
function looked(id = "filmareto"): AxcutDocument {
	return withLook(fixtureDocument(), built(id));
}

/** An own look of the owner, with the id the tests name. */
const OWN_ID = "mine_ab12cd34";
const OWN_LOOK = myLookFrom(built("neon"), "My neon", [], () => OWN_ID);

function captionTexts(document: AxcutDocument): string[] {
	return buildSceneDescription(document).annotations.map((a) => a.text?.content ?? "");
}

describe("setCaptionSettings", () => {
	it("turns the captions on, and the export draws the transcript", () => {
		const doc = fixtureDocument();
		expect(captionTexts(doc)).toEqual([]);
		const on = call(doc, "setCaptionSettings", { enabled: true });
		expect(on.ok).toBe(true);
		// The line engine drops the full stop by design: keepPunctuation defaults to "?!;".
		expect(on.document && captionTexts(on.document).join(" ")).toContain("Hello there");
	});

	it("applies a look, then a plate, then the explicit fields over both, into the look", () => {
		const doc = fixtureDocument();
		const set = call(doc, "setCaptionSettings", {
			look: "neon",
			plate: "light",
			fontSize: 72,
			anchorV: "top",
			insetY: 8,
			maxWordsPerLine: 5,
		});
		expect(set.ok).toBe(true);
		const look = readProjectLook(set.document);
		expect(look?.id).toBe("neon");
		expect(look?.subtitle.fontFamily).toBe(built("neon").subtitle.fontFamily);
		expect(look?.subtitle.fontSize).toBe(72);
		expect(look?.subtitle.backgroundColor).toBe("#ffffff");
		// Neon's cyan would vanish on a light plate: the plate recoloured it.
		expect(look?.subtitle.color).not.toBe(built("neon").subtitle.color);
		expect(look?.lines.maxWordsPerLine).toBe(5);
		expect(getCaptionSettings(set.document)).toMatchObject({ anchorV: "top", insetY: 8 });
		expect(set.result.plate).toBe("light");
	});

	it("a plate on Plain replaces its pill: no pill, and text that reads on the block", () => {
		// Plain is black text on a white pill. "dark" turns the text white, and a pill left on would
		// draw white on white; "light" keeps the black text on a light block.
		for (const [plate, text] of [
			["dark", "#ffffff"],
			["light", "#000000"],
		] as const) {
			const set = call(looked("plain"), "setCaptionSettings", { plate });
			expect(set.ok).toBe(true);
			if (!set.document) throw new Error("not applied");
			const drawn = getCaptionSettings(set.document);
			expect(drawn.fx?.linePlate).toBeUndefined();
			expect(drawn.backgroundEnabled).toBe(true);
			expect(drawn.color.toLowerCase()).toBe(text);
			expect(contrastRatio(drawn.color, drawn.backgroundColor)).toBeGreaterThanOrEqual(
				MIN_TEXT_CONTRAST,
			);
			expect(set.result.plate).toBe(plate);
		}
	});

	it("plate none on Plain keeps its pill", () => {
		const set = call(looked("plain"), "setCaptionSettings", { plate: "none" });
		expect(set.ok).toBe(true);
		if (!set.document) throw new Error("not applied");
		expect(getCaptionSettings(set.document).fx?.linePlate).toBeDefined();
	});

	it("a plate on a look with no pill leaves its effects alone", () => {
		const set = call(looked("neon"), "setCaptionSettings", { plate: "dark" });
		if (!set.document) throw new Error("not applied");
		expect(readProjectLook(set.document)?.subtitle.fx).toEqual(built("neon").subtitle.fx);
	});

	it("refuses what the pane cannot express, and changes nothing", () => {
		const doc = fixtureDocument();
		expect(call(doc, "setCaptionSettings", {}).ok).toBe(false);
		expect(call(doc, "setCaptionSettings", { fontSize: 500 }).ok).toBe(false);
		expect(call(doc, "setCaptionSettings", { fontFamily: "Comic Sans" }).ok).toBe(false);
	});

	it("has no language to show any more: it is not a setting, and nothing is changed", () => {
		const gone = call(fixtureDocument(), "setCaptionSettings", { language: "fr" });
		expect(gone.ok).toBe(false);
		expect(String(gone.result.error)).toContain("Pass at least one setting");
		expect(gone.document).toBeUndefined();
	});

	it("reports the lane the captions really read", () => {
		const set = call(fixtureDocument(), "setCaptionSettings", { lane: "voiceover" });
		expect(set.result.resolvedLane).toBe("recording");
		expect(set.result.laneNote).toBeDefined();
	});
});

describe("getCaptions: a look from a hand-edited project", () => {
	it("reports a name, a font and a colour no longer than their caps", () => {
		const huge = "x".repeat(100_000);
		const base = built("neon");
		const edited = JSON.parse(
			JSON.stringify({
				...base,
				name: huge,
				id: huge,
				subtitle: { ...base.subtitle, fontFamily: huge, fontFallback: huge, color: huge },
			}),
		);
		const doc = {
			...fixtureDocument(),
			project: { ...fixtureDocument().project, look: edited },
		} as AxcutDocument;
		const read = call(doc, "getCaptions").result;

		const look = read.look as { id: string; name: string };
		expect(look.name).toHaveLength(40);
		expect(look.id).toHaveLength(64);
		const settings = read.settings as { fontFamily: string; fontFallback: string; color: string };
		expect(settings.fontFamily).toHaveLength(80);
		expect(settings.fontFallback).toHaveLength(80);
		expect(settings.color).toHaveLength(40);
	});
});

describe("getCaptions", () => {
	it("reads the settings back, warns when there is nothing to caption", () => {
		const doc = call(fixtureDocument(), "setCaptionSettings", { enabled: true }).document;
		if (!doc) throw new Error("not applied");
		const read = call(doc, "getCaptions").result;
		expect(read).toMatchObject({
			legacyStyle: "classic",
			plate: "dark",
			resolvedLane: "recording",
		});
		// A translation is no longer something to report: it is not an option of the captions.
		expect("translations" in read).toBe(false);
		expect(read.warning).toBeUndefined();
		const silent = call({ ...doc, transcripts: [], transcript: null }, "getCaptions").result;
		expect(silent.warning).toBeDefined();
	});
});

describe("the translation tools are gone", () => {
	const REMOVED = [
		"getCaptionTranslationUnits",
		"putCaptionTranslation",
		"removeCaptionTranslation",
	];

	it("lists none of them, as a tool or as a writer", () => {
		for (const name of REMOVED) {
			expect(CAPTION_TOOL_NAMES).not.toContain(name);
			expect(MUTATING_CAPTION_TOOLS).not.toContain(name);
		}
	});

	it("answers an unknown tool when one is still asked for, and changes nothing", () => {
		for (const name of REMOVED) {
			const asked = call(fixtureDocument(), name, { language: "fr" });
			expect(asked.ok).toBe(false);
			expect(String(asked.result.error)).toContain("Unknown tool");
			expect(asked.document).toBeUndefined();
		}
	});
});

describe("setVocabulary", () => {
	it("stores the names Whisper is primed with, and getCurrentDocument reads them", () => {
		const set = call(fixtureDocument(), "setVocabulary", { vocabulary: "  OpenScreen, Vulkan " });
		expect(set.document?.project.vocabulary).toBe("OpenScreen, Vulkan");
		const read = set.document && call(set.document, "getCurrentDocument").result;
		expect(read?.vocabulary).toBe("OpenScreen, Vulkan");
		expect(call(fixtureDocument(), "setVocabulary", { vocabulary: "x".repeat(601) }).ok).toBe(
			false,
		);
	});
});

// ─── The caption line tools ─────────────────────────────────────────────────
//
// The same actions the Captions pane's line list has, for Claude. Each tool applies ONE pure
// operation of `captions/wordEdits.ts` and nothing else, so the expectations compare with that
// operation's own result on the same document.

type WordSpec = readonly [
	id: string,
	text: string,
	startSec: number,
	endSec: number,
	extra?: Record<string, unknown>,
];

/** A recording of `asset_1` whose one clip plays its source from the start of the ruler. */
function documentOfWords(specs: readonly WordSpec[], seconds = 10): AxcutDocument {
	const base = createEmptyDocument({
		title: "Captions",
		projectId: "proj_1",
		createdAt: "2026-01-01T00:00:00.000Z",
	});
	return documentSchema.parse({
		...base,
		project: { ...base.project, primaryAssetId: "asset_1" },
		assets: [
			{
				id: "asset_1",
				kind: "video",
				label: "Rec",
				originalPath: "/tmp/rec.mp4",
				durationSec: seconds,
			},
		],
		transcripts: [
			{
				assetId: "asset_1",
				language: "en",
				segments: specs.map(([id, text, startSec, endSec]) => ({
					id: `seg_${id}`,
					kind: "speech",
					startSec,
					endSec,
					text,
					wordIds: [id],
				})),
				words: specs.map(([id, text, startSec, endSec, extra]) => ({
					id,
					segmentId: `seg_${id}`,
					startSec,
					endSec,
					text,
					...extra,
				})),
			},
		],
		timeline: {
			...base.timeline,
			clips: [
				{
					id: "clip_1",
					assetId: "asset_1",
					sourceStartSec: 0,
					sourceEndSec: seconds,
					timelineStartSec: 0,
					timelineEndSec: seconds,
					wordRefs: [],
					origin: "user",
					reason: "",
				},
			],
		},
	});
}

/** A project made before the line engine: it keeps the legacy grouping until an edit moves it. */
function legacyDocument(): AxcutDocument {
	return patchCaptionSettings(fixtureDocument(), { lineRules: "legacy" });
}

function lineRulesOf(document: AxcutDocument | undefined): string | undefined {
	return document ? getCaptionSettings(document).lineRules : undefined;
}

const SEC = (ms: number): number => Math.round(ms) / 1000;

describe("cutCaptionLine", () => {
	it("applies cutCaptionLineAfter and nothing else", () => {
		const doc = fixtureDocument();
		const cut = call(doc, "cutCaptionLine", { assetId: "asset_1", wordId: "w1" });
		expect(cut.ok).toBe(true);
		expect(cut.document).toEqual(cutCaptionLineAfter(doc, "asset_1", "w1"));
		expect(cut.document?.transcripts[0]?.words[0]?.caption).toEqual({ breakAfter: true });
		expect(cut.result).toMatchObject({
			assetId: "asset_1",
			wordId: "w1",
			changed: true,
			lineRules: "plugin",
		});
	});

	it("is a no-op, with nothing to save, on a word that already ends its line", () => {
		const cut = call(fixtureDocument(), "cutCaptionLine", { assetId: "asset_1", wordId: "w1" });
		const again = call(cut.document ?? fixtureDocument(), "cutCaptionLine", {
			assetId: "asset_1",
			wordId: "w1",
		});
		expect(again.ok).toBe(true);
		expect(again.document).toBeUndefined();
		expect(again.result.changed).toBe(false);
	});

	it("moves a legacy project to the plugin line rules, as the pane does", () => {
		const cut = call(legacyDocument(), "cutCaptionLine", { assetId: "asset_1", wordId: "w1" });
		expect(lineRulesOf(cut.document)).toBe("plugin");
		expect(cut.result.lineRules).toBe("plugin");
	});
});

describe("joinCaptionLines", () => {
	it("keeps the words from one to the other on one line, as keepCaptionWordsOnOneLine does", () => {
		const doc = fixtureDocument();
		const join = call(doc, "joinCaptionLines", {
			assetId: "asset_1",
			fromWordId: "w2",
			toWordId: "w3",
		});
		expect(join.ok).toBe(true);
		expect(join.document).toEqual(keepCaptionWordsOnOneLine(doc, "asset_1", ["w2", "w3"]));
		expect(join.result).toMatchObject({ assetId: "asset_1", changed: true });
		const words = join.document?.transcripts[0]?.words ?? [];
		expect(words.map((w) => w.caption)).toEqual([
			{ breakAfter: true },
			{ noBreak: true },
			{ breakAfter: true },
			undefined,
		]);
	});

	describe("with alone: false", () => {
		const join = (doc: AxcutDocument, fromWordId: string, toWordId: string, alone = false) =>
			call(doc, "joinCaptionLines", { assetId: "asset_1", fromWordId, toWordId, alone });

		it("only joins: the gap after the word where the first line ends, as the line list's Join with the next line does", () => {
			const doc = fixtureDocument();
			// The last word of one line, and the first word of the next.
			const joined = join(doc, "w2", "w3");
			expect(joined.ok).toBe(true);
			expect(joined.document).toEqual(joinCaptionGap(doc, "asset_1", "w2"));
			expect(joined.result).toMatchObject({ assetId: "asset_1", changed: true, alone: false });
			// No cut is added at either end of the run.
			const words = joined.document?.transcripts[0]?.words ?? [];
			expect(words.map((w) => w.caption)).toEqual([
				undefined,
				{ noBreak: true },
				undefined,
				undefined,
			]);
		});

		it("joins every gap inside the run, and none after its last word", () => {
			const doc = fixtureDocument();
			const joined = join(doc, "w1", "w4");
			const words = joined.document?.transcripts[0]?.words ?? [];
			expect(words.map((w) => w.caption)).toEqual([
				{ noBreak: true },
				{ noBreak: true },
				{ noBreak: true },
				undefined,
			]);
			expect(joined.result).toMatchObject({ words: 4, alone: false });
		});

		it("clears a cut on the word it joins, and one a hidden word after it carries", () => {
			const base = setCaptionWordsHidden(
				cutCaptionLineAfter(
					cutCaptionLineAfter(fixtureDocument(), "asset_1", "w2"),
					"asset_1",
					"w3",
				),
				"asset_1",
				["w3"],
				true,
			);
			const joined = join(base, "w2", "w4");
			const words = joined.document?.transcripts[0]?.words ?? [];
			expect(words[1]?.caption).toEqual({ noBreak: true });
			expect(words[2]?.caption).toEqual({ noBreak: true, hidden: true });
		});

		it("changes nothing for a single word, which has no gap inside it, and says why", () => {
			const doc = fixtureDocument();
			const one = join(doc, "w2", "w2");
			expect(one.ok).toBe(true);
			expect(one.document).toBeUndefined();
			expect(one.result.changed).toBe(false);
			expect(String(one.result.note)).toMatch(/gap/);
		});

		it("changes nothing for words that are joined already", () => {
			const doc = fixtureDocument();
			const joined = join(doc, "w1", "w2");
			const again = join(joined.document ?? doc, "w1", "w2");
			expect(again.ok).toBe(true);
			expect(again.document).toBeUndefined();
			expect(again.result.changed).toBe(false);
		});

		it("still refuses a range given backwards, and an unknown word", () => {
			const doc = fixtureDocument();
			expect(join(doc, "w3", "w1").ok).toBe(false);
			expect(join(doc, "ghost", "w2").ok).toBe(false);
		});
	});

	it("keeps the run on a line of its own by default, and with alone: true", () => {
		const doc = fixtureDocument();
		const args = { assetId: "asset_1", fromWordId: "w2", toWordId: "w3" };
		const byDefault = call(doc, "joinCaptionLines", args);
		const explicit = call(doc, "joinCaptionLines", { ...args, alone: true });
		expect(explicit.document).toEqual(byDefault.document);
		expect(explicit.document).toEqual(keepCaptionWordsOnOneLine(doc, "asset_1", ["w2", "w3"]));
		expect(explicit.result).toMatchObject({ alone: true });
	});

	it("refuses an alone that is not a boolean", () => {
		const refused = call(fixtureDocument(), "joinCaptionLines", {
			assetId: "asset_1",
			fromWordId: "w2",
			toWordId: "w3",
			alone: "no",
		});
		expect(refused.ok).toBe(false);
		expect(refused.document).toBeUndefined();
	});

	it("takes a single word, and refuses a range given backwards", () => {
		const doc = fixtureDocument();
		const one = call(doc, "joinCaptionLines", {
			assetId: "asset_1",
			fromWordId: "w2",
			toWordId: "w2",
		});
		expect(one.ok).toBe(true);
		expect(one.document).toEqual(keepCaptionWordsOnOneLine(doc, "asset_1", ["w2"]));

		const backwards = call(doc, "joinCaptionLines", {
			assetId: "asset_1",
			fromWordId: "w3",
			toWordId: "w1",
		});
		expect(backwards.ok).toBe(false);
		expect(backwards.document).toBeUndefined();
		expect(String(backwards.result.error)).toMatch(/w3.*w1|w1.*w3/);
	});
});

describe("hideCaptionWords", () => {
	it("hides the words, and shows them again, as setCaptionWordsHidden does", () => {
		const doc = fixtureDocument();
		const hide = call(doc, "hideCaptionWords", {
			assetId: "asset_1",
			wordIds: ["w2", "w3"],
			hidden: true,
		});
		expect(hide.ok).toBe(true);
		expect(hide.document).toEqual(setCaptionWordsHidden(doc, "asset_1", ["w2", "w3"], true));
		expect(hide.result).toMatchObject({ assetId: "asset_1", hidden: true, changed: true });
		// The transcript keeps them.
		expect(hide.document?.transcripts[0]?.words.map((w) => w.text)).toEqual([
			"Hello",
			"there.",
			"Second",
			"phrase.",
		]);

		const back = call(hide.document ?? doc, "hideCaptionWords", {
			assetId: "asset_1",
			wordIds: ["w2", "w3"],
			hidden: false,
		});
		expect(back.document).toEqual(
			setCaptionWordsHidden(hide.document ?? doc, "asset_1", ["w2", "w3"], false),
		);
	});

	it("is a no-op when they are as asked, and refuses an empty list", () => {
		const doc = fixtureDocument();
		const shown = call(doc, "hideCaptionWords", {
			assetId: "asset_1",
			wordIds: ["w1"],
			hidden: false,
		});
		expect(shown.ok).toBe(true);
		expect(shown.document).toBeUndefined();
		expect(shown.result.changed).toBe(false);
		expect(
			call(doc, "hideCaptionWords", { assetId: "asset_1", wordIds: [], hidden: true }).ok,
		).toBe(false);
	});
});

describe("fixCaptionWords", () => {
	it("applies fixCaptionWords: the transcript's text, never the timings or the film", () => {
		const doc = fixtureDocument();
		const fix = call(doc, "fixCaptionWords", {
			assetId: "asset_1",
			wordIds: ["w1"],
			text: "Hullo",
		});
		expect(fix.ok).toBe(true);
		expect(fix.document).toEqual(fixCaptionWords(doc, "asset_1", ["w1"], "Hullo"));
		const word = fix.document?.transcripts[0]?.words[0];
		expect(word).toMatchObject({ text: "Hullo", originalText: "Hello", source: "user" });
		expect(word).toMatchObject({ startSec: 0, endSec: 0.4 });
		expect(fix.document?.timeline).toEqual(doc.timeline);
		expect(fix.result).toMatchObject({ assetId: "asset_1", changed: true });
	});

	it("compares exactly: case counts, an equal text is a no-op", () => {
		const doc = fixtureDocument();
		const lower = call(doc, "fixCaptionWords", {
			assetId: "asset_1",
			wordIds: ["w1"],
			text: "hello",
		});
		expect(lower.document?.transcripts[0]?.words[0]?.text).toBe("hello");

		const same = call(doc, "fixCaptionWords", {
			assetId: "asset_1",
			wordIds: ["w1"],
			text: "Hello",
		});
		expect(same.ok).toBe(true);
		expect(same.document).toBeUndefined();
		expect(same.result.changed).toBe(false);
	});

	it("does not move a legacy project to the plugin rules when it changes nothing", () => {
		const legacy = legacyDocument();
		const same = call(legacy, "fixCaptionWords", {
			assetId: "asset_1",
			wordIds: ["w1"],
			text: "Hello",
		});
		expect(same.document).toBeUndefined();
		expect(same.result.lineRules).toBe("legacy");
		const real = call(legacy, "fixCaptionWords", {
			assetId: "asset_1",
			wordIds: ["w1"],
			text: "Hullo",
		});
		expect(lineRulesOf(real.document)).toBe("plugin");
	});

	it("hides the words when the text is empty", () => {
		const hide = call(fixtureDocument(), "fixCaptionWords", {
			assetId: "asset_1",
			wordIds: ["w1", "w2"],
			text: "",
		});
		expect(hide.ok).toBe(true);
		expect(hide.document?.transcripts[0]?.words.map((w) => w.caption?.hidden)).toEqual([
			true,
			true,
			undefined,
			undefined,
		]);
		expect(hide.document?.transcripts[0]?.words.map((w) => w.text)).toEqual([
			"Hello",
			"there.",
			"Second",
			"phrase.",
		]);
	});
});

describe("setCaptionScript and matchCaptionScript", () => {
	const SCRIPT = "Hello world this is a test";
	const heard = (...texts: string[]) =>
		documentOfWords(texts.map((text, index) => [`h${index}`, text, index, index + 0.5] as const));

	it("setCaptionScript applies withCaptionScript, touching nothing else", () => {
		const doc = fixtureDocument();
		const text = `OpenScreen, Whisper\n${SCRIPT}`;
		const set = call(doc, "setCaptionScript", { text });
		expect(set.ok).toBe(true);
		expect(set.document).toEqual(withCaptionScript(doc, text));
		expect(set.document?.project.captionScript).toBe(text);
		expect(set.document?.transcripts).toEqual(doc.transcripts);
		expect(set.result).toMatchObject({ changed: true });

		const same = call(set.document ?? doc, "setCaptionScript", { text });
		expect(same.ok).toBe(true);
		expect(same.document).toBeUndefined();
		expect(same.result.changed).toBe(false);

		const cleared = call(set.document ?? doc, "setCaptionScript", { text: "  " });
		expect(cleared.document?.project).not.toHaveProperty("captionScript");
		expect(call(doc, "setCaptionScript", { text: "" }).document).toBeUndefined();
	});

	it("matchCaptionScript spells the words from the script and reports how many it changed", () => {
		const doc = withCaptionScript(heard("Hello", "wurld", "this", "is", "a", "test"), SCRIPT);
		if (!doc) throw new Error("script not set");
		const match = call(doc, "matchCaptionScript", {});
		expect(match.ok).toBe(true);
		expect(match.document).toEqual(withScriptMatched(doc, "asset_1"));
		expect(match.document?.transcripts[0]?.words[1]?.text).toBe("world");
		expect(match.result.corrected).toBe(1);

		// Pressed again, it has nothing left to do and nothing to save.
		const again = call(match.document ?? doc, "matchCaptionScript", {});
		expect(again.ok).toBe(true);
		expect(again.document).toBeUndefined();
		expect(again.result.corrected).toBe(0);
	});

	it("refuses, and changes nothing, when the match cannot read the transcript", () => {
		const doc = withCaptionScript(heard("Hello", "wurld", "this", "is", "a", "test"), SCRIPT);
		if (!doc) throw new Error("script not set");
		// A hand-edited file can hold a word with no text: the match must refuse, not throw.
		const broken = {
			...doc,
			transcripts: doc.transcripts.map((transcript) => ({
				...transcript,
				words: transcript.words.map((word, i) =>
					i === 1 ? ({ ...word, text: undefined } as unknown as typeof word) : word,
				),
			})),
		};
		const match = call(broken, "matchCaptionScript", {});
		expect(match.ok).toBe(false);
		expect(match.document).toBeUndefined();
		expect(typeof match.result.error).toBe("string");
	});

	it("counts the words rewritten, not the ones it leaves out of the captions", () => {
		const doc = withCaptionScript(
			heard("Hello", "big", "wurld", "this", "is", "a", "test"),
			SCRIPT,
		);
		if (!doc) throw new Error("script not set");
		const plan = planScriptMatch(doc.transcripts[0]?.words ?? [], scriptTextOf(doc)).edits;
		// A fixture that plans a hide as well as a correction, or the count proves nothing.
		expect(plan.some((edit) => edit.text === "")).toBe(true);
		const match = call(doc, "matchCaptionScript", {});
		expect(match.result.corrected).toBe(plan.filter((edit) => edit.text !== "").length);
		expect(match.result.corrected).toBe(1);
		expect(match.document).toEqual(withScriptMatched(doc, "asset_1"));
	});

	it("saves a match that only leaves a word out, though it corrected none", () => {
		const doc = withCaptionScript(
			heard("Hello", "big", "world", "this", "is", "a", "test"),
			SCRIPT,
		);
		if (!doc) throw new Error("script not set");
		const plan = planScriptMatch(doc.transcripts[0]?.words ?? [], scriptTextOf(doc)).edits;
		expect(plan).toEqual([{ wordId: "h1", text: "" }]);
		const match = call(doc, "matchCaptionScript", {});
		expect(match.result.corrected).toBe(0);
		expect(match.document).toEqual(withScriptMatched(doc, "asset_1"));
		expect(match.document?.transcripts[0]?.words[1]?.caption?.hidden).toBe(true);
	});

	it("matches every asset on the lane that has a transcript, in one result and one document", () => {
		const first = withCaptionScript(heard("Hello", "wurld", "this", "is", "a", "test"), SCRIPT);
		if (!first) throw new Error("script not set");
		const words = (id: string) =>
			["Hello", "wurld", "this", "is", "a", "test"].map((text, index) => ({
				id: `${id}${index}`,
				segmentId: `seg_${id}${index}`,
				startSec: index,
				endSec: index + 0.5,
				text,
			}));
		const doc = documentSchema.parse({
			...first,
			assets: [
				...first.assets,
				{ id: "asset_2", kind: "video", label: "B", originalPath: "/tmp/b.mp4", durationSec: 10 },
			],
			transcripts: [
				...first.transcripts,
				{
					assetId: "asset_2",
					language: "en",
					segments: words("b").map((word) => ({
						id: word.segmentId,
						kind: "speech",
						startSec: word.startSec,
						endSec: word.endSec,
						text: word.text,
						wordIds: [word.id],
					})),
					words: words("b"),
				},
			],
			timeline: {
				...first.timeline,
				clips: [
					...first.timeline.clips,
					{
						id: "clip_2",
						assetId: "asset_2",
						sourceStartSec: 0,
						sourceEndSec: 10,
						timelineStartSec: 10,
						timelineEndSec: 20,
						wordRefs: [],
						origin: "user",
						reason: "",
					},
				],
			},
		});
		const match = call(doc, "matchCaptionScript", {});
		expect(match.result.corrected).toBe(2);
		expect(match.document).toEqual(withScriptMatched(withScriptMatched(doc, "asset_1"), "asset_2"));
	});

	it("refuses, saying what to do, when there is no script to match", () => {
		const refused = call(fixtureDocument(), "matchCaptionScript", {});
		expect(refused.ok).toBe(false);
		expect(refused.document).toBeUndefined();
		expect(String(refused.result.error)).toContain("setCaptionScript");
	});
});

describe("the line tools refuse what they cannot address, and change nothing", () => {
	const UNKNOWN: Array<[string, Record<string, unknown>, string]> = [
		["cutCaptionLine", { assetId: "nope", wordId: "w1" }, "nope"],
		["cutCaptionLine", { assetId: "asset_1", wordId: "ghost" }, "ghost"],
		["joinCaptionLines", { assetId: "nope", fromWordId: "w1", toWordId: "w2" }, "nope"],
		["joinCaptionLines", { assetId: "asset_1", fromWordId: "ghost", toWordId: "w2" }, "ghost"],
		["joinCaptionLines", { assetId: "asset_1", fromWordId: "w1", toWordId: "phantom" }, "phantom"],
		["hideCaptionWords", { assetId: "nope", wordIds: ["w1"], hidden: true }, "nope"],
		// One good id among the bad does not let the good one through.
		["hideCaptionWords", { assetId: "asset_1", wordIds: ["w1", "ghost"], hidden: true }, "ghost"],
		["fixCaptionWords", { assetId: "nope", wordIds: ["w1"], text: "x" }, "nope"],
		["fixCaptionWords", { assetId: "asset_1", wordIds: ["w1", "ghost"], text: "x y" }, "ghost"],
	];

	it.each(UNKNOWN)("%s %j names the unknown id", (name, args, offender) => {
		const doc = fixtureDocument();
		const refused = call(doc, name, args);
		expect(refused.ok).toBe(false);
		expect(refused.document).toBeUndefined();
		expect(String(refused.result.error)).toContain(offender);
	});

	const ADDED = documentOfWords([
		["w1", "Hello", 0, 0.4],
		["w2", "there.", 0.4, 0.8, { source: "synth" }],
		["w3", "friend", 0.8, 1.2],
	]);
	const GENERATED = documentSchema.parse({
		...fixtureDocument(),
		transcripts: [
			...fixtureDocument().transcripts,
			{
				assetId: "ext:w9",
				language: "en",
				segments: [
					{
						id: "seg_w9",
						kind: "speech",
						startSec: 0,
						endSec: 0.4,
						text: "added",
						wordIds: ["w9"],
					},
				],
				words: [
					{
						id: "w9",
						segmentId: "seg_w9",
						startSec: 0,
						endSec: 0.4,
						text: "added",
						source: "synth",
					},
				],
			},
		],
	});

	it.each([
		["cutCaptionLine", { assetId: "ext:w9", wordId: "w9" }],
		["joinCaptionLines", { assetId: "ext:w9", fromWordId: "w9", toWordId: "w9" }],
		["hideCaptionWords", { assetId: "ext:w9", wordIds: ["w9"], hidden: true }],
		["fixCaptionWords", { assetId: "ext:w9", wordIds: ["w9"], text: "x" }],
	])("%s on a generated asset says why", (name, args) => {
		const refused = call(GENERATED, name, args);
		expect(refused.ok).toBe(false);
		expect(refused.document).toBeUndefined();
		expect(String(refused.result.error)).toMatch(/ext:w9.*generated/);
	});

	it.each([
		["cutCaptionLine", { assetId: "asset_1", wordId: "w2" }],
		// The inserted word is in the MIDDLE of the range, not at an end.
		["joinCaptionLines", { assetId: "asset_1", fromWordId: "w1", toWordId: "w3" }],
		["hideCaptionWords", { assetId: "asset_1", wordIds: ["w1", "w2"], hidden: true }],
		["fixCaptionWords", { assetId: "asset_1", wordIds: ["w2"], text: "x" }],
	])("%s on an inserted word says why", (name, args) => {
		const refused = call(ADDED, name, args);
		expect(refused.ok).toBe(false);
		expect(refused.document).toBeUndefined();
		expect(String(refused.result.error)).toMatch(/w2.*inserted/);
	});

	it("are consent-gated writes like the other caption tools", () => {
		const doc = fixtureDocument();
		for (const [name, args] of [
			["cutCaptionLine", { assetId: "asset_1", wordId: "w1" }],
			["joinCaptionLines", { assetId: "asset_1", fromWordId: "w1", toWordId: "w2" }],
			["hideCaptionWords", { assetId: "asset_1", wordIds: ["w1"], hidden: true }],
			["fixCaptionWords", { assetId: "asset_1", wordIds: ["w1"], text: "Hullo" }],
			["matchCaptionScript", {}],
			["setCaptionScript", { text: "x" }],
		] as const) {
			const refused = executeAgentTool(doc, name, JSON.stringify(args), { editsAllowed: false });
			expect(refused.ok, name).toBe(false);
			expect(refused.document, name).toBeUndefined();
			expect(JSON.parse(refused.resultJson).code, name).toBe("consent_required");
		}
	});
});

describe("setCaptionSettings: minimum above maximum", () => {
	it("is refused on the legacy rules, which read both bounds, and nothing changes", () => {
		const legacy = legacyDocument();
		const both = call(legacy, "setCaptionSettings", { minWordsPerLine: 9, maxWordsPerLine: 3 });
		expect(both.ok).toBe(false);
		expect(both.document).toBeUndefined();
		expect(String(both.result.error)).toMatch(/minWordsPerLine \(9\).*maxWordsPerLine \(3\)/);
		// A maximum under the stored minimum (2) is the same pair.
		expect(call(legacy, "setCaptionSettings", { maxWordsPerLine: 1 }).ok).toBe(false);
	});

	it("is allowed on the plugin rules, where only the maximum is read: the pane reaches Max 1 with Min 2", () => {
		// A project that stores nothing reads the plugin rules, with a minimum of 2.
		const fresh = fixtureDocument();
		expect(getCaptionSettings(fresh)).toMatchObject({ lineRules: "plugin", minWordsPerLine: 2 });
		const one = call(fresh, "setCaptionSettings", { maxWordsPerLine: 1 });
		expect(one.ok).toBe(true);
		expect(getCaptionSettings(one.document)).toMatchObject({
			lineRules: "plugin",
			maxWordsPerLine: 1,
		});
		const apart = call(fresh, "setCaptionSettings", { minWordsPerLine: 9, maxWordsPerLine: 3 });
		expect(apart.ok).toBe(true);
		expect(getCaptionSettings(apart.document).maxWordsPerLine).toBe(3);
	});

	it("is judged on the rules the project reads after the call: a line rule moves a legacy project to the plugin ones", () => {
		const moved = call(legacyDocument(), "setCaptionSettings", {
			maxWordsPerLine: 1,
			maxCharsPerLine: 30,
		});
		expect(moved.ok).toBe(true);
		expect(getCaptionSettings(moved.document)).toMatchObject({
			lineRules: "plugin",
			maxWordsPerLine: 1,
		});
		// Without one it stays legacy and is refused.
		expect(call(legacyDocument(), "setCaptionSettings", { maxWordsPerLine: 1 }).ok).toBe(false);
	});
});

describe("setCaptionSettings: the line rules", () => {
	it("takes maxCharsPerLine, keepPunctuation and breakAtPunctuation, and moves a legacy project to the plugin rules", () => {
		const set = call(legacyDocument(), "setCaptionSettings", {
			maxCharsPerLine: 30,
			keepPunctuation: "?!;.",
			breakAtPunctuation: false,
		});
		expect(set.ok).toBe(true);
		expect(getCaptionSettings(set.document)).toMatchObject({
			lineRules: "plugin",
			maxCharsPerLine: 30,
			keepPunctuation: "?!;.",
			breakAtPunctuation: false,
		});
		expect(set.result.lineRules).toBe("plugin");
	});

	it("flips the rules for any one of them, and an empty keepPunctuation is a real choice", () => {
		for (const args of [
			{ maxCharsPerLine: 8 },
			{ keepPunctuation: "" },
			{ breakAtPunctuation: true },
		]) {
			const set = call(legacyDocument(), "setCaptionSettings", args);
			expect(lineRulesOf(set.document), JSON.stringify(args)).toBe("plugin");
		}
		const none = call(legacyDocument(), "setCaptionSettings", { keepPunctuation: "" });
		expect(getCaptionSettings(none.document).keepPunctuation).toBe("");
	});

	it("leaves the rules alone for the arguments it already had, and reports them", () => {
		const set = call(legacyDocument(), "setCaptionSettings", { fontSize: 60, minWordsPerLine: 2 });
		expect(lineRulesOf(set.document)).toBe("legacy");
		expect(set.result.lineRules).toBe("legacy");
		const fresh = call(fixtureDocument(), "setCaptionSettings", { enabled: true });
		expect(fresh.result.lineRules).toBe("plugin");
	});

	it("refuses values outside what the pane takes, and changes nothing", () => {
		for (const args of [
			{ maxCharsPerLine: 7 },
			{ maxCharsPerLine: 61 },
			{ maxCharsPerLine: 12.5 },
			{ maxCharsPerLine: "20" },
			{ keepPunctuation: "123456789" },
			{ keepPunctuation: 5 },
			{ breakAtPunctuation: "yes" },
		]) {
			const refused = call(legacyDocument(), "setCaptionSettings", args);
			expect(refused.ok, JSON.stringify(args)).toBe(false);
			expect(refused.document, JSON.stringify(args)).toBeUndefined();
		}
	});
});

describe("getCaptions: the lines", () => {
	type Line = {
		startSec: number;
		endSec: number;
		assetId: string;
		readOnly: boolean;
		words: Array<{ wordId: string; text: string; hidden: boolean; doubt: boolean }>;
		hiddenWords: Array<{ wordId: string; text: string }>;
	};
	const linesOf = (document: AxcutDocument, args: Record<string, unknown> = {}) =>
		call(document, "getCaptions", args).result.lines as Line[];

	it("reports the line rules and the script as the project holds them", () => {
		const read = call(fixtureDocument(), "getCaptions").result;
		expect(read).toMatchObject({
			lineRules: "plugin",
			maxCharsPerLine: 22,
			keepPunctuation: "?!;",
			breakAtPunctuation: true,
			script: null,
		});
		const scripted = withCaptionScript(fixtureDocument(), "Hello world this is a test");
		expect(call(scripted ?? fixtureDocument(), "getCaptions").result.script).toBe(
			"Hello world this is a test",
		);
		expect(call(legacyDocument(), "getCaptions").result.lineRules).toBe("legacy");
	});

	it("lists the lines that play, as captionRows has them, in ruler seconds", () => {
		const doc = fixtureDocument();
		const rows = captionRows(doc, getCaptionSettings(doc), new Set());
		expect(rows).toHaveLength(2);
		expect(linesOf(doc)).toEqual(
			rows.map((row) => ({
				startSec: SEC(row.startMs),
				endSec: SEC(row.endMs),
				assetId: row.assetId,
				readOnly: row.readOnly,
				words: row.words.map((w) => ({
					wordId: w.wordId,
					text: w.text,
					hidden: w.hidden,
					doubt: false,
				})),
				hiddenWords: row.hiddenWords.map((w) => ({ wordId: w.wordId, text: w.text })),
			})),
		);
		// A line holds on for up to a second after its last word, as the video shows it.
		expect(linesOf(doc)[0]).toMatchObject({ startSec: 0, endSec: 1.8, assetId: "asset_1" });
		expect(linesOf(doc)[0]?.words.map((w) => w.wordId)).toEqual(["w1", "w2"]);
		expect(linesOf(doc)[1]).toMatchObject({ startSec: 2, endSec: 3.8 });
	});

	it("reads the ruler, not the source: a clip that starts later in the media plays from 0", () => {
		const base = fixtureDocument();
		const doc = documentSchema.parse({
			...base,
			timeline: {
				...base.timeline,
				clips: [
					{
						...base.timeline.clips[0],
						sourceStartSec: 2,
						sourceEndSec: 10,
						timelineStartSec: 0,
						timelineEndSec: 8,
					},
				],
			},
		});
		const lines = linesOf(doc);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({ startSec: 0, endSec: 1.8 });
		expect(lines[0]?.words.map((w) => w.wordId)).toEqual(["w3", "w4"]);
	});

	it("shows a hidden word under its line, not in it", () => {
		const hidden = call(fixtureDocument(), "hideCaptionWords", {
			assetId: "asset_1",
			wordIds: ["w2"],
			hidden: true,
		}).document;
		const first = linesOf(hidden ?? fixtureDocument())[0];
		expect(first?.words.map((w) => w.wordId)).toEqual(["w1"]);
		expect(first?.hiddenWords).toEqual([{ wordId: "w2", text: "there." }]);
	});

	it("windows the lines by the ruler: those that play any of [fromSec, toSec)", () => {
		const doc = fixtureDocument();
		// The first line plays from 0 to 1.8 s (it holds on after its last word), the second from 2.
		expect(linesOf(doc, { fromSec: 1.8 }).map((l) => l.startSec)).toEqual([2]);
		expect(linesOf(doc, { toSec: 1 }).map((l) => l.startSec)).toEqual([0]);
		// A line playing into the window is in it, even if it began before it.
		expect(linesOf(doc, { fromSec: 1 }).map((l) => l.startSec)).toEqual([0, 2]);
		expect(linesOf(doc, { fromSec: 0.5, toSec: 2.1 }).map((l) => l.startSec)).toEqual([0, 2]);
		// The end is open: a line that starts at toSec is out, one that ended at fromSec is out.
		expect(linesOf(doc, { fromSec: 1.8, toSec: 2 })).toEqual([]);
		expect(call(doc, "getCaptions", { fromSec: 5, toSec: 2 }).ok).toBe(false);
		expect(call(doc, "getCaptions", { fromSec: -1 }).ok).toBe(false);
	});

	it("has no lines while an old translation shows, and says to choose a look", () => {
		// A project made before the looks: the translation sits in the file and still draws.
		const doc = {
			...fixtureDocument(),
			legacyEditor: {
				captions: { enabled: true, language: "fr" },
				captionTranslations: {
					fr: {
						label: "Français",
						byAsset: { asset_1: { "u:seg_w1": "Bonjour." } },
					},
				},
			},
		} as AxcutDocument;
		expect(captionTexts(doc).join(" ")).toContain("Bonjour.");
		const read = call(doc, "getCaptions").result;
		expect(read.lines).toEqual([]);
		expect(read.linesNote).toBe(
			"No lines while this project shows an old translation: setCaptionSettings with look shows the transcript's own words.",
		);
	});

	describe("a long take", () => {
		// One word per line: every word cuts its line.
		const COUNT = 350;
		const long = () =>
			documentOfWords(
				Array.from(
					{ length: COUNT },
					(_, index) =>
						[
							`w${index}`,
							`word${index}`,
							index,
							index + 0.5,
							{ caption: { breakAfter: true } },
						] as const,
				),
				COUNT + 1,
			);

		it("stops at 300 lines and says where to go on", () => {
			const doc = long();
			const rows = captionRows(doc, getCaptionSettings(doc), new Set());
			expect(rows.length).toBeGreaterThan(300);
			const read = call(doc, "getCaptions").result;
			expect(read.lines as Line[]).toHaveLength(300);
			expect(read.linesTruncated).toBe(true);
			expect(read.nextFromSec).toBe(SEC(rows[300]?.startMs ?? 0));
			expect((read.lines as Line[])[299]?.startSec).toBe(SEC(rows[299]?.startMs ?? 0));
		});

		it("pages to the end without losing a line", () => {
			const doc = long();
			const rows = captionRows(doc, getCaptionSettings(doc), new Set());
			const seen: string[] = [];
			let fromSec: number | undefined;
			for (let page = 0; page < 5; page += 1) {
				const read = call(doc, "getCaptions", fromSec === undefined ? {} : { fromSec }).result;
				for (const line of read.lines as Line[]) seen.push(line.words[0]?.wordId ?? "");
				if (!read.linesTruncated) {
					expect(read.nextFromSec).toBeUndefined();
					break;
				}
				fromSec = read.nextFromSec as number;
			}
			// No line twice, none lost.
			expect(seen).toEqual(rows.map((row) => row.words[0]?.wordId));
		});

		it("does not say it truncated when the window holds fewer", () => {
			const read = call(long(), "getCaptions", { fromSec: 10, toSec: 20 }).result;
			expect((read.lines as Line[]).length).toBeLessThan(300);
			expect(read.linesTruncated).toBeUndefined();
		});
	});

	describe("doubt", () => {
		it("marks a word the transcriber was unsure of", () => {
			const doc = documentOfWords([
				["a1", "Hello", 0, 0.4, { confidence: 0.9 }],
				["a2", "wurld", 0.4, 0.8, { confidence: 0.3 }],
				["a3", "again", 0.8, 1.2],
			]);
			const [line] = linesOf(doc);
			expect(line?.words.map((w) => [w.wordId, w.doubt])).toEqual([
				["a1", false],
				["a2", true],
				["a3", false],
			]);
		});

		it("marks the words of a phrase the script nearly matched, never the script's own words", () => {
			const texts = ["we", "will", "discuss", "photosynthesis", "basics", "today"];
			const heard = documentOfWords(
				texts.map((text, index) => [`s${index}`, text, index * 0.5, index * 0.5 + 0.4] as const),
			);
			const doc = withCaptionScript(heard, "we shall talk about photosynthesis basics");
			if (!doc) throw new Error("script not set");
			const near = planScriptMatch(doc.transcripts[0]?.words ?? [], scriptTextOf(doc)).nearMisses;
			// The fixture really is a near miss, or the assertions below prove nothing.
			expect(near.length).toBeGreaterThan(0);
			const words = linesOf(doc).flatMap((line) => line.words);
			expect(words.map((w) => [w.text, w.doubt])).toEqual([
				["we", false],
				["will", true],
				["discuss", true],
				["photosynthesis", false],
				["basics", false],
				["today", true],
			]);
			// And without the script, none of them is.
			expect(
				linesOf(heard)
					.flatMap((line) => line.words)
					.some((w) => w.doubt),
			).toBe(false);
		});
	});
});

// ─── The limits of the line tools' arguments ────────────────────────────────
//
// What a caller sends is a model's output: bounded here, by the schema, so a runaway argument is
// refused (naming it and its limit) before it reaches a transcript.

describe("the line tools bound their arguments", () => {
	const ID_MAX = 128;
	const WORD_IDS_MAX = 500;
	const FIX_TEXT_MAX = 2000;
	const SCRIPT_MAX = 30000;

	/** A refusal that names the argument and its limit, and saved nothing. */
	function expectRefusedByLimit(
		refused: ReturnType<typeof call>,
		argument: string,
		limit: number,
	): void {
		expect(refused.ok).toBe(false);
		expect(refused.document).toBeUndefined();
		const message = String(refused.result.error);
		expect(message).toContain(argument);
		expect(message).toContain(String(limit));
	}

	/** The fixture with ids as long as they may be: the recording's and its first word's. */
	function longIdsDocument(): AxcutDocument {
		const text = JSON.stringify(
			documentOfWords([
				["w1", "Hello", 0, 0.4],
				["w2", "there", 0.4, 0.8],
			]),
		)
			.replace(/asset_1/g, "a".repeat(ID_MAX))
			.replace(/"w1"/g, `"${"v".repeat(ID_MAX)}"`);
		return documentSchema.parse(JSON.parse(text));
	}
	const LONG_ASSET = "a".repeat(ID_MAX);
	const LONG_WORD = "v".repeat(ID_MAX);

	it.each([
		["cutCaptionLine", "assetId", (id: string) => ({ assetId: id, wordId: "w1" })],
		["cutCaptionLine", "wordId", (id: string) => ({ assetId: "asset_1", wordId: id })],
		[
			"joinCaptionLines",
			"fromWordId",
			(id: string) => ({ assetId: "asset_1", fromWordId: id, toWordId: "w2" }),
		],
		[
			"joinCaptionLines",
			"toWordId",
			(id: string) => ({ assetId: "asset_1", fromWordId: "w1", toWordId: id }),
		],
		[
			"hideCaptionWords",
			"assetId",
			(id: string) => ({ assetId: id, wordIds: ["w1"], hidden: true }),
		],
		[
			"fixCaptionWords",
			"assetId",
			(id: string) => ({ assetId: id, wordIds: ["w1"], text: "Hullo" }),
		],
	])("%s: %s is refused over 128 characters", (name, argument, args) => {
		expectRefusedByLimit(
			call(fixtureDocument(), name, args("x".repeat(ID_MAX + 1))),
			argument,
			ID_MAX,
		);
	});

	it("an id exactly 128 characters long is addressed as any other", () => {
		const doc = longIdsDocument();
		const cut = call(doc, "cutCaptionLine", { assetId: LONG_ASSET, wordId: LONG_WORD });
		expect(cut.ok).toBe(true);
		expect(cut.result.changed).toBe(true);
		const join = call(doc, "joinCaptionLines", {
			assetId: LONG_ASSET,
			fromWordId: LONG_WORD,
			toWordId: "w2",
		});
		expect(join.ok).toBe(true);
		expect(join.result.changed).toBe(true);
		const hide = call(doc, "hideCaptionWords", {
			assetId: LONG_ASSET,
			wordIds: [LONG_WORD],
			hidden: true,
		});
		expect(hide.ok).toBe(true);
		expect(hide.result.changed).toBe(true);
		const fix = call(doc, "fixCaptionWords", {
			assetId: LONG_ASSET,
			wordIds: [LONG_WORD],
			text: "Hullo",
		});
		expect(fix.ok).toBe(true);
		expect(fix.result.changed).toBe(true);
	});

	describe("wordIds", () => {
		const doc = documentOfWords(
			Array.from(
				{ length: WORD_IDS_MAX + 1 },
				(_, i) => [`w${i}`, `word${i}`, i, i + 0.5] as const,
			),
			WORD_IDS_MAX + 2,
		);
		const ids = doc.transcripts[0]?.words.map((word) => word.id) ?? [];

		it("hideCaptionWords takes 500 and refuses 501, though every one exists", () => {
			const at = call(doc, "hideCaptionWords", {
				assetId: "asset_1",
				wordIds: ids.slice(0, WORD_IDS_MAX),
				hidden: true,
			});
			expect(at.ok).toBe(true);
			expect(at.result.changed).toBe(true);
			expectRefusedByLimit(
				call(doc, "hideCaptionWords", { assetId: "asset_1", wordIds: ids, hidden: true }),
				"wordIds",
				WORD_IDS_MAX,
			);
		});

		it("fixCaptionWords takes 500 and refuses 501, though every one exists", () => {
			const at = call(doc, "fixCaptionWords", {
				assetId: "asset_1",
				wordIds: ids.slice(0, WORD_IDS_MAX),
				text: "",
			});
			expect(at.ok).toBe(true);
			expect(at.result.changed).toBe(true);
			expectRefusedByLimit(
				call(doc, "fixCaptionWords", { assetId: "asset_1", wordIds: ids, text: "" }),
				"wordIds",
				WORD_IDS_MAX,
			);
		});

		it("refuses an id in the list over 128 characters, naming wordIds", () => {
			const refused = call(fixtureDocument(), "hideCaptionWords", {
				assetId: "asset_1",
				wordIds: ["w1", "x".repeat(ID_MAX + 1)],
				hidden: true,
			});
			expectRefusedByLimit(refused, "wordIds", ID_MAX);
		});
	});

	it("fixCaptionWords: text takes 2000 characters and refuses 2001", () => {
		const doc = fixtureDocument();
		const at = call(doc, "fixCaptionWords", {
			assetId: "asset_1",
			wordIds: ["w1"],
			text: "x".repeat(FIX_TEXT_MAX),
		});
		expect(at.ok).toBe(true);
		expect(at.document?.transcripts[0]?.words[0]?.text).toHaveLength(FIX_TEXT_MAX);
		expectRefusedByLimit(
			call(doc, "fixCaptionWords", {
				assetId: "asset_1",
				wordIds: ["w1"],
				text: "x".repeat(FIX_TEXT_MAX + 1),
			}),
			"text",
			FIX_TEXT_MAX,
		);
	});

	it("setCaptionScript: text takes 30000 characters and refuses 30001", () => {
		const doc = fixtureDocument();
		const at = call(doc, "setCaptionScript", { text: "a".repeat(SCRIPT_MAX) });
		expect(at.ok).toBe(true);
		expect(at.document?.project.captionScript).toHaveLength(SCRIPT_MAX);
		expectRefusedByLimit(
			call(doc, "setCaptionScript", { text: "a".repeat(SCRIPT_MAX + 1) }),
			"text",
			SCRIPT_MAX,
		);
	});
});

// ─── Looks, for Claude ─────────────────────────────────────────────────────

describe("setCaptionSettings: choosing a look", () => {
	it("puts the look on the project and moves it to the plugin line rules", () => {
		const set = call(fixtureDocument(), "setCaptionSettings", { look: "filmareto" });
		expect(set.ok).toBe(true);
		expect(set.document?.project.look).toMatchObject({ id: "filmareto" });
		expect(set.result.lineRules).toBe("plugin");
		expect(set.result.look).toEqual({ id: "filmareto", name: "Filmareto", source: "app" });
		expect(set.summary).toMatch(/Filmareto/);
	});

	it("drops a translation the old project showed, as the pane's choice does", () => {
		const doc = {
			...fixtureDocument(),
			legacyEditor: { captions: { enabled: true, language: "fr" } },
		} as AxcutDocument;
		const set = call(doc, "setCaptionSettings", { look: "plain" });
		expect(getCaptionSettings(set.document).language).toBeNull();
	});

	it("refuses an id nobody has, names the ones that ship, and changes nothing", () => {
		const doc = fixtureDocument();
		const refused = call(doc, "setCaptionSettings", { look: "nope" });
		expect(refused.ok).toBe(false);
		expect(refused.document).toBeUndefined();
		const error = String(refused.result.error);
		expect(error).toContain("nope");
		expect(error).toContain("filmareto");
		expect(error).toContain("tutorial");
		expect(error).toContain("Nothing was modified");
		expect(doc.project.look).toBeUndefined();
	});

	it("takes the id of an own look the runtime lists", () => {
		const set = callWith(
			fixtureDocument(),
			"setCaptionSettings",
			{ look: OWN_ID },
			{ myLooks: [OWN_LOOK] },
		);
		expect(set.ok).toBe(true);
		expect(readProjectLook(set.document)).toMatchObject({ id: OWN_ID, source: "mine" });
		expect(set.result.look).toEqual({ id: OWN_ID, name: "My neon", source: "mine" });
	});

	it("does not know an own look the runtime did not list", () => {
		const refused = call(fixtureDocument(), "setCaptionSettings", { look: OWN_ID });
		expect(refused.ok).toBe(false);
	});

	it("says its own looks could not be read, instead of calling the id unknown", () => {
		const refused = callWith(
			fixtureDocument(),
			"setCaptionSettings",
			{ look: OWN_ID },
			{ myLooksError: "disk error (EACCES)" },
		);
		expect(refused.ok).toBe(false);
		expect(String(refused.result.error)).toContain("could not be read");
		expect(String(refused.result.error)).toContain("Nothing was modified");
		// A look that ships is still there.
		const fine = callWith(
			fixtureDocument(),
			"setCaptionSettings",
			{ look: "neon" },
			{ myLooksError: "disk error (EACCES)" },
		);
		expect(fine.ok).toBe(true);
	});

	it("is a look whose id is at most 64 characters, as the schema says", () => {
		expect(call(fixtureDocument(), "setCaptionSettings", { look: "x".repeat(65) }).ok).toBe(false);
		expect(call(fixtureDocument(), "setCaptionSettings", { look: "" }).ok).toBe(false);
	});

	it("counts as a setting on its own", () => {
		expect(call(fixtureDocument(), "setCaptionSettings", { look: "plain" }).ok).toBe(true);
	});

	it("refuses a value of the wrong type, and the project's look stays readable", () => {
		const doc = looked();
		for (const args of [
			{ look: 7 },
			{ fontFamily: 5 },
			{ fontSize: "40" },
			{ plate: "blue" },
			{ keepPunctuation: ["?"] },
			{ anchorV: "middle" },
			{ fontSize: null },
		]) {
			const refused = call(doc, "setCaptionSettings", args);
			expect(refused.ok, JSON.stringify(args)).toBe(false);
			expect(refused.document).toBeUndefined();
		}
		expect(readProjectLook(doc)?.id).toBe("filmareto");
	});

	it("has no style to choose: an old style does not reach a project with a look", () => {
		// The argument is not in the schema: it is not read, so the look is untouched.
		const doc = looked("neon");
		const set = call(doc, "setCaptionSettings", { style: "bold", fontSize: 40 });
		expect(set.ok).toBe(true);
		expect(readProjectLook(set.document)?.subtitle.color).toBe(built("neon").subtitle.color);
		expect(readProjectLook(set.document)?.subtitle.fontSize).toBe(40);
	});
});

describe("setCaptionSettings: Customize after a look", () => {
	it("writes the font size into the look and leaves the stored blob's alone", () => {
		const doc = withLook(
			{ ...fixtureDocument(), legacyEditor: { captions: { fontSize: 55 } } } as AxcutDocument,
			built("filmareto"),
		);
		const set = call(doc, "setCaptionSettings", { fontSize: 40, plate: "none" });
		expect(set.ok).toBe(true);
		expect(readProjectLook(set.document)?.subtitle.fontSize).toBe(40);
		expect(readProjectLook(set.document)?.subtitle.backgroundEnabled).toBe(false);
		expect(storedCaptions(set.document as AxcutDocument)?.fontSize).toBe(55);
		expect(getCaptionSettings(set.document).fontSize).toBe(40);
	});

	it("recolours the text a plate would hide on the look it has just chosen", () => {
		// `look` first, then the plate judges the text colour of THAT look.
		const set = call(fixtureDocument(), "setCaptionSettings", { look: "neon", plate: "light" });
		expect(readProjectLook(set.document)?.subtitle.color).not.toBe(built("neon").subtitle.color);
	});

	it("does not keep the minimum words per line on a project with a look, and says so", () => {
		const set = call(looked(), "setCaptionSettings", { minWordsPerLine: 3, enabled: true });
		expect(set.ok).toBe(true);
		// Not written anywhere: the stored blob keeps the minimum it had, and the look has none.
		expect(storedCaptions(set.document as AxcutDocument)?.minWordsPerLine).not.toBe(3);
		expect(JSON.stringify(readProjectLook(set.document))).not.toContain("minWordsPerLine");
		expect(set.result.ignored).toEqual(["minWordsPerLine"]);
	});

	it("does not say it ignored a setting that it kept", () => {
		expect(
			call(looked(), "setCaptionSettings", { maxWordsPerLine: 2 }).result.ignored,
		).toBeUndefined();
	});

	it("names a stale style or language under ignored, with a note, and still applies the rest", () => {
		// The schema strips both (it is not strict: a model's extra argument must not refuse a call),
		// so without this the model would believe the style had been applied.
		const set = call(looked(), "setCaptionSettings", {
			enabled: true,
			style: "tiktok",
			language: "fr",
		});
		expect(set.ok).toBe(true);
		expect(set.result.ignored).toEqual(["style", "language"]);
		expect(set.result.ignoredNote).toBe(
			"style was removed: choose a look with look. language was removed: translation is gone.",
		);
		expect(getCaptionSettings(set.document as AxcutDocument).enabled).toBe(true);
		expect(readProjectLook(set.document)?.id).toBe("filmareto");

		const style = call(fixtureDocument(), "setCaptionSettings", { look: "neon", style: "x" });
		expect(style.ok).toBe(true);
		expect(style.result.ignored).toEqual(["style"]);
		expect(style.result.ignoredNote).toBe("style was removed: choose a look with look.");
		expect(readProjectLook(style.document)?.id).toBe("neon");

		const language = call(fixtureDocument(), "setCaptionSettings", {
			enabled: true,
			language: "el",
		});
		expect(language.result.ignored).toEqual(["language"]);
		expect(language.result.ignoredNote).toBe("language was removed: translation is gone.");
	});

	it("lists a stale argument after the settings a look keeps no minimum of", () => {
		const set = call(looked(), "setCaptionSettings", { minWordsPerLine: 3, style: "tiktok" });
		expect(set.result.ignored).toEqual(["minWordsPerLine", "style"]);
		// The note speaks of the removed arguments only.
		expect(set.result.ignoredNote).toBe("style was removed: choose a look with look.");
	});

	it("says nothing about a style or a language that was not passed", () => {
		const set = call(looked(), "setCaptionSettings", { enabled: true });
		expect(set.result.ignored).toBeUndefined();
		expect(set.result.ignoredNote).toBeUndefined();
	});

	it("still writes the old stored settings of a project with no look", () => {
		const set = call(fixtureDocument(), "setCaptionSettings", { fontSize: 40, color: "#112233" });
		expect(readProjectLook(set.document)).toBeNull();
		expect(getCaptionSettings(set.document)).toMatchObject({ fontSize: 40, color: "#112233" });
	});
});

describe("setCaptionSettings: the font", () => {
	const fontOf = (doc: AxcutDocument | undefined) => readProjectLook(doc)?.subtitle.fontFamily;

	it("keeps a font from this Mac out of a project with no look, and says to choose one", () => {
		const doc = fixtureDocument();
		const refused = call(doc, "setCaptionSettings", { fontFamily: "CF Asty Std Black" });
		expect(refused.ok).toBe(false);
		expect(refused.document).toBeUndefined();
		expect(String(refused.result.error)).toContain(
			"Choose a look first (look): a font from this Mac needs one.",
		);
		expect(call(doc, "setCaptionSettings", { fontFamily: "Comic Sans" }).ok).toBe(false);
	});

	it("stores a font from this Mac as it was typed on a project with a look", () => {
		const set = call(looked(), "setCaptionSettings", { fontFamily: "CF Asty Std Black" });
		expect(set.ok).toBe(true);
		expect(fontOf(set.document)).toBe("CF Asty Std Black");
		// Unclamped: the settings read back are the look's own font, not Inter.
		expect(getCaptionSettings(set.document).fontFamily).toBe("CF Asty Std Black");
		// The stand-in comes with it, so a Mac without the font draws Geologica Black.
		expect(readProjectLook(set.document)?.subtitle.fontFallback).toBe("Geologica Black");
	});

	it("takes a font from this Mac in the same call as the look", () => {
		const set = call(fixtureDocument(), "setCaptionSettings", {
			look: "filmareto",
			fontFamily: "CF Asty Std Black",
		});
		expect(set.ok).toBe(true);
		expect(fontOf(set.document)).toBe("CF Asty Std Black");
	});

	it("refuses the four families with no Greek on a project with a look, naming the rule", () => {
		for (const family of ["Lora", "Oswald", "Caveat", "IBM Plex Mono"]) {
			const refused = call(looked(), "setCaptionSettings", { fontFamily: family });
			expect(refused.ok, family).toBe(false);
			expect(refused.document, family).toBeUndefined();
			expect(String(refused.result.error), family).toContain(
				`${family} has no Greek letters: pick one of choices.fonts in getCaptions.`,
			);
		}
	});

	it("refuses them in any case, and with spaces round them, saying the app's spelling", () => {
		for (const typed of ["lora", "LORA", "  oswald  ", "ibm plex mono"]) {
			const refused = call(looked(), "setCaptionSettings", { fontFamily: typed });
			expect(refused.ok, typed).toBe(false);
			expect(String(refused.result.error), typed).toMatch(
				/^(Lora|Oswald|IBM Plex Mono) has no Greek letters/,
			);
		}
	});

	it("refuses them in the same call as the look, and changes nothing", () => {
		const doc = fixtureDocument();
		const refused = call(doc, "setCaptionSettings", { look: "neon", fontFamily: "Lora" });
		expect(refused.ok).toBe(false);
		expect(refused.document).toBeUndefined();
		expect(doc.project.look).toBeUndefined();
	});

	it("keeps them for a project with no look", () => {
		const set = call(fixtureDocument(), "setCaptionSettings", { fontFamily: "Lora" });
		expect(set.ok).toBe(true);
		expect(getCaptionSettings(set.document).fontFamily).toBe("Lora");
		expect(call(fixtureDocument(), "setCaptionSettings", { fontFamily: "lora" }).ok).toBe(true);
	});

	it("writes a shipped family the way the app spells it, whatever case came in", () => {
		const onLook = call(looked(), "setCaptionSettings", { fontFamily: " inter " });
		expect(fontOf(onLook.document)).toBe("Inter");
		const old = call(fixtureDocument(), "setCaptionSettings", { fontFamily: "inter" });
		expect(getCaptionSettings(old.document).fontFamily).toBe("Inter");
		expect(readProjectLook(old.document)).toBeNull();
	});

	it("says a name that is nothing but spaces is empty, and changes nothing", () => {
		for (const doc of [looked(), fixtureDocument()]) {
			const refused = call(doc, "setCaptionSettings", { fontFamily: "   " });
			expect(refused.ok).toBe(false);
			expect(refused.document).toBeUndefined();
			expect(String(refused.result.error)).toMatch(/fontFamily is empty/);
		}
	});

	it("takes 80 characters and refuses 81", () => {
		expect(call(looked(), "setCaptionSettings", { fontFamily: "x".repeat(80) }).ok).toBe(true);
		expect(call(looked(), "setCaptionSettings", { fontFamily: "x".repeat(81) }).ok).toBe(false);
		expect(call(looked(), "setCaptionSettings", { fontFamily: "" }).ok).toBe(false);
	});
});

describe("getCaptions: the look", () => {
	it("has no look on a new project, and reports its old style", () => {
		const read = call(fixtureDocument(), "getCaptions").result;
		expect(read.look).toBeNull();
		expect(read.legacyStyle).toBe("classic");
	});

	it("reports the project's look as id, name and source, and no old style", () => {
		const read = call(looked("neon"), "getCaptions").result;
		expect(read.look).toEqual({ id: "neon", name: "Neon", source: "app" });
		expect(read.legacyStyle).toBeNull();
	});

	it("lists the five looks, then the owner's", () => {
		const choices = call(fixtureDocument(), "getCaptions").result.choices as {
			looks: Array<{ id: string }>;
		};
		expect(choices.looks.map((look) => look.id)).toEqual([
			"filmareto",
			"plain",
			"editorial",
			"neon",
			"tutorial",
		]);
		const withOwn = callWith(fixtureDocument(), "getCaptions", {}, { myLooks: [OWN_LOOK] }).result
			.choices as { looks: Array<{ id: string; name: string; source: string }> };
		expect(withOwn.looks.map((look) => look.id)).toEqual([
			"filmareto",
			"plain",
			"editorial",
			"neon",
			"tutorial",
			OWN_ID,
		]);
		expect(withOwn.looks.at(-1)).toEqual({ id: OWN_ID, name: "My neon", source: "mine" });
	});

	it("says the owner's looks were not read when they could not be, and lists the five", () => {
		const read = callWith(
			fixtureDocument(),
			"getCaptions",
			{},
			{ myLooksError: "disk error (EACCES)" },
		).result;
		expect((read.choices as { looks: unknown[] }).looks).toHaveLength(5);
		expect(String(read.ownLooksNote)).toContain("could not be read");
		expect(String(read.ownLooksNote)).toContain("EACCES");
		expect(call(fixtureDocument(), "getCaptions").result.ownLooksNote).toBeUndefined();
	});

	it("offers every shipped font to a project with no look, and the fifteen with Greek to one with a look", () => {
		const fonts = (doc: AxcutDocument) =>
			(call(doc, "getCaptions").result.choices as { fonts: string[] }).fonts;
		expect(fonts(fixtureDocument())).toEqual([...TEXT_FONT_FAMILIES]);
		expect(fonts(looked())).toEqual(greekFontFamilies());
		expect(fonts(looked())).not.toContain("Lora");
	});

	it("has no style, no translations and no list of old styles", () => {
		for (const doc of [fixtureDocument(), looked()]) {
			const read = call(doc, "getCaptions").result;
			expect("style" in read).toBe(false);
			expect("translations" in read).toBe(false);
			expect("styles" in (read.choices as object)).toBe(false);
		}
	});

	it("tells a caller how to get the transcript's own words back, when an old translation shows", () => {
		const doc = {
			...fixtureDocument(),
			legacyEditor: { captions: { enabled: true, language: "fr" } },
		} as AxcutDocument;
		expect(String(call(doc, "getCaptions").result.linesNote)).toContain(
			"setCaptionSettings with look shows the transcript's own words.",
		);
	});
});

describe("the settings a report shows", () => {
	const RESOLVED_ONLY = ["safe", "fontFallback", "letterEm", "motion", "accent"];

	it("leaves the five resolved-only keys out of an old project's, where they are all null", () => {
		for (const name of ["getCaptions", "setCaptionSettings"]) {
			const args = name === "getCaptions" ? {} : { enabled: true };
			const settings = call(fixtureDocument(), name, args).result.settings as Record<
				string,
				unknown
			>;
			expect(settings.fontFamily, name).toBeDefined();
			for (const key of RESOLVED_ONLY) expect(key in settings, `${name} ${key}`).toBe(false);
		}
	});

	it("keeps what a look gives them, because there they say something", () => {
		const settings = call(looked(), "getCaptions").result.settings as Record<string, unknown>;
		expect(settings.fontFallback).toBe("Geologica Black");
		expect(settings.motion).toBeDefined();
		expect(settings.safe).toBeDefined();
		expect(settings.accent).toMatchObject({ color: expect.any(String) });
	});

	it("an old project's getCaptions output is unchanged: no accent key anywhere in it", () => {
		for (const name of ["getCaptions", "setCaptionSettings"]) {
			const args = name === "getCaptions" ? {} : { enabled: true };
			const out = call(fixtureDocument(), name, args);
			expect(JSON.stringify(out.result), name).not.toContain("accent");
		}
	});
});

describe("saveCaptionLook", () => {
	it("is a caption tool and a write", () => {
		expect(CAPTION_TOOL_NAMES).toContain("saveCaptionLook");
		expect(MUTATING_CAPTION_TOOLS).toContain("saveCaptionLook");
	});

	it("answers the look to save as a side effect, and leaves the document alone", () => {
		const saved = call(looked("neon"), "saveCaptionLook", { name: "Launch" });
		expect(saved.ok).toBe(true);
		expect(saved.document).toBeUndefined();
		expect(saved.sideEffect).toMatchObject({
			kind: "saveLook",
			look: { source: "mine", name: "Launch" },
		});
		expect(saved.sideEffect?.look.id).toMatch(/^mine_[0-9a-f]{8}$/);
		expect(saved.result).toMatchObject({
			saved: saved.sideEffect?.look.id,
			name: "Launch",
			replaced: false,
		});
		expect(saved.summary).toMatch(/Launch/);
	});

	it("saves the project's customised look, and reuses the id of an own look of that name", () => {
		const custom = call(looked("neon"), "setCaptionSettings", { fontSize: 41 })
			.document as AxcutDocument;
		const saved = callWith(custom, "saveCaptionLook", { name: "my NEON" }, { myLooks: [OWN_LOOK] });
		expect(saved.sideEffect?.look.id).toBe(OWN_ID);
		expect(saved.sideEffect?.look.subtitle.fontSize).toBe(41);
		expect(saved.result).toMatchObject({ saved: OWN_ID, name: "my NEON", replaced: true });
	});

	it("numbers a name a look that ships has, and says so", () => {
		const saved = call(looked("neon"), "saveCaptionLook", { name: "Neon" });
		expect(saved.result.name).toBe("Neon 2");
		expect(String(saved.result.note)).toContain("Neon 2");
	});

	it("is refused, saying to choose a look, when the project has none", () => {
		const refused = call(fixtureDocument(), "saveCaptionLook", { name: "Launch" });
		expect(refused.ok).toBe(false);
		expect(refused.sideEffect).toBeUndefined();
		expect(String(refused.result.error)).toContain("Choose a look first");
	});

	it("is refused for a name that is nothing, and for a wrong argument", () => {
		for (const args of [
			{ name: "   " },
			{ name: "" },
			{},
			{ name: 5 },
			{ name: "x".repeat(201) },
		]) {
			const refused = call(looked(), "saveCaptionLook", args);
			expect(refused.ok, JSON.stringify(args)).toBe(false);
			expect(refused.sideEffect).toBeUndefined();
		}
	});

	it("is refused when the own looks could not be read: a name could be taken", () => {
		const refused = callWith(
			looked(),
			"saveCaptionLook",
			{ name: "Launch" },
			{ myLooksError: "disk error (EACCES)" },
		);
		expect(refused.ok).toBe(false);
		expect(refused.sideEffect).toBeUndefined();
		expect(String(refused.result.error)).toContain("could not be read");
	});

	it("is a consent-gated write, with no side effect", () => {
		const refused = executeAgentTool(
			looked(),
			"saveCaptionLook",
			JSON.stringify({ name: "Launch" }),
			{
				editsAllowed: false,
			},
		);
		expect(refused.ok).toBe(false);
		expect(refused.sideEffect).toBeUndefined();
		expect(JSON.parse(refused.resultJson).code).toBe("consent_required");
	});
});

describe("caption emphasis tools", () => {
	const ASSET = EMPHASIS_ASSET_ID;
	const emphasisOf = (doc: AxcutDocument | undefined) => doc?.transcripts[0]?.emphasis ?? [];

	it("setCaptionEmphasis gives w3-w4 a box by default and names the entry", () => {
		const set = call(emphasisDocument(), "setCaptionEmphasis", {
			assetId: ASSET,
			fromWordId: "w3",
			toWordId: "w4",
		});
		expect(set.ok).toBe(true);
		const entries = emphasisOf(set.document) as Array<{ id: string; kind: string }>;
		expect(entries).toHaveLength(1);
		expect(entries[0].kind).toBe("box");
		expect(set.result).toMatchObject({
			assetId: ASSET,
			id: entries[0].id,
			kind: "box",
			fromWordId: "w3",
			toWordId: "w4",
			suggested: false,
			changed: true,
		});
	});

	it("takes a named kind, and a single word with auto gives key-word", () => {
		const wide = call(emphasisDocument(), "setCaptionEmphasis", {
			assetId: ASSET,
			fromWordId: "w13",
			kind: "wide",
		});
		expect(wide.ok).toBe(true);
		expect(wide.result).toMatchObject({ kind: "wide", fromWordId: "w13", toWordId: "w13" });
		const key = call(emphasisDocument(), "setCaptionEmphasis", {
			assetId: ASSET,
			fromWordId: "w8",
		});
		expect(key.result.kind).toBe("key-word");
	});

	it("refuses what the look or the words cannot take, and modifies nothing", () => {
		const refusals: Array<[unknown, RegExp, AxcutDocument?]> = [
			[{ fromWordId: "w3", kind: "capitals" }, /wide, box, counter/],
			[{ fromWordId: "w3" }, /Choose a look first/, emphasisDocument({ look: null })],
			[{ fromWordId: "nope" }, /nope/],
			[{ fromWordId: "w4", toWordId: "w3" }, /backwards|before/],
			[{ fromWordId: "w1", toWordId: "w4", kind: "wide" }, /1 to 3 words/],
		];
		for (const [args, message, doc] of refusals) {
			const refused = call(doc ?? emphasisDocument(), "setCaptionEmphasis", {
				assetId: ASSET,
				...(args as object),
			});
			expect(refused.ok, JSON.stringify(args)).toBe(false);
			expect(refused.document).toBeUndefined();
			expect(String(refused.result.error)).toMatch(message);
			expect(String(refused.result.error)).toContain("Nothing was modified.");
		}
		const long = call(emphasisDocument(), "setCaptionEmphasis", {
			assetId: ASSET,
			fromWordId: "w3",
			text: "x".repeat(121),
		});
		expect(long.ok).toBe(false);
		expect(String(long.result.error)).toContain("text");
		expect(String(long.result.error)).toContain("120");
	});

	it("removeCaptionEmphasis removes by id; an unknown id changes nothing", () => {
		const doc = emphasisDocument({ entries: [entry("e1", "w3", "w4", "box")] });
		const removed = call(doc, "removeCaptionEmphasis", { assetId: ASSET, entryId: "e1" });
		expect(removed.result).toMatchObject({ assetId: ASSET, entryId: "e1", changed: true });
		expect(emphasisOf(removed.document)).toHaveLength(0);
		const unknown = call(doc, "removeCaptionEmphasis", { assetId: ASSET, entryId: "zz" });
		expect(unknown.ok).toBe(true);
		expect(unknown.result.changed).toBe(false);
		expect(unknown.document).toBeUndefined();
	});

	it("getCaptions reports emphasis per line, the look's kinds and the packs", () => {
		const doc = emphasisDocument({
			entries: [entry("e1", "w3", "w4", "box"), entry("e2", "w13", "w13", "capitals")],
		});
		const report = call(doc, "getCaptions").result as {
			lines: Array<{ words: Array<{ wordId: string }>; emphasis?: Array<Record<string, unknown>> }>;
			emphasis: unknown;
			choices: { emphasisPacks: Record<string, string[]> };
		};
		const boxed = report.lines.find((line) => line.words.some((w) => w.wordId === "w3"));
		expect(boxed?.emphasis).toEqual([
			{ id: "e1", kind: "box", suggested: false, fromWordId: "w3", toWordId: "w4", drawn: true },
		]);
		const off = report.lines.find((line) => line.words.some((w) => w.wordId === "w13"));
		expect(off?.emphasis?.[0]).toMatchObject({ id: "e2", kind: "capitals", drawn: false });
		expect(report.lines.find((l) => l.words.some((w) => w.wordId === "w9"))?.emphasis).toBe(
			undefined,
		);
		expect(report.emphasis).toEqual({ color: "#FF7A1A", kinds: ["wide", "box", "counter"] });
		expect(Object.keys(report.choices.emphasisPacks).sort()).toEqual(["all", "calm", "strong"]);
		expect(call(emphasisDocument({ look: "plain" }), "getCaptions").result.emphasis).toEqual({
			color: expect.any(String),
			kinds: [],
		});
		expect(call(emphasisDocument({ look: null }), "getCaptions").result.emphasis).toBeNull();
	});

	it("getCaptions of an old project keeps its output: no accent in the settings", () => {
		const settings = call(fixtureDocument(), "getCaptions").result.settings as Record<
			string,
			unknown
		>;
		expect("accent" in settings).toBe(false);
	});
});

describe("caption emphasis: suggest, keep and the look's kinds", () => {
	const ASSET = EMPHASIS_ASSET_ID;
	const entriesOf = (doc: AxcutDocument | undefined) =>
		(doc?.transcripts[0]?.emphasis ?? []) as Array<{ id: string; suggested: boolean }>;

	it("suggestCaptionEmphasis stores suggestions on Filmareto, and getCaptions lists them undrawn", () => {
		const done = call(emphasisDocument(), "suggestCaptionEmphasis");
		expect(done.ok).toBe(true);
		const stored = entriesOf(done.document);
		expect(stored).toHaveLength(3);
		expect(stored.every((e) => e.suggested)).toBe(true);
		expect(done.result).toMatchObject({ suggestions: { [ASSET]: 3 }, total: 3, changed: true });
		const lines = call(done.document as AxcutDocument, "getCaptions").result.lines as Array<{
			emphasis?: Array<{ suggested: boolean; drawn: boolean }>;
		}>;
		const listed = lines.flatMap((line) => line.emphasis ?? []);
		expect(listed).toHaveLength(3);
		for (const e of listed) expect(e).toMatchObject({ suggested: true, drawn: false });
	});

	it("suggestCaptionEmphasis on Plain stores none and returns no document; again changes nothing", () => {
		const plain = call(emphasisDocument({ look: "plain" }), "suggestCaptionEmphasis");
		expect(plain.ok).toBe(true);
		expect(plain.document).toBeUndefined();
		expect(plain.result).toMatchObject({ total: 0, changed: false });
		const first = call(emphasisDocument(), "suggestCaptionEmphasis").document as AxcutDocument;
		const again = call(first, "suggestCaptionEmphasis");
		expect(again.document).toBeUndefined();
		expect(again.result.changed).toBe(false);
	});

	it("suggestCaptionEmphasis and keepCaptionEmphasis are refused with no look, modifying nothing", () => {
		for (const name of ["suggestCaptionEmphasis", "keepCaptionEmphasis"]) {
			const refused = call(emphasisDocument({ look: null }), name);
			expect(refused.ok, name).toBe(false);
			expect(refused.document).toBeUndefined();
			expect(String(refused.result.error)).toMatch(/Choose a look first/);
		}
	});

	it("keepCaptionEmphasis {} keeps all; entryIds keeps only those; nothing to keep changes nothing", () => {
		const suggested = call(emphasisDocument(), "suggestCaptionEmphasis").document as AxcutDocument;
		const ids = entriesOf(suggested).map((e) => e.id);
		const all = call(suggested, "keepCaptionEmphasis", {});
		expect(entriesOf(all.document).every((e) => !e.suggested)).toBe(true);
		expect(all.result).toMatchObject({ kept: 3, changed: true });
		const one = call(suggested, "keepCaptionEmphasis", { entryIds: [ids[0]] });
		expect(entriesOf(one.document).map((e) => e.suggested)).toEqual([false, true, true]);
		expect(one.result.kept).toBe(1);
		const none = call(all.document as AxcutDocument, "keepCaptionEmphasis", {});
		expect(none.ok).toBe(true);
		expect(none.document).toBeUndefined();
		expect(none.result.changed).toBe(false);
	});

	it("keepCaptionEmphasis leaves another asset's entries alone", () => {
		const suggested = call(emphasisDocument(), "suggestCaptionEmphasis").document as AxcutDocument;
		const ids = entriesOf(suggested).map((e) => e.id);
		const other = call(suggested, "keepCaptionEmphasis", { assetId: "asset_2", entryIds: ids });
		expect(other.ok).toBe(false);
		expect(other.document).toBeUndefined();
		const mine = call(suggested, "keepCaptionEmphasis", { assetId: ASSET, entryIds: ["nope"] });
		expect(mine.document).toBeUndefined();
		expect(mine.result.changed).toBe(false);
	});

	it("setCaptionSettings emphasisKinds sets the look's kinds in order and names an unknown id", () => {
		const done = call(emphasisDocument(), "setCaptionSettings", {
			emphasisKinds: ["wide", "capitals", "sparkle"],
		});
		expect(done.ok).toBe(true);
		expect(readProjectLook(done.document as AxcutDocument)?.emphasis.kinds).toEqual([
			"wide",
			"capitals",
		]);
		expect(done.result.ignored).toEqual(["sparkle"]);
		expect(String(done.result.ignoredNote)).toContain("sparkle");
		// Only unknown ids leave the kinds as they were.
		const unknown = call(emphasisDocument(), "setCaptionSettings", { emphasisKinds: ["sparkle"] });
		expect(readProjectLook(unknown.document as AxcutDocument)?.emphasis.kinds).toEqual(
			readProjectLook(emphasisDocument())?.emphasis.kinds,
		);
		// An empty list switches them all off.
		const cleared = call(emphasisDocument(), "setCaptionSettings", { emphasisKinds: [] });
		expect(readProjectLook(cleared.document as AxcutDocument)?.emphasis.kinds).toEqual([]);
	});

	it("setCaptionSettings emphasisColor changes the color and the box fill; red is refused", () => {
		const before = readProjectLook(emphasisDocument())?.emphasis;
		const done = call(emphasisDocument(), "setCaptionSettings", { emphasisColor: "#00ff00" });
		const after = readProjectLook(done.document as AxcutDocument)?.emphasis;
		expect(after?.color).toBe("#00ff00");
		expect(after?.box.fill).toBe("#00ff00");
		expect(before?.color).not.toBe("#00ff00");
		const red = call(emphasisDocument(), "setCaptionSettings", { emphasisColor: "red" });
		expect(red.ok).toBe(false);
		expect(red.document).toBeUndefined();
	});

	it("applies the kinds to the look chosen in the same call", () => {
		const done = call(emphasisDocument({ look: "plain" }), "setCaptionSettings", {
			look: "neon",
			emphasisKinds: ["wide"],
		});
		const look = readProjectLook(done.document as AxcutDocument);
		expect(look?.id).toBe("neon");
		expect(look?.emphasis.kinds).toEqual(["wide"]);
	});

	it("refuses emphasis fields on a project with no look, modifying nothing", () => {
		for (const args of [{ emphasisKinds: ["wide"] }, { emphasisColor: "#00ff00" }]) {
			const refused = call(emphasisDocument({ look: null }), "setCaptionSettings", args);
			expect(refused.ok).toBe(false);
			expect(refused.document).toBeUndefined();
			expect(String(refused.result.error)).toContain("Choose a look first (look)");
		}
	});
});

describe("caption graphic tools", () => {
	const ASSET = EMPHASIS_ASSET_ID;
	const graphicsOf = (doc: AxcutDocument | undefined) =>
		(doc?.transcripts[0]?.graphics ?? []) as Array<Record<string, unknown>>;
	const set = (doc: AxcutDocument, args: Record<string, unknown>) =>
		call(doc, "setCaptionGraphic", { assetId: ASSET, ...args });

	it("setCaptionGraphic puts a pill on w1-w3 with its text and names the entry", () => {
		const done = set(graphicsDocument(), {
			fromWordId: "w1",
			toWordId: "w3",
			kind: "pill",
			text: "Scale 170 \u2192 100",
		});
		expect(done.ok).toBe(true);
		const stored = graphicsOf(done.document);
		expect(stored).toHaveLength(1);
		expect(stored[0]).toMatchObject({ kind: "pill", fields: { text: "Scale 170 \u2192 100" } });
		expect(done.result).toEqual({
			assetId: ASSET,
			id: "sg_1",
			kind: "pill",
			fromWordId: "w1",
			toWordId: "w3",
			changed: true,
		});
	});

	it("a lower third stores its name and role; the text defaults to the words", () => {
		const lower = set(graphicsDocument(), {
			fromWordId: "w9",
			toWordId: "w10",
			kind: "lower-third",
			name: "Maria K.",
			role: "Founder",
		});
		expect(graphicsOf(lower.document)[0]).toMatchObject({
			kind: "lower-third",
			fields: { name: "Maria K.", role: "Founder" },
		});
		const plain = set(graphicsDocument(), { fromWordId: "w3", toWordId: "w4", kind: "title" });
		expect(graphicsOf(plain.document)[0]).toMatchObject({
			fields: { text: "\u03c0\u03c1\u03ce\u03c4\u03bf \u03ba\u03b1\u03c1\u03ad" },
		});
	});

	it("steps: three calls make one list of three rows, a fifth is refused naming 4 rows", () => {
		let doc = graphicsDocument();
		for (const wordId of ["w3", "w9", "w13"]) {
			const done = set(doc, { fromWordId: wordId, kind: "steps" });
			expect(done.ok, wordId).toBe(true);
			doc = done.document as AxcutDocument;
		}
		const list = graphicsOf(doc);
		expect(list).toHaveLength(1);
		expect(list[0].rows).toHaveLength(3);
		const fourth = set(doc, { fromWordId: "w15", kind: "steps" });
		expect(fourth.ok).toBe(true);
		const fifth = set(fourth.document as AxcutDocument, { fromWordId: "w16", kind: "steps" });
		expect(fifth.ok).toBe(false);
		expect(fifth.document).toBeUndefined();
		expect(String(fifth.result.error)).toContain("4 rows");
		expect(String(fifth.result.error)).toContain("Nothing was modified.");
	});

	it("a steps call with text makes a row with that text", () => {
		const done = set(graphicsDocument(), { fromWordId: "w3", kind: "steps", text: "Open Effects" });
		expect(graphicsOf(done.document)[0].rows).toEqual([{ wordId: "w3", text: "Open Effects" }]);
	});

	it("refuses what the kind cannot take, and modifies nothing", () => {
		const refusals: Array<[Record<string, unknown>, RegExp]> = [
			[{ fromWordId: "w1", kind: "pill", role: "Founder" }, /pill has no role/],
			[
				{ fromWordId: "w1", toWordId: "w9", kind: "pill" },
				/a pill takes 1 to 8 words: this range has 9/,
			],
			[
				{ fromWordId: "w1", toWordId: "w5", kind: "follow" },
				/a follow takes 1 to 4 words: this range has 5/,
			],
			[{ fromWordId: "w1", kind: "steps", name: "Maria" }, /steps has no name/],
			[{ fromWordId: "nope", kind: "pill" }, /nope/],
			[{ fromWordId: "w4", toWordId: "w3", kind: "pill" }, /backwards/],
		];
		for (const [args, message] of refusals) {
			const refused = set(graphicsDocument(), args);
			expect(refused.ok, JSON.stringify(args)).toBe(false);
			expect(refused.document).toBeUndefined();
			expect(String(refused.result.error)).toMatch(message);
			expect(String(refused.result.error)).toContain("Nothing was modified.");
		}
	});

	it("refuses with no look, an unknown kind and a text over the limit", () => {
		const noLook = set(graphicsDocument({ look: null }), { fromWordId: "w1", kind: "pill" });
		expect(noLook.ok).toBe(false);
		expect(String(noLook.result.error)).toMatch(/Choose a look first/);
		expect(noLook.document).toBeUndefined();
		const kind = set(graphicsDocument(), { fromWordId: "w1", kind: "banner" });
		expect(kind.ok).toBe(false);
		expect(String(kind.result.error)).toContain("kind");
		const long = set(graphicsDocument(), { fromWordId: "w1", kind: "pill", text: "x".repeat(121) });
		expect(long.ok).toBe(false);
		expect(String(long.result.error)).toContain("text");
		expect(String(long.result.error)).toContain("120");
	});

	it("never clears the text of a pill or title, nor the name of a lower third, with a blank", () => {
		const base = graphicsDocument({
			graphics: [graphic("sg_1", "w1", "w3", "pill", { text: "A" })],
		});
		for (const args of [
			{ fromWordId: "w1", toWordId: "w3", kind: "pill", text: "" },
			{ fromWordId: "w1", toWordId: "w3", kind: "pill", text: "   " },
			{ fromWordId: "w4", kind: "title", text: "" },
			{ fromWordId: "w4", kind: "lower-third", name: " " },
			{ fromWordId: "w4", kind: "steps", text: "" },
		]) {
			const refused = set(base, args);
			expect(refused.ok, JSON.stringify(args)).toBe(false);
			expect(refused.document).toBeUndefined();
			expect(String(refused.result.error)).toMatch(/needs its (text|name)/);
		}
		// An empty role is a clear of an optional field: allowed.
		const cleared = set(
			graphicsDocument({
				graphics: [graphic("sg_1", "w4", "w4", "lower-third", { name: "M", role: "R" })],
			}),
			{ fromWordId: "w4", kind: "lower-third", name: "M", role: "" },
		);
		expect(cleared.ok).toBe(true);
	});

	it("the same call twice changes nothing", () => {
		const first = set(graphicsDocument(), { fromWordId: "w1", kind: "pill", text: "A" });
		const again = set(first.document as AxcutDocument, {
			fromWordId: "w1",
			kind: "pill",
			text: "A",
		});
		expect(again.ok).toBe(true);
		expect(again.result).toMatchObject({ id: "sg_1", changed: false });
		expect(again.document).toBeUndefined();
	});

	it("removeCaptionGraphic removes by id, or only one row; an unknown id changes nothing", () => {
		const doc = graphicsDocument({
			graphics: [
				graphic("sg_1", "w1", "w3", "pill", { text: "A" }),
				graphic("sg_2", "w3", "w9", "steps", {}, [
					{ wordId: "w3", text: "One" },
					{ wordId: "w9", text: "Two" },
				]),
			],
		});
		const removed = call(doc, "removeCaptionGraphic", { assetId: ASSET, entryId: "sg_1" });
		expect(removed.result).toMatchObject({ assetId: ASSET, entryId: "sg_1", changed: true });
		expect(graphicsOf(removed.document).map((e) => e.id)).toEqual(["sg_2"]);
		const row = call(doc, "removeCaptionGraphic", {
			assetId: ASSET,
			entryId: "sg_2",
			rowWordId: "w9",
		});
		expect(row.ok).toBe(true);
		expect(graphicsOf(row.document).find((e) => e.id === "sg_2")?.rows).toEqual([
			{ wordId: "w3", text: "One" },
		]);
		const unknown = call(doc, "removeCaptionGraphic", { assetId: ASSET, entryId: "zz" });
		expect(unknown.ok).toBe(true);
		expect(unknown.result.changed).toBe(false);
		expect(unknown.document).toBeUndefined();
	});

	it("listCaptionGraphics lists a pill and a title in time order, in source seconds", () => {
		const doc = graphicsDocument({
			graphics: [
				graphic("sg_2", "w4", "w5", "title", { text: "T" }),
				graphic("sg_1", "w1", "w3", "pill", { text: "A" }),
			],
		});
		const listed = call(doc, "listCaptionGraphics");
		expect(listed.ok).toBe(true);
		expect(listed.document).toBeUndefined();
		const items = listed.result.graphics as Array<Record<string, unknown>>;
		expect(items.map((g) => [g.id, g.kind, g.startSec, g.endSec, g.drawn])).toEqual([
			["sg_1", "pill", 0, 1.2, true],
			["sg_2", "title", 1.2, 3.2, true],
		]);
		expect(items[0]).toMatchObject({
			assetId: ASSET,
			fromWordId: "w1",
			toWordId: "w3",
			fields: { text: "A" },
		});
		expect(listed.result.note).toBeUndefined();
	});

	it("listCaptionGraphics with no look still lists the entries, undrawn, with a note", () => {
		const doc = graphicsDocument({
			look: null,
			graphics: [
				graphic("sg_1", "w1", "w3", "pill", { text: "A" }),
				graphic("sg_2", "w4", "w4", "pill"),
			],
		});
		const listed = call(doc, "listCaptionGraphics");
		const items = listed.result.graphics as Array<Record<string, unknown>>;
		expect(items.map((g) => g.drawn)).toEqual([false, false]);
		expect(listed.result.note).toBe("Choose a look first: graphics are not drawn without one.");
		// A look, but a pill with no text: listed and not drawn.
		const empty = call(
			graphicsDocument({ graphics: [graphic("sg_1", "w4", "w4", "pill")] }),
			"listCaptionGraphics",
		);
		expect((empty.result.graphics as Array<Record<string, unknown>>)[0].drawn).toBe(false);
		expect(empty.result.note).toBeUndefined();
	});

	it("setCaptionsUp sets and clears the flag; no look refuses", () => {
		const up = call(graphicsDocument(), "setCaptionsUp", {
			assetId: ASSET,
			fromWordId: "w1",
			toWordId: "w3",
		});
		expect(up.ok).toBe(true);
		expect(up.result).toEqual({
			assetId: ASSET,
			fromWordId: "w1",
			toWordId: "w3",
			up: true,
			changed: true,
		});
		const words = up.document?.transcripts[0].words ?? [];
		expect(words.slice(0, 3).every((w) => w.caption?.up === true)).toBe(true);
		const down = call(up.document as AxcutDocument, "setCaptionsUp", {
			assetId: ASSET,
			fromWordId: "w1",
			toWordId: "w3",
			up: false,
		});
		expect(down.result).toMatchObject({ up: false, changed: true });
		expect(down.document?.transcripts[0].words.some((w) => w.caption?.up === true)).toBe(false);
		const none = call(graphicsDocument({ look: null }), "setCaptionsUp", {
			assetId: ASSET,
			fromWordId: "w1",
		});
		expect(none.ok).toBe(false);
		expect(String(none.result.error)).toMatch(/Choose a look first/);
		expect(none.document).toBeUndefined();
		const unknown = call(graphicsDocument(), "setCaptionsUp", {
			assetId: ASSET,
			fromWordId: "nope",
		});
		expect(unknown.ok).toBe(false);
		expect(String(unknown.result.error)).toContain("nope");
	});

	describe("applyLookToGraphics", () => {
		const title = {
			id: "title1",
			startMs: 1000,
			endMs: 3000,
			type: "text",
			content: "Hello there",
			space: "frame",
			position: { x: 30, y: 40 },
			size: { width: 40, height: 20 },
			style: {
				color: "#ffffff",
				backgroundColor: "rgba(0,0,0,0.5)",
				fontSize: 32,
				fontFamily: "Inter",
				fontWeight: "bold",
				fontStyle: "normal",
				textDecoration: "none",
				textAlign: "center",
				textAnimation: "none",
			},
			zIndex: 1,
		};
		const keycap = {
			...title,
			id: "key1",
			type: "image",
			content: "data:old",
			annotationSource: "keycap",
			keycapToken: "\u2318",
		};
		const withAnnotations = (annotations: unknown[]) =>
			graphicsDocument({ extra: (doc) => ({ ...doc, annotations }) as AxcutDocument });

		it("restyles a title and answers the counts; no keycap, no note", () => {
			const done = call(withAnnotations([title]), "applyLookToGraphics");
			expect(done.ok).toBe(true);
			const restyled = done.document?.annotations.find((a) => a.id === "title1");
			expect(restyled?.style.fontFamily).toBe("Geologica Black");
			expect(done.result).toMatchObject({
				counts: { titles: 1, keycapsRedrawn: 0, keycapsLeft: 0 },
				changed: true,
			});
			expect(done.result.note).toBeUndefined();
		});

		it("counts a tokened keycap as left (no canvas) and says who redraws it", () => {
			const done = call(withAnnotations([title, keycap]), "applyLookToGraphics");
			expect(done.result.counts).toMatchObject({ titles: 1, keycapsRedrawn: 0, keycapsLeft: 1 });
			expect(done.result.note).toBe(
				"Keycaps are redrawn by the editor's Apply look to graphics button; older keycaps are never redrawn.",
			);
			const kept = done.document?.annotations.find((a) => a.id === "key1");
			expect(kept?.content).toBe("data:old");
		});

		it("applying twice changes nothing the second time; no look refuses", () => {
			const first = call(withAnnotations([title]), "applyLookToGraphics");
			const again = call(first.document as AxcutDocument, "applyLookToGraphics");
			expect(again.ok).toBe(true);
			expect(again.result.changed).toBe(false);
			expect(again.document).toBeUndefined();
			const none = call(graphicsDocument({ look: null }), "applyLookToGraphics");
			expect(none.ok).toBe(false);
			expect(String(none.result.error)).toMatch(/Choose a look first/);
		});
	});

	it("getCaptions shows graphics and up per line, and the kinds in choices", () => {
		const doc = graphicsDocument({
			graphics: [
				graphic("sg_1", "w1", "w3", "pill", { text: "A" }),
				graphic("sg_2", "w9", "w9", "pill"),
			],
		});
		const upDoc = call(doc, "setCaptionsUp", { assetId: ASSET, fromWordId: "w13", toWordId: "w16" })
			.document as AxcutDocument;
		const report = call(upDoc, "getCaptions").result as {
			lines: Array<{ words: Array<{ wordId: string }>; graphics?: unknown; up?: unknown }>;
			choices: { graphics: { kinds: unknown; rowsMax: number } };
		};
		const lineOf = (id: string) => report.lines.find((l) => l.words.some((w) => w.wordId === id));
		expect(lineOf("w1")?.graphics).toEqual([
			{ id: "sg_1", kind: "pill", fromWordId: "w1", toWordId: "w3", drawn: true },
		]);
		// A pill with no text is listed on its line and not drawn.
		expect(lineOf("w9")?.graphics).toEqual([
			{ id: "sg_2", kind: "pill", fromWordId: "w9", toWordId: "w9", drawn: false },
		]);
		expect(lineOf("w13")?.up).toBe(true);
		expect(lineOf("w1")?.up).toBeUndefined();
		expect("graphics" in (lineOf("w13") ?? {})).toBe(false);
		expect("up" in (lineOf("w9") ?? {})).toBe(false);
		expect(report.choices.graphics).toEqual({
			kinds: [
				{ kind: "pill", words: [1, 8] },
				{ kind: "steps", words: [1, 12] },
				{ kind: "title", words: [1, 8] },
				{ kind: "lower-third", words: [1, 6] },
				{ kind: "follow", words: [1, 4] },
			],
			rowsMax: 4,
		});
	});

	it("reports an image as hasImage and never puts its data URL in a result", () => {
		const url = `data:image/png;base64,${"A".repeat(300)}`;
		const doc = graphicsDocument({
			graphics: [graphic("sg_1", "w1", "w3", "pill", { text: "A", image: url })],
		});
		const listed = call(doc, "listCaptionGraphics");
		expect((listed.result.graphics as Array<Record<string, unknown>>)[0]).toMatchObject({
			hasImage: true,
			fields: { text: "A" },
		});
		expect(listed.resultJson).not.toContain("AAAA");
		expect(call(doc, "getCaptions").resultJson).not.toContain("AAAA");
	});

	it("lists a steps list with its rows' start seconds", () => {
		const doc = graphicsDocument({
			graphics: [
				graphic("sg_1", "w3", "w9", "steps", {}, [
					{ wordId: "w3", text: "One" },
					{ wordId: "w9", text: "Two" },
				]),
			],
		});
		const [item] = call(doc, "listCaptionGraphics").result.graphics as Array<
			Record<string, unknown>
		>;
		expect(item.rows).toEqual([
			{ wordId: "w3", text: "One", startSec: 0.8 },
			{ wordId: "w9", text: "Two", startSec: 9.6 },
		]);
		expect(item.drawn).toBe(true);
	});

	it("an entry on an asset off the captions lane is listed undrawn with its words' times", () => {
		const doc = graphicsDocument({
			extra: (base) => {
				const words = [
					{ id: "x1", segmentId: "sx", startSec: 1, endSec: 1.5, text: "Hello" },
					{ id: "x2", segmentId: "sx", startSec: 1.5, endSec: 2, text: "world" },
				];
				return {
					...base,
					assets: [
						...base.assets,
						{
							id: "asset_2",
							kind: "video",
							label: "B",
							originalPath: "/tmp/b.mp4",
							durationSec: 5,
						},
					],
					transcripts: [
						...base.transcripts,
						{
							assetId: "asset_2",
							language: "en",
							segments: [
								{
									id: "sx",
									kind: "speech",
									startSec: 1,
									endSec: 2,
									text: "Hello world",
									wordIds: ["x1", "x2"],
								},
							],
							words,
							graphics: [graphic("sg_1", "x1", "x2", "pill", { text: "B" })],
						},
					],
				} as unknown as AxcutDocument;
			},
		});
		const items = call(doc, "listCaptionGraphics").result.graphics as Array<
			Record<string, unknown>
		>;
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({ assetId: "asset_2", startSec: 1, endSec: 2, drawn: false });
	});

	it("an emphasis covered by a title that steps the subtitle aside answers drawn: false", () => {
		const doc = graphicsDocument({
			entries: [entry("e1", "w3", "w4", "box")],
			graphics: [graphic("sg_1", "w3", "w4", "title", { text: "T" })],
		});
		const report = call(doc, "getCaptions").result as {
			lines: Array<{ words: Array<{ wordId: string }>; emphasis?: Array<{ drawn: boolean }> }>;
		};
		const line = report.lines.find((l) => l.words.some((w) => w.wordId === "w3"));
		expect(line?.emphasis?.[0].drawn).toBe(false);
	});
});
