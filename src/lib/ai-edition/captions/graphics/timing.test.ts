import { describe, expect, it } from "vitest";
import { buildCaptionLines, type LineWord } from "../lines";
import { graphic, graphicsDocument } from "./graphicsDocument.testutil";
import { type DrawnGraphic, drawnGraphics } from "./resolve";
import { graphicPieces, planGraphics } from "./timing";

const OPTIONS = {
	maxWords: 3,
	maxChars: 24,
	breakAtPunctuation: true,
	keepPunctuation: "?!;",
	upperCase: true,
	phrases: [],
};

function setup(
	graphics: unknown[],
	edit?: (words: Array<Record<string, unknown>>) => Array<Record<string, unknown>>,
) {
	const doc = graphicsDocument({ graphics });
	const transcript = {
		...doc.transcripts[0],
		words: edit
			? (edit(doc.transcripts[0].words as unknown as Array<Record<string, unknown>>) as never)
			: doc.transcripts[0].words,
	};
	const words: LineWord[] = transcript.words.map((w) => ({
		wordId: w.id,
		text: w.text,
		startSec: w.startSec,
		endSec: w.endSec,
	}));
	const lines = buildCaptionLines(words, OPTIONS);
	const entries: DrawnGraphic[] = drawnGraphics(doc).get("asset_1") ?? [];
	return { transcript, lines, entries };
}

const plan = (graphics: unknown[], edit?: Parameters<typeof setup>[1]) =>
	planGraphics(setup(graphics, edit));

describe("planGraphics", () => {
	it("holds a pill to the end of the line of its last word", () => {
		const [a] = plan([graphic("sg_1", "w1", "w3", "pill", { text: "A" })]);
		expect([a.startSec, a.endSec]).toEqual([0, 1.2]);
		const [b] = plan([graphic("sg_1", "w9", "w9", "pill", { text: "A" })]);
		expect([b.startSec, b.endSec]).toEqual([9.6, 10.8]);
	});

	it("gives a pill at least 1.2 s", () => {
		const [a] = plan([graphic("sg_1", "w13", "w13", "pill", { text: "A" })]);
		expect(a.endSec).toBeCloseTo(21.2, 6);
	});

	it("holds a title 1.2 s past its last word, between 1.5 and 4 s", () => {
		const t = (from: string, to: string) =>
			plan([graphic("sg_1", from, to, "title", { text: "T" })])[0];
		expect([t("w4", "w5").startSec, t("w4", "w5").endSec]).toEqual([1.2, 3.2]);
		expect(t("w13", "w13").endSec).toBeCloseTo(21.6, 6);
		expect(t("w1", "w8").endSec).toBeCloseTo(4.0, 6);
		const [short] = plan([graphic("sg_1", "w13", "w13", "title", { text: "T" })], (words) =>
			words.map((w) => (w.id === "w13" ? { ...w, endSec: 20.1 } : w)),
		);
		expect(short.endSec).toBeCloseTo(21.5, 6);
	});

	it("holds a lower third and a follow for their minimum", () => {
		const [l] = plan([graphic("sg_1", "w9", "w10", "lower-third", { name: "M" })]);
		expect([l.startSec, l.endSec]).toEqual([9.6, 12.6]);
		const [f] = plan([graphic("sg_1", "w9", "w9", "follow", { name: "M" })]);
		expect([f.startSec, f.endSec]).toEqual([9.6, 12.6]);
		const [g] = plan([graphic("sg_1", "w9", "w12", "follow", { name: "M" })]);
		expect(g.endSec).toBeCloseTo(12.6, 6);
	});

	it("holds a steps list from its first row to its last line plus 1.5 s", () => {
		const rows = [
			{ wordId: "w3", text: "One" },
			{ wordId: "w9", text: "Two" },
		];
		const [s] = plan([graphic("sg_1", "w3", "w9", "steps", {}, rows)]);
		expect(s.startSec).toBe(0.8);
		expect(s.endSec).toBeCloseTo(12.3, 6);
		expect(s.rows).toEqual([
			{ text: "One", startSec: 0.8, endSec: 1.2 },
			{ text: "Two", startSec: 9.6, endSec: 10.0 },
		]);
		expect(s.words.map((w) => w.wordId)).toEqual(["w3", "w9"]);
	});

	it("does not cap a steps list: rows 44 s apart keep the last one up for its line and 1.5 s", () => {
		const rows = [
			{ wordId: "w1", text: "One" },
			{ wordId: "w13", text: "Two" },
		];
		const [s] = plan([graphic("sg_1", "w1", "w13", "steps", {}, rows)], (words) =>
			words.map((w) =>
				/^w1[3-6]$/.test(String(w.id))
					? { ...w, startSec: Number(w.startSec) + 24, endSec: Number(w.endSec) + 24 }
					: w,
			),
		);
		expect(s.endSec).toBeGreaterThanOrEqual(44.4 + 1.5 - 1e-9);
	});

	it("drops a steps row whose word is not in the transcript, in rows and words alike", () => {
		const rows = [
			{ wordId: "w3", text: "One" },
			{ wordId: "w9", text: "Two" },
			{ wordId: "w13", text: "Three" },
		];
		const [s] = plan([graphic("sg_1", "w3", "w13", "steps", {}, rows)], (words) =>
			words.filter((w) => w.id !== "w9"),
		);
		expect(s.rows.map((r) => r.text)).toEqual(["One", "Three"]);
		expect(s.words.map((w) => w.wordId)).toEqual(["w3", "w13"]);
		const pieces = graphicPieces(
			[s],
			[{ id: "c1", assetId: "asset_1", sourceStartSec: 0, sourceEndSec: 30, timelineStartSec: 0 }],
		);
		expect(pieces[0].rowStartsMs).toHaveLength(2);
	});

	it("drops a steps row whose anchor word is hidden, like any other kind", () => {
		const rows = [
			{ wordId: "w3", text: "One" },
			{ wordId: "w9", text: "Two" },
			{ wordId: "w13", text: "Three" },
		];
		const [s] = plan([graphic("sg_1", "w3", "w13", "steps", {}, rows)], (words) =>
			words.map((w) => (w.id === "w9" ? { ...w, caption: { hidden: true } } : w)),
		);
		expect(s.rows.map((r) => r.text)).toEqual(["One", "Three"]);
		expect(s.words.map((w) => w.wordId)).toEqual(["w3", "w13"]);
	});

	it("orders two blocks of one kind that start together by id", () => {
		const [a, b] = plan([
			graphic("sg_2", "w1", "w1", "pill", { text: "B" }),
			graphic("sg_1", "w1", "w1", "pill", { text: "A" }),
		]);
		expect([a.entryId, b.entryId]).toEqual(["sg_1", "sg_2"]);
		expect(a.endSec - a.startSec).toBeCloseTo(0.3, 6);
		expect(b.endSec).toBeCloseTo(1.2, 6);
	});

	it("ends a block where the next of its kind starts, never under 300 ms", () => {
		const [a, b] = plan([
			graphic("sg_1", "w1", "w2", "pill", { text: "A" }),
			graphic("sg_2", "w3", "w3", "pill", { text: "B" }),
		]);
		expect(a.endSec).toBeCloseTo(0.8, 6);
		expect(b.startSec).toBe(0.8);
		const [c] = plan(
			[
				graphic("sg_1", "w1", "w1", "pill", { text: "A" }),
				graphic("sg_2", "w2", "w2", "pill", { text: "B" }),
			],
			(words) => words.map((w) => (w.id === "w2" ? { ...w, startSec: 0.1, endSec: 0.5 } : w)),
		);
		expect(c.endSec - c.startSec).toBeCloseTo(0.3, 6);
	});

	it("does not end a block at one of another kind", () => {
		const blocks = plan([
			graphic("sg_1", "w1", "w2", "pill", { text: "A" }),
			graphic("sg_2", "w3", "w3", "title", { text: "B" }),
		]);
		expect(blocks[0].endSec).toBeCloseTo(1.2, 6);
	});

	it("reads up from the first shown word", () => {
		const up = (id: string) => (words: Array<Record<string, unknown>>) =>
			words.map((w) => (w.id === id ? { ...w, caption: { up: true } } : w));
		const entry = [graphic("sg_1", "w1", "w3", "pill", { text: "A" })];
		expect(plan(entry, up("w1"))[0].up).toBe(true);
		expect(plan(entry, up("w2"))[0].up).toBe(false);
	});

	it("skips an entry with no shown word", () => {
		const blocks = plan([graphic("sg_1", "w1", "w1", "pill", { text: "A" })], (words) =>
			words.map((w) => (w.id === "w1" ? { ...w, caption: { hidden: true } } : w)),
		);
		expect(blocks).toEqual([]);
	});
});

