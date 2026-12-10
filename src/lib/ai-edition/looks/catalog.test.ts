import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readFontMetrics } from "@/lib/ai-edition/annotations/fontTables";
import { TEXT_FONT_FAMILIES, textFontFile } from "@/lib/textFonts";
import { CAPTION_FONT_SIZE_MAX, CAPTION_FONT_SIZE_MIN } from "../captions/limits";
import { BUILT_IN_LOOKS, builtInLook, DEFAULT_LOOK_ID } from "./catalog";
import {
	FONTS_WITHOUT_GREEK,
	type FontRef,
	greekFontFamilies,
	type Look,
	PORTRAIT_FRAME,
	readLook,
} from "./model";

const byId = (id: string): Look => {
	const look = builtInLook(id);
	if (!look) throw new Error(`no built-in look ${id}`);
	return look;
};

const HEX = /^#[0-9A-F]{6}$/;
const RGBA = /^rgba\(/;

describe("the catalog", () => {
	it("holds the five looks, in this order, and Filmareto is the default", () => {
		expect(BUILT_IN_LOOKS.map((look) => look.id)).toEqual([
			"filmareto",
			"plain",
			"editorial",
			"neon",
			"tutorial",
		]);
		expect(BUILT_IN_LOOKS.map((look) => look.name)).toEqual([
			"Filmareto",
			"Plain",
			"Editorial",
			"Neon",
			"Tutorial",
		]);
		expect(DEFAULT_LOOK_ID).toBe("filmareto");
	});

	it("gives a deep copy, so a caller can never change the catalog", () => {
		const first = byId("filmareto");
		const second = byId("filmareto");
		expect(first).not.toBe(second);
		expect(first).toEqual(second);
		first.name = "Changed";
		first.subtitle.fontSize = 99;
		first.emphasis.kinds.push("invert");
		first.emphasis.fonts.serif.family = "Other";
		first.positions.portrait.insetY = 1;
		first.motion.frames.card[0] = 99;
		expect(byId("filmareto")).toEqual(second);
		expect(BUILT_IN_LOOKS[0].name).toBe("Filmareto");
		expect(BUILT_IN_LOOKS[0].subtitle.fontSize).toBe(39);
		expect(BUILT_IN_LOOKS[0].emphasis.kinds).toEqual(["wide", "box", "counter"]);
	});

	it("answers null for an id it does not know", () => {
		expect(builtInLook("nope")).toBeNull();
		expect(builtInLook("")).toBeNull();
	});
});

describe("the spec's literal values", () => {
	it("Filmareto: orange emphasis, wide, box and counter", () => {
		const look = byId("filmareto");
		expect(look.emphasis.color).toBe("#FF7A1A");
		expect(look.emphasis.kinds).toEqual(["wide", "box", "counter"]);
		expect(look.subtitle.fontFamily).toBe("Geologica Black");
		expect(look.subtitle.textCase).toBe("upper");
		expect(look.subtitle.color).toBe("#FFFFFF");
	});

	it("Neon: cyan emphasis, serif word, wide and counter", () => {
		const look = byId("neon");
		expect(look.emphasis.color).toBe("#40D9FF");
		expect(look.emphasis.kinds).toEqual(["serif-word", "wide", "counter"]);
	});

	it("Editorial: key word, serif word and counter, in a serif of the Mac", () => {
		const look = byId("editorial");
		expect(look.emphasis.kinds).toEqual(["key-word", "serif-word", "counter"]);
		expect(look.emphasis.fonts.serif).toEqual({
			family: "Baskerville Bold Italic",
			fallback: "LT Remark Black Italic",
		});
	});

	it("Plain: black letters on a white plate, no emphasis", () => {
		const look = byId("plain");
		expect(look.emphasis.kinds).toEqual([]);
		expect(look.subtitle.color).toBe("#000000");
		expect(look.subtitle.fx?.linePlate?.color).toBe("#FFFFFF");
		expect(look.subtitle.fx?.linePlate).toEqual({
			color: "#FFFFFF",
			radiusEm: 0.41,
			padXEm: 0.56,
			padYEm: 0.38,
		});
	});

	it("Tutorial: key word and counter, and the three word colours set", () => {
		const look = byId("tutorial");
		expect(look.emphasis.kinds).toEqual(["key-word", "counter"]);
		expect(look.subtitle.activeWordColor).toBe("#FFFFFF");
		expect(look.subtitle.pastWordColor).toBe("rgba(255, 255, 255, 0.75)");
		expect(look.subtitle.futureWordColor).toBe("rgba(255, 255, 255, 0.4)");
		expect(look.subtitle.fontWeight).toBe("bold");
		expect(look.subtitle.fontSize).toBe(36);
	});

	it("the other four have no word colours", () => {
		for (const id of ["filmareto", "plain", "editorial", "neon"]) {
			const { subtitle } = byId(id);
			expect(subtitle.activeWordColor).toBeNull();
			expect(subtitle.pastWordColor).toBeNull();
			expect(subtitle.futureWordColor).toBeNull();
		}
	});

	it("carries the plugin's sizes, strokes and shadows", () => {
		const sizes = BUILT_IN_LOOKS.map((look) => look.subtitle.fontSize);
		expect(sizes).toEqual([39, 30, 30, 30, 36]);
		const strokes = BUILT_IN_LOOKS.map((look) => look.subtitle.strokeEm);
		expect(strokes).toEqual([0.06, 0, 0.04, 0.04, 0.04]);
		const shadows = BUILT_IN_LOOKS.map((look) => look.subtitle.shadow);
		expect(shadows).toEqual([true, false, true, true, true]);
		expect(BUILT_IN_LOOKS.map((look) => look.subtitle.fontFamily)).toEqual([
			"Geologica Black",
			"Geologica Black",
			"Inter",
			"Source Sans Black",
			"Inter",
		]);
		expect(BUILT_IN_LOOKS.map((look) => look.graphics.titleFont.family)).toEqual([
			"Geologica Black",
			"Geologica Black",
			"Inter",
			"Syne ExtraBold",
			"Inter",
		]);
		expect(BUILT_IN_LOOKS.map((look) => look.graphics.keycaps)).toEqual([
			"dark",
			"light",
			"dark",
			"dark",
			"dark",
		]);
	});

	it("carries the graphics cards of each look", () => {
		expect(BUILT_IN_LOOKS.map((look) => [look.graphics.fill, look.graphics.fillOpacity])).toEqual([
			["#FF7A1A", 1],
			["#FFFFFF", 1],
			["#000000", 0.35],
			["#0B0F14", 1],
			["#14161B", 1],
		]);
		expect(BUILT_IN_LOOKS.map((look) => look.graphics.stroke)).toEqual([
			null,
			null,
			{ color: "#FFFFFF", widthPx: 2 },
			{ color: "#40D9FF", widthPx: 3 },
			{ color: "#FFFFFF", widthPx: 3 },
		]);
	});
});

describe("every look", () => {
	it.each(
		BUILT_IN_LOOKS.map((look) => [look.id, look] as const),
	)("%s: read back unchanged", (_id, look) => {
		expect(readLook(look)).toEqual(look);
		expect(look.version).toBe(1);
		expect(look.source).toBe("app");
	});

	it.each(
		BUILT_IN_LOOKS.map((look) => [look.id, look] as const),
	)("%s: the shared values", (_id, look) => {
		expect(look.lines).toEqual({
			maxWordsPerLine: 3,
			maxCharsPerLine: 22,
			keepPunctuation: "?!;",
			breakAtPunctuation: true,
		});
		expect(look.subtitle).toMatchObject({
			fontFallback: "Geologica Black",
			backgroundEnabled: false,
			backgroundColor: "#000000",
			backgroundOpacity: 0.55,
			activeWordPill: null,
			activeWordPop: 1,
			activeWordHold: 1,
			activeWordGlow: null,
			pillSlides: false,
			build: false,
			twoLines: false,
		});
		expect(look.graphics.radiusPx).toBe(22);
		expect(look.emphasis.box).toEqual({
			fill: look.emphasis.color,
			text: "#FFFFFF",
			radiusPx: 14,
			padPx: [34, 20],
		});
		expect(look.emphasis.fonts.big).toEqual({
			family: "Geologica Black",
			fallback: "Geologica Black",
		});
		expect(look.emphasis.fonts.wide).toEqual({
			family: "Syne ExtraBold",
			fallback: "Syne ExtraBold",
		});
		expect(look.graphics.titleFont.fallback).toBe(look.graphics.titleFont.family);
	});

	it.each(
		BUILT_IN_LOOKS.map((look) => [look.id, look] as const),
	)("%s: no overshoot, soft or hard motion", (id, look) => {
		expect("pop" in look.subtitle).toBe(false);
		expect(look.motion).toEqual({
			fps: 30,
			easeIn: "power3.out",
			easeOut: "power3.in",
			exitRatio: 0.75,
			frames: { feedback: [3, 5], label: [8, 10], card: [10, 15], big: [15, 24] },
			subtitle: id === "tutorial" ? "cut" : "ease",
		});
	});

	it.each(
		BUILT_IN_LOOKS.map((look) => [look.id, look] as const),
	)("%s: positions of each shape", (_id, look) => {
		expect(look.positions.portrait).toEqual({
			anchorV: "bottom",
			insetY: 37.5,
			anchorH: "center",
			insetX: 6.1,
			columnPct: 66.67,
			floorInsetY: 25,
		});
		expect(look.positions.landscape).toEqual({
			anchorV: "bottom",
			insetY: 1.5,
			anchorH: "center",
			insetX: 10,
			columnPct: 68,
			floorInsetY: 11,
		});
	});

	it.each(
		BUILT_IN_LOOKS.map((look) => [look.id, look] as const),
	)("%s: the column fits the safe frame", (_id, look) => {
		const halfWidth = ((look.positions.portrait.columnPct / 100) * PORTRAIT_FRAME.width) / 2;
		expect(halfWidth).toBeLessThanOrEqual(PORTRAIT_FRAME.maxHalfWidth);
		expect(look.subtitle.fontSize).toBeGreaterThanOrEqual(CAPTION_FONT_SIZE_MIN);
		expect(look.subtitle.fontSize).toBeLessThanOrEqual(CAPTION_FONT_SIZE_MAX);
	});

	it.each(
		BUILT_IN_LOOKS.map((look) => [look.id, look] as const),
	)("%s: every colour is a hex or an rgba", (_id, look) => {
		const colours: Array<string | null | undefined> = [
			look.subtitle.color,
			look.subtitle.backgroundColor,
			look.subtitle.strokeColor,
			look.subtitle.activeWordColor,
			look.subtitle.pastWordColor,
			look.subtitle.futureWordColor,
			look.subtitle.fx?.linePlate?.color,
			look.emphasis.color,
			look.emphasis.box.fill,
			look.emphasis.box.text,
			look.graphics.fill,
			look.graphics.text,
			look.graphics.stroke?.color,
		];
		for (const colour of colours) {
			if (colour === null || colour === undefined) continue;
			expect(HEX.test(colour) || RGBA.test(colour), `${colour} in ${look.id}`).toBe(true);
		}
	});
});

describe("Greek", () => {
	const greek = greekFontFamilies() as string[];

	it("greekFontFamilies is the shipped families without the four that have no Greek", () => {
		expect(greek).toHaveLength(TEXT_FONT_FAMILIES.length - FONTS_WITHOUT_GREEK.length);
		for (const family of FONTS_WITHOUT_GREEK) expect(greek).not.toContain(family);
		expect(greek).toContain("Geologica Black");
		expect(greek).toContain("Inter");
	});

	it.each(
		BUILT_IN_LOOKS.map((look) => [look.id, look] as const),
	)("%s: every family it names has Greek", (_id, look) => {
		expect(greek).toContain(look.subtitle.fontFamily);
		expect(greek).toContain(look.graphics.titleFont.family);
		expect(greek).toContain(look.emphasis.fonts.big.family);
		expect(greek).toContain(look.emphasis.fonts.wide.family);
		expect(look.emphasis.fonts.serif.family).toBe("Baskerville Bold Italic");
		const refs: FontRef[] = [
			look.graphics.titleFont,
			look.emphasis.fonts.big,
			look.emphasis.fonts.serif,
			look.emphasis.fonts.wide,
		];
		for (const ref of refs) expect(greek).toContain(ref.fallback);
		expect(greek).toContain(look.subtitle.fontFallback);
	});

	const LETTERS = ["Π", "Ω", "ω", "ά", "ς", "ϊ"];

	it.each(
		TEXT_FONT_FAMILIES.map((family) => [family] as const),
	)("%s: has Greek exactly when it is not in FONTS_WITHOUT_GREEK", (family) => {
		const bytes = fs.readFileSync(path.join("public", textFontFile(family, "normal")));
		const metrics = readFontMetrics(bytes);
		expect(metrics).not.toBeNull();
		const hasAll = LETTERS.every(
			(letter) => metrics?.advanceOf(letter.codePointAt(0) ?? 0) !== null,
		);
		expect(hasAll).toBe(!(FONTS_WITHOUT_GREEK as readonly string[]).includes(family));
	});
});
