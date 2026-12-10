// Where an edit goes. On a project with a look, a setting the look owns is written into the look's
// copy and nothing else is: any other setting is written into the stored blob alone, and never
// carries the look's values with it (Review Focus 5). On a project with no look, the write is what
// it always was, minus the four keys that are resolved and never stored.

import { describe, expect, it } from "vitest";
import { builtInLook } from "../looks/catalog";
import { fixtureDocument } from "../looks/lookDocument.testutil";
import type { Look } from "../looks/model";
import { applyLookPatch, splitPatchForLook } from "../looks/patch";
import { withLook } from "../looks/project";
import { readProjectLook } from "../looks/read";
import type { AxcutDocument } from "../schema";
import { contrastRatio, MIN_TEXT_CONTRAST } from "../textContrast";
import {
	captionPlatePatch,
	captionStylePatch,
	DEFAULT_CAPTION_SETTINGS,
	getCaptionSettings,
	getStoredCaptionSettings,
	patchCaptionSettings,
} from "./settings";

const PORTRAIT = 9 / 16;
const LANDSCAPE = 16 / 9;

/** The five keys that are resolved from the look and never stored. */
const RESOLVED_ONLY = ["safe", "fontFallback", "letterEm", "motion", "accent"] as const;

const lookOf = (id: string): Look => {
	const look = builtInLook(id);
	if (!look) throw new Error(`no built-in look ${id}`);
	return look;
};

/** A project with Filmareto chosen on it and its captions off. */
const lookedDoc = (id = "filmareto"): AxcutDocument => withLook(fixtureDocument(), lookOf(id));

/** The caption blob exactly as the project stores it. */
const blobOf = (doc: AxcutDocument): Record<string, unknown> =>
	(doc.legacyEditor as { captions: Record<string, unknown> }).captions;

/** The project's look, read back; a test that expects one fails here if it is gone. */
const lookRead = (doc: AxcutDocument): Look => {
	const look = readProjectLook(doc);
	if (!look) throw new Error("the project carries no readable look");
	return look;
};

describe("a setting that is not the look's, on a project with a look (Review Focus 5)", () => {
	it.each([
		["Show captions", { enabled: true }],
		["Claude's emoji", { emoji: true }],
		["the face guard", { avoidFace: false }],
		["the caption lane", { captionLane: "voiceover" }],
	] as const)("%s changes that one setting and leaves the look the very same object", (_name, patch) => {
		const doc = lookedDoc();
		const after = patchCaptionSettings(doc, patch, PORTRAIT);

		expect(after.project.look).toBe(doc.project.look);
		// Through the reader: the write materialises the blob, so its raw keys differ from a sparse
		// one, but no value may change, the look's `fontSize`, `color` and `fx` least of all.
		expect(getStoredCaptionSettings(after, PORTRAIT)).toEqual({
			...getStoredCaptionSettings(doc, PORTRAIT),
			...patch,
		});
	});

	it("never copies the look into the stored blob, so a later Customize is not shadowed", () => {
		const look = lookOf("neon");
		const doc = withLook(fixtureDocument(), look);
		const after = patchCaptionSettings(doc, { enabled: true }, PORTRAIT);
		const stored = getStoredCaptionSettings(after, PORTRAIT);

		// Neon's face is nothing like the defaults, so a copy would show here.
		expect(look.subtitle.fontSize).not.toBe(DEFAULT_CAPTION_SETTINGS.fontSize);
		expect(stored.fontSize).toBe(DEFAULT_CAPTION_SETTINGS.fontSize);
		expect(stored.color).toBe(DEFAULT_CAPTION_SETTINGS.color);
		expect(stored.fx).toBeNull();
		expect(blobOf(after)).not.toHaveProperty("safe");

		// And what the renderer reads is still the look's.
		expect(getCaptionSettings(after, PORTRAIT)).toMatchObject({
			enabled: true,
			fontSize: look.subtitle.fontSize,
			color: look.subtitle.color,
			fx: look.subtitle.fx,
		});
	});

	it("writes none of the four resolved keys into the blob", () => {
		const after = patchCaptionSettings(lookedDoc(), { enabled: true }, PORTRAIT);
		for (const key of RESOLVED_ONLY) expect(blobOf(after)).not.toHaveProperty(key);
	});

	it("does not write them either when the patch carries them", () => {
		const resolved = getCaptionSettings(lookedDoc(), PORTRAIT);
		const after = patchCaptionSettings(
			lookedDoc(),
			{
				enabled: true,
				safe: resolved.safe,
				fontFallback: resolved.fontFallback,
				letterEm: 0.5,
				motion: resolved.motion,
			},
			PORTRAIT,
		);
		for (const key of RESOLVED_ONLY) expect(blobOf(after)).not.toHaveProperty(key);
		expect(lookRead(after)).toEqual(lookedDoc().project.look);
	});
});

