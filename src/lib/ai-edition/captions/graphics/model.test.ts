import { describe, expect, it } from "vitest";
import { applyScriptEdits, setWordText, withTranscript } from "../../document/transcript";
import { type AxcutTranscript, documentSchema } from "../../schema";
import { graphic, graphicsDocument } from "./graphicsDocument.testutil";
import {
	GRAPHIC_ENTRIES_MAX,
	GRAPHIC_FIELD_KEYS,
	GRAPHIC_IMAGE_MAX,
	GRAPHIC_ROWS_MAX,
	graphicKindOf,
	graphicWordIds,
	nextGraphicId,
	readGraphics,
	withGraphics,
} from "./model";

function base(): AxcutTranscript {
	return graphicsDocument().transcripts[0];
}

function withRaw(graphics: unknown): AxcutTranscript {
	return { ...base(), graphics: graphics as unknown[] };
}

const good = {
	id: "g1",
	fromWordId: "w3",
	toWordId: "w4",
	kind: "pill",
	fields: { text: "Scale 170" },
};

describe("readGraphics", () => {
	it("returns [] for no key, a non-array and entries that are not objects", () => {
		expect(readGraphics(base())).toEqual([]);
		expect(readGraphics(withRaw("nope"))).toEqual([]);
		expect(readGraphics(withRaw({ id: "g1" }))).toEqual([]);
		expect(readGraphics(withRaw([null, "x", 5, {}]))).toEqual([]);
	});

	it("keeps a good entry unchanged and reads a missing fields as {}", () => {
		expect(readGraphics(withRaw([good]))).toEqual([good]);
		const { fields: _f, ...noFields } = good;
		expect(readGraphics(withRaw([noFields]))).toEqual([{ ...good, fields: {} }]);
	});

	it("knows the field keys", () => {
		expect([...GRAPHIC_FIELD_KEYS]).toEqual(["text", "name", "role", "tag", "image"]);
	});

	it("drops a field key it does not know and a value that is not a string", () => {
		const [read] = readGraphics(
			withRaw([{ ...good, fields: { text: "A", color: "red", name: 5, role: null } }]),
		);
		expect(read.fields).toEqual({ text: "A" });
	});

	it("trims a value and cuts it to 120 (text) or 60 (name, role, tag)", () => {
		const [read] = readGraphics(
			withRaw([
				{
					...good,
					fields: {
						text: `  ${"a".repeat(130)}  `,
						name: "b".repeat(70),
						role: "  Boss ",
						tag: "c".repeat(61),
					},
				},
			]),
		);
		expect(read.fields.text).toBe("a".repeat(120));
		expect(read.fields.name).toBe("b".repeat(60));
		expect(read.fields.role).toBe("Boss");
		expect(read.fields.tag).toBe("c".repeat(60));
	});

	it("drops a value that is empty after trimming", () => {
		expect(
			readGraphics(withRaw([{ ...good, fields: { text: "   ", name: "" } }]))[0].fields,
		).toEqual({});
	});

	it("keeps an image that is a data URL of an image, drops any other, keeps the entry", () => {
		const ok = "data:image/png;base64,AAAA";
		expect(readGraphics(withRaw([{ ...good, fields: { image: ok } }]))[0].fields).toEqual({
			image: ok,
		});
		for (const image of ["http://x/y.png", "data:text/plain;base64,AA", 5]) {
			const read = readGraphics(withRaw([{ ...good, fields: { image } }]));
			expect(read).toHaveLength(1);
			expect(read[0].fields).toEqual({});
		}
		const long = `data:image/png;base64,${"A".repeat(GRAPHIC_IMAGE_MAX)}`;
		const read = readGraphics(withRaw([{ ...good, fields: { image: long } }]));
		expect(read).toHaveLength(1);
		expect(read[0].fields).toEqual({});
	});

	it("drops an empty id", () => {
		expect(readGraphics(withRaw([{ ...good, id: "" }]))).toEqual([]);
	});

	it("drops an id of 65 characters and keeps one of 64", () => {
		expect(readGraphics(withRaw([{ ...good, id: "x".repeat(65) }]))).toEqual([]);
		expect(readGraphics(withRaw([{ ...good, id: "x".repeat(64) }]))).toHaveLength(1);
	});

	it("drops a fromWordId that is not a word of the transcript", () => {
		expect(readGraphics(withRaw([{ ...good, fromWordId: "nope" }]))).toEqual([]);
	});

	it("drops a toWordId that is not a word of the transcript", () => {
		expect(readGraphics(withRaw([{ ...good, toWordId: "w99" }]))).toEqual([]);
	});

	it("drops a reversed range", () => {
		expect(readGraphics(withRaw([{ ...good, fromWordId: "w5", toWordId: "w4" }]))).toEqual([]);
	});

	it("drops a kind that is not a string, empty, or 33 characters", () => {
		expect(readGraphics(withRaw([{ ...good, kind: 3 }]))).toEqual([]);
		expect(readGraphics(withRaw([{ ...good, kind: "" }]))).toEqual([]);
		expect(readGraphics(withRaw([{ ...good, kind: "k".repeat(33) }]))).toEqual([]);
		expect(readGraphics(withRaw([{ ...good, kind: "k".repeat(32) }]))).toHaveLength(1);
	});

	it("keeps the first of a repeated id", () => {
		const read = readGraphics(withRaw([good, { ...good, fromWordId: "w6", toWordId: "w7" }]));
		expect(read).toEqual([good]);
	});

	it("keeps at most 200 entries", () => {
		const many = Array.from({ length: GRAPHIC_ENTRIES_MAX + 5 }, (_, i) => ({
			...good,
			id: `g${i}`,
		}));
		const read = readGraphics(withRaw(many));
		expect(read).toHaveLength(GRAPHIC_ENTRIES_MAX);
		expect(read[GRAPHIC_ENTRIES_MAX - 1].id).toBe(`g${GRAPHIC_ENTRIES_MAX - 1}`);
	});

	it("keeps two entries that share words", () => {
		const a = { ...good, id: "a", fromWordId: "w3", toWordId: "w6" };
		const b = { ...good, id: "b", fromWordId: "w5", toWordId: "w8" };
		expect(readGraphics(withRaw([a, b])).map((e) => e.id)).toEqual(["a", "b"]);
	});

	it("keeps a kind this build does not know, and graphicKindOf says null for it", () => {
		const [read] = readGraphics(withRaw([{ ...good, kind: "sparkle" }]));
		expect(read.kind).toBe("sparkle");
		expect(graphicKindOf(read)).toBeNull();
		expect(graphicKindOf({ kind: "steps" })).toBe("steps");
		expect(graphicKindOf({ kind: "lower-third" })).toBe("lower-third");
	});

	it("sorts by the position of fromWordId whatever the stored order", () => {
		const late = { ...good, id: "late", fromWordId: "w9", toWordId: "w10" };
		const early = { ...good, id: "early", fromWordId: "w2", toWordId: "w2" };
		expect(readGraphics(withRaw([late, early])).map((e) => e.id)).toEqual(["early", "late"]);
	});
});

