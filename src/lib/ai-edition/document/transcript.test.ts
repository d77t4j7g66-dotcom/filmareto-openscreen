import { describe, expect, it } from "vitest";
import {
	type AxcutDocument,
	type AxcutTranscript,
	type AxcutWord,
	createEmptyDocument,
	transcriptSchema,
} from "../schema";
import {
	applyScriptEdits,
	applyTranscriptionResult,
	carryOverWordEdits,
	carryRangesByTime,
	notKeptCount,
	setDocumentWordText,
	setWordText,
	withTranscript,
} from "./transcript";

function fixture(language = "en"): AxcutTranscript {
	return {
		assetId: "asset_1",
		language,
		sourceDslPath: "transcript.dsl",
		sourceJsonPath: "transcript.json",
		segments: [
			{
				id: "segment_1",
				kind: "speech",
				startSec: 1,
				endSec: 4,
				text: "I use OpenScreen",
				wordIds: ["word_1", "word_2", "word_3"],
			},
			{
				id: "segment_2",
				kind: "speech",
				startSec: 5,
				endSec: 6,
				text: "Untouched segment",
				wordIds: ["word_4", "word_5"],
			},
		],
		// Deliberately shuffled: segment.wordIds, not this array, defines segment order.
		words: [
			{ id: "word_3", segmentId: "segment_1", startSec: 3, endSec: 4, text: "OpenScreen" },
			{ id: "word_1", segmentId: "segment_1", startSec: 1, endSec: 2, text: "I" },
			{ id: "word_5", segmentId: "segment_2", startSec: 5.5, endSec: 6, text: "segment" },
			{ id: "word_2", segmentId: "segment_1", startSec: 2, endSec: 3, text: "use" },
			{ id: "word_4", segmentId: "segment_2", startSec: 5, endSec: 5.5, text: "Untouched" },
		],
	};
}

function transcriptForTokens(language: string, tokens: string[]): AxcutTranscript {
	const wordIds = tokens.map((_, index) => `word_${index + 1}`);
	return {
		assetId: "asset_tokens",
		language,
		segments: [
			{
				id: "segment_tokens",
				kind: "speech",
				startSec: 0,
				endSec: tokens.length,
				text: tokens.join(" "),
				wordIds,
			},
			{
				id: "segment_other",
				kind: "speech",
				startSec: 20,
				endSec: 21,
				text: "other",
				wordIds: ["word_other"],
			},
		],
		words: [
			...tokens.map((text, index) => ({
				id: wordIds[index],
				segmentId: "segment_tokens",
				startSec: index,
				endSec: index + 1,
				text,
			})),
			{
				id: "word_other",
				segmentId: "segment_other",
				startSec: 20,
				endSec: 21,
				text: "other",
			},
		],
	};
}

describe("setWordText", () => {
	it("immutably updates the exact word and rebuilds only its owning segment", () => {
		const transcript = fixture();
		const originalSnapshot = structuredClone(transcript);
		const originalTarget = transcript.words.find((word) => word.id === "word_2");
		const originalOtherWord = transcript.words.find((word) => word.id === "word_4");
		const originalOtherSegment = transcript.segments[1];

		const result = setWordText(transcript, "word_2", "prefer");

		expect(result).not.toBe(transcript);
		expect(result.words.map((word) => word.id)).toEqual(transcript.words.map((word) => word.id));
		expect(result.segments.map((segment) => segment.id)).toEqual(
			transcript.segments.map((segment) => segment.id),
		);
		// The provenance pair rides along with the new text — see "setWordText
		// provenance" below for the rules it follows.
		expect(result.words.find((word) => word.id === "word_2")).toEqual({
			...originalTarget,
			text: "prefer",
			originalText: "use",
			source: "user",
		});
		expect(result.segments[0]).toEqual({
			...transcript.segments[0],
			text: "I prefer OpenScreen",
		});
		for (const originalWord of transcript.words) {
			if (originalWord.id !== "word_2") {
				expect(result.words.find((word) => word.id === originalWord.id)).toBe(originalWord);
			}
		}
		expect(result.words.find((word) => word.id === "word_4")).toBe(originalOtherWord);
		expect(result.segments[1]).toBe(originalOtherSegment);
		expect(result.assetId).toBe("asset_1");
		expect(result.language).toBe("en");
		expect(result.sourceDslPath).toBe("transcript.dsl");
		expect(result.sourceJsonPath).toBe("transcript.json");
		expect(transcript).toEqual(originalSnapshot);
	});

	it("uses segment.wordIds order even when transcript.words is shuffled", () => {
		const result = setWordText(fixture(), "word_3", "Studio");

		expect(result.segments[0].text).toBe("I use Studio");
		expect(result.words.map((word) => word.id)).toEqual([
			"word_3",
			"word_1",
			"word_5",
			"word_2",
			"word_4",
		]);
	});

	it("joins English words with one space", () => {
		const result = setWordText(
			transcriptForTokens("en", ["I", "use", "OpenScreen"]),
			"word_2",
			"prefer",
		);

		expect(result.segments[0].text).toBe("I prefer OpenScreen");
	});

	it("preserves the passed word text exactly while trimming its segment contribution", () => {
		const result = setWordText(fixture(), "word_2", "  prefer  ");

		expect(result.words.find((word) => word.id === "word_2")?.text).toBe("  prefer  ");
		expect(result.segments[0].text).toBe("I prefer OpenScreen");
	});

	it.each([
		"zh",
		"zh-CN",
		"zh-TW",
		"ZH-cn",
		"auto",
		"yue",
	])("does not add artificial spaces between adjacent Chinese content for %s", (language) => {
		const result = setWordText(transcriptForTokens(language, ["你", "好", "世界"]), "word_2", "们");

		expect(result.segments[0].text).toBe("你们世界");
	});

	it("does not add a space after a non-BMP Han word (edge read by code point)", () => {
		const result = setWordText(transcriptForTokens("zh", ["\u{20000}", "好"]), "word_2", "世界");

		expect(result.segments[0].text).toBe("\u{20000}世界");
	});

	it("does not add a space before a token starting with a non-BMP Han character", () => {
		const result = setWordText(
			transcriptForTokens("zh", ["好", "\u{20000}"]),
			"word_2",
			"\u{20000}",
		);

		expect(result.segments[0].text).toBe("好\u{20000}");
	});

	it.each([
		"ja",
		"ja-JP",
		"JA-jp",
	])("does not add artificial spaces between adjacent Japanese content for %s", (language) => {
		const result = setWordText(
			transcriptForTokens(language, ["私", "は", "テスト", "です"]),
			"word_3",
			"開発者",
		);

		expect(result.segments[0].text).toBe("私は開発者です");
	});

	it("does not add a space after Chinese closing punctuation between CJK tokens", () => {
		const result = setWordText(transcriptForTokens("zh-CN", ["你好，", "世"]), "word_2", "世界");

		expect(result.segments[0].text).toBe("你好，世界");
	});

	it("does not add a space after Japanese closing punctuation between CJK tokens", () => {
		const result = setWordText(
			transcriptForTokens("ja-JP", ["これは。", "試験"]),
			"word_2",
			"テスト",
		);

		expect(result.segments[0].text).toBe("これは。テスト");
	});

	it("keeps readable boundaries in mixed CJK and Latin content", () => {
		const result = setWordText(
			transcriptForTokens("zh-CN", ["我们用", "GitHub", "Action", "部署"]),
			"word_3",
			"Actions",
		);

		expect(result.segments[0].text).toBe("我们用 GitHub Actions 部署");
	});

	it("does not put spaces before common closing punctuation", () => {
		const result = setWordText(
			transcriptForTokens("en", ["Hello", ",", "world", "?"]),
			"word_4",
			"!",
		);

		expect(result.segments[0].text).toBe("Hello, world!");
	});

	it("does not put spaces immediately after common opening punctuation", () => {
		const result = setWordText(transcriptForTokens("en", ["(", "hello", ")"]), "word_2", "world");

		expect(result.segments[0].text).toBe("(world)");
	});

	it.each([
		{ tokens: ["I", "use", "OpenScreen"], targetId: "word_2", expected: "I OpenScreen" },
		{ tokens: ["I", "use", "OpenScreen"], targetId: "word_1", expected: "use OpenScreen" },
		{ tokens: ["I", "use", "OpenScreen"], targetId: "word_3", expected: "I use" },
	])("keeps the emptied word but creates no duplicate or edge whitespace", ({
		tokens,
		targetId,
		expected,
	}) => {
		const result = setWordText(transcriptForTokens("en", tokens), targetId, "");

		expect(result.words.find((word) => word.id === targetId)?.text).toBe("");
		expect(result.segments[0].text).toBe(expected);
	});

	it.each(["missing_word", "silence_1"])("rejects non-document word ID %s", (wordId) => {
		expect(() => setWordText(fixture(), wordId, "replacement")).toThrowError(wordId);
	});

	it("rejects a target whose owning segment is missing", () => {
		const transcript = fixture();
		const target = transcript.words.find((word) => word.id === "word_2");
		if (!target) throw new Error("fixture target missing");
		target.segmentId = "segment_missing";

		expect(() => setWordText(transcript, "word_2", "replacement")).toThrowError(
			/word_2.*segment_missing|segment_missing.*word_2/,
		);
	});

	it("rejects an owning segment that references a missing word", () => {
		const transcript = fixture();
		transcript.segments[0].wordIds.splice(1, 0, "word_missing");

		expect(() => setWordText(transcript, "word_2", "replacement")).toThrowError(
			/segment_1.*word_missing|word_missing.*segment_1/,
		);
	});

	it("rejects an owning segment that references a word owned by another segment", () => {
		const transcript = fixture();
		transcript.segments[0].wordIds.push("word_4");

		expect(() => setWordText(transcript, "word_2", "replacement")).toThrowError(
			/segment_1.*word_4.*segment_2/,
		);
	});

	it("rejects an owning segment that omits the target word", () => {
		const transcript = fixture();
		transcript.segments[0].wordIds = ["word_1", "word_3"];

		expect(() => setWordText(transcript, "word_2", "replacement")).toThrowError(
			/segment_1.*word_2|word_2.*segment_1/,
		);
	});
});