describe("graphicPieces", () => {
	const place = (id: string, from: number, to: number, at: number) => ({
		id,
		assetId: "asset_1",
		sourceStartSec: from,
		sourceEndSec: to,
		timelineStartSec: at,
	});

	it("is one piece with an entrance and an exit on one clip", () => {
		const blocks = plan([graphic("sg_1", "w1", "w3", "pill", { text: "A" })]);
		const pieces = graphicPieces(blocks, [place("c1", 0, 30, 0)]);
		expect(pieces).toHaveLength(1);
		expect(pieces[0]).toMatchObject({
			index: 0,
			startMs: 0,
			endMs: 1200,
			entrance: true,
			exit: true,
			rowStartsMs: [],
		});
	});

	it("splits at a seam: the first piece comes in, the second goes out", () => {
		const blocks = plan([graphic("sg_1", "w1", "w3", "pill", { text: "A" })]);
		const pieces = graphicPieces(blocks, [place("c1", 0, 0.5, 0), place("c2", 0.8, 30, 0.5)]);
		expect(pieces.map((p) => [p.startMs, p.endMs, p.entrance, p.exit])).toEqual([
			[0, 500, true, false],
			[500, 900, false, true],
		]);
	});

	it("maps a row whose word starts within 10 ms of a clip's source end", () => {
		const rows = [{ wordId: "w3", text: "One" }];
		const blocks = plan([graphic("sg_1", "w3", "w3", "steps", {}, rows)]);
		// The word is 0.8 to 1.2; the first clip ends at 0.805, the second plays the rest.
		const pieces = graphicPieces(blocks, [place("c1", 0, 0.805, 0), place("c2", 0.805, 30, 5)]);
		expect(pieces[0].rowStartsMs[0]).toBe(800);
	});

	it("starts each row of a steps list on its own stretch", () => {
		const rows = [
			{ wordId: "w3", text: "One" },
			{ wordId: "w9", text: "Two" },
		];
		const blocks = plan([graphic("sg_1", "w3", "w9", "steps", {}, rows)]);
		const split = graphicPieces(blocks, [place("c1", 0, 0.9, 0), place("c2", 5, 30, 0.9)]);
		expect(split).toHaveLength(2);
		expect(split[1].rowStartsMs[0]).toBe(split[1].startMs);
		expect(split[1].rowStartsMs[1]).toBe(900 + 4600);
	});
});