describe("a setting the look owns, on a project with a look", () => {
	it("lands in the look, and the stored blob keeps its own value", () => {
		const doc = lookedDoc();
		const after = patchCaptionSettings(
			doc,
			{ fontSize: 40, color: "#112233", maxWordsPerLine: 2, textCase: "as-spoken" },
			PORTRAIT,
		);
		const look = lookRead(after);

		expect(look.subtitle.fontSize).toBe(40);
		expect(look.subtitle.color).toBe("#112233");
		expect(look.lines.maxWordsPerLine).toBe(2);
		expect(look.subtitle.textCase).toBe("as-spoken");
		expect(getStoredCaptionSettings(after, PORTRAIT).fontSize).toBe(
			getStoredCaptionSettings(doc, PORTRAIT).fontSize,
		);
		// What is drawn is the edited look.
		expect(getCaptionSettings(after, PORTRAIT)).toMatchObject({
			fontSize: 40,
			color: "#112233",
			maxWordsPerLine: 2,
			textCase: "as-spoken",
		});
	});

	it("keeps every other setting of the look as it was", () => {
		const doc = lookedDoc();
		const before = lookRead(doc);
		const look = lookRead(patchCaptionSettings(doc, { fontSize: 40 }, PORTRAIT));

		expect(look).toEqual({ ...before, subtitle: { ...before.subtitle, fontSize: 40 } });
	});

	it("takes a look-owned patch together with a stored one, each to its place", () => {
		const doc = lookedDoc();
		const after = patchCaptionSettings(doc, { enabled: true, fontSize: 40 }, PORTRAIT);

		expect(lookRead(after).subtitle.fontSize).toBe(40);
		expect(getStoredCaptionSettings(after, PORTRAIT).enabled).toBe(true);
		expect(getStoredCaptionSettings(after, PORTRAIT).fontSize).toBe(
			DEFAULT_CAPTION_SETTINGS.fontSize,
		);
	});

	it("leaves the document it was given as it was", () => {
		const doc = lookedDoc();
		const lookBefore = JSON.stringify(doc.project.look);
		const blobBefore = JSON.stringify(doc.legacyEditor);
		patchCaptionSettings(doc, { enabled: true, fontSize: 40, insetY: 12 }, PORTRAIT);

		expect(JSON.stringify(doc.project.look)).toBe(lookBefore);
		expect(JSON.stringify(doc.legacyEditor)).toBe(blobBefore);
	});

	it("keeps the stored blob in step with Show captions when the look is edited", () => {
		const shown = patchCaptionSettings(lookedDoc(), { enabled: true }, PORTRAIT);
		const edited = patchCaptionSettings(shown, { fontSize: 40 }, PORTRAIT);

		expect(getStoredCaptionSettings(edited, PORTRAIT).enabled).toBe(true);
		expect(getCaptionSettings(edited, PORTRAIT).enabled).toBe(true);
	});
});