// ─── Provenance ──────────────────────────────────────────────────
// Every field below is what makes a correction survivable: revertible by the
// user, and carryable across a re-transcription. Without them a corrected word
// is indistinguishable from a transcribed one the moment it is written.

describe("setWordText provenance", () => {
	it("records the transcriber's text the first time a word is rewritten", () => {
		const word = setWordText(fixture(), "word_3", "OpenScreenApp").words.find(
			(w) => w.id === "word_3",
		);
		expect(word).toMatchObject({
			text: "OpenScreenApp",
			originalText: "OpenScreen",
			source: "user",
		});
	});

	it("keeps the FIRST original across later edits, so revert reaches the transcriber's text", () => {
		const once = setWordText(fixture(), "word_3", "OpenScreenApp");
		const twice = setWordText(once, "word_3", "OpenScreen Studio");
		expect(twice.words.find((w) => w.id === "word_3")).toMatchObject({
			text: "OpenScreen Studio",
			originalText: "OpenScreen",
		});
	});

	it("clears the markers when the original is typed back — that round trip IS the revert", () => {
		const edited = setWordText(fixture(), "word_3", "OpenScreenApp");
		const reverted = setWordText(edited, "word_3", "OpenScreen");
		const word = reverted.words.find((w) => w.id === "word_3");
		expect(word?.text).toBe("OpenScreen");
		expect(word).not.toHaveProperty("originalText");
		expect(word).not.toHaveProperty("source");
	});

	it("leaves a synthesized word synthesized — it has no transcribed text to revert to", () => {
		const base = fixture();
		const synth: AxcutTranscript = {
			...base,
			words: base.words.map((w) =>
				w.id === "word_3" ? { ...w, source: "synth" as const, text: "spoken" } : w,
			),
		};
		const word = setWordText(synth, "word_3", "rewritten").words.find((w) => w.id === "word_3");
		expect(word).toMatchObject({ text: "rewritten", source: "synth" });
		expect(word).not.toHaveProperty("originalText");
	});

	it("does not mark the untouched words", () => {
		const result = setWordText(fixture(), "word_3", "OpenScreenApp");
		for (const word of result.words.filter((w) => w.id !== "word_3")) {
			expect(word).not.toHaveProperty("source");
		}
	});
});

// ─── Document-level write ────────────────────────────────────────
// The document carries the transcript twice. A word edit that writes only one
// copy leaves the legacy mirror serving pre-edit text forever — the failure that
// closed the standalone Python editor (#469).

function makeDoc(primaryAssetId = "asset_1") {
	const base = createEmptyDocument({ title: "Test", projectId: "proj_transcript" });
	return withTranscript({ ...base, project: { ...base.project, primaryAssetId } }, fixture());
}

describe("setWordText and a script fix", () => {
	const fixed = (): AxcutTranscript => ({
		...fixture(),
		words: fixture().words.map((w) =>
			w.id === "word_3"
				? { ...w, text: "OpenScreen!", originalText: "OpenScreen", source: "user", fix: "script" }
				: w,
		),
	});

	it("drops the fix when the user rewrites the word: it is his own text now", () => {
		const after = setWordText(fixed(), "word_3", "Open Screen");
		const word = after.words.find((w) => w.id === "word_3");
		expect(word).toMatchObject({ text: "Open Screen", originalText: "OpenScreen", source: "user" });
		expect(word).not.toHaveProperty("fix");
	});

	it("drops the fix when the text is put back to what was heard", () => {
		const word = setWordText(fixed(), "word_3", "OpenScreen").words.find((w) => w.id === "word_3");
		expect(word).toMatchObject({ text: "OpenScreen" });
		expect(word).not.toHaveProperty("fix");
		expect(word).not.toHaveProperty("source");
		expect(word).not.toHaveProperty("originalText");
	});

	it("drops it from a synthesized word too", () => {
		const transcript: AxcutTranscript = {
			...fixture(),
			words: fixture().words.map((w) =>
				w.id === "word_3" ? { ...w, source: "synth", fix: "script" } : w,
			),
		};
		const word = setWordText(transcript, "word_3", "x").words.find((w) => w.id === "word_3");
		expect(word).toMatchObject({ text: "x", source: "synth" });
		expect(word).not.toHaveProperty("fix");
	});

	it("leaves the fix of every other word alone", () => {
		const transcript: AxcutTranscript = {
			...fixed(),
			words: fixed().words.map((w) => (w.id === "word_1" ? { ...w, fix: "script" } : w)),
		};
		const after = setWordText(transcript, "word_3", "x");
		expect(after.words.find((w) => w.id === "word_1")?.fix).toBe("script");
	});

	it("keeps the caption flags of a word whose fix it drops", () => {
		const transcript: AxcutTranscript = {
			...fixed(),
			words: fixed().words.map((w) =>
				w.id === "word_3" ? { ...w, caption: { noBreak: true } } : w,
			),
		};
		const word = setWordText(transcript, "word_3", "x").words.find((w) => w.id === "word_3");
		expect(word?.caption).toEqual({ noBreak: true });
	});
});

