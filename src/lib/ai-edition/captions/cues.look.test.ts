// What a look does to the regions the renderer is handed: the box is the look's column, the line
// breaks on the look's letter width, the text names the look's fallback font, and the caption
// stays inside the 9:16 safe frame (x 65 to 930, y 270 to 1440) for every look that ships.

import { describe, expect, it } from "vitest";
import { BUILT_IN_LOOKS, builtInLook } from "../looks/catalog";
import { fixtureDocument } from "../looks/lookDocument.testutil";
import type { Look } from "../looks/model";
import { withLook } from "../looks/project";
import {
	type CaptionCue,
	type CaptionTextRegion,
	captionCuesToTextRegions,
	deriveCaptionCues,
} from "./cues";
import { captionFaceGuard, captionFloorFor } from "./faceSafe";
import {
	CAPTION_FONT_SIZE_MAX,
	type CaptionSettings,
	type CaptionSettingsPatch,
	captionBoxRect,
	getCaptionSettings,
	patchCaptionSettings,
} from "./settings";
import { getCaptionTranslations } from "./translations";

const PORTRAIT = 9 / 16;
const LANDSCAPE = 16 / 9;

const lookOf = (id: string): Look => {
	const look = builtInLook(id);
	if (!look) throw new Error(`no built-in look ${id}`);
	return look;
};

/** The pixels of a 1080 by 1920 frame, from a percentage of it. */
const px = (pct: number, axis: "x" | "y") => (pct / 100) * (axis === "x" ? 1080 : 1920);

/**
 * A project with this look, its captions shown (`withLook` keeps `enabled`, whose default is off,
 * and a cue list is empty while captions are off), the settings the renderer reads and the regions
 * it is handed.
 */
function lookedRegions(
	look: Look,
	patch: CaptionSettingsPatch = {},
	aspect = PORTRAIT,
): { settings: CaptionSettings; regions: CaptionTextRegion[] } {
	const doc = patchCaptionSettings(
		withLook(fixtureDocument(), look),
		{ enabled: true, ...patch },
		aspect,
	);
	const settings = getCaptionSettings(doc, aspect);
	const cues = deriveCaptionCues(doc, settings, getCaptionTranslations(doc));
	return { settings, regions: captionCuesToTextRegions(cues, settings, aspect, null) };
}

describe("a caption of a look, 9:16", () => {
	describe.each(
		BUILT_IN_LOOKS.map((look) => [look.id, look] as const),
	)("%s keeps to the safe frame", (_id, look) => {
		it("sits in its column, between y 270 and y 1440", () => {
			const { regions } = lookedRegions(look);
			expect(regions.length).toBeGreaterThan(0);
			for (const region of regions) {
				const { x, y } = region.position;
				const { width, height } = region.size;
				expect(px(x, "x")).toBeGreaterThanOrEqual(150);
				expect(px(x + width, "x")).toBeLessThanOrEqual(930);
				expect(px(y + height, "y")).toBeLessThanOrEqual(1440);
				expect(px(y, "y")).toBeGreaterThanOrEqual(270);
			}
		});

		it("starts a left-anchored caption at the look's own margin, inside x 65", () => {
			const { regions } = lookedRegions(look, { anchorH: "left" });
			expect(regions.length).toBeGreaterThan(0);
			for (const region of regions) {
				expect(px(region.position.x, "x")).toBeGreaterThanOrEqual(65);
			}
		});

		it("names the look's fallback font on every caption region", () => {
			const { regions } = lookedRegions(look);
			expect(regions.length).toBeGreaterThan(0);
			for (const region of regions) expect(region.fontFallback).toBe("Geologica Black");
		});
	});

	it("keeps Plain's pill above y 1440 at the lowest Position", () => {
		// Position 25 is the bottom edge of the safe frame for the letters: the pill pads 0.38 em
		// below them, so the caption has to come up by that much (carried from the Task 3 review).
		const { settings, regions } = lookedRegions(lookOf("plain"), { insetY: 25 });
		expect(regions.length).toBeGreaterThan(0);
		const pillBelow = 0.38 * settings.fontSize * (1920 / 1080);
		for (const region of regions) {
			expect(px(region.position.y + region.size.height, "y") + pillBelow).toBeLessThanOrEqual(
				1440.5,
			);
		}
	});

	it("does not give the emoji region the fallback", () => {
		const { settings } = lookedRegions(lookOf("filmareto"));
		const cue: CaptionCue = { id: "c1", startMs: 0, endMs: 1000, text: "So today", emoji: "🎉" };
		const regions = captionCuesToTextRegions([cue], { ...settings, emoji: true }, PORTRAIT, null);
		expect(regions).toHaveLength(2);
		const emoji = regions.find((region) => region.id === "c1-emoji");
		const caption = regions.find((region) => region.id === "c1");
		expect(caption?.fontFallback).toBe("Geologica Black");
		expect(emoji).toBeDefined();
		expect(emoji).not.toHaveProperty("fontFallback");
	});

	it("carries no fallback on a project that has no look", () => {
		const doc = patchCaptionSettings(fixtureDocument(), { enabled: true }, PORTRAIT);
		const settings = getCaptionSettings(doc, PORTRAIT);
		const cues = deriveCaptionCues(doc, settings, getCaptionTranslations(doc));
		const regions = captionCuesToTextRegions(cues, settings, PORTRAIT, null);
		expect(regions.length).toBeGreaterThan(0);
		for (const region of regions) expect(region).not.toHaveProperty("fontFallback");
	});
});