describe("Position on a project with a look (Review Focus 2)", () => {
	it("writes the place of the current shape and leaves the other shape's", () => {
		const after = patchCaptionSettings(lookedDoc(), { insetY: 30 }, PORTRAIT);
		const look = lookRead(after);

		expect(look.positions.portrait.insetY).toBe(30);
		expect(look.positions.landscape.insetY).toBe(1.5);
		expect(getCaptionSettings(after, LANDSCAPE).insetY).toBe(1.5);
		expect(getCaptionSettings(after, PORTRAIT).insetY).toBe(30);
	});

	it("writes the landscape place when the frame is landscape", () => {
		const doc = lookedDoc();
		const after = patchCaptionSettings(doc, { insetY: 6, anchorV: "top" }, LANDSCAPE);
		const look = lookRead(after);

		expect(look.positions.landscape).toMatchObject({ insetY: 6, anchorV: "top" });
		expect(look.positions.portrait).toEqual(lookRead(doc).positions.portrait);
	});

	it("takes the four place settings, and only those, from the patch", () => {
		const doc = lookedDoc();
		const before = lookRead(doc).positions.portrait;
		const after = lookRead(
			patchCaptionSettings(
				doc,
				{ anchorV: "top", insetY: 30, anchorH: "left", insetX: 8 },
				PORTRAIT,
			),
		).positions.portrait;

		expect(after).toEqual({
			...before,
			anchorV: "top",
			insetY: 30,
			anchorH: "left",
			insetX: 8,
		});
	});

	it("counts a square frame as portrait, as the look's reader does", () => {
		const after = patchCaptionSettings(lookedDoc(), { insetY: 30 }, 1);
		expect(lookRead(after).positions.portrait.insetY).toBe(30);
		expect(lookRead(after).positions.landscape.insetY).toBe(1.5);
	});

	it("stores 25 for a portrait Position of 10, leaves the landscape one, and leaves the floor", () => {
		// The safe frame ends at y 1440, which is `insetY` 25 at 1920: a Position of 10 would put the
		// bottom edge at y 1728, so the look keeps 25. The face guard's floor is a separate number.
		const doc = lookedDoc();
		const before = lookRead(doc);
		const after = patchCaptionSettings(doc, { insetY: 10 }, PORTRAIT);
		const look = lookRead(after);

		expect(look.positions.portrait.insetY).toBe(25);
		expect(look.positions.portrait.floorInsetY).toBe(before.positions.portrait.floorInsetY);
		expect(look.positions.landscape).toEqual(before.positions.landscape);
		expect(getCaptionSettings(after, PORTRAIT).insetY).toBe(25);
		expect(getCaptionSettings(after, LANDSCAPE).insetY).toBe(1.5);
	});

	it("keeps a landscape Position of 10 as 10: only the portrait frame has a safe bottom", () => {
		const doc = lookedDoc();
		const after = patchCaptionSettings(doc, { insetY: 10 }, LANDSCAPE);
		const look = lookRead(after);

		expect(look.positions.landscape.insetY).toBe(10);
		expect(look.positions.portrait).toEqual(lookRead(doc).positions.portrait);
	});
});

describe("the look's bounds on a write", () => {
	it("pulls every number the patch carries into range, and reads back readable", () => {
		const after = patchCaptionSettings(
			lookedDoc(),
			{ insetY: 99, backgroundOpacity: 0.1, maxCharsPerLine: 3, fontSize: 9999 },
			PORTRAIT,
		);
		const look = lookRead(after);

		expect(look.positions.portrait.insetY).toBe(50);
		expect(look.subtitle.backgroundOpacity).toBe(0.4);
		expect(look.lines.maxCharsPerLine).toBe(8);
		expect(look.subtitle.fontSize).toBe(200);
	});

	it("pulls the other end in too", () => {
		const after = patchCaptionSettings(
			lookedDoc(),
			{ insetY: -4, insetX: 80, backgroundOpacity: 5, maxCharsPerLine: 500, fontSize: 1 },
			PORTRAIT,
		);
		const look = lookRead(after);

		expect(look.positions.portrait.insetY).toBe(25);
		expect(look.positions.portrait.insetX).toBe(25);
		expect(look.subtitle.backgroundOpacity).toBe(0.9);
		expect(look.lines.maxCharsPerLine).toBe(60);
		expect(look.subtitle.fontSize).toBe(12);
	});

	it("never leaves a number the look cannot be read with: a patch with NaN keeps the look readable", () => {
		const after = patchCaptionSettings(lookedDoc(), { fontSize: Number.NaN }, PORTRAIT);
		expect(readProjectLook(after)).not.toBeNull();
		expect(lookRead(after).subtitle.fontSize).toBe(12);
	});

	it("whole words and letters per line", () => {
		const after = patchCaptionSettings(
			lookedDoc(),
			{ maxWordsPerLine: 2.6, maxCharsPerLine: 20.4 },
			PORTRAIT,
		);
		expect(lookRead(after).lines).toMatchObject({ maxWordsPerLine: 3, maxCharsPerLine: 20 });
	});
});

