// The captions render from the new line engine when the project's `lineRules` is "plugin", and
// from the old grouping when it is "legacy". The first block below pins the old output so the
// switch cannot change a project that did not ask for it.

import { describe, expect, it } from "vitest";
import type { AxcutAsset, AxcutClip, AxcutDocument, AxcutTranscript, AxcutWord } from "../schema";
import {
	captionCuesToTextRegions,
	captionLineObjectsForAsset,
	captionLinesForAsset,
	captionPhrases,
	deriveCaptionCues,
} from "./cues";
import { buildCaptionLines, displayWords, type LineOptions } from "./lines";
import { type CaptionSettings, DEFAULT_CAPTION_SETTINGS } from "./settings";

const ASSET = "rec";

type Timed = [text: string, startSec: number, endSec: number];

function transcriptOf(timed: Timed[], assetId = ASSET): AxcutTranscript {
	const words: AxcutWord[] = timed.map(([text, startSec, endSec], i) => ({
		id: `w${i + 1}`,
		segmentId: "seg_1",
		text,
		startSec,
		endSec,
	}));
	return {
		assetId,
		language: "en",
		segments: [
			{
				id: "seg_1",
				kind: "speech",
				startSec: words[0]?.startSec ?? 0,
				endSec: words[words.length - 1]?.endSec ?? 0,
				text: words.map((w) => w.text).join(" "),
				wordIds: words.map((w) => w.id),
			},
		],
		words,
	};
}

/** One clip that plays `sourceStartSec..sourceEndSec` of the recording from the ruler's start. */
function clipOf(sourceStartSec: number, sourceEndSec: number, timelineStartSec = 0): AxcutClip {
	return {
		id: "clip-1",
		assetId: ASSET,
		sourceStartSec,
		sourceEndSec,
		timelineStartSec,
		timelineEndSec: timelineStartSec + (sourceEndSec - sourceStartSec),
		wordRefs: [],
		origin: "user",
		reason: "",
	};
}

function docOf(
	timed: Timed[],
	clip: AxcutClip = clipOf(0, 10),
	transcript: AxcutTranscript = transcriptOf(timed),
): AxcutDocument {
	return {
		schemaVersion: 8,
		project: {
			id: "p1",
			title: "Lines",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
			primaryAssetId: ASSET,
		},
		assets: [
			{
				id: ASSET,
				kind: "video",
				label: "take",
				originalPath: "C:/rec/take.mp4",
				video: { width: 1920, height: 1080, fps: 30 },
				cameraTrack: null,
			} as unknown as AxcutAsset,
		],
		transcript: null,
		transcripts: [transcript],
		timeline: {
			clips: [clip],
			gaps: [],
			trimRanges: [],
			muteRanges: [],
			speedRanges: [],
			captionRanges: [],
		},
		annotations: [],
		zoomRanges: [],
		legacyEditor: null,
	} as unknown as AxcutDocument;
}

const LEGACY = {
	...DEFAULT_CAPTION_SETTINGS,
	enabled: true,
	lineRules: "legacy" as const,
	minWordsPerLine: 2,
	maxWordsPerLine: 3,
};

/** Two sentences with a long breath between them: one line is cut by the pause, the rest by the
 *  word limit. */
const SPOKEN: Timed[] = [
	["So", 0.0, 0.3],
	["today", 0.3, 0.7],
	["we", 0.7, 0.9],
	["record", 0.9, 1.3],
	["the", 1.3, 1.4],
	["screen.", 1.4, 1.9],
	["Then", 2.7, 3.0],
	["we", 3.0, 3.2],
	["add", 3.2, 3.5],
	["captions", 3.5, 4.1],
];