describe("applyScriptEdits", () => {
	const wordById = (transcript: AxcutTranscript, id: string): AxcutWord => {
		const found = transcript.words.find((w) => w.id === id);
		if (!found) throw new Error(`no word ${id}`);
		return found;
	};

	it("sets the text through setWordText and marks the word as fixed by the script", () => {
		const after = applyScriptEdits(fixture(), [{ wordId: "word_3", text: "Open Screen" }]);
		expect(wordById(after, "word_3")).toMatchObject({
			text: "Open Screen",
			originalText: "OpenScreen",
			source: "user",
			fix: "script",
		});
		// The segment text follows, as it does for any rewrite.
		expect(after.segments[0]?.text).toBe("I use Open Screen");
	});

	it("changes no time and no count, and no word it was not given", () => {
		const before = fixture();
		const after = applyScriptEdits(before, [
			{ wordId: "word_3", text: "Open Screen" },
			{ wordId: "word_1", text: "Eye" },
		]);
		expect(after.words.map((w) => [w.id, w.startSec, w.endSec])).toEqual(
			before.words.map((w) => [w.id, w.startSec, w.endSec]),
		);
		expect(wordById(after, "word_2")).toBe(wordById(before, "word_2"));
		expect(wordById(after, "word_4")).toBe(wordById(before, "word_4"));
	});

	it("hides a word when the text is empty, and leaves its text, its source and its fix alone", () => {
		const after = applyScriptEdits(fixture(), [{ wordId: "word_2", text: "" }]);
		const word = wordById(after, "word_2");
		expect(word).toMatchObject({ text: "use", caption: { hidden: true } });
		expect(word).not.toHaveProperty("fix");
		expect(word).not.toHaveProperty("source");
		expect(word).not.toHaveProperty("originalText");
		expect(after.segments[0]?.text).toBe("I use OpenScreen");
	});

	it("keeps the flags a hidden word already has", () => {
		const before: AxcutTranscript = {
			...fixture(),
			words: fixture().words.map((w) =>
				w.id === "word_2" ? { ...w, caption: { breakAfter: true } } : w,
			),
		};
		const after = applyScriptEdits(before, [{ wordId: "word_2", text: "" }]);
		expect(wordById(after, "word_2").caption).toEqual({ breakAfter: true, hidden: true });
	});

	it("returns the very same transcript when no edit changes anything", () => {
		const hiddenAlready: AxcutTranscript = {
			...fixture(),
			words: fixture().words.map((w) =>
				w.id === "word_2" ? { ...w, caption: { hidden: true } } : w,
			),
		};
		expect(applyScriptEdits(hiddenAlready, [])).toBe(hiddenAlready);
		expect(applyScriptEdits(hiddenAlready, [{ wordId: "word_2", text: "" }])).toBe(hiddenAlready);
		// A text that is the word's own already is nothing to correct.
		expect(applyScriptEdits(hiddenAlready, [{ wordId: "word_1", text: "I" }])).toBe(hiddenAlready);
	});

	it("does not call it a fix when the script says what was heard in the first place", () => {
		const once = applyScriptEdits(fixture(), [{ wordId: "word_3", text: "Open Screen" }]);
		const back = applyScriptEdits(once, [{ wordId: "word_3", text: "OpenScreen" }]);
		const word = wordById(back, "word_3");
		expect(word.text).toBe("OpenScreen");
		expect(word).not.toHaveProperty("fix");
		expect(word).not.toHaveProperty("source");
		expect(word).not.toHaveProperty("originalText");
	});

	it("keeps the first thing heard through a second script edit", () => {
		const once = applyScriptEdits(fixture(), [{ wordId: "word_3", text: "Open Screen" }]);
		const twice = applyScriptEdits(once, [{ wordId: "word_3", text: "OpenScreenApp" }]);
		expect(wordById(twice, "word_3")).toMatchObject({
			text: "OpenScreenApp",
			originalText: "OpenScreen",
			fix: "script",
		});
	});

	it("takes the fix back when the user then rewrites the word by hand", () => {
		const once = applyScriptEdits(fixture(), [{ wordId: "word_3", text: "Open Screen" }]);
		const typed = setWordText(once, "word_3", "Open-Screen");
		expect(wordById(typed, "word_3")).toMatchObject({ text: "Open-Screen", source: "user" });
		expect(wordById(typed, "word_3")).not.toHaveProperty("fix");
	});

	it("says which word it could not find", () => {
		expect(() => applyScriptEdits(fixture(), [{ wordId: "nope", text: "x" }])).toThrow(/nope/);
		expect(() => applyScriptEdits(fixture(), [{ wordId: "nope", text: "" }])).toThrow(/nope/);
	});

	it("does not touch the transcript it was given", () => {
		const before = fixture();
		const snapshot = JSON.stringify(before);
		applyScriptEdits(before, [
			{ wordId: "word_3", text: "Open Screen" },
			{ wordId: "word_2", text: "" },
		]);
		expect(JSON.stringify(before)).toBe(snapshot);
	});
});

describe("setDocumentWordText", () => {
	it("writes BOTH the per-asset transcript and the legacy mirror", () => {
		const result = setDocumentWordText(makeDoc(), "asset_1", "word_3", "OpenScreenApp");
		const stored = result.transcripts.find((t) => t.assetId === "asset_1");
		expect(stored?.words.find((w) => w.id === "word_3")?.text).toBe("OpenScreenApp");
		expect(result.transcript?.words.find((w) => w.id === "word_3")?.text).toBe("OpenScreenApp");
		expect(result.transcript).toBe(stored);
	});

	it("leaves the mirror alone when the edited asset is not the primary one", () => {
		const doc = makeDoc("asset_other");
		const result = setDocumentWordText(doc, "asset_1", "word_3", "OpenScreenApp");
		expect(result.transcript).toBe(doc.transcript);
		expect(result.transcripts.find((t) => t.assetId === "asset_1")?.words).not.toBe(
			doc.transcripts.find((t) => t.assetId === "asset_1")?.words,
		);
	});

	it("rejects an asset with no transcript rather than writing a second one", () => {
		expect(() => setDocumentWordText(makeDoc(), "asset_missing", "word_3", "x")).toThrow(
			/no transcript/,
		);
	});

	it("keeps the input document untouched", () => {
		const doc = makeDoc();
		const before = JSON.stringify(doc);
		setDocumentWordText(doc, "asset_1", "word_3", "OpenScreenApp");
		expect(JSON.stringify(doc)).toBe(before);
	});
});

// ─── Carry-over across a re-transcription ────────────────────────

function retranscribed(
	words: Array<[string, string, number, number]>,
	language = "en",
): AxcutTranscript {
	return {
		assetId: "asset_1",
		language,
		segments: [
			{
				id: "segment_1",
				kind: "speech",
				startSec: words[0][2],
				endSec: words[words.length - 1][3],
				text: words.map(([, text]) => text).join(" "),
				wordIds: words.map(([id]) => id),
			},
		],
		words: words.map(([id, text, startSec, endSec]) => ({
			id,
			segmentId: "segment_1",
			startSec,
			endSec,
			text,
		})),
	};
}

/** The transcript with `patch` laid over one word, the way a caption edit or a fix would. */
function withWordPatch(
	transcript: AxcutTranscript,
	wordId: string,
	patch: Partial<AxcutWord>,
): AxcutTranscript {
	return {
		...transcript,
		words: transcript.words.map((w) => (w.id === wordId ? { ...w, ...patch } : w)),
	};
}

const wordOf = (transcript: AxcutTranscript, id: string): AxcutWord => {
	const word = transcript.words.find((w) => w.id === id);
	if (!word) throw new Error(`no word ${id}`);
	return word;
};