describe("a setting a look has no use for", () => {
	it("is dropped: the project reads as it did", () => {
		const doc = lookedDoc();
		const after = patchCaptionSettings(
			doc,
			{
				language: "fr",
				minWordsPerLine: 5,
				emphasis: "big-word",
				lineRules: "legacy",
				pop: true,
				emphasisColor: "#ff0000",
				emphasisFont: "Georgia",
				emphasisItalic: false,
				emphasisSize: 3,
				dropPunctuation: true,
			},
			PORTRAIT,
		);
		const settings = getCaptionSettings(after, PORTRAIT);

		expect(settings.language).toBeNull();
		expect(settings.emphasis).toBe("none");
		expect(settings.lineRules).toBe("plugin");
		expect(settings.minWordsPerLine).toBe(1);
		expect(settings.pop).toBe(false);
		expect(settings.dropPunctuation).toBe(false);
		// Nor did it reach the stored blob, where a later look-less read would find it.
		expect(getStoredCaptionSettings(after, PORTRAIT)).toEqual(
			getStoredCaptionSettings(doc, PORTRAIT),
		);
		expect(after.project.look).toBe(doc.project.look);
	});
});

describe("choosing a second look", () => {
	it("replaces every customisation of the first", () => {
		const customised = patchCaptionSettings(
			lookedDoc(),
			{ fontSize: 40, insetY: 30, maxWordsPerLine: 2 },
			PORTRAIT,
		);
		expect(lookRead(customised).subtitle.fontSize).toBe(40);

		const second = withLook(customised, lookOf("neon"));
		expect(readProjectLook(second)).toEqual(lookOf("neon"));
	});

	it("is not shadowed by a Show captions toggle made before it", () => {
		const shown = patchCaptionSettings(lookedDoc("filmareto"), { enabled: true }, PORTRAIT);
		const neon = lookOf("neon");
		const settings = getCaptionSettings(withLook(shown, neon), PORTRAIT);

		expect(settings.enabled).toBe(true);
		expect(settings.fontFamily).toBe(neon.subtitle.fontFamily);
		expect(settings.fontSize).toBe(neon.subtitle.fontSize);
		expect(settings.fx).toEqual(neon.subtitle.fx);
	});
});

describe("a project with no look", () => {
	const legacy = (): AxcutDocument => fixtureDocument({ captions: { enabled: true } });

	it("keeps writing into the blob, and creates no look", () => {
		const after = patchCaptionSettings(legacy(), { fontSize: 40 }, PORTRAIT);

		expect(blobOf(after).fontSize).toBe(40);
		expect(after.project.look).toBeUndefined();
		expect(readProjectLook(after)).toBeNull();
		expect(getCaptionSettings(after, PORTRAIT).fontSize).toBe(40);
	});

	it("never writes the five resolved keys", () => {
		const after = patchCaptionSettings(legacy(), { fontSize: 40 }, PORTRAIT);
		for (const key of RESOLVED_ONLY) expect(blobOf(after)).not.toHaveProperty(key);
	});

	it("writes every other setting, as a patch always did", () => {
		const after = patchCaptionSettings(legacy(), { fontSize: 40 }, PORTRAIT);
		const expected = Object.keys(DEFAULT_CAPTION_SETTINGS)
			.filter((key) => !(RESOLVED_ONLY as readonly string[]).includes(key))
			.sort();

		expect(Object.keys(blobOf(after)).sort()).toEqual(expected);
	});

	it("does not write them when the patch carries them", () => {
		const after = patchCaptionSettings(
			legacy(),
			{ fontSize: 40, safe: { columnPct: 50, floorInsetY: 20 }, letterEm: 0.5 },
			PORTRAIT,
		);
		for (const key of RESOLVED_ONLY) expect(blobOf(after)).not.toHaveProperty(key);
	});

	it("still takes every setting, a dropped one of a look included", () => {
		const after = patchCaptionSettings(
			legacy(),
			{ language: "fr", pop: true, emphasis: "big-word", minWordsPerLine: 3, insetY: 12 },
			PORTRAIT,
		);

		expect(getCaptionSettings(after, PORTRAIT)).toMatchObject({
			language: "fr",
			pop: true,
			emphasis: "big-word",
			minWordsPerLine: 3,
			insetY: 12,
		});
	});

	it("still clamps the inset and the plate opacity", () => {
		const after = patchCaptionSettings(
			legacy(),
			{ insetY: 99, insetX: 99, backgroundOpacity: 0.1 },
			PORTRAIT,
		);

		expect(blobOf(after)).toMatchObject({ insetY: 50, insetX: 25, backgroundOpacity: 0.4 });
	});
});

