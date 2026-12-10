// The rows of the caption line list: one per line that plays, in ruler order, built from the very
// lines and placements the cues use, so the list and the video cannot disagree about a line.

import { describe, expect, it } from "vitest";
import type {
	AxcutAudioTrack,
	AxcutClip,
	AxcutDocument,
	AxcutTranscript,
	AxcutTrimRange,
	AxcutWord,
} from "../schema";
import { captionLineObjectsForAsset } from "./cues";
import { captionRows } from "./rows";
import { type CaptionSettings, DEFAULT_CAPTION_SETTINGS } from "./settings";

const ASSET = "rec";
const NO_DOUBTS: ReadonlySet<string> = new Set();

type Timed = [text: string, startSec: number, endSec: number];

/** The words of one asset, ids `w1..wN`. `patch` adjusts a word by its id. */
function transcriptOf(
	timed: Timed[],
	assetId = ASSET,
	patch: Record<string, Partial<AxcutWord>> = {},
): AxcutTranscript {
	const words: AxcutWord[] = timed.map(([text, startSec, endSec], i) => ({
		id: `w${i + 1}`,
		segmentId: "seg_1",
		text,
		startSec,
		endSec,
		...patch[`w${i + 1}`],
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

/** A clip that plays `sourceStartSec..sourceEndSec` of `assetId` from `timelineStartSec` on the ruler. */
function clipOf(
	id: string,
	sourceStartSec: number,
	sourceEndSec: number,
	timelineStartSec = 0,
	assetId = ASSET,
): AxcutClip {
	return {
		id,
		assetId,
		sourceStartSec,
		sourceEndSec,
		timelineStartSec,
		timelineEndSec: timelineStartSec + (sourceEndSec - sourceStartSec),
		wordRefs: [],
		origin: "user",
		reason: "",
	};
}

function trimOf(
	id: string,
	startSec: number,
	endSec: number,
	over: Partial<AxcutTrimRange> = {},
): AxcutTrimRange {
	return { id, assetId: ASSET, startSec, endSec, reason: "", origin: "user", ...over };
}

/** A voiceover take of `assetId` laid at the head of the ruler, as the captionLane tests do. */
function voiceOf(assetId: string, durationSec: number): AxcutAudioTrack {
	return {
		id: "vo",
		trackId: "vo",
		assetId,
		kind: "voiceover",
		startMs: 0,
		endMs: durationSec * 1000,
		durationSec,
		offsetMs: 0,
		gainDb: 0,
		loop: false,
		fadeInMs: 0,
		fadeOutMs: 0,
		muted: false,
		label: "",
		origin: "user",
	} as unknown as AxcutAudioTrack;
}

function docOf(
	transcripts: AxcutTranscript[],
	over: {
		clips?: AxcutClip[];
		trimRanges?: AxcutTrimRange[];
		audioTracks?: AxcutAudioTrack[];
	} = {},
): AxcutDocument {
	return {
		schemaVersion: 8,
		project: {
			id: "p1",
			title: "Rows",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
			primaryAssetId: ASSET,
		},
		assets: [],
		transcript: null,
		transcripts,
		timeline: {
			clips: over.clips ?? [clipOf("c1", 0, 6)],
			gaps: [],
			trimRanges: over.trimRanges ?? [],
			muteRanges: [],
			speedRanges: [],
			captionRanges: [],
		},
		annotations: [],
		zoomRanges: [],
		audioTracks: over.audioTracks ?? [],
		legacyEditor: null,
	} as unknown as AxcutDocument;
}

const PLUGIN: CaptionSettings = {
	...DEFAULT_CAPTION_SETTINGS,
	enabled: true,
	lineRules: "plugin",
};

const LEGACY: CaptionSettings = {
	...DEFAULT_CAPTION_SETTINGS,
	enabled: true,
	lineRules: "legacy",
	minWordsPerLine: 2,
	maxWordsPerLine: 3,
};

/** Three lines of two words, a long breath between each: the engine cuts at every pause, and
 *  each line stays up until 1 s after its last word (the last one is cut where the clip ends). */
const THREE_LINES: Timed[] = [
	["Hello", 0, 0.4],
	["there", 0.4, 0.8],
	["second", 2, 2.4],
	["line", 2.4, 2.8],
	["third", 4, 4.4],
	["one", 4.4, 4.8],
];

describe("captionRows on the plugin line rules", () => {
	it("gives one row per line, in ruler order, with the line's own place on the ruler", () => {
		const rows = captionRows(docOf([transcriptOf(THREE_LINES)]), PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => [row.id, row.assetId, row.startMs, row.endMs])).toEqual([
			["rec:w1", "rec", 0, 1800],
			["rec:w3", "rec", 2000, 3800],
			["rec:w5", "rec", 4000, 5800],
		]);
		expect(rows[0].words).toEqual([
			{
				wordId: "w1",
				text: "Hello",
				startMs: 0,
				endMs: 400,
				hidden: false,
				endsLineByHisCut: false,
				doubt: false,
			},
			{
				wordId: "w2",
				text: "there",
				startMs: 400,
				endMs: 800,
				hidden: false,
				endsLineByHisCut: false,
				doubt: false,
			},
		]);
		expect(rows.every((row) => row.readOnly === false && row.hiddenWords.length === 0)).toBe(true);
	});

	it("cuts its lines where the cues cut them", () => {
		const document = docOf([transcriptOf(THREE_LINES)]);
		const lines = captionLineObjectsForAsset(document.transcripts[0], PLUGIN);
		const rows = captionRows(document, PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => row.words.map((word) => word.wordId))).toEqual(
			lines.map((line) => line.words.map((word) => word.wordId)),
		);
	});

	it("does not depend on the captions layer being on", () => {
		const off = { ...PLUGIN, enabled: false };
		const rows = captionRows(docOf([transcriptOf(THREE_LINES)]), off, NO_DOUBTS);
		expect(rows.map((row) => row.id)).toEqual(["rec:w1", "rec:w3", "rec:w5"]);
	});

	it("returns nothing while a translation is showing", () => {
		const translated = { ...PLUGIN, language: "el" };
		expect(captionRows(docOf([transcriptOf(THREE_LINES)]), translated, NO_DOUBTS)).toEqual([]);
	});

	it("returns nothing for a timeline with no clips", () => {
		const document = docOf([transcriptOf(THREE_LINES)], { clips: [] });
		expect(captionRows(document, PLUGIN, NO_DOUBTS)).toEqual([]);
	});

	it("keeps its ids from one render to the next", () => {
		const document = docOf([transcriptOf(THREE_LINES)]);
		const first = captionRows(document, PLUGIN, NO_DOUBTS);
		const again = captionRows(structuredClone(document), PLUGIN, NO_DOUBTS);
		expect(first.map((row) => row.id)).toEqual(["rec:w1", "rec:w3", "rec:w5"]);
		expect(again.map((row) => row.id)).toEqual(first.map((row) => row.id));
		expect(again).toEqual(first);
	});

	it("marks the words in the doubts set, keyed by asset and word", () => {
		const doubts = new Set(["rec:w2", "other:w3"]);
		const rows = captionRows(docOf([transcriptOf(THREE_LINES)]), PLUGIN, doubts);
		expect(rows.flatMap((row) => row.words.filter((w) => w.doubt).map((w) => w.wordId))).toEqual([
			"w2",
		]);
	});

	it("skips a line with nothing to show, as the cues do", () => {
		const timed: Timed[] = [
			["...", 0, 0.4],
			["Hello", 2, 2.4],
		];
		const rows = captionRows(docOf([transcriptOf(timed)]), PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => row.id)).toEqual(["rec:w2"]);
	});
});

describe("captionRows on the ruler", () => {
	it("is in ruler order and times its words on the ruler, not in the source", () => {
		// The clip that plays the last third of the take comes first on the ruler.
		const document = docOf([transcriptOf(THREE_LINES)], {
			clips: [clipOf("tail", 4, 6, 0), clipOf("head", 0, 4, 2)],
		});
		const rows = captionRows(document, PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => [row.id, row.startMs, row.endMs])).toEqual([
			["rec:w5", 0, 1800],
			["rec:w1", 2000, 3800],
			["rec:w3", 4000, 5800],
		]);
		expect(rows[1].words.map((word) => [word.startMs, word.endMs])).toEqual([
			[2000, 2400],
			[2400, 2800],
		]);
	});

	it("shows a line of a duplicated clip once, at its first place on the ruler", () => {
		const document = docOf([transcriptOf(THREE_LINES)], {
			clips: [clipOf("again", 0, 6, 10), clipOf("first", 0, 6, 0)],
		});
		const rows = captionRows(document, PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => [row.id, row.startMs])).toEqual([
			["rec:w1", 0],
			["rec:w3", 2000],
			["rec:w5", 4000],
		]);
		// Its words are timed in that first place too.
		expect(rows[0].words.map((word) => word.startMs)).toEqual([0, 400]);
	});

	it("shows the second copy when the first copy of a duplicated clip is cut out", () => {
		const document = docOf([transcriptOf(THREE_LINES)], {
			clips: [clipOf("first", 0, 6, 0), clipOf("again", 0, 6, 10)],
			trimRanges: [trimOf("t1", 0, 6, { clipId: "first" })],
		});
		const rows = captionRows(document, PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => [row.id, row.startMs])).toEqual([
			["rec:w1", 10000],
			["rec:w3", 12000],
			["rec:w5", 14000],
		]);
		expect(rows[0].words.map((word) => word.startMs)).toEqual([10000, 10400]);
	});

	it("has no row for a line wholly inside a cut", () => {
		// The second line plays 2.0..3.8, the cut is 1.9..3.9.
		const document = docOf([transcriptOf(THREE_LINES)], {
			trimRanges: [trimOf("t1", 1.9, 3.9)],
		});
		const rows = captionRows(document, PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => row.id)).toEqual(["rec:w1", "rec:w5"]);
	});

	it("has one row for a line that straddles a cut", () => {
		const document = docOf([transcriptOf(THREE_LINES)], {
			trimRanges: [trimOf("t1", 2.5, 3)],
		});
		const rows = captionRows(document, PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => [row.id, row.startMs, row.endMs])).toEqual([
			["rec:w1", 0, 1800],
			["rec:w3", 2000, 3800],
			["rec:w5", 4000, 5800],
		]);
	});

	it("has a row for a line that straddles the edge of a cut", () => {
		// The cut takes the first word of the second line and part of the second.
		const document = docOf([transcriptOf(THREE_LINES)], {
			trimRanges: [trimOf("t1", 1.9, 2.6)],
		});
		expect(captionRows(document, PLUGIN, NO_DOUBTS).map((row) => row.id)).toEqual([
			"rec:w1",
			"rec:w3",
			"rec:w5",
		]);
	});
});