describe("carryOverWordEdits", () => {
	const corrected = () => setWordText(fixture(), "word_3", "OpenScreenApp");

	it("re-applies a correction when the run repeats the same mistake at the same moment", () => {
		const next = retranscribed([
			["w1", "I", 1, 2],
			["w2", "use", 2, 3],
			["w3", "OpenScreen", 3.1, 3.9],
		]);
		const result = carryOverWordEdits(corrected(), next);
		expect(result.carried).toBe(1);
		expect(result.dropped).toBe(0);
		expect(result.transcript.words.find((w) => w.id === "w3")).toMatchObject({
			text: "OpenScreenApp",
			originalText: "OpenScreen",
			source: "user",
		});
		// The segment text is rebuilt too, so the captions follow.
		expect(result.transcript.segments[0].text).toBe("I use OpenScreenApp");
	});

	// The two strict-rule tests from before the language rule, unchanged: both still hold.
	it("drops the correction when the same word lands somewhere else entirely", () => {
		const next = retranscribed([["w3", "OpenScreen", 40, 41]]);
		expect(carryOverWordEdits(corrected(), next)).toMatchObject({ carried: 0, dropped: 1 });
	});

	it("never lands two corrections on the same new word", () => {
		// Both corrections have the SAME original text and both spans overlap the one
		// word the new run produced. Without the claim, the second would overwrite the
		// first and the count would claim two were saved.
		const previous = setWordText(
			setWordText(
				retranscribed([
					["p1", "the", 1, 2],
					["p2", "the", 2, 3],
				]),
				"p1",
				"a",
			),
			"p2",
			"an",
		);
		const result = carryOverWordEdits(previous, retranscribed([["w1", "the", 1, 3]]));
		expect(result).toMatchObject({ carried: 1, dropped: 1 });
		expect(result.transcript.words[0].text).toBe("a");
	});

	describe("in the same language", () => {
		it("carries a correction to the word with the largest overlap, even when the run heard something else", () => {
			// The old word sat at 3-4. The new run split it in two: "Open" overlaps 0.3 s of
			// it, "Screen" 0.7 s. The correction lands on the one that fills most of the span.
			const next = retranscribed([
				["w1", "Open", 3, 3.3],
				["w2", "Screen", 3.3, 4],
			]);
			const result = carryOverWordEdits(corrected(), next);
			expect(result).toMatchObject({ carried: 1, dropped: 0, flagsCarried: 0, flagsDropped: 0 });
			expect(wordOf(result.transcript, "w2")).toMatchObject({
				text: "OpenScreenApp",
				originalText: "Screen",
				source: "user",
			});
			expect(wordOf(result.transcript, "w1")).not.toHaveProperty("source");
			expect(result.transcript.segments[0].text).toBe("Open OpenScreenApp");
		});

		it("drops the correction when no new word overlaps its moment at all", () => {
			const next = retranscribed([["w3", "OpenScreen", 40, 41]]);
			const result = carryOverWordEdits(corrected(), next);
			expect(result).toMatchObject({ carried: 0, dropped: 1, flagsCarried: 0, flagsDropped: 0 });
			expect(result.transcript).toBe(next);
		});

		it("does not count a word that only touches the old one as overlapping", () => {
			// The old word is 3-4; the new one starts exactly where it ends.
			const next = retranscribed([["w1", "OpenScreen", 4, 5]]);
			const result = carryOverWordEdits(corrected(), next);
			expect(result).toMatchObject({ carried: 0, dropped: 1 });
			expect(result.transcript).toBe(next);
		});

		it("gives a tie to the earlier new word, whatever order the array lists them in", () => {
			// The old word is 1-2. Each new word overlaps it by exactly 0.5 s.
			const previous = withWordPatch(retranscribed([["p1", "x", 1, 2]]), "p1", {
				text: "X",
				originalText: "x",
				source: "user",
			});
			const next = retranscribed([
				["late", "b", 1.5, 2.5],
				["early", "a", 0.5, 1.5],
			]);
			const result = carryOverWordEdits(previous, next);
			expect(wordOf(result.transcript, "early").text).toBe("X");
			expect(wordOf(result.transcript, "late").text).toBe("b");
		});

		it("never lands two corrections on the same new word, whatever the run heard", () => {
			// The two corrections want the very same word. The earlier one in time takes it,
			// the other is dropped and counted.
			const previous = setWordText(
				setWordText(
					retranscribed([
						["p1", "foo", 1, 2],
						["p2", "bar", 2, 3],
					]),
					"p1",
					"A",
				),
				"p2",
				"B",
			);
			const result = carryOverWordEdits(previous, retranscribed([["w1", "baz", 1, 3]]));
			expect(result).toMatchObject({ carried: 1, dropped: 1 });
			expect(wordOf(result.transcript, "w1")).toMatchObject({ text: "A", originalText: "baz" });
		});

		it("lets a later correction take the next-best word when the best one is claimed", () => {
			const previous = setWordText(
				setWordText(
					retranscribed([
						["p1", "foo", 1, 2],
						["p2", "bar", 2, 3],
					]),
					"p1",
					"A",
				),
				"p2",
				"B",
			);
			// p1 overlaps only w1 (0.5 s). p2 overlaps w1 (0.5 s) and w2 (0.5 s): w1 is taken,
			// so p2 goes to w2.
			const next = retranscribed([
				["w1", "x", 1.5, 2.5],
				["w2", "y", 2.5, 3.5],
			]);
			const result = carryOverWordEdits(previous, next);
			expect(result).toMatchObject({ carried: 2, dropped: 0 });
			expect(wordOf(result.transcript, "w1").text).toBe("A");
			expect(wordOf(result.transcript, "w2").text).toBe("B");
		});

		it("walks the previous words in time order, however the array lists them", () => {
			const base = setWordText(
				setWordText(
					retranscribed([
						["p1", "foo", 1, 2],
						["p2", "bar", 2, 3],
					]),
					"p1",
					"A",
				),
				"p2",
				"B",
			);
			// Same transcript, words listed back to front.
			const previous = { ...base, words: [...base.words].reverse() };
			const result = carryOverWordEdits(previous, retranscribed([["w1", "baz", 1, 3]]));
			expect(wordOf(result.transcript, "w1").text).toBe("A");
		});

		describe("how much of the word it has to overlap", () => {
			// The old word is "OpenScreen", corrected, at 3-4 (1 s). A new word is taken only when the two
			// overlap by at least 40% of the SHORTER of the two.
			it("does not land on a neighbour that only grazes the old word", () => {
				// 0.1 s of a 1 s word is 10%: another word, not this one.
				const next = retranscribed([["w1", "Open", 2, 3.1]]);
				const result = carryOverWordEdits(corrected(), next);
				expect(result).toMatchObject({ carried: 0, dropped: 1, flagsCarried: 0, flagsDropped: 0 });
				expect(result.transcript).toBe(next);
			});

			it("holds the flags to the same rule", () => {
				const previous = withWordPatch(fixture(), "word_3", { caption: { hidden: true } });
				const next = retranscribed([["w1", "Open", 2, 3.1]]);
				const result = carryOverWordEdits(previous, next);
				expect(result).toMatchObject({ flagsCarried: 0, flagsDropped: 1 });
				expect(result.transcript).toBe(next);
			});

			it("takes a short word wholly inside the old one over a longer neighbour that overlaps it more but grazes it", () => {
				// w1 overlaps 0.3 s of the old word (30% of the shorter, the old one): out. w2 overlaps 0.1 s,
				// all of itself: in.
				const next = retranscribed([
					["w1", "Open", 2, 3.3],
					["w2", "Sc", 3.3, 3.4],
				]);
				const result = carryOverWordEdits(corrected(), next);
				expect(result).toMatchObject({ carried: 1, dropped: 0 });
				expect(wordOf(result.transcript, "w2")).toMatchObject({ text: "OpenScreenApp" });
				expect(wordOf(result.transcript, "w1")).not.toHaveProperty("source");
			});

			it("takes a word that overlaps exactly 40% of the shorter one", () => {
				// 3.6-4 is 0.4 of the old word's 1 s, and the new word (3.6-5) is longer.
				const next = retranscribed([["w1", "OpenScreen", 3.6, 5]]);
				expect(carryOverWordEdits(corrected(), next)).toMatchObject({ carried: 1, dropped: 0 });
			});

			it("does not take a word that overlaps just under 40% of the shorter one", () => {
				const next = retranscribed([["w1", "OpenScreen", 3.61, 5]]);
				expect(carryOverWordEdits(corrected(), next)).toMatchObject({ carried: 0, dropped: 1 });
			});

			it("measures against the new word when that one is the shorter", () => {
				// The new word is 0.1 s long and sits wholly inside the old one: 100% of the shorter.
				const next = retranscribed([["w1", "Screen", 3.45, 3.55]]);
				expect(carryOverWordEdits(corrected(), next)).toMatchObject({ carried: 1, dropped: 0 });
			});

			it("still carries a word the new run heard about 50 ms later", () => {
				// A long word and a short one, both shifted: 0.35/0.4 and 0.05/0.1 of the shorter.
				const previous = withWordPatch(
					setWordText(
						retranscribed([
							["p1", "OpenScreen", 3, 3.4],
							["p2", "ok", 4, 4.1],
						]),
						"p1",
						"OpenScreenApp",
					),
					"p2",
					{ caption: { breakAfter: true } },
				);
				const next = retranscribed([
					["w1", "OpenScreen", 3.05, 3.45],
					["w2", "ok", 4.05, 4.15],
				]);
				const result = carryOverWordEdits(previous, next);
				expect(result).toMatchObject({ carried: 1, dropped: 0, flagsCarried: 1, flagsDropped: 0 });
				expect(wordOf(result.transcript, "w1").text).toBe("OpenScreenApp");
				expect(wordOf(result.transcript, "w2").caption).toEqual({ breakAfter: true });
			});

			it("hands a merged pair (two old words inside one new word) to the first, and counts the second", () => {
				// The new run heard "ab" where the previous one had "a" and "b": both overlap it fully, the
				// earlier takes it and the other has nowhere to go.
				const previous = withWordPatch(
					setWordText(
						retranscribed([
							["p1", "a", 1, 1.2],
							["p2", "b", 1.2, 1.4],
						]),
						"p1",
						"A",
					),
					"p2",
					{ caption: { hidden: true } },
				);
				const result = carryOverWordEdits(previous, retranscribed([["w1", "ab", 1, 2]]));
				expect(result).toMatchObject({ carried: 1, dropped: 0, flagsCarried: 0, flagsDropped: 1 });
				expect(wordOf(result.transcript, "w1")).toMatchObject({ text: "A", originalText: "ab" });
			});

			it("counts a merged pair of corrections: the first lands, the second is dropped", () => {
				const previous = setWordText(
					setWordText(
						retranscribed([
							["p1", "a", 1, 1.2],
							["p2", "b", 1.2, 1.4],
						]),
						"p1",
						"A",
					),
					"p2",
					"B",
				);
				const result = carryOverWordEdits(previous, retranscribed([["w1", "ab", 1, 2]]));
				expect(result).toMatchObject({ carried: 1, dropped: 1 });
				expect(wordOf(result.transcript, "w1").text).toBe("A");
			});
		});

		it("keeps the text it was told even when the new run heard that very text", () => {
			// The new run now says "OpenScreenApp" by itself: carrying is a no-op that still
			// counts as kept, and the word is not flagged as corrected.
			const next = retranscribed([["w1", "OpenScreenApp", 3, 4]]);
			const result = carryOverWordEdits(corrected(), next);
			expect(result).toMatchObject({ carried: 1, dropped: 0 });
			expect(wordOf(result.transcript, "w1")).toMatchObject({ text: "OpenScreenApp" });
			expect(wordOf(result.transcript, "w1")).not.toHaveProperty("source");
		});
	});

	describe("when the language is unknown", () => {
		it.each([
			["the previous run", "auto", "fr"],
			["the new run", "fr", "auto"],
		])("treats %s being auto as the same language", (_who, was, now) => {
			const previous = { ...corrected(), language: was };
			const next = retranscribed([["w1", "Open Screen", 3, 4]], now);
			const result = carryOverWordEdits(previous, next);
			expect(result).toMatchObject({ carried: 1, dropped: 0 });
			expect(wordOf(result.transcript, "w1").text).toBe("OpenScreenApp");
		});
	});

	describe("in another language", () => {
		it("drops the correction when the run heard something else there", () => {
			const previous = { ...corrected(), language: "fr" };
			const next = retranscribed([["w3", "Open Screen", 3, 4]], "es");
			const result = carryOverWordEdits(previous, next);
			expect(result).toMatchObject({ carried: 0, dropped: 1 });
			// Nothing French is stamped onto a Spanish word.
			expect(result.transcript).toBe(next);
		});

		it("still carries it when the run heard the very same word at the same moment", () => {
			const previous = { ...corrected(), language: "fr" };
			const next = retranscribed([["w3", "OpenScreen", 3.1, 3.9]], "es");
			const result = carryOverWordEdits(previous, next);
			expect(result).toMatchObject({ carried: 1, dropped: 0 });
			expect(wordOf(result.transcript, "w3")).toMatchObject({
				text: "OpenScreenApp",
				originalText: "OpenScreen",
			});
		});

		it("drops the correction when the same word lands somewhere else entirely", () => {
			const previous = { ...corrected(), language: "fr" };
			const next = retranscribed([["w3", "OpenScreen", 40, 41]], "es");
			expect(carryOverWordEdits(previous, next)).toMatchObject({ carried: 0, dropped: 1 });
		});

		it("holds caption flags to the same rule: a word it did not hear again loses them", () => {
			const previous = withWordPatch({ ...fixture(), language: "fr" }, "word_3", {
				caption: { hidden: true },
			});
			const heardElse = retranscribed([["w3", "otra", 3, 4]], "es");
			expect(carryOverWordEdits(previous, heardElse)).toMatchObject({
				flagsCarried: 0,
				flagsDropped: 1,
			});
			const heardSame = retranscribed([["w3", "OpenScreen", 3, 4]], "es");
			const result = carryOverWordEdits(previous, heardSame);
			expect(result).toMatchObject({ flagsCarried: 1, flagsDropped: 0 });
			expect(wordOf(result.transcript, "w3").caption).toEqual({ hidden: true });
		});
	});

	describe("caption flags and script fixes", () => {
		const flagged = () =>
			withWordPatch(fixture(), "word_2", { caption: { breakAfter: true, noBreak: true } });

		it("carries the flags to the word with the largest overlap, leaving its text alone", () => {
			const next = retranscribed([
				["w1", "yes", 1.9, 2.2],
				["w2", "use", 2.2, 3],
			]);
			const result = carryOverWordEdits(flagged(), next);
			expect(result).toMatchObject({ carried: 0, dropped: 0, flagsCarried: 1, flagsDropped: 0 });
			expect(wordOf(result.transcript, "w2")).toMatchObject({
				text: "use",
				caption: { breakAfter: true, noBreak: true },
			});
			expect(wordOf(result.transcript, "w2")).not.toHaveProperty("source");
			expect(wordOf(result.transcript, "w1")).not.toHaveProperty("caption");
		});

		it("carries a script fix, and the flags with it, to one word", () => {
			const previous = withWordPatch(corrected(), "word_3", {
				caption: { hidden: true },
				fix: "script",
			});
			const next = retranscribed([["w1", "Open Screen", 3, 4]]);
			const result = carryOverWordEdits(previous, next);
			expect(result).toMatchObject({ carried: 1, dropped: 0, flagsCarried: 1, flagsDropped: 0 });
			expect(wordOf(result.transcript, "w1")).toMatchObject({
				text: "OpenScreenApp",
				originalText: "Open Screen",
				source: "user",
				caption: { hidden: true },
				fix: "script",
			});
		});

		it("carries a fix that stands alone", () => {
			const previous = withWordPatch(fixture(), "word_1", { fix: "script" });
			const result = carryOverWordEdits(previous, retranscribed([["w1", "eye", 1, 2]]));
			expect(result).toMatchObject({ carried: 0, flagsCarried: 1, flagsDropped: 0 });
			expect(wordOf(result.transcript, "w1")).toMatchObject({ text: "eye", fix: "script" });
		});

		it("counts a flagged word nothing overlaps in flagsDropped, not in dropped", () => {
			const next = retranscribed([["w1", "elsewhere", 40, 41]]);
			const result = carryOverWordEdits(flagged(), next);
			expect(result).toMatchObject({ carried: 0, dropped: 0, flagsCarried: 0, flagsDropped: 1 });
			expect(result.transcript).toBe(next);
		});

		it("counts a word that is both corrected and flagged in both pairs", () => {
			const previous = withWordPatch(corrected(), "word_3", { caption: { hidden: true } });
			const next = retranscribed([["w1", "elsewhere", 40, 41]]);
			expect(carryOverWordEdits(previous, next)).toMatchObject({
				carried: 0,
				dropped: 1,
				flagsCarried: 0,
				flagsDropped: 1,
			});
		});

		it("lets a flagged word and a corrected word each keep their own target", () => {
			const previous = withWordPatch(corrected(), "word_1", { caption: { breakAfter: true } });
			const next = retranscribed([
				["w1", "I", 1, 2],
				["w3", "OpenScreen", 3, 4],
			]);
			const result = carryOverWordEdits(previous, next);
			expect(result).toMatchObject({ carried: 1, dropped: 0, flagsCarried: 1, flagsDropped: 0 });
			expect(wordOf(result.transcript, "w1")).toMatchObject({ caption: { breakAfter: true } });
			expect(wordOf(result.transcript, "w3")).toMatchObject({ text: "OpenScreenApp" });
		});

		it("two flagged words claiming the same new word: the first wins, the second is dropped", () => {
			const base = retranscribed([
				["p1", "a", 1, 2],
				["p2", "b", 2, 3],
			]);
			const previous = withWordPatch(
				withWordPatch(base, "p1", { caption: { breakAfter: true } }),
				"p2",
				{
					caption: { hidden: true },
				},
			);
			const result = carryOverWordEdits(previous, retranscribed([["w1", "c", 1, 3]]));
			expect(result).toMatchObject({ flagsCarried: 1, flagsDropped: 1 });
			expect(wordOf(result.transcript, "w1").caption).toEqual({ breakAfter: true });
		});

		it("copies a flag only as true, and ignores a caption object that sets none", () => {
			const previous = withWordPatch(fixture(), "word_1", {
				// A hand-edited file can hold what the schema would refuse.
				caption: { breakAfter: true, hidden: false as unknown as true },
			});
			const result = carryOverWordEdits(previous, retranscribed([["w1", "I", 1, 2]]));
			expect(wordOf(result.transcript, "w1").caption).toEqual({ breakAfter: true });

			const empty = withWordPatch(fixture(), "word_1", { caption: {} });
			const next = retranscribed([["w1", "I", 1, 2]]);
			const none = carryOverWordEdits(empty, next);
			expect(none).toMatchObject({ flagsCarried: 0, flagsDropped: 0 });
			expect(none.transcript).toBe(next);
		});

		it("merges onto the flags the new word already has", () => {
			const previous = withWordPatch(fixture(), "word_1", { caption: { breakAfter: true } });
			const next = withWordPatch(retranscribed([["w1", "I", 1, 2]]), "w1", {
				caption: { noBreak: true },
			});
			const result = carryOverWordEdits(previous, next);
			expect(wordOf(result.transcript, "w1").caption).toEqual({ breakAfter: true, noBreak: true });
		});
	});

	describe("confidence", () => {
		it("always comes from the new run, never from the previous word", () => {
			const previous = withWordPatch(corrected(), "word_3", {
				confidence: 0.2,
				caption: { hidden: true },
			});
			const sure = withWordPatch(retranscribed([["w1", "Open Screen", 3, 4]]), "w1", {
				confidence: 0.9,
			});
			expect(wordOf(carryOverWordEdits(previous, sure).transcript, "w1").confidence).toBe(0.9);

			// The new run said nothing: the word has none, it does not inherit 0.2.
			const silent = retranscribed([["w1", "Open Screen", 3, 4]]);
			expect(wordOf(carryOverWordEdits(previous, silent).transcript, "w1")).not.toHaveProperty(
				"confidence",
			);
		});

		it("leaves a transcript the schema still accepts", () => {
			const previous = withWordPatch(corrected(), "word_3", {
				confidence: 0.2,
				caption: { breakAfter: true },
				fix: "script",
			});
			const next = withWordPatch(retranscribed([["w1", "Open Screen", 3, 4]]), "w1", {
				confidence: 1,
			});
			const { transcript } = carryOverWordEdits(previous, next);
			expect(() => transcriptSchema.parse(transcript)).not.toThrow();
		});
	});

	it("returns the new transcript untouched when nothing was ever corrected", () => {
		const next = retranscribed([["w1", "I", 1, 2]]);
		const result = carryOverWordEdits(fixture(), next);
		expect(result.transcript).toBe(next);
		expect(result).toMatchObject({ carried: 0, dropped: 0, flagsCarried: 0, flagsDropped: 0 });
	});

	it("handles a first-ever transcription (no previous transcript)", () => {
		const next = retranscribed([["w1", "I", 1, 2]]);
		expect(carryOverWordEdits(null, next).transcript).toBe(next);
	});
});