describe("deriveCaptionCues on the legacy line rules", () => {
	it("keeps the cue texts and times it has always produced", () => {
		const cues = deriveCaptionCues(docOf(SPOKEN), LEGACY, {});
		expect(cues.map((cue) => [cue.text, cue.startMs, cue.endMs])).toEqual([
			["So today", 0, 700],
			["we record the screen.", 700, 1900],
			["Then", 2700, 3000],
			["we add captions", 3000, 4100],
		]);
	});

	it("keeps the per-word times of a look that follows the words", () => {
		const cues = deriveCaptionCues(docOf(SPOKEN), { ...LEGACY, activeWordColor: "#ffd400" }, {});
		expect(cues.map((cue) => ({ text: cue.text, words: cue.words }))).toEqual([
			{
				text: "So today",
				words: [
					{ text: "So", startMs: 0, endMs: 300 },
					{ text: "today", startMs: 300, endMs: 700 },
				],
			},
			{
				text: "we record the screen.",
				words: [
					{ text: "we", startMs: 700, endMs: 900 },
					{ text: "record", startMs: 900, endMs: 1300 },
					{ text: "the", startMs: 1300, endMs: 1400 },
					{ text: "screen.", startMs: 1400, endMs: 1900 },
				],
			},
			{ text: "Then", words: [{ text: "Then", startMs: 2700, endMs: 3000 }] },
			{
				text: "we add captions",
				words: [
					{ text: "we", startMs: 3000, endMs: 3200 },
					{ text: "add", startMs: 3200, endMs: 3500 },
					{ text: "captions", startMs: 3500, endMs: 4100 },
				],
			},
		]);
	});

	it("leaves the case of a text set in capitals to the draw step, as before", () => {
		const cues = deriveCaptionCues(docOf(SPOKEN), { ...LEGACY, textCase: "upper" }, {});
		expect(cues.map((cue) => cue.text)).toEqual([
			"So today",
			"we record the screen.",
			"Then",
			"we add captions",
		]);
	});
});

const PLUGIN: CaptionSettings = {
	...DEFAULT_CAPTION_SETTINGS,
	enabled: true,
	lineRules: "plugin",
};

/** What the engine is given for these settings, so a test can ask it directly. */
function engineOptions(settings: CaptionSettings, phrases: string[] = []): LineOptions {
	return {
		maxWords: settings.maxWordsPerLine,
		maxChars: settings.maxCharsPerLine,
		breakAtPunctuation: settings.breakAtPunctuation,
		keepPunctuation: settings.keepPunctuation,
		upperCase: settings.textCase === "upper",
		phrases,
	};
}

