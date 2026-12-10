import { describe, expect, it } from "vitest";
import { TEXT_FONT_FAMILIES } from "@/lib/textFonts";
import { fontNameOf, LOOK_FONT_NAME_MAX, lookFontName } from "./fontName";
import { FONTS_WITHOUT_GREEK } from "./model";

describe("fontNameOf", () => {
	it("trims, and cuts to 80 characters", () => {
		expect(fontNameOf("  CF Asty Std Black \n")).toBe("CF Asty Std Black");
		expect(fontNameOf("x".repeat(200))).toBe("x".repeat(LOOK_FONT_NAME_MAX));
		expect(LOOK_FONT_NAME_MAX).toBe(80);
	});

	it("writes a family the app ships the way the app spells it, whatever case it came in", () => {
		for (const family of TEXT_FONT_FAMILIES) {
			expect(fontNameOf(family.toLowerCase())).toBe(family);
			expect(fontNameOf(family.toUpperCase())).toBe(family);
			expect(fontNameOf(`  ${family}  `)).toBe(family);
		}
	});

	it("leaves the name of a font from the Mac as it was typed", () => {
		expect(fontNameOf("cf asty std black")).toBe("cf asty std black");
		expect(fontNameOf("CF Asty Std Black")).toBe("CF Asty Std Black");
	});

	it("is empty when nothing is left", () => {
		expect(fontNameOf("")).toBe("");
		expect(fontNameOf(" \t\n ")).toBe("");
	});
});

describe("lookFontName", () => {
	it("answers the name a look keeps", () => {
		expect(lookFontName("  inter ")).toEqual({ name: "Inter" });
		expect(lookFontName("CF Asty Std Black")).toEqual({ name: "CF Asty Std Black" });
	});

	it("refuses an empty name", () => {
		expect(lookFontName("")).toEqual({ refusal: "empty" });
		expect(lookFontName("   ")).toEqual({ refusal: "empty" });
	});

	it("refuses the four families with no Greek in any case, naming each as the app spells it", () => {
		for (const family of FONTS_WITHOUT_GREEK) {
			for (const typed of [family, family.toLowerCase(), family.toUpperCase(), ` ${family} `]) {
				expect(lookFontName(typed), typed).toEqual({ refusal: "noGreek", name: family });
			}
		}
	});

	it("takes every other shipped family", () => {
		const others = TEXT_FONT_FAMILIES.filter(
			(family) => !(FONTS_WITHOUT_GREEK as readonly string[]).includes(family),
		);
		expect(others.length).toBeGreaterThan(10);
		for (const family of others)
			expect(lookFontName(family.toLowerCase())).toEqual({ name: family });
	});
});
