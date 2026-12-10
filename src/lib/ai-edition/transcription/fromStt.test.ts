import { describe, expect, it } from "vitest";
import { transcriptSchema } from "../schema";
import { segmentsFromStt, transcriptFromSegments } from "./fromStt";

describe("segmentsFromStt", () => {
	it("takes the engine's words, one segment each", () => {
		const { segments, granularity } = segmentsFromStt({
			segments: [{ text: "Hi you", startSec: 0, endSec: 1 }],
			wordSegments: [
				{ word: "Hi", startSec: 0, endSec: 0.4 },
				{ word: "you", startSec: 0.4, endSec: 1 },
			],
		});
		expect(granularity).toBe("word");
		expect(segments.map((s) => s.text)).toEqual(["Hi", "you"]);
	});

	it("falls back to the phrases when whisper kept no word", () => {
		const { segments, granularity } = segmentsFromStt({
			segments: [{ text: "Hi you", startSec: 0, endSec: 1 }],
			wordSegments: [],
		});
		expect(granularity).toBe("phrase");
		expect(segments).toEqual([{ text: "Hi you", startSec: 0, endSec: 1 }]);
	});
});

describe("transcriptFromSegments", () => {
	it("spreads each segment's tokens over its span, keeping ids by position", () => {
		const transcript = transcriptFromSegments(
			"asset_1",
			[
				{ text: "  ", startSec: 0, endSec: 1 },
				{ text: "two words", startSec: 2, endSec: 3 },
			],
			"fr",
		);
		expect(transcript.language).toBe("fr");
		expect(transcript.segments.map((s) => s.id)).toEqual(["seg_2"]);
		expect(transcript.words).toEqual([
			{ id: "word_1", segmentId: "seg_2", startSec: 2, endSec: 2.5, text: "two" },
			{ id: "word_2", segmentId: "seg_2", startSec: 2.5, endSec: 3, text: "words" },
		]);
	});

	it("never ends a word before it starts, and says auto when no language came back", () => {
		const transcript = transcriptFromSegments("a", [{ text: "x", startSec: 2, endSec: 1 }], null);
		expect(transcript.language).toBe("auto");
		expect(transcript.words[0]).toMatchObject({ startSec: 2, endSec: 2 });
	});
});

describe("the engine's confidence in a word", () => {
	it("keeps the confidence of each word the engine gave, and none it did not give", () => {
		const { segments } = segmentsFromStt({
			segments: [],
			wordSegments: [
				{ word: "Hi", startSec: 0, endSec: 0.4, confidence: 0.93 },
				{ word: "you", startSec: 0.4, endSec: 1 },
			],
		});
		expect(segments).toEqual([
			{ text: "Hi", startSec: 0, endSec: 0.4, confidence: 0.93 },
			{ text: "you", startSec: 0.4, endSec: 1 },
		]);
		expect("confidence" in segments[1]).toBe(false);
	});

	it("lands a one-word segment's confidence on its word", () => {
		const transcript = transcriptFromSegments(
			"a",
			[
				{ text: "Hi", startSec: 0, endSec: 0.4, confidence: 0.93 },
				{ text: "you", startSec: 0.4, endSec: 1, confidence: 0.2 },
			],
			"en",
		);
		expect(transcript.words.map((w) => w.confidence)).toEqual([0.93, 0.2]);
	});

	it("leaves a word with no confidence without the key", () => {
		const transcript = transcriptFromSegments("a", [{ text: "Hi", startSec: 0, endSec: 1 }], "en");
		expect("confidence" in transcript.words[0]).toBe(false);
	});

	it("leaves the confidence unset on the words of a multi-word segment", () => {
		const transcript = transcriptFromSegments(
			"a",
			[{ text: "two words", startSec: 2, endSec: 3, confidence: 0.3 }],
			"en",
		);
		expect(transcript.words).toHaveLength(2);
		expect(transcript.words.every((w) => !("confidence" in w))).toBe(true);
	});

	it("clamps it into 0..1, which is all the schema accepts", () => {
		const transcript = transcriptFromSegments(
			"a",
			[
				{ text: "a", startSec: 0, endSec: 1, confidence: 1.4 },
				{ text: "b", startSec: 1, endSec: 2, confidence: -0.2 },
			],
			"en",
		);
		expect(transcript.words.map((w) => w.confidence)).toEqual([1, 0]);
	});

	it("drops a confidence that is not a finite number", () => {
		const transcript = transcriptFromSegments(
			"a",
			[
				{ text: "a", startSec: 0, endSec: 1, confidence: Number.NaN },
				{ text: "b", startSec: 1, endSec: 2, confidence: Number.POSITIVE_INFINITY },
				{ text: "c", startSec: 2, endSec: 3, confidence: "0.9" as unknown as number },
			],
			"en",
		);
		expect(transcript.words.every((w) => !("confidence" in w))).toBe(true);
	});

	it("builds words the document schema accepts", () => {
		const transcript = transcriptFromSegments(
			"a",
			[{ text: "a", startSec: 0, endSec: 1, confidence: 7 }],
			"en",
		);
		expect(transcriptSchema.safeParse(transcript).success).toBe(true);
	});
});