describe("applyTranscriptionResult", () => {
	function documentWith(...transcripts: AxcutTranscript[]): AxcutDocument {
		const base = createEmptyDocument({ title: "Test", projectId: "proj_carry" });
		const start: AxcutDocument = {
			...base,
			project: { ...base.project, primaryAssetId: "asset_1" },
		};
		return transcripts.reduce(
			(doc: AxcutDocument, transcript) => withTranscript(doc, transcript),
			start,
		);
	}

	it("carries the corrections and flags of that asset, and says what it could not keep", () => {
		const previous = withWordPatch(
			setWordText(
				retranscribed([
					["p1", "foo", 1, 2],
					["p2", "bar", 5, 6],
				]),
				"p1",
				"Foo",
			),
			"p2",
			{ caption: { breakAfter: true } },
		);
		const landed = applyTranscriptionResult(
			documentWith(previous),
			retranscribed([["w1", "fu", 1, 2]]),
		);
		expect(Object.keys(landed).sort()).toEqual([
			"document",
			"dropped",
			"emphasisDropped",
			"flagsDropped",
			"graphicsDropped",
		]);
		expect(landed.dropped).toBe(0);
		// p2 sat at 5-6 and nothing in the new run is there any more.
		expect(landed.flagsDropped).toBe(1);
		const stored = landed.document.transcripts.find((t) => t.assetId === "asset_1");
		expect(stored && wordOf(stored, "w1")).toMatchObject({ text: "Foo", originalText: "fu" });
		// The legacy mirror follows.
		expect(landed.document.transcript).toBe(stored);
	});

	describe("with a script", () => {
		const scripted = (
			script: Partial<{ captionScript: string; scenes: string[] }>,
		): AxcutDocument => {
			const base = documentWith();
			return {
				...base,
				project: {
					...base.project,
					...(script.captionScript !== undefined ? { captionScript: script.captionScript } : {}),
				},
				...(script.scenes
					? {
							script: {
								scenes: script.scenes.map((text, i) => ({ id: `s${i}`, name: `Scene ${i}`, text })),
							},
						}
					: {}),
			};
		};
		const heard = () =>
			retranscribed([
				["w1", "είμαι", 1, 2],
				["w2", "στο", 2, 3],
				["w3", "κατάστημα", 3, 4],
				["w4", "της", 4, 5],
				["w5", "κοσμοντάτα", 5, 6],
				["w6", "της", 6, 7],
				["w7", "αλλονίκη", 7, 8],
			]);
		const SCRIPT_LINE = "Είμαι στο κατάστημα της Cosmodata στη Θεσσαλονίκη.";
		const storedOf = (document: AxcutDocument): AxcutTranscript => {
			const found = document.transcripts.find((t) => t.assetId === "asset_1");
			if (!found) throw new Error("no transcript");
			return found;
		};

		it("matches the box's script after the carry-over", () => {
			const landed = applyTranscriptionResult(scripted({ captionScript: SCRIPT_LINE }), heard());
			const stored = storedOf(landed.document);
			expect(stored.words.map((w) => w.text)).toEqual([
				"Είμαι",
				"στο",
				"κατάστημα",
				"της",
				"Cosmodata",
				"στη",
				"Θεσσαλονίκη.",
			]);
			expect(wordOf(stored, "w5")).toMatchObject({
				fix: "script",
				source: "user",
				originalText: "κοσμοντάτα",
			});
			expect(wordOf(stored, "w2")).not.toHaveProperty("fix");
			expect(landed.document.transcript).toBe(stored);
		});

		it("matches the teleprompter's scenes too", () => {
			const landed = applyTranscriptionResult(scripted({ scenes: [SCRIPT_LINE] }), heard());
			expect(storedOf(landed.document).words[4]?.text).toBe("Cosmodata");
		});

		it("leaves the key words alone: they spell nothing out", () => {
			const landed = applyTranscriptionResult(
				scripted({ captionScript: "Cosmodata, Resolve" }),
				heard(),
			);
			expect(storedOf(landed.document).words.map((w) => w.text)).toEqual(
				heard().words.map((w) => w.text),
			);
		});

		it("does nothing without a script", () => {
			const next = heard();
			expect(storedOf(applyTranscriptionResult(documentWith(), next).document)).toBe(next);
		});

		it("lets a correction he carried over win, and matches a script fix again", () => {
			const previous = withWordPatch(
				withWordPatch(
					setWordText(
						setWordText(
							retranscribed([
								["p1", "είμαι", 1, 2],
								["p5", "κοσμοντάτα", 5, 6],
								["p7", "αλλονίκη", 7, 8],
							]),
							"p1",
							"ΕΙΜΑΙ",
						),
						"p7",
						"Θεσσαλονικη.",
					),
					"p7",
					{ fix: "script" },
				),
				"p5",
				{ caption: { noBreak: true } },
			);
			const withPrevious = applyTranscriptionResult(
				withTranscript(scripted({ captionScript: SCRIPT_LINE }), previous),
				heard(),
			);
			const stored = storedOf(withPrevious.document);
			// His «ΕΙΜΑΙ» is his: the script does not spell it.
			expect(wordOf(stored, "w1")).toMatchObject({ text: "ΕΙΜΑΙ", source: "user" });
			expect(wordOf(stored, "w1")).not.toHaveProperty("fix");
			// A fix of the script is the script's to redo.
			expect(wordOf(stored, "w7")).toMatchObject({ text: "Θεσσαλονίκη.", fix: "script" });
			// The flag he set is carried and the script's fix does not take it away.
			expect(wordOf(stored, "w5")).toMatchObject({ text: "Cosmodata", caption: { noBreak: true } });
		});

		it("still reports what could not be carried", () => {
			const landed = applyTranscriptionResult(scripted({ captionScript: SCRIPT_LINE }), heard());
			expect(Object.keys(landed).sort()).toEqual([
				"document",
				"dropped",
				"emphasisDropped",
				"flagsDropped",
				"graphicsDropped",
			]);
		});
	});

	it("carries edits from the same asset only", () => {
		const other: AxcutTranscript = {
			...setWordText(retranscribed([["p1", "foo", 1, 2]]), "p1", "Other"),
			assetId: "asset_2",
		};
		const landed = applyTranscriptionResult(
			documentWith(other),
			retranscribed([["w1", "foo", 1, 2]]),
		);
		expect(landed).toMatchObject({ dropped: 0, flagsDropped: 0 });
		const stored = landed.document.transcripts.find((t) => t.assetId === "asset_1");
		expect(stored && wordOf(stored, "w1").text).toBe("foo");
	});
});

