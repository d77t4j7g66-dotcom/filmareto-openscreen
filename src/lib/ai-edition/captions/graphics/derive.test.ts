import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { captionLanePlacements, captionLinesByAsset, captionPhrases } from "../cues";
import { getCaptionSettings } from "../settings";
import { deriveSpeechGraphics } from "./derive";
import { graphic, graphicsDocument } from "./graphicsDocument.testutil";

type Doc = ReturnType<typeof graphicsDocument>;
function derive(doc: Doc) {
	const settings = getCaptionSettings(doc, 9 / 16);
	const { placements } = captionLanePlacements(doc, settings);
	const lines = captionLinesByAsset(doc, settings, {}, placements, captionPhrases(doc));
	return deriveSpeechGraphics(doc, settings, { placements, lines });
}

describe("deriveSpeechGraphics", () => {
	it("steps aside for a title by its own words", () => {
		const g = derive(
			graphicsDocument({ graphics: [graphic("sg_1", "w4", "w5", "title", { text: "T" })] }),
		);
		expect(g.blocks).toHaveLength(1);
		expect(g.blocks[0].startSec).toBeCloseTo(1.2);
		expect(g.blocks[0].endSec).toBeCloseTo(3.2);
		expect(g.aside).toEqual(new Map([["asset_1", [{ startSec: 1.2, endSec: 2.0 }]]]));
		expect(g.pieces.length).toBeGreaterThan(0);
	});

	it("steps aside for a follow card by its own word", () => {
		const g = derive(
			graphicsDocument({ graphics: [graphic("sg_1", "w9", "w9", "follow", { name: "N" })] }),
		);
		expect(g.aside.get("asset_1")).toEqual([{ startSec: 9.6, endSec: 10.0 }]);
	});

	it("steps aside for the whole block of a lower third", () => {
		const g = derive(
			graphicsDocument({
				graphics: [graphic("sg_1", "w9", "w10", "lower-third", { name: "N" })],
			}),
		);
		expect(g.aside.get("asset_1")).toEqual([{ startSec: 9.6, endSec: 12.6 }]);
	});

	it("a pill and a steps list give a block and no aside", () => {
		const g = derive(
			graphicsDocument({
				graphics: [
					graphic("sg_1", "w1", "w2", "pill", { text: "P" }),
					graphic("sg_2", "w3", "w9", "steps", { text: "S" }, [
						{ wordId: "w3", text: "One" },
						{ wordId: "w9", text: "Two" },
					]),
				],
			}),
		);
		expect(g.blocks).toHaveLength(2);
		expect(g.aside.size).toBe(0);
	});

	it("is empty with no look", () => {
		const g = derive(
			graphicsDocument({
				look: null,
				graphics: [graphic("sg_1", "w4", "w5", "title", { text: "T" })],
			}),
		);
		expect(g.blocks).toEqual([]);
		expect(g.pieces).toEqual([]);
		expect(g.aside.size).toBe(0);
	});

	it("is not gated on the captions layer", () => {
		const g = derive(
			graphicsDocument({
				graphics: [graphic("sg_1", "w1", "w3", "pill", { text: "P" })],
				extra: (d) => ({
					...d,
					legacyEditor: {
						...d.legacyEditor,
						captions: { enabled: false, lineRules: "plugin" as const },
					},
				}),
			}),
		);
		expect(g.pieces).toHaveLength(1);
	});

	it("ignores up on translated lines, which the cues ignore too", () => {
		const doc = graphicsDocument({
			graphics: [graphic("sg_1", "w4", "w5", "title", { text: "T" })],
			extra: (d) => {
				const words = d.transcripts[0].words.map((w) =>
					w.id === "w4" ? { ...w, caption: { up: true as const } } : w,
				);
				const transcript = { ...d.transcripts[0], words };
				return { ...d, transcript, transcripts: [transcript] };
			},
		});
		const settings = getCaptionSettings(doc, 9 / 16);
		const { placements } = captionLanePlacements(doc, settings);
		const lines = captionLinesByAsset(doc, settings, {}, placements, captionPhrases(doc));
		expect(deriveSpeechGraphics(doc, settings, { placements, lines }).blocks[0].up).toBe(true);
		const translated = { ...settings, language: "en" };
		expect(deriveSpeechGraphics(doc, translated, { placements, lines }).blocks[0].up).toBe(false);
	});

	it("builds no pieces when only the aside is wanted", () => {
		const doc = graphicsDocument({
			graphics: [graphic("sg_1", "w4", "w5", "title", { text: "T" })],
		});
		const settings = getCaptionSettings(doc, 9 / 16);
		const { placements } = captionLanePlacements(doc, settings);
		const lines = captionLinesByAsset(doc, settings, {}, placements, captionPhrases(doc));
		const full = deriveSpeechGraphics(doc, settings, { placements, lines });
		const aside = deriveSpeechGraphics(doc, settings, { placements, lines, asideOnly: true });
		expect(aside.pieces).toEqual([]);
		expect(aside.aside).toEqual(full.aside);
		expect(aside.blocks).toEqual(full.blocks);
	});

	it("does not import cues.ts, nor does timing.ts (no cycle)", () => {
		for (const file of ["./derive.ts", "./timing.ts"]) {
			const source = readFileSync(new URL(file, import.meta.url), "utf8");
			expect(source).not.toMatch(/from\s+["']\.\.\/cues["']/);
		}
	});
});