describe("a project whose look cannot be read", () => {
	it("is a project with no look: the write goes to the blob and the bad look is left alone", () => {
		const base = fixtureDocument({ captions: { enabled: true } });
		const doc: AxcutDocument = { ...base, project: { ...base.project, look: { version: 99 } } };
		const after = patchCaptionSettings(doc, { fontSize: 40 }, PORTRAIT);

		expect(blobOf(after).fontSize).toBe(40);
		expect(after.project.look).toBe(doc.project.look);
		for (const key of RESOLVED_ONLY) expect(blobOf(after)).not.toHaveProperty(key);
	});
});

describe("splitPatchForLook", () => {
	// Every setting there is, so a key the table forgot shows as a missing or an extra name.
	const everything = splitPatchForLook(DEFAULT_CAPTION_SETTINGS);

	it("sends the subtitle's face to the subtitle", () => {
		expect(Object.keys(everything.subtitle).sort()).toEqual(
			[
				"fontFamily",
				"fontWeight",
				"fontSize",
				"color",
				"textCase",
				"backgroundEnabled",
				"backgroundColor",
				"backgroundOpacity",
				"strokeEm",
				"strokeColor",
				"shadow",
				"activeWordColor",
				"activeWordPill",
				"activeWordPop",
				"activeWordHold",
				"activeWordGlow",
				"pillSlides",
				"build",
				"pastWordColor",
				"futureWordColor",
				"twoLines",
				"fx",
			].sort(),
		);
	});

	it("sends the line rules to the lines, and the four place settings to the place", () => {
		expect(Object.keys(everything.lines).sort()).toEqual(
			["maxWordsPerLine", "maxCharsPerLine", "keepPunctuation", "breakAtPunctuation"].sort(),
		);
		expect(Object.keys(everything.placement).sort()).toEqual(
			["anchorV", "insetY", "anchorH", "insetX"].sort(),
		);
	});

	it("keeps Show captions, the lane, the face guard and the emoji for the blob", () => {
		expect(Object.keys(everything.stored).sort()).toEqual(
			["enabled", "captionLane", "avoidFace", "emoji"].sort(),
		);
	});

	it("drops the rest: what a look never reads, and the five resolved keys", () => {
		const routed = new Set([
			...Object.keys(everything.subtitle),
			...Object.keys(everything.lines),
			...Object.keys(everything.placement),
			...Object.keys(everything.stored),
		]);
		const dropped = Object.keys(DEFAULT_CAPTION_SETTINGS)
			.filter((key) => !routed.has(key))
			.sort();

		expect(dropped).toEqual(
			[
				"minWordsPerLine",
				"language",
				"lineRules",
				"emphasis",
				"emphasisColor",
				"emphasisFont",
				"emphasisItalic",
				"emphasisSize",
				"dropPunctuation",
				"pop",
				...RESOLVED_ONLY,
			].sort(),
		);
	});

	it("carries the values as they are, null included", () => {
		const parts = splitPatchForLook({ activeWordColor: null, fx: null, fontSize: 40 });
		expect(parts.subtitle).toEqual({ activeWordColor: null, fx: null, fontSize: 40 });
	});

	it("passes over a key whose value is undefined, and a key it does not know", () => {
		const parts = splitPatchForLook({
			fontSize: undefined,
			enabled: undefined,
			bogus: 1,
		} as never);
		expect(parts).toEqual({ subtitle: {}, lines: {}, placement: {}, stored: {} });
	});

	it("does not read a key it does not know off the prototype", () => {
		const parts = splitPatchForLook(
			JSON.parse('{"constructor": 1, "__proto__": 2, "toString": 3}'),
		);
		expect(parts).toEqual({ subtitle: {}, lines: {}, placement: {}, stored: {} });
	});
});