describe("captionRows on the voiceover lane", () => {
	const spoken = transcriptOf(THREE_LINES, "aud");
	const filmed = transcriptOf(
		[
			["filmed", 0, 0.4],
			["words", 0.4, 0.8],
		],
		ASSET,
	);

	it("reads the voiceover asset's lines when the captions are set to the voiceover", () => {
		const document = docOf([filmed, spoken], { audioTracks: [voiceOf("aud", 6)] });
		const voiceover = { ...PLUGIN, captionLane: "voiceover" as const };
		const rows = captionRows(document, voiceover, NO_DOUBTS);
		expect(rows.map((row) => [row.assetId, row.id, row.startMs])).toEqual([
			["aud", "aud:w1", 0],
			["aud", "aud:w3", 2000],
			["aud", "aud:w5", 4000],
		]);
		// And the recording's own lines are what the other lane reads.
		const recording = captionRows(document, PLUGIN, NO_DOUBTS);
		expect(recording.map((row) => row.assetId)).toEqual(["rec"]);
	});

	it("has no row for a line wholly inside a cut here either", () => {
		const document = docOf([filmed, spoken], {
			audioTracks: [voiceOf("aud", 6)],
			trimRanges: [trimOf("t1", 1.9, 3.9, { clipId: "c1" })],
		});
		const voiceover = { ...PLUGIN, captionLane: "voiceover" as const };
		const rows = captionRows(document, voiceover, NO_DOUBTS);
		expect(rows.map((row) => row.id)).toEqual(["aud:w1", "aud:w5"]);
	});

	it("has one row for a line that straddles a cut, ending where the take stops playing", () => {
		// The voiceover is already split at the cut, so the first place the line plays is the piece
		// before it: 2.0..2.5, not the line's whole 2.0..3.8.
		const document = docOf([filmed, spoken], {
			audioTracks: [voiceOf("aud", 6)],
			trimRanges: [trimOf("t1", 2.5, 3, { clipId: "c1" })],
		});
		const voiceover = { ...PLUGIN, captionLane: "voiceover" as const };
		const rows = captionRows(document, voiceover, NO_DOUBTS);
		expect(rows.map((row) => [row.id, row.startMs, row.endMs])).toEqual([
			["aud:w1", 0, 1800],
			["aud:w3", 2000, 2500],
			["aud:w5", 4000, 5800],
		]);
	});

	it("falls back to the recording when the voiceover pill is gone", () => {
		const document = docOf([filmed, spoken], { audioTracks: [] });
		const voiceover = { ...PLUGIN, captionLane: "voiceover" as const };
		expect(captionRows(document, voiceover, NO_DOUBTS).map((row) => row.assetId)).toEqual(["rec"]);
	});
});

