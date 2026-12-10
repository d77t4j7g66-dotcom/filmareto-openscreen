import { describe, expect, it } from "vitest";
import { withLookEmphasis } from "../looks/project";
import { readProjectLook } from "../looks/read";
import type { AxcutDocument } from "../schema";
import { setCaptionsUp } from "./captionsUp";
import { captionCuesToTextRegions, deriveCaptionLayers } from "./cues";
import { emphasisDocument, entry } from "./emphasis/emphasisDocument.testutil";
import { emphasisRegions } from "./emphasis/regions";
import { captionBoxRect, getCaptionSettings } from "./settings";

const A = "asset_1";
const up = (doc: AxcutDocument, from: string, to: string) => setCaptionsUp(doc, A, from, to, true);
const layers = (doc: AxcutDocument, aspect = 9 / 16) =>
	deriveCaptionLayers(doc, getCaptionSettings(doc, aspect), {});
const widescreen = (doc: AxcutDocument): AxcutDocument => ({
	...doc,
	legacyEditor: { ...doc.legacyEditor, aspectRatio: "16:9" },
});

describe("captions up: the subtitle", () => {
	it("marks the cue of a line whose first word is up, and puts it at the top, unguarded", () => {
		const plain = emphasisDocument();
		const doc = up(plain, "w1", "w3");
		const settings = getCaptionSettings(doc, 9 / 16);
		const { cues } = layers(doc);
		const base = layers(plain).cues;
		expect(cues[0].up).toBe(true);
		expect(cues.slice(1)).toEqual(base.slice(1));
		// A guard that always shrinks and moves: the up region ignores it, the others obey.
		const guard = () => ({ insetY: 40, scale: 0.5 });
		const guarded = captionCuesToTextRegions(cues, settings, 9 / 16, guard);
		const free = captionCuesToTextRegions(cues, settings, 9 / 16, null);
		const rect = captionBoxRect({ ...settings, anchorV: "top", insetY: 15.625 }, 9 / 16);
		expect(guarded[0].verticalAlign).toBe("top");
		expect(guarded[0].position.y).toBeCloseTo(rect.y, 6);
		expect(guarded[0].position.y).toBeCloseTo(15.625, 6);
		expect(guarded[0].style.fontSize).toBe(free[0].style.fontSize);
		expect(guarded[1].style.fontSize).toBeLessThan(free[1].style.fontSize as number);
	});

	it("does not move the line for a flag on a later word only", () => {
		const doc = up(emphasisDocument(), "w2", "w2");
		expect(layers(doc).cues.some((c) => c.up)).toBe(false);
		expect(layers(doc).cues).toEqual(layers(emphasisDocument()).cues);
	});
});

// The tallest lockups: a wide entry of three words, and a one-word one with both small lines.
describe.each([
	["9:16", 9 / 16, 15.625, "w1", "w3", ["big"]],
	["9:16", 9 / 16, 15.625, "w5", "w5", ["above", "big", "below"]],
	["16:9", 16 / 9, 6, "w1", "w3", ["big"]],
	["16:9", 16 / 9, 6, "w5", "w5", ["above", "big", "below"]],
])("captions up: an emphasis lockup at %s (frame %#)", (_name, aspect, inset, from, to, roles) => {
	const make = () => {
		let doc = emphasisDocument({ entries: [entry("emph_1", from, to, "wide")] });
		doc = withLookEmphasis(doc, { kinds: ["wide", "box"] });
		return aspect > 1 ? widescreen(doc) : doc;
	};
	it("marks the block and keeps the lockup between the safe top and floor", () => {
		const doc = up(make(), "w1", "w8");
		const settings = getCaptionSettings(doc, aspect);
		const { pieces } = layers(doc, aspect);
		expect(pieces.length).toBeGreaterThan(0);
		expect(pieces.every((p) => p.block.up === true)).toBe(true);
		const regions = emphasisRegions({
			pieces,
			settings,
			look: readProjectLook(doc) as NonNullable<ReturnType<typeof readProjectLook>>,
			aspectValue: aspect,
			guard: () => ({ insetY: 40, scale: 0.5 }),
		});
		expect(regions.map((r) => r.id.split("-")[3])).toEqual(expect.arrayContaining([...roles]));
		const top = Math.min(...regions.map((r) => r.position.y));
		const bottom = Math.max(...regions.map((r) => r.position.y + r.size.height));
		// The highest box starts at the inset (portrait: y 300, inside the safe top at 270) and the
		// lowest ends above the floor (y 1440 of 1920).
		const safeTop = aspect < 1 ? (270 / 1920) * 100 : 0;
		const safeBottom = aspect < 1 ? (1440 / 1920) * 100 : 100;
		expect(top).toBeGreaterThanOrEqual(safeTop - 1e-6);
		expect(top).toBeGreaterThanOrEqual(inset - 1e-6);
		expect(bottom).toBeLessThanOrEqual(safeBottom + 1e-6);
	});
	it("leaves the block as it was without the flag", () => {
		const plain = layers(make(), aspect).pieces;
		expect(plain.every((p) => p.block.up === undefined)).toBe(true);
	});
});