describe("applyLookPatch", () => {
	it("returns a new look and leaves the one it was given as it was", () => {
		const look = lookOf("filmareto");
		const before = JSON.stringify(look);
		const parts = splitPatchForLook({ fontSize: 40, insetY: 30, maxWordsPerLine: 2 });
		const next = applyLookPatch(look, parts, "portrait");

		expect(JSON.stringify(look)).toBe(before);
		expect(next).not.toBe(look);
		expect(next.subtitle.fontSize).toBe(40);
		expect(next.positions.portrait.insetY).toBe(30);
		expect(next.lines.maxWordsPerLine).toBe(2);
		expect(next.positions.landscape).toEqual(look.positions.landscape);
	});

	it("puts the place into the shape it is told", () => {
		const look = lookOf("filmareto");
		const parts = splitPatchForLook({ insetX: 4 });

		expect(applyLookPatch(look, parts, "landscape").positions.landscape.insetX).toBe(4);
		expect(applyLookPatch(look, parts, "landscape").positions.portrait.insetX).toBe(
			look.positions.portrait.insetX,
		);
	});

	it("clamps, so the look it returns is in range", () => {
		const look = lookOf("filmareto");
		const next = applyLookPatch(
			look,
			splitPatchForLook({ fontSize: 9999, insetY: 99, maxCharsPerLine: 3 }),
			"portrait",
		);

		expect(next.subtitle.fontSize).toBe(200);
		expect(next.positions.portrait.insetY).toBe(50);
		expect(next.lines.maxCharsPerLine).toBe(8);
	});

	it("is the look as it was, clamped, when the patch has nothing for it", () => {
		const look = lookOf("neon");
		expect(applyLookPatch(look, splitPatchForLook({ enabled: true }), "portrait")).toEqual(look);
	});
});

