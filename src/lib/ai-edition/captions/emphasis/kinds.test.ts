import { describe, expect, it } from "vitest";
import { builtInLook } from "../../looks/catalog";
import type { Look } from "../../looks/model";
import {
	BIG_KINDS,
	drawnKindsOf,
	EMPHASIS_DESIGN,
	EMPHASIS_PACKS,
	EMPHASIS_WORDS,
	isBigKind,
	TRACKING_EM,
} from "./kinds";

const look = (id: string): Look => {
	const found = builtInLook(id);
	if (!found) throw new Error(id);
	return found;
};

describe("kinds", () => {
	it("knows the word counts", () => {
		expect(EMPHASIS_WORDS).toEqual({
			wide: [1, 3],
			capitals: [1, 2],
			"serif-word": [1, 1],
			box: [2, 6],
			"key-word": [1, 1],
			counter: [1, 2],
			invert: [1, 1],
		});
	});
	it("has the six big kinds and no Key word in line among them", () => {
		expect(BIG_KINDS).toEqual(["wide", "capitals", "serif-word", "box", "counter", "invert"]);
		expect(isBigKind("key-word")).toBe(false);
		expect(isBigKind("box")).toBe(true);
	});
	it("keeps each pack in its own order", () => {
		expect(EMPHASIS_PACKS.calm).toEqual(["key-word", "serif-word", "counter"]);
		expect(EMPHASIS_PACKS.strong).toEqual(["wide", "capitals", "box", "counter", "invert"]);
		expect(EMPHASIS_PACKS.all).toEqual([
			"wide",
			"capitals",
			"serif-word",
			"box",
			"key-word",
			"counter",
			"invert",
		]);
	});
	it("draws the look's kinds and Key word in line besides", () => {
		expect(drawnKindsOf(look("filmareto"))).toEqual(["wide", "box", "counter", "key-word"]);
		const editorial = look("editorial");
		expect(drawnKindsOf(editorial)).toEqual(editorial.emphasis.kinds);
		expect(drawnKindsOf(look("plain"))).toEqual([]);
	});
	it("designs the sizes", () => {
		expect(EMPHASIS_DESIGN.wide.sizeUnits).toBe(79);
		expect(EMPHASIS_DESIGN.capitals.sizeUnits).toBe(67);
		expect(EMPHASIS_DESIGN["serif-word"].sizeUnits).toBe(101);
		expect(EMPHASIS_DESIGN.box.sizeUnits).toBe(43);
		expect(EMPHASIS_DESIGN.counter.sizeUnits).toBe(67);
		expect(EMPHASIS_DESIGN.invert.sizeUnits).toBe(102);
		expect(EMPHASIS_DESIGN.invert.color).toBe("white");
		expect(EMPHASIS_DESIGN["serif-word"].upper).toBe(false);
		expect(TRACKING_EM).toBe(-0.03);
	});
});