describe("deriveCaptionCues on the plugin line rules", () => {
	it("cuts its lines where buildCaptionLines cuts them", () => {
		const document = docOf(SPOKEN);
		const cues = deriveCaptionCues(document, PLUGIN, {});
		const lines = buildCaptionLines(
			displayWords(document.transcripts[0].words),
			engineOptions(PLUGIN),
		);
		expect(cues.map((cue) => cue.text)).toEqual(lines.map((line) => line.text));
		// And not the way the old grouping did: the limits are letters now, and the full stop of
		// «screen.» is not one of the marks the look keeps.
		expect(cues.map((cue) => [cue.text, cue.startMs, cue.endMs])).toEqual([
			["So today we record the", 0, 1400],
			["screen", 1400, 2700],
			["Then we add captions", 2700, 5100],
		]);
	});

	it("shows a text set in capitals without the accents Greek capitals do not carry", () => {
		const greek: Timed[] = [
			["Καλημέρα", 0, 0.5],
			["σήμερα", 0.5, 1.0],
			["φίλοι", 1.0, 1.5],
		];
		const cues = deriveCaptionCues(docOf(greek), { ...PLUGIN, textCase: "upper" }, {});
		expect(cues.map((cue) => cue.text)).toEqual(["ΚΑΛΗΜΕΡΑ ΣΗΜΕΡΑ ΦΙΛΟΙ"]);
	});

	it("keeps a phrase on one line when the phrases name it", () => {
		const timed: Timed[] = [
			["we", 0, 0.3],
			["open", 0.3, 0.6],
			["screen", 0.6, 0.9],
			["record", 0.9, 1.2],
			["now", 1.2, 1.5],
		];
		const transcript = transcriptOf(timed);
		const settings = { ...PLUGIN, maxWordsPerLine: 3 };
		const texts = (phrases?: string[]) =>
			captionLinesForAsset(transcript, settings, {}, phrases).map((line) => line.text);
		expect(texts()).toEqual(["we open screen", "record now"]);
		expect(texts(["screen record"])).toEqual(["we open", "screen record now"]);
		// The same call the cues make, with what `captionPhrases` hands it.
		expect(texts(["screen record"])).toEqual(
			buildCaptionLines(
				displayWords(transcript.words),
				engineOptions(settings, ["screen record"]),
			).map((line) => line.text),
		);
	});

	it("has no phrases of its own until the script box supplies them", () => {
		expect(captionPhrases(docOf(SPOKEN))).toEqual([]);
	});

	describe("with the script box", () => {
		const withBox = (document: AxcutDocument, captionScript: string): AxcutDocument => ({
			...document,
			project: { ...document.project, captionScript },
		});

		it("takes its key words as the phrases, and not its script", () => {
			const box = "Filmareto, Effect Controls\nΚάνε κλικ στο Effect Controls και μετά πάτα save.";
			expect(captionPhrases(withBox(docOf(SPOKEN), box))).toEqual(["Filmareto", "Effect Controls"]);
			expect(captionPhrases(withBox(docOf(SPOKEN), ""))).toEqual([]);
		});

		it("never splits a key word across two lines", () => {
			// Spoken in small letters, the way a transcript has it: nothing but the box says that
			// «effect controls» is a name. Three words to a line would cut between the two.
			const timed: Timed[] = [
				["we", 0, 0.3],
				["open", 0.3, 0.6],
				["effect", 0.6, 0.9],
				["controls", 0.9, 1.2],
				["now", 1.2, 1.5],
			];
			const settings = { ...PLUGIN, maxWordsPerLine: 3 };
			const texts = (document: AxcutDocument) =>
				deriveCaptionCues(document, settings, {}).map((cue) => cue.text);
			expect(texts(docOf(timed))).toEqual(["we open effect", "controls now"]);
			expect(texts(withBox(docOf(timed), "Effect Controls"))).toEqual([
				"we open",
				"effect controls now",
			]);
		});
	});

	it("times each piece of a word that was fixed into several words by its own share of the word", () => {
		// «so, record» was one word of 0.5..1.3 s. The comma is not on screen, but it is not a
		// letter either: the pieces share the time by letters, 2 against 6.
		const timed: Timed[] = [
			["well", 0, 0.5],
			["so, record", 0.5, 1.3],
		];
		const settings = { ...PLUGIN, breakAtPunctuation: false, activeWordColor: "#ffd400" };
		const cues = deriveCaptionCues(docOf(timed), settings, {});
		expect(cues).toHaveLength(1);
		expect(cues[0].text).toBe("well so record");
		expect(cues[0].words).toEqual([
			{ text: "well", startMs: 0, endMs: 500 },
			{ text: "so", startMs: 500, endMs: 700 },
			{ text: "record", startMs: 700, endMs: 1300 },
		]);
		// Each piece is lit in turn.
		const regions = captionCuesToTextRegions(cues, settings, 16 / 9);
		// The last piece stays lit to the end of the cue, which holds 1 s after its last word.
		expect(regions.map((region) => [region.startMs, region.endMs])).toEqual([
			[0, 500],
			[500, 700],
			[700, 2300],
		]);
		expect(cues[0].endMs).toBe(2300);
	});

	it("gives the cue's words the same shown form as its text, and leaves out a word with nothing to show", () => {
		const timed: Timed[] = [
			["Καλημέρα,", 0, 0.5],
			["…", 0.5, 0.7],
			["τι;", 0.7, 1.2],
		];
		const settings = {
			...PLUGIN,
			textCase: "upper" as const,
			breakAtPunctuation: false,
			activeWordColor: "#ffd400",
		};
		const [cue] = deriveCaptionCues(docOf(timed), settings, {});
		expect(cue.text).toBe("ΚΑΛΗΜΕΡΑ ΤΙ;");
		expect(cue.words?.map((word) => word.text)).toEqual(["ΚΑΛΗΜΕΡΑ", "ΤΙ;"]);
		expect(cue.words?.map((word) => word.text).join(" ")).toBe(cue.text);
		// The draw step lays the words out again, through `captionShown`: the text it ends on is the
		// line's own.
		const [region] = captionCuesToTextRegions([cue], settings, 16 / 9);
		expect(region.content.replace(/\u2002/g, " ")).toBe(cue.text);
	});

	it("draws the engine's words as the engine wrote them, with the highlights on the same letters", () => {
		const timed: Timed[] = [
			["ναΐ,", 0, 0.4],
			["όμως…", 0.4, 0.9],
			["τι;", 0.9, 1.3],
		];
		const settings = {
			...PLUGIN,
			textCase: "upper" as const,
			dropPunctuation: true,
			keepPunctuation: "?!;…",
			breakAtPunctuation: false,
			activeWordColor: "#ffd400",
		};
		const [cue] = deriveCaptionCues(docOf(timed), settings, {});
		expect(cue.text).toBe("ΝΑΪ ΟΜΩΣ… ΤΙ;");
		const regions = captionCuesToTextRegions([cue], settings, 16 / 9);
		expect(regions).toHaveLength(3);
		for (const [i, region] of regions.entries()) {
			expect(region.content.replace(/\u2002/g, " ")).toBe(cue.text);
			// The lit word is the cue's own word i, letter for letter.
			const lit = region.runs?.find((run) => run.color === "#ffd400");
			expect(lit && region.content.slice(lit.start, lit.start + lit.len)).toBe(cue.words?.[i].text);
		}
		// The cue drawn as one text, with no word to follow, is the same text.
		const plain = captionCuesToTextRegions([{ ...cue, words: undefined }], settings, 16 / 9);
		expect(plain[0].content).toBe(cue.text);
	});

	it("does not run the legacy repeat polish over the engine's lines", () => {
		const timed: Timed[] = [
			["go", 0, 0.3],
			["now", 0.3, 0.6],
			["go", 0.6, 0.9],
			["now", 0.9, 1.2],
		];
		const lines = captionLinesForAsset(transcriptOf(timed), { ...PLUGIN, maxWordsPerLine: 2 }, {});
		expect(lines.map((line) => line.text)).toEqual(["go now", "go now"]);
	});

	it("holds the last line past its last word, but never past the end of its clip", () => {
		const timed: Timed[] = [
			["hello", 0, 0.5],
			["there", 0.5, 1.0],
			["friend", 1.0, 1.9],
		];
		const transcript = transcriptOf(timed);
		// The engine alone lets the line stay up for a second after «friend».
		const lines = captionLinesForAsset(transcript, PLUGIN, {});
		expect(lines).toHaveLength(1);
		expect(lines[0].endSec).toBeCloseTo(2.9, 6);
		// The clip plays 0..2 s of the recording, from 5 s on the ruler: the ruler clamps it.
		const cues = deriveCaptionCues(docOf(timed, clipOf(0, 2, 5)), PLUGIN, {});
		expect(cues).toHaveLength(1);
		expect(cues[0].startMs).toBe(5000);
		expect(cues[0].endMs).toBe(7000);
	});

	it("falls back to the spoken segments when the transcript has no words at all", () => {
		const segmentsOnly: AxcutTranscript = {
			assetId: ASSET,
			language: "en",
			segments: [
				{
					id: "seg_1",
					kind: "speech",
					startSec: 0,
					endSec: 2,
					text: "hello there friend",
					wordIds: [],
				},
			],
			words: [],
		};
		const cues = deriveCaptionCues(docOf([], clipOf(0, 10), segmentsOnly), PLUGIN, {});
		expect(cues.map((cue) => cue.text)).toEqual(["hello there friend"]);
	});
});