// The font is the one look setting that drags two others with it. `fontFallback` and `letterEm` are
// resolved-only keys (a patch cannot carry them), so a change of `fontFamily` has to set them inside
// the look itself, or a font from the Mac would be measured at the width of the font before it.
describe("a change of font on a project with a look", () => {
	/** An own look of Neon, with the face changed. */
	const ownWith = (face: Partial<Look["subtitle"]>): Look => {
		const neon = lookOf("neon");
		return {
			...neon,
			id: "mine_00000001",
			name: "Mine",
			source: "mine",
			subtitle: { ...neon.subtitle, ...face },
		};
	};
	const docWith = (look: Look): AxcutDocument => withLook(fixtureDocument(), look);

	it("gives a font from this Mac the Geologica Black stand-in and 0.7 em a letter, in the same write", () => {
		const after = patchCaptionSettings(
			lookedDoc("neon"),
			{ fontFamily: "CF Asty Std Black" },
			PORTRAIT,
		);

		expect(lookRead(after).subtitle).toMatchObject({
			fontFamily: "CF Asty Std Black",
			fontFallback: "Geologica Black",
			letterEm: 0.7,
		});
		// What the renderer is told: the name unclamped, with the stand-in and the width.
		expect(getCaptionSettings(after, PORTRAIT)).toMatchObject({
			fontFamily: "CF Asty Std Black",
			fontFallback: "Geologica Black",
			letterEm: 0.7,
		});
	});

	it("keeps a width the look already sets, for the next font from this Mac", () => {
		const doc = docWith(ownWith({ fontFamily: "CF Asty Std Black", letterEm: 0.55 }));
		const after = patchCaptionSettings(doc, { fontFamily: "CF Asty Std Light" }, PORTRAIT);

		expect(lookRead(after).subtitle).toMatchObject({
			fontFamily: "CF Asty Std Light",
			letterEm: 0.55,
		});
	});

	it("gives a new font from this Mac Geologica Black as its stand-in, not the old one's", () => {
		const doc = docWith(
			ownWith({ fontFamily: "CF Asty Std Black", fontFallback: "Syne ExtraBold" }),
		);
		const after = patchCaptionSettings(doc, { fontFamily: "Calibri" }, PORTRAIT);

		expect(lookRead(after).subtitle.fontFallback).toBe("Geologica Black");
	});

	it("leaves a shipped family no width of its own: the font before it takes its 0.7 with it", () => {
		const onMac = patchCaptionSettings(
			lookedDoc("neon"),
			{ fontFamily: "CF Asty Std Black" },
			PORTRAIT,
		);
		const back = patchCaptionSettings(onMac, { fontFamily: "Inter" }, PORTRAIT);

		const subtitle = lookRead(back).subtitle;
		expect(subtitle.fontFamily).toBe("Inter");
		expect(subtitle).not.toHaveProperty("letterEm");
		expect(getCaptionSettings(back, PORTRAIT).letterEm).toBeNull();
		// Geologica Black is the stand-in of every look, a shipped family included: never drawn for it.
		expect(subtitle.fontFallback).toBe("Geologica Black");
	});

	it("does not touch the width of the same font named again", () => {
		const doc = docWith(ownWith({ fontFamily: "Inter", letterEm: 0.9 }));
		const after = patchCaptionSettings(doc, { fontFamily: "Inter", fontSize: 40 }, PORTRAIT);

		expect(lookRead(after).subtitle).toMatchObject({
			fontFamily: "Inter",
			letterEm: 0.9,
			fontSize: 40,
		});
	});

	it("does not touch either of them when the patch has no font", () => {
		const doc = docWith(ownWith({ fontFamily: "CF Asty Std Black", letterEm: 0.55 }));
		const after = patchCaptionSettings(doc, { fontSize: 40 }, PORTRAIT);

		expect(lookRead(after).subtitle).toMatchObject({
			letterEm: 0.55,
			fontFallback: "Geologica Black",
		});
	});

	it("is the one write: a single document comes back, the stored blob without either key", () => {
		const after = patchCaptionSettings(
			lookedDoc("neon"),
			{ fontFamily: "CF Asty Std Black" },
			PORTRAIT,
		);

		expect(blobOf(after)).not.toHaveProperty("fontFallback");
		expect(blobOf(after)).not.toHaveProperty("letterEm");
		// The name is the look's: the blob keeps the font it had.
		expect(blobOf(after).fontFamily).toBe(DEFAULT_CAPTION_SETTINGS.fontFamily);
	});
});