describe("readGraphics, a steps entry", () => {
	const steps = (rows: unknown, extra: Record<string, unknown> = {}) => ({
		id: "s1",
		fromWordId: "w1",
		toWordId: "w16",
		kind: "steps",
		fields: {},
		rows,
		...extra,
	});

	it("takes its range from the ends of its rows", () => {
		const rows = [
			{ wordId: "w3", text: "Open Effects" },
			{ wordId: "w9", text: "Pick Scale" },
		];
		const [read] = readGraphics(withRaw([steps(rows)]));
		expect(read.fromWordId).toBe("w3");
		expect(read.toWordId).toBe("w9");
		expect(read.rows).toEqual(rows);
	});

	it("drops a row whose word is not in the transcript", () => {
		const [read] = readGraphics(
			withRaw([
				steps([
					{ wordId: "w99", text: "x" },
					{ wordId: "w4", text: "y" },
				]),
			]),
		);
		expect(read.rows).toEqual([{ wordId: "w4", text: "y" }]);
	});

	it("drops a row that is not in strictly increasing word order", () => {
		const [read] = readGraphics(
			withRaw([
				steps([
					{ wordId: "w5", text: "a" },
					{ wordId: "w5", text: "same" },
					{ wordId: "w3", text: "back" },
					{ wordId: "w8", text: "b" },
				]),
			]),
		);
		expect(read.rows).toEqual([
			{ wordId: "w5", text: "a" },
			{ wordId: "w8", text: "b" },
		]);
		expect(read.fromWordId).toBe("w5");
		expect(read.toWordId).toBe("w8");
	});

	it("drops a row with empty text, trims and cuts text to 60", () => {
		const [read] = readGraphics(
			withRaw([
				steps([
					{ wordId: "w2", text: "   " },
					{ wordId: "w3", text: 5 },
					{ wordId: "w4", text: ` ${"t".repeat(70)} ` },
				]),
			]),
		);
		expect(read.rows).toEqual([{ wordId: "w4", text: "t".repeat(60) }]);
	});

	it("keeps the first 4 rows", () => {
		const rows = ["w1", "w2", "w3", "w4", "w5", "w6"].map((wordId) => ({ wordId, text: wordId }));
		const [read] = readGraphics(withRaw([steps(rows)]));
		expect(read.rows).toHaveLength(GRAPHIC_ROWS_MAX);
		expect(read.toWordId).toBe("w4");
	});

	it("drops a steps entry left with no row", () => {
		expect(readGraphics(withRaw([steps([{ wordId: "w99", text: "x" }])]))).toEqual([]);
		expect(readGraphics(withRaw([steps([])]))).toEqual([]);
		expect(readGraphics(withRaw([steps(undefined)]))).toEqual([]);
		expect(readGraphics(withRaw([steps("rows")]))).toEqual([]);
	});

	it("drops a steps entry whose own from/to word is unknown even when its rows are valid", () => {
		const rows = [{ wordId: "w3", text: "a" }];
		expect(readGraphics(withRaw([steps(rows, { fromWordId: "w99" })]))).toEqual([]);
		expect(readGraphics(withRaw([steps(rows, { toWordId: "w99" })]))).toEqual([]);
	});

	it("drops rows on another kind and keeps the entry", () => {
		const [read] = readGraphics(withRaw([{ ...good, rows: [{ wordId: "w3", text: "x" }] }]));
		expect(read).toEqual(good);
		expect("rows" in read).toBe(false);
	});
});

