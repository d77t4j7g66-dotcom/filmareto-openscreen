import { describe, expect, it } from "vitest";
import { deriveCaptionAndGraphicLayers, deriveCaptionLayers } from "./cues";
import { emphasisDocument, entry } from "./emphasis/emphasisDocument.testutil";
import { graphic, graphicsDocument } from "./graphics/graphicsDocument.testutil";
import { captionRows } from "./rows";
import { getCaptionSettings } from "./settings";

type Doc = ReturnType<typeof graphicsDocument>;
const settingsOf = (doc: Doc) => getCaptionSettings(doc, 9 / 16);
const layers = (doc: Doc) => deriveCaptionLayers(doc, settingsOf(doc), {});
const cuesOf = (doc: Doc) =>
	layers(doc).cues.map(({ text, startMs, endMs }) => ({ text, startMs, endMs }));

const TITLE = [graphic("sg_1", "w4", "w5", "title", { text: "T" })];
const LOWER = [graphic("sg_1", "w9", "w10", "lower-third", { name: "N" })];

describe("the subtitle steps aside for a graphic", () => {
	it("a title takes its own words out of its line", () => {
		const plain = cuesOf(graphicsDocument());
		const cues = cuesOf(graphicsDocument({ graphics: TITLE }));
		expect(cues[0]).toEqual(plain[0]);
		expect(cues[1].text).toBe("ΟΧΙ");
		expect(cues[1].startMs).toBe(2000);
		expect(cues[1].endMs).toBe(2400);
		expect(cues[2]).toEqual(plain[2]);
	});

	it("a lower third leaves no cue over its block", () => {
		const cues = cuesOf(graphicsDocument({ graphics: LOWER }));
		expect(cues.filter((c) => c.startMs < 12600 && c.endMs > 9600)).toEqual([]);
		const plain = cuesOf(graphicsDocument());
		expect(cues.find((c) => c.startMs === 20000)).toEqual(plain.find((c) => c.startMs === 20000));
	});

	it("a pill leaves the cues as they were", () => {
		const pill = [graphic("sg_1", "w4", "w5", "pill", { text: "P" })];
		expect(layers(graphicsDocument({ graphics: pill })).cues).toEqual(
			layers(graphicsDocument()).cues,
		);
	});

	it("keeps the graphics when the captions are off", () => {
		const doc = graphicsDocument({
			graphics: TITLE,
			extra: (d) => ({
				...d,
				legacyEditor: {
					...d.legacyEditor,
					captions: { enabled: false, lineRules: "plugin" as const },
				},
			}),
		});
		const out = deriveCaptionAndGraphicLayers(doc, settingsOf(doc), {});
		expect(out.cues).toEqual([]);
		expect(out.pieces).toEqual([]);
		expect(out.graphics.pieces).toHaveLength(1);
	});

	it("an emphasis on another line still draws", () => {
		const doc = graphicsDocument({
			graphics: TITLE,
			entries: [entry("emph_1", "w13", "w14", "box")],
		});
		const out = deriveCaptionAndGraphicLayers(doc, settingsOf(doc), {});
		expect(out.pieces).toHaveLength(1);
		expect(out.graphics.pieces).toHaveLength(1);
	});
});

describe("a graphic wins over emphasis on the same words", () => {
	const rowEmphasis = (doc: Doc, id: string) =>
		captionRows(doc, settingsOf(doc), new Set())
			.flatMap((row) => row.emphasis ?? [])
			.find((e) => e.entryId === id);

	it("a title over a box is covered: no block, off covered in the row", () => {
		const doc = graphicsDocument({
			graphics: TITLE,
			entries: [entry("emph_1", "w4", "w5", "box")],
		});
		const out = deriveCaptionAndGraphicLayers(doc, settingsOf(doc), {});
		expect(out.pieces).toEqual([]);
		expect(rowEmphasis(doc, "emph_1")?.off).toBe("covered");
	});

	it("a lower third covers a wide emphasis inside its block", () => {
		const doc = graphicsDocument({
			graphics: LOWER,
			entries: [entry("emph_1", "w11", "w12", "wide")],
		});
		const out = deriveCaptionAndGraphicLayers(doc, settingsOf(doc), {});
		expect(out.pieces).toEqual([]);
		expect(rowEmphasis(doc, "emph_1")?.off).toBe("covered");
	});

	it("a pill does not cover", () => {
		const doc = graphicsDocument({
			graphics: [graphic("sg_1", "w4", "w5", "pill", { text: "P" })],
			entries: [entry("emph_1", "w4", "w5", "box")],
		});
		expect(rowEmphasis(doc, "emph_1")?.off).toBe(false);
		expect(deriveCaptionAndGraphicLayers(doc, settingsOf(doc), {}).pieces).toHaveLength(1);
	});
});

describe("with no graphics", () => {
	it("is what deriveCaptionLayers was", () => {
		const doc = emphasisDocument({ entries: [entry("emph_1", "w3", "w4", "box")] });
		const a = deriveCaptionAndGraphicLayers(doc, settingsOf(doc), {});
		expect(a.graphics.blocks).toEqual([]);
		expect({ cues: a.cues, pieces: a.pieces }).toEqual(layers(doc));
	});
});