// ─── The clip grows with the word ───────────────────────────────────────────
// An insertion is a clip, so its arithmetic lives in `insertion.test.ts`. What is left here
// is the promise the plain transcript writes still make: they touch the words and nothing
// else on the timeline.

describe("correcting a word leaves the timeline alone", () => {
	function docWithClip(): AxcutDocument {
		return {
			assets: [{ id: "a1", kind: "video" }],
			project: { primaryAssetId: "a1" },
			transcripts: [
				{
					assetId: "a1",
					language: "en",
					segments: [
						{
							id: "s1",
							kind: "speech",
							startSec: 0,
							endSec: 6,
							text: "hello there",
							wordIds: ["w1", "w2"],
						},
					],
					words: [
						{ id: "w1", segmentId: "s1", startSec: 0, endSec: 1, text: "hello" },
						{ id: "w2", segmentId: "s1", startSec: 1, endSec: 2, text: "there" },
					],
				},
			],
			timeline: {
				clips: [
					{
						id: "c1",
						assetId: "a1",
						sourceStartSec: 0,
						sourceEndSec: 10,
						timelineStartSec: 0,
						timelineEndSec: 10,
						wordRefs: [],
						origin: "user",
						reason: "",
					},
				],
				trimRanges: [],
			},
		} as unknown as AxcutDocument;
	}

	it("leaves a document with no added words untouched", () => {
		const before = docWithClip();
		const after = setDocumentWordText(before, "a1", "w1", "HELLO");
		expect(after.timeline.clips).toEqual(before.timeline.clips);
	});
});

