import { describe, expect, it } from "vitest";
import type { CaptionLine, LineWord } from "../lines";
import { coveredByAside, stepAside, wordInAside } from "./aside";

const word = (id: number, startSec: number, endSec: number): LineWord => ({
	wordId: `w${id}`,
	text: `w${id}`,
	startSec,
	endSec,
});
const line = (words: LineWord[], endSec?: number): CaptionLine => ({
	startSec: words[0].startSec,
	endSec: endSec ?? words[words.length - 1].endSec,
	text: words.map((w) => w.text).join(" "),
	words,
});
const shown = (w: LineWord) => w.text;
const lines = (): CaptionLine[] => [
	line([word(1, 0, 0.4), word(2, 0.4, 0.8), word(3, 0.8, 1.2)]),
	line([word(4, 1.2, 1.6), word(5, 1.6, 2.0), word(6, 2.0, 2.4)]),
	line([word(7, 2.4, 2.8), word(8, 2.8, 3.4)], 4.4),
];
const brief = (out: CaptionLine[]) =>
	out.map(({ text, startSec, endSec }) => ({ text, startSec, endSec }));

describe("stepAside", () => {
	it("drops the words a span overlaps and ends the run at its last kept word", () => {
		const out = stepAside(lines(), [{ startSec: 0.4, endSec: 3.2 }], shown);
		expect(brief(out)).toEqual([{ text: "w1", startSec: 0, endSec: 0.4 }]);
	});

	it("keeps the tail of a line the span ends in, with its own end", () => {
		const out = stepAside([lines()[2]], [{ startSec: 0, endSec: 2.7 }], shown);
		expect(brief(out)).toEqual([{ text: "w8", startSec: 2.8, endSec: 4.4 }]);
	});

	it("splits a line around a span in its middle", () => {
		const out = stepAside([lines()[0]], [{ startSec: 0.45, endSec: 0.75 }], shown);
		expect(brief(out)).toEqual([
			{ text: "w1", startSec: 0, endSec: 0.4 },
			{ text: "w3", startSec: 0.8, endSec: 1.2 },
		]);
		expect(out[0].words.map((w) => w.wordId)).toEqual(["w1"]);
		expect(out[1].words.map((w) => w.wordId)).toEqual(["w3"]);
	});

	it("drops the words from the first one a span touches to the end", () => {
		const out = stepAside([lines()[0]], [{ startSec: 0.5, endSec: 0.9 }], shown);
		expect(brief(out)).toEqual([{ text: "w1", startSec: 0, endSec: 0.4 }]);
	});

	it("returns the very same lines when no span touches them", () => {
		const input = lines();
		const out = stepAside(input, [{ startSec: 50, endSec: 60 }], shown);
		expect(out).toHaveLength(3);
		out.forEach((l, i) => expect(l).toBe(input[i]));
		const none = stepAside(input, [], shown);
		none.forEach((l, i) => expect(l).toBe(input[i]));
	});

	it("leaves a legacy line with no words alone", () => {
		const legacy: CaptionLine = { startSec: 0, endSec: 2, text: "old", words: [] };
		const [out] = stepAside([legacy], [{ startSec: 0, endSec: 2 }], shown);
		expect(out).toBe(legacy);
	});

	it("keeps a neighbour that overlaps the span by a few ms (Whisper words overlap)", () => {
		// The previous word ends 4 ms into the Title's first word.
		const previous = word(1, 2.4, 3.004);
		const first = word(2, 3.0, 3.4);
		const l = line([previous, first]);
		const out = stepAside([l], [{ startSec: 3.0, endSec: 3.4 }], shown);
		expect(brief(out)).toEqual([{ text: "w1", startSec: 2.4, endSec: 3.004 }]);
		expect(wordInAside(previous, [{ startSec: 3.0, endSec: 3.4 }])).toBe(false);
		expect(wordInAside(first, [{ startSec: 3.0, endSec: 3.4 }])).toBe(true);
	});

	it("takes a word whose midpoint is inside the span even when it is short", () => {
		expect(wordInAside(word(1, 3.1, 3.12), [{ startSec: 3.0, endSec: 3.4 }])).toBe(true);
		// More than 30 ms of overlap counts.
		expect(wordInAside(word(1, 2.9, 3.05), [{ startSec: 3.0, endSec: 3.4 }])).toBe(true);
	});

	it("asides a zero-duration word strictly inside the span, not one at its edge", () => {
		const span = [{ startSec: 3.0, endSec: 3.4 }];
		expect(wordInAside(word(1, 3.2, 3.2), span)).toBe(true);
		expect(wordInAside(word(2, 3.0, 3.0), span)).toBe(false);
		expect(wordInAside(word(3, 3.4, 3.4), span)).toBe(false);
		const out = stepAside(
			[line([word(1, 2.9, 3.0), word(2, 3.2, 3.2), word(3, 3.4, 3.8)])],
			span,
			shown,
		);
		expect(brief(out).map((l) => l.text)).toEqual(["w1", "w3"]);
	});

	it("covers an entry only by the words that are really in the span", () => {
		const lineWords = [word(1, 2.4, 3.004), word(2, 3.0, 3.4)];
		const covered = coveredByAside(
			new Map([["a", [line(lineWords)]]]),
			new Map([["a", [{ entryId: "e1", wordIds: ["w1", "w2"] }]]]),
			new Map([["a", [{ startSec: 3.0, endSec: 3.4 }]]]),
		);
		expect(covered.size).toBe(0);
	});
});