describe("captionRows and the words he hid", () => {
	const hiddenAt = (...ids: string[]) =>
		Object.fromEntries(ids.map((id) => [id, { caption: { hidden: true as const } }]));

	it("leaves a hidden word out of the line and offers it from the row it falls in", () => {
		const timed: Timed[] = [
			["uh", 0, 0.2], // w1: before the first line
			["Hello", 1, 1.4], // w2
			["there", 1.4, 1.8], // w3
			["er", 2.2, 2.4], // w4: after the first line starts, before the second
			["second", 3.5, 3.9], // w5
			["line", 3.9, 4.3], // w6
			["bye", 4.9, 5.2], // w7: after the last line starts
		];
		const transcript = transcriptOf(timed, ASSET, hiddenAt("w1", "w4", "w7"));
		const rows = captionRows(docOf([transcript]), PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => row.words.map((word) => word.wordId))).toEqual([
			["w2", "w3"],
			["w5", "w6"],
		]);
		expect(rows.map((row) => row.hiddenWords.map((word) => word.wordId))).toEqual([
			["w1", "w4"],
			["w7"],
		]);
		expect(rows[0].hiddenWords[0]).toEqual({
			wordId: "w1",
			text: "uh",
			startMs: 0,
			endMs: 200,
			hidden: true,
			endsLineByHisCut: false,
			doubt: false,
		});
		expect(rows.flatMap((row) => row.words).every((word) => !word.hidden)).toBe(true);
	});

	it("hands the hidden words to the row by time in the source, whatever the ruler says", () => {
		// The ruler plays the end of the take first: the row that is second there is first in the
		// source, and the hidden word between the two lines still goes with the first line.
		const timed: Timed[] = [
			["Hello", 0, 0.4],
			["there", 0.4, 0.8],
			["er", 1.2, 1.4],
			["second", 2, 2.4],
			["line", 2.4, 2.8],
		];
		const document = docOf([transcriptOf(timed, ASSET, hiddenAt("w3"))], {
			clips: [clipOf("tail", 2, 6, 0), clipOf("head", 0, 2, 5)],
		});
		const rows = captionRows(document, PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => [row.id, row.hiddenWords.map((word) => word.wordId)])).toEqual([
			["rec:w4", []],
			["rec:w1", ["w3"]],
		]);
	});

	it("keeps the text and the doubt of a hidden word", () => {
		const timed: Timed[] = [
			["Hello", 0, 0.4],
			["um,", 0.4, 0.6],
			["there", 0.6, 1],
		];
		const transcript = transcriptOf(timed, ASSET, hiddenAt("w2"));
		const rows = captionRows(docOf([transcript]), PLUGIN, new Set(["rec:w2"]));
		expect(rows).toHaveLength(1);
		expect(rows[0].hiddenWords).toEqual([
			{
				wordId: "w2",
				text: "um,",
				startMs: 400,
				endMs: 600,
				hidden: true,
				endsLineByHisCut: false,
				doubt: true,
			},
		]);
	});

	it("drops a hidden word that sits inside a cut: it never plays", () => {
		const timed: Timed[] = [
			["Hello", 0, 0.4],
			["there", 0.4, 0.8],
			["er", 1.2, 1.4], // w3: hidden, inside the cut
			["second", 2, 2.4],
			["line", 2.4, 2.8],
		];
		const transcript = transcriptOf(timed, ASSET, hiddenAt("w3"));
		const kept = captionRows(docOf([transcript]), PLUGIN, NO_DOUBTS);
		expect(kept.flatMap((row) => row.hiddenWords.map((word) => word.wordId))).toEqual(["w3"]);
		const cut = docOf([transcript], { trimRanges: [trimOf("t1", 1.1, 1.5)] });
		const rows = captionRows(cut, PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => row.id)).toEqual(["rec:w1", "rec:w4"]);
		expect(rows.flatMap((row) => row.hiddenWords)).toEqual([]);
	});

	it("does not hand the hidden word of a wholly cut line to the row before it", () => {
		const timed: Timed[] = [
			["Hello", 0, 0.4],
			["there", 0.4, 0.8],
			["second", 2, 2.4],
			["um", 2.4, 2.6], // w4: hidden, in the line that is cut
			["line", 2.6, 3],
			["third", 4, 4.4],
			["one", 4.4, 4.8],
		];
		const transcript = transcriptOf(timed, ASSET, hiddenAt("w4"));
		// The second line plays 2.0..4.0 (it stays up until the third starts); the cut is 1.9..4.0.
		const document = docOf([transcript], { trimRanges: [trimOf("t1", 1.9, 4)] });
		const rows = captionRows(document, PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => row.id)).toEqual(["rec:w1", "rec:w6"]);
		expect(rows.flatMap((row) => row.hiddenWords)).toEqual([]);
	});

	it("drops a hidden word that no clip plays", () => {
		const timed: Timed[] = [
			["uh", 0, 0.2], // w1: hidden, before the clip's first second
			["Hello", 1, 1.4],
			["there", 1.4, 1.8],
		];
		const transcript = transcriptOf(timed, ASSET, hiddenAt("w1"));
		const document = docOf([transcript], { clips: [clipOf("c1", 0.5, 6, 0)] });
		const rows = captionRows(document, PLUGIN, NO_DOUBTS);
		expect(rows).toHaveLength(1);
		expect(rows[0].hiddenWords).toEqual([]);
	});

	it("drops a hidden word inside a cut on the voiceover lane too", () => {
		const spoken = transcriptOf(
			[
				["Hello", 0, 0.4],
				["there", 0.4, 0.8],
				["um", 3, 3.2], // hidden, inside the cut
				["third", 4, 4.4],
				["one", 4.4, 4.8],
			],
			"aud",
			hiddenAt("w3"),
		);
		const document = docOf([spoken], {
			audioTracks: [voiceOf("aud", 6)],
			trimRanges: [trimOf("t1", 1.9, 3.9, { clipId: "c1" })],
		});
		const voiceover = { ...PLUGIN, captionLane: "voiceover" as const };
		const rows = captionRows(document, voiceover, NO_DOUBTS);
		expect(rows.map((row) => row.id)).toEqual(["aud:w1", "aud:w4"]);
		expect(rows.flatMap((row) => row.hiddenWords)).toEqual([]);
	});
});

