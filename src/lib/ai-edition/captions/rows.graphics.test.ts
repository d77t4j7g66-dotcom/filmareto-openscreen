import { describe, expect, it } from "vitest";
import { setCaptionsUp } from "./captionsUp";
import { entry } from "./emphasis/emphasisDocument.testutil";
import { graphic, graphicsDocument } from "./graphics/graphicsDocument.testutil";
import { captionRows } from "./rows";
import { getCaptionSettings } from "./settings";

type Doc = ReturnType<typeof graphicsDocument>;
const rowsOf = (doc: Doc) => captionRows(doc, getCaptionSettings(doc, 9 / 16), new Set());

describe("captionRows with graphics", () => {
	it("marks the words of a pill and the row", () => {
		const [row] = rowsOf(
			graphicsDocument({ graphics: [graphic("sg_1", "w1", "w3", "pill", { text: "P" })] }),
		);
		expect(row.words.map((w) => w.wordId)).toEqual(["w1", "w2", "w3"]);
		expect(row.graphics).toEqual([{ entryId: "sg_1", kind: "pill" }]);
		for (const w of row.words) expect(w.graphic).toEqual({ entryId: "sg_1", kind: "pill" });
	});

	it("marks only the anchor words of a steps list", () => {
		const rows = rowsOf(
			graphicsDocument({
				graphics: [
					graphic("sg_1", "w3", "w9", "steps", { text: "S" }, [
						{ wordId: "w3", text: "One" },
						{ wordId: "w9", text: "Two" },
					]),
				],
			}),
		);
		const marked = rows.flatMap((r) => r.words.filter((w) => w.graphic).map((w) => w.wordId));
		expect(marked).toEqual(["w3", "w9"]);
	});

	it("has no mark with no look or for an unknown kind", () => {
		const pill = graphic("sg_1", "w1", "w3", "pill", { text: "P" });
		for (const doc of [
			graphicsDocument({ look: null, graphics: [pill] }),
			graphicsDocument({ graphics: [graphic("sg_1", "w1", "w3", "sparkle", { text: "P" })] }),
		]) {
			for (const row of rowsOf(doc)) {
				expect(row).not.toHaveProperty("graphics");
				for (const w of row.words) expect(w).not.toHaveProperty("graphic");
			}
		}
	});

	it("keeps every row when a title steps the subtitle aside", () => {
		const plain = rowsOf(graphicsDocument()).map((r) => r.id);
		const rows = rowsOf(
			graphicsDocument({ graphics: [graphic("sg_1", "w4", "w5", "title", { text: "T" })] }),
		);
		expect(rows.map((r) => r.id)).toEqual(plain);
	});

	it("says covered for a box under that title", () => {
		const rows = rowsOf(
			graphicsDocument({
				graphics: [graphic("sg_1", "w4", "w5", "title", { text: "T" })],
				entries: [entry("emph_1", "w4", "w5", "box")],
			}),
		);
		const e = rows.flatMap((r) => r.emphasis ?? []).find((x) => x.entryId === "emph_1");
		expect(e?.off).toBe("covered");
	});
});

describe("captionRows with captions up here", () => {
	it("marks the row of a line whose first word is up, and no other", () => {
		const base = graphicsDocument();
		const up = setCaptionsUp(base, "asset_1", "w1", "w3", true);
		const rows = rowsOf(up);
		expect(rows[0].up).toBe(true);
		expect(rows[0].words.map((w) => w.wordId)).toEqual(["w1", "w2", "w3"]);
		for (const row of rows.slice(1)) expect(row).not.toHaveProperty("up");
		for (const row of rowsOf(base)) expect(row).not.toHaveProperty("up");
	});
});