describe("emphasis", () => {
	const previousWith = (...entries: Array<Record<string, unknown>>): AxcutTranscript => ({
		...retranscribed([
			["w3", "alpha", 0.8, 1.2],
			["w4", "beta", 1.2, 1.6],
		]),
		emphasis: entries,
	});
	const boxEntry = {
		id: "e1",
		fromWordId: "w3",
		toWordId: "w4",
		kind: "box",
		suggested: false,
		text: "x",
	};
	const nextTwo = () =>
		retranscribed([
			["word_10", "alpha", 0.8, 1.2],
			["word_11", "beta", 1.2, 1.6],
		]);

	it("moves an entry onto the new words and keeps everything else on it", () => {
		const result = carryOverWordEdits(previousWith(boxEntry), nextTwo());
		expect(result.transcript.emphasis).toEqual([
			{
				id: "e1",
				fromWordId: "word_10",
				toWordId: "word_11",
				kind: "box",
				suggested: false,
				text: "x",
			},
		]);
		expect(result.emphasisCarried).toBe(1);
		expect(result.emphasisDropped).toBe(0);
	});

	it("keeps a suggested entry suggested", () => {
		const result = carryOverWordEdits(previousWith({ ...boxEntry, suggested: true }), nextTwo());
		expect(result.transcript.emphasis?.[0]).toMatchObject({ suggested: true });
	});

	it("lands both ends on one word when the run heard one word there", () => {
		const next = retranscribed([["word_10", "alphabeta", 0.8, 1.6]]);
		const entry = carryOverWordEdits(previousWith(boxEntry), next).transcript.emphasis?.[0];
		expect(entry).toMatchObject({ fromWordId: "word_10", toWordId: "word_10" });
	});

	it("drops an entry whose to-word finds no new word", () => {
		const next = retranscribed([["word_10", "alpha", 0.8, 1.2]]);
		const result = carryOverWordEdits(previousWith(boxEntry), next);
		expect(result.emphasisDropped).toBe(1);
		expect(result.emphasisCarried).toBe(0);
		expect(result.transcript).not.toHaveProperty("emphasis");
	});

	it("drops an entry whose from-word finds no new word", () => {
		const next = retranscribed([["word_11", "beta", 1.2, 1.6]]);
		const result = carryOverWordEdits(previousWith(boxEntry), next);
		expect(result.emphasisDropped).toBe(1);
		expect(result.transcript).not.toHaveProperty("emphasis");
	});

	it("in another language lands an end only on a word with the very same text", () => {
		const previous = { ...previousWith(boxEntry), language: "el" };
		const same = retranscribed(
			[
				["word_10", "alpha", 0.8, 1.2],
				["word_11", "beta", 1.2, 1.6],
			],
			"en",
		);
		expect(carryOverWordEdits(previous, same).emphasisCarried).toBe(1);
		const other = retranscribed(
			[
				["word_10", "alpha", 0.8, 1.2],
				["word_11", "gamma", 1.2, 1.6],
			],
			"en",
		);
		expect(carryOverWordEdits(previous, other).emphasisDropped).toBe(1);
	});

	it("carries entries when there are no corrections or flags", () => {
		const result = carryOverWordEdits(previousWith(boxEntry), nextTwo());
		expect(result.carried).toBe(0);
		expect(result.flagsCarried).toBe(0);
		expect(result.transcript.emphasis).toHaveLength(1);
	});

	it("carries an entry and a flag that sit on the same word", () => {
		const previous = withWordPatch(previousWith(boxEntry), "w4", { caption: { breakAfter: true } });
		const result = carryOverWordEdits(previous, nextTwo());
		expect(result.flagsCarried).toBe(1);
		expect(result.emphasisCarried).toBe(1);
		expect(wordOf(result.transcript, "word_11").caption).toEqual({ breakAfter: true });
	});

	it("returns the very same next when the previous has no emphasis", () => {
		const next = nextTwo();
		expect(carryOverWordEdits(retranscribed([["w3", "alpha", 0.8, 1.2]]), next).transcript).toBe(
			next,
		);
	});

	it("is reported by applyTranscriptionResult and survives a script match", () => {
		const base = createEmptyDocument({ title: "Test", projectId: "proj_emph" });
		const doc = withTranscript(
			{
				...base,
				project: { ...base.project, primaryAssetId: "asset_1", captionScript: "alpha beta" },
			},
			previousWith(boxEntry),
		);
		const landed = applyTranscriptionResult(doc, nextTwo());
		expect(landed.emphasisDropped).toBe(0);
		const stored = landed.document.transcripts.find((t) => t.assetId === "asset_1");
		expect(stored?.emphasis).toHaveLength(1);
		const lost = applyTranscriptionResult(doc, retranscribed([["word_10", "alpha", 0.8, 1.2]]));
		expect(lost.emphasisDropped).toBe(1);
	});

	it("carryRangesByTime keeps the extra fields and drops ranges that land out of order", () => {
		const previous = previousWith(boxEntry);
		const flipped = retranscribed([
			["word_10", "beta", 0.8, 1.2],
			["word_11", "alpha", 1.2, 1.6],
		]);
		const swapped = {
			...flipped,
			words: [
				{ ...flipped.words[0], startSec: 1.2, endSec: 1.6 },
				{ ...flipped.words[1], startSec: 0.8, endSec: 1.2 },
			],
		};
		const ok = carryRangesByTime(previous, nextTwo(), [{ ...boxEntry }]);
		expect(ok.carried[0]).toMatchObject({ id: "e1", kind: "box" });
		expect(
			carryRangesByTime(previous, swapped, [{ ...boxEntry, fromWordId: "w4", toWordId: "w3" }])
				.dropped,
		).toBe(1);
	});

	it("counts an entry lost when a merge of words makes it overlap another", () => {
		const previous: AxcutTranscript = {
			...retranscribed([
				["w1", "a", 0, 0.4],
				["w2", "b", 0.4, 0.8],
				["w3", "c", 0.8, 1.2],
				["w4", "d", 1.2, 1.6],
			]),
			emphasis: [
				{ id: "eA", fromWordId: "w1", toWordId: "w2", kind: "box", suggested: false },
				{ id: "eB", fromWordId: "w3", toWordId: "w4", kind: "box", suggested: false },
			],
		};
		const next = retranscribed([
			["word_1", "a", 0, 0.4],
			["word_2", "bc", 0.4, 1.2],
			["word_3", "d", 1.2, 1.6],
		]);
		const result = carryOverWordEdits(previous, next);
		expect(result.transcript.emphasis).toHaveLength(1);
		expect(result.emphasisCarried).toBe(1);
		expect(result.emphasisDropped).toBe(1);
	});

	it("notKeptCount adds what the toast counts", () => {
		expect(
			notKeptCount({ dropped: 1, flagsDropped: 2, emphasisDropped: 3, graphicsDropped: 0 }),
		).toBe(6);
	});
});