describe("captionRows and the cuts he made", () => {
	it("marks the word a line is cut after", () => {
		const timed: Timed[] = [
			["one", 0, 0.3],
			["two", 0.3, 0.6],
			["three", 0.6, 0.9],
			["four", 0.9, 1.2],
		];
		const transcript = transcriptOf(timed, ASSET, { w2: { caption: { breakAfter: true } } });
		const rows = captionRows(docOf([transcript]), PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => row.words.map((word) => word.wordId))).toEqual([
			["w1", "w2"],
			["w3", "w4"],
		]);
		expect(
			rows.flatMap((row) => row.words.filter((w) => w.endsLineByHisCut)).map((w) => w.wordId),
		).toEqual(["w2"]);
	});

	it("does not mark the word before a hidden word whose cut moved onto it", () => {
		// His cut is on «x», which is hidden: the line ends after «there» now, but «there» has no
		// cut of its own, and the cut stays on «x» in the hidden words.
		const timed: Timed[] = [
			["Hello", 0, 0.3],
			["there", 0.3, 0.6],
			["x", 0.6, 0.8],
			["again", 0.8, 1.1],
			["more", 1.1, 1.4],
		];
		const transcript = transcriptOf(timed, ASSET, {
			w3: { caption: { hidden: true, breakAfter: true } },
		});
		const rows = captionRows(docOf([transcript]), PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => row.words.map((word) => word.wordId))).toEqual([
			["w1", "w2"],
			["w4", "w5"],
		]);
		expect(rows.flatMap((row) => row.words).some((word) => word.endsLineByHisCut)).toBe(false);
		expect(rows[0].hiddenWords.map((word) => [word.wordId, word.endsLineByHisCut])).toEqual([
			["w3", true],
		]);
	});
});

