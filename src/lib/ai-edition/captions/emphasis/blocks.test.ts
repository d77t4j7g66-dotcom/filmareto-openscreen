import { describe, expect, it } from "vitest";
import { buildCaptionLines, type CaptionLine, type LineWord, shownWordText } from "../lines";
import { planEmphasis, stayEnd } from "./blocks";
import { GREEK_TALK } from "./emphasisDocument.testutil";
import type { DrawnEntry } from "./resolve";

const OPTIONS = {
	maxWords: 3,
	maxChars: 24,
	breakAtPunctuation: true,
	keepPunctuation: "?!;",
	upperCase: true,
	phrases: [],
};
const shown = (word: LineWord) =>
	shownWordText(word.text, { keepPunctuation: "?!;", upperCase: true });

function words(from = 1, to = 16, cuts: string[] = [], joins: string[] = []): LineWord[] {
	return GREEK_TALK.slice(from - 1, to).map((w) => ({
		wordId: w.id,
		text: w.text,
		startSec: w.startSec,
		endSec: w.endSec,
		...(cuts.includes(w.id) ? { breakAfter: true } : {}),
		...(joins.includes(w.id) ? { noBreak: true } : {}),
	}));
}

function entry(
	id: string,
	from: number,
	to: number,
	kind: DrawnEntry["kind"],
	extra: Partial<DrawnEntry> = {},
): DrawnEntry {
	return {
		entryId: id,
		assetId: "a",
		kind,
		fromWordId: `w${from}`,
		toWordId: `w${to}`,
		wordIds: Array.from({ length: to - from + 1 }, (_, i) => `w${from + i}`),
		...extra,
	};
}

function plan(lines: CaptionLine[], entries: DrawnEntry[]) {
	return planEmphasis({
		lines: new Map([["a", lines]]),
		drawn: new Map([["a", entries]]),
		shown,
	});
}

const texts = (b: { shown: string }[]) => b.map((w) => w.shown);
const ids = (b: { wordId: string }[]) => b.map((w) => w.wordId);
const linesOf = (p: ReturnType<typeof plan>) =>
	(p.lines.get("a") ?? []).map((l) => ({ text: l.text, startSec: l.startSec, endSec: l.endSec }));

