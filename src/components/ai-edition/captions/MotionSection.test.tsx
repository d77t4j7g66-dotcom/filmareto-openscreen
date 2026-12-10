// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { builtInLook } from "@/lib/ai-edition/looks/catalog";
import type { Look } from "@/lib/ai-edition/looks/model";
import { typewriterFits } from "./MotionSection";

const lookOf = (id: string): Look => {
	const look = builtInLook(id);
	if (!look) throw new Error(id);
	return look;
};

describe("typewriterFits", () => {
	it("refuses a plate, a pill or two lines", () => {
		const base = lookOf("filmareto");
		const bare: Look = {
			...base,
			subtitle: {
				...base.subtitle,
				twoLines: false,
				fx: null,
				backgroundEnabled: false,
				activeWordPill: null,
			},
		};
		expect(typewriterFits(bare)).toBe(true);
		expect(typewriterFits({ ...bare, subtitle: { ...bare.subtitle, twoLines: true } })).toBe(false);
		expect(
			typewriterFits({ ...bare, subtitle: { ...bare.subtitle, activeWordPill: "#fff" } }),
		).toBe(false);
		expect(
			typewriterFits({ ...bare, subtitle: { ...bare.subtitle, backgroundEnabled: true } }),
		).toBe(false);
	});
});