describe("captionRows and a word that was fixed into several words", () => {
	it("gives each piece its own row word, all of them the one transcript word", () => {
		const timed: Timed[] = [
			["well", 0, 0.5],
			["so, record", 0.5, 1.3],
			["now", 1.3, 1.6],
		];
		const transcript = transcriptOf(timed, ASSET, { w2: { caption: { breakAfter: true } } });
		const rows = captionRows(
			docOf([transcript]),
			{ ...PLUGIN, breakAtPunctuation: false },
			NO_DOUBTS,
		);
		expect(rows.map((row) => row.words.map((word) => [word.wordId, word.text]))).toEqual([
			[
				["w1", "well"],
				["w2", "so,"],
				["w2", "record"],
			],
			[["w3", "now"]],
		]);
		const [well, so, record] = rows[0].words;
		expect(well.endsLineByHisCut).toBe(false);
		// His cut comes after the whole word: only its last piece carries it.
		expect([so.endsLineByHisCut, record.endsLineByHisCut]).toEqual([false, true]);
		// The pieces share the word's time by letters, one after the other.
		expect(so.endMs).toBe(record.startMs);
		expect([so.startMs, record.endMs]).toEqual([500, 1300]);
		expect(rows[0].readOnly).toBe(false);
	});

	it("marks every piece of a doubted word", () => {
		const transcript = transcriptOf([["so, record", 0, 0.8]]);
		const rows = captionRows(docOf([transcript]), PLUGIN, new Set(["rec:w1"]));
		expect(rows[0].words.map((word) => word.doubt)).toEqual([true, true]);
	});
});

