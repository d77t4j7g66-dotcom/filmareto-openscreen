import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readFontMetrics } from "@/lib/ai-edition/annotations/fontTables";
import { type TextFontFamily, textFontFile } from "@/lib/textFonts";
import data from "./fontMetrics.data.json";
import { fontBoxOf, lineWidthUnits, TABLE_FAMILIES } from "./metrics";

type Table = {
	unitsPerEm: number;
	ascent: number;
	descent: number;
	capHeight: number;
	advances: Record<string, number>;
};
const fonts = data.fonts as Record<string, Table>;

describe("the font table", () => {
	it("holds exactly the five families", () => {
		expect([...TABLE_FAMILIES]).toEqual([
			"Baskerville Bold Italic",
			"Geologica Black",
			"Inter",
			"LT Remark Black Italic",
			"Syne ExtraBold",
		]);
		expect(Object.keys(fonts).sort()).toEqual([...TABLE_FAMILIES]);
	});

	it("carries the generator's name and version", () => {
		expect(data.version).toBe(1);
		expect(data.generatedBy).toBe("scripts/gen-emphasis-metrics.py");
	});

	it("reads Baskerville Bold Italic", () => {
		const font = fonts["Baskerville Bold Italic"];
		expect([font.unitsPerEm, font.ascent, font.descent, font.capHeight]).toEqual([
			2048, 1802, 511, 1356,
		]);
		expect(font.advances["Α"]).toBe(1387);
		expect(font.advances["α"]).toBe(1152);
		expect(font.advances["ο"]).toBe(1131);
		expect(font.advances["Π"]).toBe(1664);
		expect(font.advances[" "]).toBe(512);
	});

	// Fails when a font file changes without the table being generated again.
	it.each([
		"Geologica Black",
		"Syne ExtraBold",
		"LT Remark Black Italic",
		"Inter",
	])("%s matches its font file", (family) => {
		// Graphics draw Inter in Bold: the table holds the Bold file, not the Regular one.
		const weight = family === "Inter" ? "bold" : "normal";
		const file = readFileSync(path.join("public", textFontFile(family as TextFontFamily, weight)));
		const font = readFontMetrics(file);
		if (!font) throw new Error(`${family} unreadable`);
		const table = fonts[family];
		expect(table.unitsPerEm).toBe(font.unitsPerEm);
		expect(table.ascent).toBe(font.ascent);
		expect(table.descent).toBe(font.descent);
		expect(table.capHeight).toBe(font.capHeight);
		for (const [char, advance] of Object.entries(table.advances)) {
			expect(advance, char).toBe(font.advanceOf(char.codePointAt(0) ?? 0));
		}
	});

	// Baskerville and LT Remark have no arrow: it is drawn by a fallback font there, counted 1 em.
	it.each(["Geologica Black", "Inter", "Syne ExtraBold"])("%s has the arrow", (family) => {
		expect(fonts[family].advances["→"]).toBeGreaterThan(0);
	});

	it("covers Greek, Latin, digits and the usual marks in every family", () => {
		const wanted = [
			..."ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩαβγδεζηθικλμνξοπρςστυφχψωάέήίόύώϊϋΐΰ0123456789 .,;:!?-–—’«»€%",
			..."×+=/()@#&*\"'_",
			..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
		];
		for (const family of TABLE_FAMILIES) {
			for (const char of wanted)
				expect(fonts[family].advances[char], `${family} ${char}`).toBeDefined();
		}
	});
});

describe("lineWidthUnits", () => {
	it("sums the advances of a table family", () => {
		expect(lineWidthUnits("ΠΡΩΤΟ ΚΑΡΕ", "Geologica Black", 67)).toBeCloseTo(452.45, 1);
		expect(lineWidthUnits("ΠΡΩΤΟ ΚΑΡΕ", "Geologica Black", 67, { trackingEm: -0.03 })).toBeCloseTo(
			432.35,
			1,
		);
		expect(lineWidthUnits("αλγόριθμος", "Baskerville Bold Italic", 101)).toBeCloseTo(524.83, 1);
	});

	it("reads Inter's real advances", () => {
		const font = fonts.Inter;
		const sum = [..."Scale"].reduce((total, char) => total + font.advances[char], 0);
		expect(lineWidthUnits("Scale", "Inter", 30)).toBeCloseTo((sum / font.unitsPerEm) * 30, 6);
	});

	it("counts a character no font has as an em", () => {
		expect(lineWidthUnits("😀", "Geologica Black", 40)).toBe(40);
	});

	it("estimates a family with no table from its letter width", () => {
		expect(lineWidthUnits("abcdefghij", "CF Asty Std Black", 40, { letterEm: 0.7 })).toBeCloseTo(
			280,
			6,
		);
		expect(lineWidthUnits("abcdefghij", "CF Asty Std Black", 40, { upper: true })).toBeCloseTo(
			10 * 0.58 * 1.12 * 40,
			6,
		);
	});
});

describe("fontBoxOf", () => {
	it("falls back to a typical box", () => {
		expect(fontBoxOf("CF Asty Std Black")).toEqual({ ascentEm: 0.95, descentEm: 0.25, capEm: 0.7 });
	});

	it("reads Inter's box", () => {
		const box = fontBoxOf("Inter");
		expect(box.ascentEm).toBeGreaterThan(0.9);
		expect(box.capEm).toBeGreaterThan(0.65);
		expect(box.capEm).toBeLessThan(0.75);
	});

	it("reads a table family's box", () => {
		const box = fontBoxOf("Geologica Black");
		expect(box.capEm).toBe(0.7);
		expect(box.ascentEm).toBe(0.975);
	});
});
