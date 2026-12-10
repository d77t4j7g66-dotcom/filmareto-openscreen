import { afterEach, describe, expect, it, vi } from "vitest";
import {
	ensureKeycapFont,
	keycapFontCss,
	keycapLayout,
	keycapTokens,
	keycapWidth,
	renderKeycapImage,
} from "./keycapImage";

describe("keycapTokens", () => {
	it("gives each modifier its own cap, in the macOS order, then the key", () => {
		expect(keycapTokens({ key: "C", modifiers: ["shift", "cmd"] })).toEqual(["⇧", "⌘", "C"]);
		expect(keycapTokens({ key: "K", modifiers: ["cmd", "ctrl"] })).toEqual(["⌃", "⌘", "K"]);
	});

	it("prints special keys the way the keyboard does", () => {
		expect(keycapTokens({ key: "Return", modifiers: ["cmd"] })).toEqual(["⌘", "⏎"]);
		expect(keycapTokens({ key: "Esc", modifiers: [] })).toEqual(["esc"]);
		expect(keycapTokens({ key: "F1", modifiers: [] })).toEqual(["F1"]);
		expect(keycapTokens({ key: "Space", modifiers: ["alt"] })).toEqual(["⌥", "space"]);
	});
});

describe("keycapLayout", () => {
	it("makes a symbol or a letter a square cap and a word a wider one", () => {
		expect(keycapWidth("K")).toBe(100);
		expect(keycapWidth("⌘")).toBe(100);
		expect(keycapWidth("space")).toBeGreaterThan(100);
		expect(keycapWidth("esc")).toBeGreaterThanOrEqual(100);
	});

	it("is as wide as its caps, the gaps and the padding", () => {
		const one = keycapLayout(["K"]);
		const two = keycapLayout(["⌘", "K"]);
		expect(two.width).toBeGreaterThan(one.width + 100);
		expect(two.height).toBe(one.height);
		expect(two.widths).toEqual([100, 100]);
	});
});

describe("keycapFontCss", () => {
	it("names the look's family, then the system stack", () => {
		expect(keycapFontCss({ family: "Geologica Black", fallback: "Geologica Black" }, 700, 54)).toBe(
			'700 54px "Geologica Black", -apple-system, sans-serif',
		);
	});

	it("names a different fallback too", () => {
		expect(keycapFontCss({ family: "Geologica Black", fallback: "Inter" }, 700, 54)).toBe(
			'700 54px "Geologica Black", "Inter", -apple-system, sans-serif',
		);
	});

	it("is today's string without a font", () => {
		expect(keycapFontCss(undefined, 600, 36)).toBe(
			'600 36px -apple-system, "SF Pro Display", "Helvetica Neue", sans-serif',
		);
	});

	it("takes the weight from bold when given", () => {
		expect(keycapFontCss({ family: "Inter", bold: true }, 600, 36)).toBe(
			'700 36px "Inter", -apple-system, sans-serif',
		);
		expect(keycapFontCss({ family: "Geologica Black", bold: false }, 700, 54)).toBe(
			'400 54px "Geologica Black", -apple-system, sans-serif',
		);
	});
});

describe("renderKeycapImage", () => {
	it("returns null without a canvas, with or without a font", () => {
		expect(renderKeycapImage(["K"], "dark")).toBeNull();
		expect(renderKeycapImage(["K"], "dark", { family: "Inter", bold: true })).toBeNull();
	});
});

describe("ensureKeycapFont", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("never rejects, with no fonts API or no font", async () => {
		await expect(ensureKeycapFont(undefined)).resolves.toBeUndefined();
		await expect(ensureKeycapFont({ family: "Inter" })).resolves.toBeUndefined();
	});

	it("resolves when the font load rejects", async () => {
		const load = vi.fn().mockRejectedValue(new Error("no face"));
		vi.stubGlobal("document", { fonts: { load } });
		await expect(ensureKeycapFont({ family: "Geologica Black" })).resolves.toBeUndefined();
		expect(load).toHaveBeenCalledWith('700 54px "Geologica Black"');
	});
});

describe("renderKeycapImage fonts", () => {
	afterEach(() => vi.unstubAllGlobals());

	function drawn(tokens: string[], font?: { family: string; bold?: boolean }) {
		const fonts: Record<string, string> = {};
		let current = "";
		const ctx = new Proxy(
			{},
			{
				get: (_t, key) =>
					key === "fillText"
						? (text: string) => {
								fonts[text] = current;
							}
						: key === "createLinearGradient"
							? () => ({ addColorStop: () => undefined })
							: () => undefined,
				set: (_t, key, value) => {
					if (key === "font") current = value as string;
					return true;
				},
			},
		);
		const canvas = { getContext: () => ctx, toDataURL: () => "data:" };
		vi.stubGlobal("document", { createElement: () => canvas });
		renderKeycapImage(tokens, "dark", font);
		return fonts;
	}

	it("draws the + in the look's font, and in the system font with no look", () => {
		expect(drawn(["+"], { family: "Geologica Black" })["+"]).toBe(
			'700 64px "Geologica Black", -apple-system, sans-serif',
		);
		expect(drawn(["+"])["+"]).toBe(
			'700 64px -apple-system, "SF Pro Display", "Helvetica Neue", sans-serif',
		);
	});
});