describe("captionRows and the ids of its rows", () => {
	/** Twenty letters a piece: two of them do not fit one line at 22 letters. */
	const A = "aaaaaaaaaaaaaaaaaaaa";
	const B = "bbbbbbbbbbbbbbbbbbbb";
	const C = "cccccccccccccccccccc";

	it("tells apart two rows that start with pieces of one word", () => {
		const transcript = transcriptOf([[`${A} ${B}`, 0, 1]]);
		const rows = captionRows(docOf([transcript]), PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => row.words.map((word) => [word.wordId, word.text]))).toEqual([
			[["w1", A]],
			[["w1", B]],
		]);
		expect(rows.map((row) => row.id)).toEqual(["rec:w1", "rec:w1#2"]);
	});

	it("numbers a third repeat #3", () => {
		const transcript = transcriptOf([[`${A} ${B} ${C}`, 0, 1.5]]);
		const rows = captionRows(docOf([transcript]), PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => row.id)).toEqual(["rec:w1", "rec:w1#2", "rec:w1#3"]);
	});

	it("keeps the plain id for the first row in RULER order, not in the source", () => {
		// The second piece plays first on the ruler.
		const transcript = transcriptOf([[`${A} ${B}`, 0, 1]]);
		const document = docOf([transcript], {
			clips: [clipOf("late", 0, 0.5, 5), clipOf("early", 0.5, 6, 0)],
		});
		const rows = captionRows(document, PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => [row.id, row.words[0].text, row.startMs])).toEqual([
			["rec:w1", B, 0],
			["rec:w1#2", A, 5000],
		]);
	});

	it("gives the same ids when the rows are built again", () => {
		const document = docOf([transcriptOf([[`${A} ${B} ${C}`, 0, 1.5]])]);
		const first = captionRows(document, PLUGIN, NO_DOUBTS).map((row) => row.id);
		const again = captionRows(structuredClone(document), PLUGIN, NO_DOUBTS).map((row) => row.id);
		expect(first).toEqual(["rec:w1", "rec:w1#2", "rec:w1#3"]);
		expect(again).toEqual(first);
	});

	it("never gives two rows one id, even when a word really is called like a repeat", () => {
		const document = docOf([
			{
				...transcriptOf(
					[
						[`${A} ${B}`, 0, 1],
						["later", 3, 3.4],
					],
					ASSET,
					{ w2: { id: "w1#2" } },
				),
			},
		]);
		const ids = captionRows(document, PLUGIN, NO_DOUBTS).map((row) => row.id);
		expect(ids).toEqual(["rec:w1", "rec:w1#2", "rec:w1#2#2"]);
		expect(new Set(ids).size).toBe(ids.length);
	});
});