describe("planEmphasis", () => {
	it("makes a block of a wide entry on the last word of a line", () => {
		const lines = buildCaptionLines(words(1, 6, ["w3"]), OPTIONS);
		const p = plan(lines.slice(0, 1), [entry("e1", 3, 3, "wide")]);
		expect(p.blocks).toHaveLength(1);
		const [block] = p.blocks;
		expect(texts(block.before)).toEqual(["ΦΤΑΙΕΙ", "ΤΟ"]);
		expect(texts(block.core)).toEqual(["ΠΡΩΤΟ"]);
		expect(block.after).toEqual([]);
		expect(block.startSec).toBe(0);
		expect(block.endSec).toBe(1.2);
		expect(block.kind).toBe("wide");
		expect(linesOf(p)).toEqual([]);
	});

	it("keeps a glued box on one line", () => {
		const lines = buildCaptionLines(words(1, 6, [], ["w3"]), OPTIONS);
		const p = plan(lines, [entry("e1", 3, 4, "box")]);
		const [block] = p.blocks;
		expect(ids(block.before)).toEqual(["w1", "w2"]);
		expect(ids(block.core)).toEqual(["w3", "w4"]);
	});

	it("takes both lines when his cut splits the range", () => {
		const lines = buildCaptionLines(words(1, 6, ["w3"]), OPTIONS);
		expect(lines.map((l) => l.text)).toEqual(["ΦΤΑΙΕΙ ΤΟ ΠΡΩΤΟ", "ΚΑΡΕ ΚΑΙ ΟΧΙ"]);
		const p = plan(lines, [entry("e1", 3, 4, "box")]);
		const [block] = p.blocks;
		expect(ids(block.before)).toEqual(["w1", "w2"]);
		expect(ids(block.core)).toEqual(["w3", "w4"]);
		expect(ids(block.after)).toEqual(["w5", "w6"]);
		expect(block.endSec).toBe(lines[1].endSec);
		expect(linesOf(p)).toEqual([]);
	});

	function sixWords() {
		return buildCaptionLines(words(1, 6), { ...OPTIONS, maxWords: 6, maxChars: 60 });
	}

	it("leaves the first word before a lockup as a line of its own", () => {
		const lines = sixWords();
		expect(lines).toHaveLength(1);
		const p = plan(lines, [entry("e1", 6, 6, "wide")]);
		const [block] = p.blocks;
		expect(ids(block.before)).toEqual(["w2", "w3", "w4", "w5"]);
		expect(linesOf(p)).toEqual([{ text: "ΦΤΑΙΕΙ", startSec: 0, endSec: block.startSec }]);
		expect(block.startSec).toBe(0.4);
	});

	it("drops the words after a lockup that the block's end passes", () => {
		const lines = sixWords();
		const p = plan(lines, [entry("e1", 1, 1, "wide")]);
		const [block] = p.blocks;
		expect(ids(block.after)).toEqual(["w2", "w3", "w4"]);
		// w5 and w6 would start after the block ends, which is the line's end: nothing is left.
		expect(linesOf(p)).toEqual([]);
	});

	it("covers the second entry in one line", () => {
		const lines = buildCaptionLines(words(1, 3), OPTIONS);
		const p = plan(lines, [entry("e1", 1, 1, "wide"), entry("e2", 3, 3, "wide")]);
		expect(p.blocks.map((b) => b.entryId)).toEqual(["e1"]);
		expect([...p.covered]).toEqual(["e2"]);
	});

	it("marks a key word in a free line inline, and covers it in a claimed line", () => {
		const lines = buildCaptionLines(words(1, 8), OPTIONS);
		const free = plan(lines, [entry("k", 8, 8, "key-word")]);
		expect(free.inline.get("a")?.get("w8")).toBe("k");
		expect(free.blocks).toEqual([]);
		expect(linesOf(free)).toEqual(
			lines.map((l) => ({ text: l.text, startSec: l.startSec, endSec: l.endSec })),
		);

		const after = plan(lines, [entry("e1", 7, 7, "wide"), entry("k", 8, 8, "key-word")]);
		expect([...after.covered]).toEqual(["k"]);
		expect(after.inline.get("a")?.has("w8")).toBeFalsy();
	});

	it("covers a mark that comes before the big entry of its line", () => {
		const lines = buildCaptionLines(words(1, 8), OPTIONS);
		const last = lines[lines.length - 1];
		const lastIds = last.words.map((w) => w.wordId);
		const markId = lastIds[0];
		const bigId = lastIds[lastIds.length - 1];
		const mark = Number(markId.slice(1));
		const big = Number(bigId.slice(1));
		expect(mark).toBeLessThan(big);
		const p = plan(lines, [entry("k", mark, mark, "key-word"), entry("e1", big, big, "wide")]);
		expect(p.blocks).toHaveLength(1);
		expect([...p.covered]).toEqual(["k"]);
		expect(p.inline.size).toBe(0);
	});

	it("skips an entry whose words are all hidden, without covering it", () => {
		const lines = buildCaptionLines(words(1, 3), OPTIONS);
		const p = plan(lines, [entry("e1", 9, 9, "wide")]);
		expect(p.blocks).toEqual([]);
		expect(p.covered.size).toBe(0);
		expect(linesOf(p)).toHaveLength(lines.length);
	});

	it("makes two block words of a word fixed into two", () => {
		const base = words(1, 3);
		const fixed: LineWord[] = [
			base[0],
			base[1],
			{ ...base[2], text: "πρώ", endSec: 1.0 },
			{ ...base[2], text: "το", startSec: 1.0 },
		];
		const lines: CaptionLine[] = [
			{ startSec: 0, endSec: 1.2, text: "ΦΤΑΙΕΙ ΤΟ ΠΡΩ ΤΟ", words: fixed },
		];
		const p = plan(lines, [entry("e1", 3, 3, "wide")]);
		expect(ids(p.blocks[0].core)).toEqual(["w3", "w3"]);
	});

	it("carries the text of the entry", () => {
		const lines = buildCaptionLines(words(1, 3), OPTIONS);
		const p = plan(lines, [entry("e1", 3, 3, "counter", { text: "10" })]);
		expect(p.blocks[0].text).toBe("10");
	});

	it("passes lines of an asset with no entry through", () => {
		const lines = buildCaptionLines(words(1, 6), OPTIONS);
		const p = planEmphasis({ lines: new Map([["a", lines]]), drawn: new Map(), shown });
		expect(p.lines.get("a")).toEqual(lines);
	});
});

describe("stayEnd", () => {
	it("never goes over the next line", () => {
		expect(stayEnd(0, 400, 400, false)).toBe(400);
	});
	it("stays at least a second into silence", () => {
		expect(stayEnd(0, 400, Number.POSITIVE_INFINITY, false)).toBe(1000);
	});
	it("stays at most three seconds, four for the hook", () => {
		expect(stayEnd(0, 5000, Number.POSITIVE_INFINITY, false)).toBe(3000);
		expect(stayEnd(0, 5000, Number.POSITIVE_INFINITY, true)).toBe(4000);
	});
	it("keeps the line's end when it is within the limits", () => {
		expect(stayEnd(9000, 12400, Number.POSITIVE_INFINITY, false)).toBe(12000);
		expect(stayEnd(10800, 12400, 20000, false)).toBe(12400);
	});
});