// The pill of a line plate reaches past the box: the layout reserves 0.2 em on each side and the
// pill pads `padXEm`. Only a look with a plate has one, so only those rows are asserted.
const PLATE_LOOKS = BUILT_IN_LOOKS.flatMap((look) => {
	const plate = look.subtitle.fx?.linePlate;
	return plate ? [[look.id, look, plate] as const] : [];
});

/** How far a pill reaches past its box, in pixels of a 1080 by 1920 frame. */
const reachOf = (padXEm: number, fontSize: number) => (padXEm - 0.2) * fontSize * (1920 / 1080);

describe("the pill of a line plate, 9:16", () => {
	it("is there to test: at least one look that ships has a line plate", () => {
		expect(PLATE_LOOKS.length).toBeGreaterThan(0);
	});

	describe.each(PLATE_LOOKS)("%s", (_id, look, plate) => {
		it("stays inside x 150 to 930, as a caption centred on x 540", () => {
			const { settings, regions } = lookedRegions(look);
			expect(regions.length).toBeGreaterThan(0);
			const reach = reachOf(plate.padXEm, settings.fontSize);
			for (const region of regions) {
				const { x } = region.position;
				const { width } = region.size;
				expect(px(x, "x") - reach).toBeGreaterThanOrEqual(150);
				expect(px(x + width, "x") + reach).toBeLessThanOrEqual(930);
			}
		});

		it("stays inside at the largest font size the pane offers", () => {
			const { settings, regions } = lookedRegions(look, { fontSize: CAPTION_FONT_SIZE_MAX });
			expect(settings.fontSize).toBe(CAPTION_FONT_SIZE_MAX);
			expect(regions.length).toBeGreaterThan(0);
			const reach = reachOf(plate.padXEm, settings.fontSize);
			for (const region of regions) {
				const { x } = region.position;
				const { width } = region.size;
				expect(px(x, "x") - reach).toBeGreaterThanOrEqual(150);
				expect(px(x + width, "x") + reach).toBeLessThanOrEqual(930);
			}
		});
	});

	it("reaches 160.8 to 919.2 for Plain at its own size", () => {
		const { settings, regions } = lookedRegions(lookOf("plain"));
		const reach = reachOf(0.56, settings.fontSize);
		expect(regions.length).toBeGreaterThan(0);
		expect(px(regions[0].position.x, "x") - reach).toBeCloseTo(160.8, 1);
		expect(px(regions[0].position.x + regions[0].size.width, "x") + reach).toBeCloseTo(919.2, 1);
	});
});