describe("captionRows and what cannot be edited", () => {
	it("makes the row of a generated word read-only: an insertion belongs to its own asset", () => {
		const generated = transcriptOf([["inserted", 0, 0.6]], "ext:w9");
		const document = docOf([transcriptOf(THREE_LINES), generated], {
			clips: [clipOf("c1", 0, 6, 0), clipOf("ext:w9", 0, 0.6, 6, "ext:w9")],
		});
		const rows = captionRows(document, PLUGIN, NO_DOUBTS);
		expect(rows.map((row) => [row.id, row.readOnly])).toEqual([
			["rec:w1", false],
			["rec:w3", false],
			["rec:w5", false],
			["ext:w9:w1", true],
		]);
	});

	it("makes the row of made-up word ids read-only: a transcript with segments and no words", () => {
		const transcript: AxcutTranscript = {
			assetId: ASSET,
			language: "en",
			segments: [
				{
					id: "seg_1",
					kind: "speech",
					startSec: 0,
					endSec: 2,
					text: "just some words",
					wordIds: [],
				},
			],
			words: [],
		};
		const rows = captionRows(docOf([transcript]), PLUGIN, NO_DOUBTS);
		expect(rows).toHaveLength(1);
		expect(rows[0].words.map((word) => word.wordId)).toEqual(["seg_1:0", "seg_1:1", "seg_1:2"]);
		expect(rows[0].id).toBe("rec:seg_1:0");
		expect(rows[0].readOnly).toBe(true);
	});
});