describe("the lines of a translated or legacy project", () => {
	it("keeps the old grouping for a translation, whatever the project's line rules say", () => {
		const document = docOf(SPOKEN);
		const settings = { ...PLUGIN, language: "fr", minWordsPerLine: 2, maxWordsPerLine: 3 };
		// No translation stored yet: the original words play, grouped the old way.
		const cues = deriveCaptionCues(document, settings, {});
		expect(cues.map((cue) => [cue.text, cue.startMs, cue.endMs])).toEqual([
			["So today", 0, 700],
			["we record the screen.", 700, 1900],
			["Then", 2700, 3000],
			["we add captions", 3000, 4100],
		]);
	});

	it("hands the line list the engine's lines with their words, on the plugin rules", () => {
		const transcript = transcriptOf(SPOKEN);
		const lines = captionLineObjectsForAsset(transcript, PLUGIN);
		expect(lines.map((line) => line.text)).toEqual([
			"So today we record the",
			"screen",
			"Then we add captions",
		]);
		expect(lines[1].words.map((word) => [word.wordId, word.text])).toEqual([["w6", "screen."]]);
		// The segments a caller that does not need the words gets are the same lines, bare.
		expect(captionLinesForAsset(transcript, PLUGIN, {})).toEqual(
			lines.map(({ startSec, endSec, text }) => ({ startSec, endSec, text })),
		);
	});

	it("hands the line list the old lines, without words, on the legacy rules", () => {
		const transcript = transcriptOf(SPOKEN);
		const lines = captionLineObjectsForAsset(transcript, LEGACY);
		expect(lines.map((line) => [line.text, line.startSec, line.endSec, line.words])).toEqual([
			["So today", 0, 0.7, []],
			["we record the screen.", 0.7, 1.9, []],
			["Then", 2.7, 3, []],
			["we add captions", 3, 4.1, []],
		]);
	});
});
