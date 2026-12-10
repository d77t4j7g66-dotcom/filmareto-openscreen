// What the draw step does to a caption's text. On the plugin line rules the line engine has
// already decided the case, the tonos and the marks, so the draw step must not decide them again;
// on the legacy rules, and on a translation (which the engine never reads), it still does.

import { describe, expect, it } from "vitest";
import { captionShown, DEFAULT_CAPTION_SETTINGS } from "./settings";

const PLUGIN = { ...DEFAULT_CAPTION_SETTINGS, lineRules: "plugin" as const, language: null };
const LEGACY = { ...DEFAULT_CAPTION_SETTINGS, lineRules: "legacy" as const };

describe("captionShown on the plugin line rules", () => {
	it("keeps the dialytika of a word the engine wrote in capitals", () => {
		expect(captionShown("ΝΑΪ", { ...PLUGIN, textCase: "upper" })).toBe("ΝΑΪ");
	});

	it("keeps a closing mark the look asked to keep, even with dropPunctuation on", () => {
		expect(captionShown("ΟΜΩΣ…", { ...PLUGIN, textCase: "upper", dropPunctuation: true })).toBe(
			"ΟΜΩΣ…",
		);
		expect(captionShown("όμως…", { ...PLUGIN, dropPunctuation: true })).toBe("όμως…");
	});

	it("hands the text back as it is, whatever the case setting says", () => {
		expect(captionShown("πώς κάνεις", { ...PLUGIN, textCase: "upper" })).toBe("πώς κάνεις");
	});

	it("still shows a translation the legacy way: the engine never read it", () => {
		const translated = { ...PLUGIN, language: "fr" };
		expect(captionShown("ναΐ", { ...translated, textCase: "upper" })).toBe("ΝΑΙ");
		expect(captionShown("όμως…", { ...translated, dropPunctuation: true })).toBe("όμως");
	});
});

describe("captionShown on the legacy line rules", () => {
	it("writes capitals without the accents Greek capitals do not carry, dialytika included", () => {
		expect(captionShown("πώς κάνεις τό ϊ", { ...LEGACY, textCase: "upper" })).toBe(
			"ΠΩΣ ΚΑΝΕΙΣ ΤΟ Ι",
		);
		expect(captionShown("ναΐ", { ...LEGACY, textCase: "upper" })).toBe("ΝΑΙ");
	});

	it("drops the marks at the end of a word when dropPunctuation is on, keeping ? and ;", () => {
		expect(captionShown("άθλιο. Ναι, 3.5 πώς;", { ...LEGACY, dropPunctuation: true })).toBe(
			"άθλιο Ναι 3.5 πώς;",
		);
		expect(captionShown("όμως…", { ...LEGACY, dropPunctuation: true })).toBe("όμως");
	});

	it("leaves the text alone when neither setting asks for anything", () => {
		expect(captionShown("Πώς, κάνεις.", LEGACY)).toBe("Πώς, κάνεις.");
	});

	it("reads settings that say nothing about the line rules as the legacy ones", () => {
		expect(captionShown("ναΐ", { textCase: "upper", dropPunctuation: false })).toBe("ΝΑΙ");
	});
});
