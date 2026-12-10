import { describe, expect, it } from "vitest";
import { emphasisDocument, entry } from "./emphasis/emphasisDocument.testutil";
import { captionRows } from "./rows";
import { getCaptionSettings } from "./settings";
import { fixCaptionWords } from "./wordEdits";

type Doc = ReturnType<typeof emphasisDocument>;
const rowsOf = (doc: Doc) => captionRows(doc, getCaptionSettings(doc, 9 / 16), new Set());
const firstRow = (doc: Doc) => rowsOf(doc)[0];

describe("captionRows with emphasis", () => {
	it("marks the words of a kept entry and the row", () => {
		const row = firstRow(emphasisDocument({ entries: [entry("emph_1", "w3", "w4", "box")] }));
		expect(row.words.map((w) => w.wordId)).toEqual(["w1", "w2", "w3", "w4"]);
		expect(row.words[2].emphasis).toEqual({
			entryId: "emph_1",
			kind: "box",
			suggested: false,
			off: false,
			first: true,
			last: false,
		});
		expect(row.words[3].emphasis?.last).toBe(true);
		expect(row.words[0]).not.toHaveProperty("emphasis");
		expect(row.emphasis).toEqual([
			{ entryId: "emph_1", kind: "box", suggested: false, off: false },
		]);
	});

	it("reads a suggestion as suggested", () => {
		const row = firstRow(
			emphasisDocument({ entries: [entry("emph_1", "w3", "w4", "box", { suggested: true })] }),
		);
		expect(row.words[2].emphasis?.suggested).toBe(true);
		expect(row.emphasis?.[0].suggested).toBe(true);
	});

	it("reads off: look for a kind the look lacks, and with no look", () => {
		const capitals = firstRow(
			emphasisDocument({ entries: [entry("emph_1", "w3", "w4", "capitals")] }),
		);
		expect(capitals.words[2].emphasis?.off).toBe("look");
		expect(capitals.emphasis?.[0].off).toBe("look");
		const none = firstRow(
			emphasisDocument({ look: null, entries: [entry("emph_1", "w3", "w4", "box")] }),
		);
		expect(none.words[2].emphasis?.off).toBe("look");
	});

	it("has no emphasis key without entries", () => {
		const row = firstRow(emphasisDocument());
		expect(row).not.toHaveProperty("emphasis");
		for (const word of row.words) expect(word).not.toHaveProperty("emphasis");
	});

	it("carries the mark on both pieces of a fixed word", () => {
		const doc = fixCaptionWords(
			emphasisDocument({ entries: [entry("emph_2", "w5", "w5", "wide")] }),
			"asset_1",
			["w5"],
			"και και",
		);
		const pieces = rowsOf(doc)
			.flatMap((row) => row.words)
			.filter((word) => word.wordId === "w5");
		expect(pieces).toHaveLength(2);
		for (const piece of pieces) {
			expect(piece.emphasis).toMatchObject({ entryId: "emph_2", kind: "wide", off: false });
		}
	});
});