describe("the horizontal frame of a look, 9:16", () => {
	it("ends a right-anchored caption at or before x 930", () => {
		// The catalog's margin is 6.1%: a box ending there would end at x 1014.
		const { settings, regions } = lookedRegions(lookOf("filmareto"), { anchorH: "right" });
		expect(settings.insetX).toBe(13.89);
		expect(regions.length).toBeGreaterThan(0);
		for (const region of regions) {
			expect(px(region.position.x + region.size.width, "x")).toBeLessThanOrEqual(930);
		}
	});

	it("starts a left-anchored caption at or after x 65 even from a margin of 0", () => {
		const { settings, regions } = lookedRegions(lookOf("filmareto"), {
			anchorH: "left",
			insetX: 0,
		});
		expect(settings.insetX).toBe(6.02);
		expect(regions.length).toBeGreaterThan(0);
		for (const region of regions) {
			expect(px(region.position.x, "x")).toBeGreaterThanOrEqual(65);
		}
	});

	it("leaves a centred caption's margin as the look has it", () => {
		expect(lookedRegions(lookOf("filmareto")).settings.insetX).toBe(6.1);
	});

	describe("keeps the whole box inside x 65 to 930, whatever the margin", () => {
		// The look's own size, and a size at which Plain's pill already narrows the column.
		const cases = [
			["filmareto", {}],
			["plain", {}],
			["plain", { fontSize: 70 }],
			["plain", { fontSize: CAPTION_FONT_SIZE_MAX }],
		] as const;

		it.each(cases)("%s %j, anchored left at the widest margin (25)", (id, patch) => {
			const { regions } = lookedRegions(lookOf(id), { ...patch, anchorH: "left", insetX: 25 });
			expect(regions.length).toBeGreaterThan(0);
			for (const region of regions) {
				expect(px(region.position.x, "x")).toBeGreaterThanOrEqual(65);
				expect(px(region.position.x + region.size.width, "x")).toBeLessThanOrEqual(930);
			}
		});

		it.each(
			cases,
		)("%s %j, anchored right at the widest margin (25), column at its widest", (id, patch) => {
			const wide = lookOf(id);
			wide.positions.portrait.columnPct = 72.22;
			const { regions } = lookedRegions(wide, { ...patch, anchorH: "right", insetX: 25 });
			expect(regions.length).toBeGreaterThan(0);
			for (const region of regions) {
				expect(px(region.position.x, "x")).toBeGreaterThanOrEqual(65);
				expect(px(region.position.x + region.size.width, "x")).toBeLessThanOrEqual(930);
			}
		});

		it.each(cases)("%s %j, anchored right at the margin that reaches x 930", (id, patch) => {
			const wide = lookOf(id);
			wide.positions.portrait.columnPct = 72.22;
			const { regions } = lookedRegions(wide, { ...patch, anchorH: "right", insetX: 13.89 });
			expect(regions.length).toBeGreaterThan(0);
			for (const region of regions) {
				expect(px(region.position.x, "x")).toBeGreaterThanOrEqual(65);
				expect(px(region.position.x + region.size.width, "x")).toBeLessThanOrEqual(930);
			}
		});
	});
});

describe("the emoji of a caption of a look, 9:16", () => {
	const cue: CaptionCue = { id: "c1", startMs: 0, endMs: 1000, text: "So today", emoji: "🎉" };
	const emojiOf = (regions: CaptionTextRegion[]) => regions.find((r) => r.id === "c1-emoji");
	/** The safe frame's bottom edge, y 1440, as % of the frame's height. */
	const SAFE_BOTTOM_PCT = 75;

	it("is drawn at the look's own Position, inside the safe frame", () => {
		const { settings } = lookedRegions(lookOf("filmareto"));
		const emoji = emojiOf(captionCuesToTextRegions([cue], settings, PORTRAIT, null));
		expect(emoji).toBeDefined();
		if (!emoji) return;
		expect(px(emoji.position.y, "y")).toBeGreaterThanOrEqual(1211);
		expect(px(emoji.position.y + emoji.size.height, "y")).toBeLessThanOrEqual(1337);
	});

	it("is not drawn at the lowest Position, where its box would end below y 1440", () => {
		const { settings } = lookedRegions(lookOf("filmareto"), { insetY: 25 });
		expect(settings.insetY).toBe(25);
		const regions = captionCuesToTextRegions([cue], settings, PORTRAIT, null);
		// The caption is still drawn; only the emoji is skipped.
		expect(regions.map((region) => region.id)).toEqual(["c1"]);
	});

	it("is drawn while its box fits and not once it would pass y 1440", () => {
		// The box ends at 107.1 minus the Position, in %: 74.1 at Position 33, 75.1 at 32.
		const at = (insetY: number) =>
			emojiOf(
				captionCuesToTextRegions(
					[cue],
					lookedRegions(lookOf("filmareto"), { insetY }).settings,
					PORTRAIT,
					null,
				),
			);
		const fits = at(33);
		expect(fits).toBeDefined();
		if (fits) expect(fits.position.y + fits.size.height).toBeLessThanOrEqual(SAFE_BOTTOM_PCT);
		expect(at(32)).toBeUndefined();
	});

	it("is not drawn when the face guard has brought the caption down to the floor", () => {
		const { settings } = lookedRegions(lookOf("filmareto"));
		const base = fixtureDocument();
		// A face low in the picture: its chin is at 91% of the frame.
		const doc = {
			...base,
			assets: base.assets.map((asset) => ({ ...asset, face: { x: 0.5, y: 0.7, h: 0.3 } })),
		};
		const guard = captionFaceGuard(doc, PORTRAIT, captionFloorFor(settings));
		const regions = captionCuesToTextRegions([cue], settings, PORTRAIT, guard);
		const caption = regions.find((region) => region.id === "c1");
		// Down at the floor: the block's bottom edge is at 100 - 25.
		expect(caption).toBeDefined();
		if (caption) expect(caption.position.y + caption.size.height).toBeCloseTo(75, 5);
		expect(emojiOf(regions)).toBeUndefined();
	});

	it("is drawn as before, under a caption anchored to the top", () => {
		const { settings } = lookedRegions(lookOf("filmareto"), { anchorV: "top", insetY: 25 });
		expect(emojiOf(captionCuesToTextRegions([cue], settings, PORTRAIT, null))).toBeDefined();
	});

	it("is drawn exactly as before on a project with no look", () => {
		const doc = patchCaptionSettings(fixtureDocument(), { enabled: true }, PORTRAIT);
		const settings = getCaptionSettings(doc, PORTRAIT);
		expect(settings.safe).toBeNull();
		const rect = captionBoxRect(settings, PORTRAIT);
		const emoji = emojiOf(captionCuesToTextRegions([cue], settings, PORTRAIT, null));
		const height = (settings.fontSize * 1.8 * 100) / 1080;
		expect(emoji?.position).toEqual({
			x: rect.x,
			y: Math.min(rect.y + rect.height + 0.6, 100 - height),
		});
		// Past y 1440, as it always was: a project with no look has no safe frame to keep to.
		expect(emoji ? emoji.position.y + emoji.size.height : 0).toBeGreaterThan(SAFE_BOTTOM_PCT);
	});

	it("is drawn exactly as before in a 16:9 frame of a look", () => {
		const { settings } = lookedRegions(lookOf("filmareto"), {}, LANDSCAPE);
		expect(settings.safe).not.toBeNull();
		const rect = captionBoxRect(settings, LANDSCAPE);
		const emoji = emojiOf(captionCuesToTextRegions([cue], settings, LANDSCAPE, null));
		const height = (settings.fontSize * 1.8 * 100) / 1080;
		expect(emoji?.position).toEqual({
			x: rect.x,
			y: Math.min(rect.y + rect.height + 0.6, 100 - height),
		});
	});
});