describe("a Background chosen on a look that draws a pill (Plain)", () => {
	// Plain is black text on a white pill that is `fx.linePlate`, with `backgroundEnabled` off. The
	// compositor draws the block plate first, the pill on top of it, then the text: a dark block with
	// the text turned white would be white on the white pill. So a Background REPLACES the pill.
	const drawn = (doc: AxcutDocument) => getCaptionSettings(doc, PORTRAIT);

	it("starts as a white pill behind black text", () => {
		const settings = drawn(lookedDoc("plain"));
		expect(settings.fx?.linePlate?.color).toBe("#FFFFFF");
		expect(settings.backgroundEnabled).toBe(false);
	});

	it.each([
		["dark", "#ffffff"],
		["light", "#000000"],
	] as const)("%s draws no pill, and text that reads on the block", (plate, text) => {
		const doc = lookedDoc("plain");
		const after = patchCaptionSettings(doc, captionPlatePatch(drawn(doc), plate), PORTRAIT);
		const settings = drawn(after);

		expect(settings.fx?.linePlate).toBeUndefined();
		expect(settings.backgroundEnabled).toBe(true);
		expect(settings.color.toLowerCase()).toBe(text);
		expect(contrastRatio(settings.color, settings.backgroundColor)).toBeGreaterThanOrEqual(
			MIN_TEXT_CONTRAST,
		);
	});

	it("is one write: the pill leaves the look's copy, and the stored blob gets nothing from it", () => {
		const doc = lookedDoc("plain");
		const after = patchCaptionSettings(doc, captionPlatePatch(drawn(doc), "dark"), PORTRAIT);

		expect(lookRead(after).subtitle.fx).toBeNull();
		expect(getStoredCaptionSettings(after, PORTRAIT).fx).toBeNull();
		expect(getStoredCaptionSettings(after, PORTRAIT).backgroundEnabled).toBe(
			getStoredCaptionSettings(doc, PORTRAIT).backgroundEnabled,
		);
		// The rest of the look is as it was.
		const before = lookRead(doc);
		expect(lookRead(after).subtitle).toEqual({
			...before.subtitle,
			fx: null,
			backgroundEnabled: true,
			backgroundColor: "#000000",
			color: "#ffffff",
		});
	});

	it("keeps the other effects of the look when it drops the pill", () => {
		const own: Look = {
			...lookOf("plain"),
			id: "mine_00000001",
			name: "Mine",
			source: "mine",
			subtitle: {
				...lookOf("plain").subtitle,
				fx: { ...lookOf("plain").subtitle.fx, trackingEm: 0.04 },
			},
		};
		const doc = withLook(fixtureDocument(), own);
		const after = patchCaptionSettings(doc, captionPlatePatch(drawn(doc), "light"), PORTRAIT);

		expect(lookRead(after).subtitle.fx).toEqual({ trackingEm: 0.04 });
	});

	it("keeps the pill when None is chosen: nothing changes", () => {
		const doc = lookedDoc("plain");
		const after = patchCaptionSettings(doc, captionPlatePatch(drawn(doc), "none"), PORTRAIT);

		expect(lookRead(after)).toEqual(lookRead(doc));
		expect(drawn(after).fx?.linePlate).toBeDefined();
	});

	it("keeps the pill when only the plate's opacity is moved", () => {
		const doc = lookedDoc("plain");
		const after = patchCaptionSettings(doc, { backgroundOpacity: 0.8 }, PORTRAIT);

		expect(drawn(after).fx?.linePlate).toBeDefined();
	});

	it("a look with no pill behaves as it did: its fx stays as it was", () => {
		const doc = lookedDoc("filmareto");
		const after = patchCaptionSettings(doc, captionPlatePatch(drawn(doc), "dark"), PORTRAIT);

		expect(lookRead(after).subtitle.fx).toBeNull();
		expect(lookRead(after).subtitle).toEqual({
			...lookRead(doc).subtitle,
			backgroundEnabled: true,
			backgroundColor: "#000000",
		});
		// Neon carries other effects and no pill: they are not touched.
		const neon = lookedDoc("neon");
		const neonAfter = patchCaptionSettings(neon, captionPlatePatch(drawn(neon), "dark"), PORTRAIT);
		expect(lookRead(neonAfter).subtitle.fx).toEqual(lookRead(neon).subtitle.fx);
	});

	it("a patch that carries its own fx is taken as written", () => {
		const doc = lookedDoc("plain");
		const fx = lookRead(doc).subtitle.fx;
		const after = patchCaptionSettings(doc, { backgroundEnabled: true, fx }, PORTRAIT);

		expect(lookRead(after).subtitle.fx).toEqual(fx);
	});

	it("an old project keeps the pill of its style: no look, no change", () => {
		const legacy = patchCaptionSettings(
			fixtureDocument(),
			{ enabled: true, ...captionStylePatch("tiktok", PORTRAIT) },
			PORTRAIT,
		);
		const before = getCaptionSettings(legacy, PORTRAIT);
		expect(before.fx?.linePlate).toBeDefined();

		const after = patchCaptionSettings(legacy, captionPlatePatch(before, "dark"), PORTRAIT);
		expect(getCaptionSettings(after, PORTRAIT).fx).toEqual(before.fx);
	});
});