describe("captionRows on the legacy line rules", () => {
	/** Two sentences with a long breath between them. */
	const SPOKEN: Timed[] = [
		["So", 0, 0.3],
		["today", 0.3, 0.7],
		["we", 0.7, 0.9],
		["record", 0.9, 1.3],
		["the", 1.3, 1.4],
		["screen.", 1.4, 1.9],
		["Then", 2.7, 3],
		["we", 3, 3.2],
		["add", 3.2, 3.5],
		["captions", 3.5, 4.1],
	];

	it("takes its rows from today's lines, and each line's words by their start", () => {
		const rows = captionRows(
			docOf([transcriptOf(SPOKEN)], { clips: [clipOf("c1", 0, 10)] }),
			LEGACY,
			NO_DOUBTS,
		);
		expect(rows.map((row) => [row.id, row.startMs, row.endMs])).toEqual([
			["rec:w1", 0, 700],
			["rec:w3", 700, 1900],
			["rec:w7", 2700, 3000],
			["rec:w8", 3000, 4100],
		]);
		expect(rows.map((row) => row.words.map((word) => word.text).join(" "))).toEqual([
			"So today",
			"we record the screen.",
			"Then",
			"we add captions",
		]);
		expect(rows[1].words.map((word) => [word.startMs, word.endMs])).toEqual([
			[700, 900],
			[900, 1300],
			[1300, 1400],
			[1400, 1900],
		]);
	});

	it("gives each word to one row only, though a line takes words 0.02 s before its start", () => {
		// Two words start a hundredth of a second apart, as a transcriber's overlap leaves them:
		// «oscar» ends the first line, «papa» starts the second, and the second line's window
		// reaches back over «oscar» too.
		const timed: Timed[] = [
			["mike", 0, 0.3],
			["nina", 0.3, 0.6],
			["oscar", 0.6, 1],
			["papa", 0.61, 1],
			["quebec", 1, 1.3],
			["romeo", 1.3, 1.6],
		];
		const document = docOf([transcriptOf(timed)]);
		const lines = captionLineObjectsForAsset(document.transcripts[0], LEGACY);
		expect(lines.map((line) => line.text)).toEqual(["mike nina oscar", "papa quebec romeo"]);
		const rows = captionRows(document, LEGACY, NO_DOUBTS);
		expect(rows.map((row) => row.words.map((word) => word.wordId))).toEqual([
			["w1", "w2", "w3"],
			["w4", "w5", "w6"],
		]);
	});

	it("shows a word he hid as the video shows it: the old rules do not hide words", () => {
		const transcript = transcriptOf(SPOKEN, ASSET, { w2: { caption: { hidden: true } } });
		const rows = captionRows(
			docOf([transcript], { clips: [clipOf("c1", 0, 10)] }),
			LEGACY,
			NO_DOUBTS,
		);
		expect(rows[0].words.map((word) => word.wordId)).toEqual(["w1", "w2"]);
		expect(rows.flatMap((row) => row.hiddenWords)).toEqual([]);
	});

	it("marks the word a line is cut after, and the words in the doubts set", () => {
		const transcript = transcriptOf(SPOKEN, ASSET, { w2: { caption: { breakAfter: true } } });
		const rows = captionRows(
			docOf([transcript], { clips: [clipOf("c1", 0, 10)] }),
			LEGACY,
			new Set(["rec:w3"]),
		);
		expect(rows[0].words.map((word) => word.endsLineByHisCut)).toEqual([false, true]);
		expect(rows[1].words.map((word) => word.doubt)).toEqual([true, false, false, false]);
	});

	it("is read-only for a generated asset", () => {
		const generated = transcriptOf([["inserted", 0, 0.6]], "ext:w9");
		const rows = captionRows(
			docOf([generated], { clips: [clipOf("ext:w9", 0, 0.6, 0, "ext:w9")] }),
			LEGACY,
			NO_DOUBTS,
		);
		expect(rows.map((row) => [row.id, row.readOnly])).toEqual([["ext:w9:w1", true]]);
	});

	it("has no row for a line that has no transcript word to stand on", () => {
		const transcript: AxcutTranscript = {
			assetId: ASSET,
			language: "en",
			segments: [
				{
					id: "seg_1",
					kind: "speech",
					startSec: 0,
					endSec: 2,
					text: "only a segment",
					wordIds: [],
				},
			],
			words: [],
		};
		expect(captionRows(docOf([transcript]), LEGACY, NO_DOUBTS)).toEqual([]);
	});

	it("returns nothing while a translation is showing", () => {
		const translated = { ...LEGACY, language: "el" };
		expect(captionRows(docOf([transcriptOf(SPOKEN)]), translated, NO_DOUBTS)).toEqual([]);
	});
});