describe("a caption of a look, 16:9", () => {
	it("keeps today's column and margins, and the face guard's floor of 11", () => {
		const { settings, regions } = lookedRegions(lookOf("filmareto"), {}, LANDSCAPE);
		expect(regions.length).toBeGreaterThan(0);
		for (const region of regions) {
			expect(region.position.x).toBeCloseTo(16, 5);
			expect(region.size.width).toBeCloseTo(68, 5);
			// Bottom anchored at the look's 1.5% inset: the block's bottom edge is at 98.5%.
			expect(region.position.y + region.size.height).toBeCloseTo(98.5, 5);
		}
		expect(captionFloorFor(settings)).toBe(11);
	});

	it("does not raise a landscape Plain above its own inset", () => {
		const { settings } = lookedRegions(lookOf("plain"), {}, LANDSCAPE);
		expect(settings.insetY).toBe(1.5);
	});
});

describe("the letter width of a look", () => {
	// One cue holding one word, so the column decides the size: 66.67% of 9/16 of 1080 is 405 px.
	const cue: CaptionCue = { id: "c1", startMs: 0, endMs: 1000, text: "ABCDEFGH" };
	const sizeOf = (look: Look, fontSize = 60): number => {
		const doc = patchCaptionSettings(
			withLook(fixtureDocument(), look),
			{ enabled: true, fontSize },
			PORTRAIT,
		);
		const settings = getCaptionSettings(doc, PORTRAIT);
		const [region] = captionCuesToTextRegions([cue], settings, PORTRAIT, null);
		return region.style.fontSize;
	};

	it("estimates a font with no letterEm at the table's width", () => {
		// 405 / (8 x 0.58) is 87: the word fits at the 60 it was set to.
		expect(sizeOf(lookOf("editorial"))).toBe(60);
	});

	it("uses the look's letterEm, shipped font or not", () => {
		// Ruling: an explicit letterEm of the look is honoured for any font. Inter ships, and the
		// look still says how wide it measures.
		const wide = lookOf("editorial");
		wide.subtitle.letterEm = 0.9;
		expect(sizeOf(wide)).toBeCloseTo(405 / (8 * 0.9), 1);
	});

	it("measures a font the app does not ship at 0.7 em when the look says nothing", () => {
		const mac = lookOf("editorial");
		mac.subtitle.fontFamily = "CF Asty Std Black";
		// At 80 the word would fit at the table's 0.58 (405 / 4.64 is 87), and does not at 0.7.
		expect(sizeOf(mac, 80)).toBeCloseTo(405 / (8 * 0.7), 1);
	});
});