describe("graphics", () => {
	const pillEntry = {
		id: "sg_1",
		fromWordId: "w3",
		toWordId: "w4",
		kind: "pill",
		fields: { text: "x" },
	};
	const stepsEntry = {
		id: "sg_2",
		fromWordId: "w3",
		toWordId: "w4",
		kind: "steps",
		fields: {},
		rows: [
			{ wordId: "w3", text: "First" },
			{ wordId: "w4", text: "Second" },
		],
	};
	const previousWith = (...entries: Array<Record<string, unknown>>): AxcutTranscript => ({
		...retranscribed([
			["w3", "alpha", 0.8, 1.2],
			["w4", "beta", 1.2, 1.6],
		]),
		graphics: entries,
	});
	const nextTwo = () =>
		retranscribed([
			["word_10", "alpha", 0.8, 1.2],
			["word_11", "beta", 1.2, 1.6],
		]);
	const nextOne = () => retranscribed([["word_10", "alphabeta", 0.8, 1.6]]);
	const onlyFirst = () => retranscribed([["word_10", "alpha", 0.8, 1.2]]);

	it("moves an entry onto the new words and keeps everything else on it", () => {
		const result = carryOverWordEdits(previousWith(pillEntry), nextTwo());
		expect(result.transcript.graphics).toEqual([
			{
				id: "sg_1",
				fromWordId: "word_10",
				toWordId: "word_11",
				kind: "pill",
				fields: { text: "x" },
			},
		]);
		expect(result.graphicsCarried).toBe(1);
		expect(result.graphicsDropped).toBe(0);
	});

	it("lands both ends on one word when the run heard one word there", () => {
		const entry = carryOverWordEdits(previousWith(pillEntry), nextOne()).transcript.graphics?.[0];
		expect(entry).toMatchObject({ fromWordId: "word_10", toWordId: "word_10" });
	});

	it("drops an entry whose to-word finds no new word", () => {
		const result = carryOverWordEdits(previousWith(pillEntry), onlyFirst());
		expect(result.graphicsDropped).toBe(1);
		expect(result.graphicsCarried).toBe(0);
		expect(result.transcript).not.toHaveProperty("graphics");
	});

	it("carries each row of a Steps list and keeps the text", () => {
		const result = carryOverWordEdits(previousWith(stepsEntry), nextTwo());
		expect(result.transcript.graphics).toEqual([
			{
				id: "sg_2",
				fromWordId: "word_10",
				toWordId: "word_11",
				kind: "steps",
				fields: {},
				rows: [
					{ wordId: "word_10", text: "First" },
					{ wordId: "word_11", text: "Second" },
				],
			},
		]);
		expect(result.graphicsDropped).toBe(0);
	});

	it("keeps the surviving row when the other finds no word", () => {
		const result = carryOverWordEdits(previousWith(stepsEntry), onlyFirst());
		expect(result.transcript.graphics).toMatchObject([
			{
				fromWordId: "word_10",
				toWordId: "word_10",
				rows: [{ wordId: "word_10", text: "First" }],
			},
		]);
		expect(result.graphicsDropped).toBe(1);
	});

	it("drops a Steps entry that loses every row and counts the rows only", () => {
		const next = retranscribed([["word_10", "alpha", 5, 5.4]]);
		const result = carryOverWordEdits(previousWith(stepsEntry), next);
		expect(result.transcript).not.toHaveProperty("graphics");
		expect(result.graphicsDropped).toBe(2);
		expect(result.graphicsCarried).toBe(0);
	});

	it("counts a row lost when two rows land on one new word", () => {
		const result = carryOverWordEdits(previousWith(stepsEntry), nextOne());
		expect(result.transcript.graphics).toMatchObject([{ rows: [{ wordId: "word_10" }] }]);
		expect(result.graphicsDropped).toBe(1);
		expect(result.graphicsCarried).toBe(1);
	});

	it("in another language lands an end only on a word with the very same text", () => {
		const previous = { ...previousWith(pillEntry), language: "el" };
		const same = retranscribed(
			[
				["word_10", "alpha", 0.8, 1.2],
				["word_11", "beta", 1.2, 1.6],
			],
			"en",
		);
		expect(carryOverWordEdits(previous, same).graphicsCarried).toBe(1);
		const other = retranscribed(
			[
				["word_10", "alpha", 0.8, 1.2],
				["word_11", "gamma", 1.2, 1.6],
			],
			"en",
		);
		expect(carryOverWordEdits(previous, other).graphicsDropped).toBe(1);
	});

	it("carries a graphic when there are no corrections or flags", () => {
		const result = carryOverWordEdits(previousWith(pillEntry), nextTwo());
		expect(result.carried).toBe(0);
		expect(result.flagsCarried).toBe(0);
		expect(result.transcript.graphics).toHaveLength(1);
	});

	it("carries a graphic and an emphasis on the same words independently", () => {
		const previous: AxcutTranscript = {
			...previousWith(pillEntry),
			emphasis: [{ id: "e1", fromWordId: "w3", toWordId: "w4", kind: "box", suggested: false }],
		};
		const result = carryOverWordEdits(previous, nextTwo());
		expect(result.graphicsCarried).toBe(1);
		expect(result.emphasisCarried).toBe(1);
		expect(result.transcript.graphics?.[0]).toMatchObject({ fromWordId: "word_10" });
		expect(result.transcript.emphasis?.[0]).toMatchObject({ fromWordId: "word_10" });
	});

	it("carries a graphic and a flag that sit on the same word", () => {
		const previous = withWordPatch(previousWith(pillEntry), "w4", { caption: { hidden: true } });
		const result = carryOverWordEdits(previous, nextTwo());
		expect(result.flagsCarried).toBe(1);
		expect(result.graphicsCarried).toBe(1);
		expect(wordOf(result.transcript, "word_11").caption).toEqual({ hidden: true });
	});

	it("returns the very same next when the previous has no graphics", () => {
		const next = nextTwo();
		expect(carryOverWordEdits(retranscribed([["w3", "alpha", 0.8, 1.2]]), next).transcript).toBe(
			next,
		);
	});

	it("is reported by applyTranscriptionResult", () => {
		const base = createEmptyDocument({ title: "Test", projectId: "proj_gfx" });
		const doc = withTranscript(
			{ ...base, project: { ...base.project, primaryAssetId: "asset_1" } },
			previousWith(pillEntry),
		);
		expect(applyTranscriptionResult(doc, nextTwo()).graphicsDropped).toBe(0);
		expect(applyTranscriptionResult(doc, onlyFirst()).graphicsDropped).toBe(1);
	});

	it("notKeptCount adds graphics to what the toast counts", () => {
		expect(
			notKeptCount({ dropped: 1, flagsDropped: 2, emphasisDropped: 3, graphicsDropped: 4 }),
		).toBe(10);
	});
});

describe("carryOverWordEdits: captions up here", () => {
	const up = () => withWordPatch(fixture(), "word_3", { caption: { up: true } });

	it("carries `up` to the word that overlaps it, and counts it", () => {
		const result = carryOverWordEdits(up(), retranscribed([["word_10", "OpenScreen", 3, 4]]));
		expect(result).toMatchObject({ carried: 0, dropped: 0, flagsCarried: 1, flagsDropped: 0 });
		expect(wordOf(result.transcript, "word_10").caption).toEqual({ up: true });
	});

	it("loses it, and counts it, when no new word overlaps", () => {
		const result = carryOverWordEdits(up(), retranscribed([["word_10", "later", 40, 41]]));
		expect(result).toMatchObject({ flagsCarried: 0, flagsDropped: 1 });
		expect(wordOf(result.transcript, "word_10")).not.toHaveProperty("caption");
	});
});