describe("withGraphics", () => {
	const entries = [graphic("sg_1", "w3", "w4", "pill", { text: "A" })];

	it("removes the key for [] and leaves the rest equal", () => {
		const t = withGraphics(base(), []);
		expect("graphics" in t).toBe(false);
		const stored = withGraphics(base(), entries);
		const { graphics: _g, ...rest } = withGraphics(stored, []) as AxcutTranscript;
		expect(rest).toEqual(base());
	});

	it("returns the same transcript when there is nothing to remove or the entries are unchanged", () => {
		const source = base();
		expect(withGraphics(source, [])).toBe(source);
		const stored = withGraphics(source, entries);
		expect(
			withGraphics(
				stored,
				entries.map((e) => structuredClone(e)),
			),
		).toBe(stored);
		expect(withGraphics(stored, [graphic("sg_1", "w3", "w4", "pill", { text: "B" })])).not.toBe(
			stored,
		);
		expect(withGraphics(stored, [])).not.toBe(stored);
	});

	it("stores copies and does not mutate the transcript", () => {
		const source = base();
		const snapshot = structuredClone(source);
		const rows = [{ wordId: "w3", text: "a" }];
		const steps = graphic("sg_2", "w3", "w3", "steps", { text: "T" }, rows);
		const t = withGraphics(source, [steps]);
		expect(source).toEqual(snapshot);
		expect(t).not.toBe(source);
		const stored = t.graphics as GraphicEntryLike[];
		expect(stored).toEqual([steps]);
		expect(stored[0]).not.toBe(steps);
		expect(stored[0].fields).not.toBe(steps.fields);
		expect(stored[0].rows).not.toBe(rows);
		expect(stored[0].rows?.[0]).not.toBe(rows[0]);
	});
});

type GraphicEntryLike = ReturnType<typeof graphic>;

describe("graphicWordIds", () => {
	it("returns the words from fromWordId to toWordId, both included", () => {
		expect(graphicWordIds(base(), { fromWordId: "w3", toWordId: "w6" })).toEqual([
			"w3",
			"w4",
			"w5",
			"w6",
		]);
	});

	it("returns [] for a range that is not in the transcript or runs backwards", () => {
		expect(graphicWordIds(base(), { fromWordId: "w3", toWordId: "w99" })).toEqual([]);
		expect(graphicWordIds(base(), { fromWordId: "w6", toWordId: "w3" })).toEqual([]);
	});
});

describe("nextGraphicId", () => {
	it("is sg_1 when none, one past the highest sg_ number, and ignores other prefixes", () => {
		expect(nextGraphicId([])).toBe("sg_1");
		expect(
			nextGraphicId([graphic("sg_7", "w1", "w1", "pill"), graphic("sg_3", "w1", "w1", "pill")]),
		).toBe("sg_8");
		expect(nextGraphicId([graphic("sg_2", "w1", "w1", "pill")])).toBe("sg_3");
		expect(
			nextGraphicId([graphic("emph_9", "w1", "w1", "pill"), graphic("gfx_5", "w1", "w1", "pill")]),
		).toBe("sg_1");
	});
});

describe("the schema and the writers keep the key", () => {
	it("documentSchema.parse keeps a graphics array of anything untouched", () => {
		const raw = [{ x: 1 }, "a", 5];
		const doc = graphicsDocument({ graphics: raw });
		expect(doc.transcripts[0].graphics).toEqual(raw);
		const again = documentSchema.parse(JSON.parse(JSON.stringify(doc)));
		expect(again.transcripts[0].graphics).toEqual(raw);
	});

	const entries = [graphic("sg_1", "w3", "w4", "pill", { text: "A" })];
	const t = (): AxcutTranscript => withGraphics(base(), entries);

	it("setWordText", () => {
		expect(setWordText(t(), "w3", "πρώτα").graphics).toEqual(entries);
	});

	it("applyScriptEdits", () => {
		expect(applyScriptEdits(t(), [{ wordId: "w4", text: "καρέ;" }]).graphics).toEqual(entries);
	});

	it("withTranscript keeps it in transcripts and in the primary mirror", () => {
		const doc = withTranscript(graphicsDocument(), t());
		expect(doc.transcripts[0].graphics).toEqual(entries);
		expect(doc.transcript?.graphics).toEqual(entries);
	});
});
