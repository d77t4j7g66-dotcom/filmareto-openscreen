import { describe, expect, it } from "vitest";
import { builtInLook } from "../../looks/catalog";
import type { Look } from "../../looks/model";
import { limitUnits } from "../emphasis/fit";
import { GRAPHIC_KINDS, type GraphicKind } from "./model";
import { graphicPlace, UP_INSET_PORTRAIT_PCT, upSubtitleBottomPct } from "./places";

const look = builtInLook("filmareto") as Look;
const place = (kind: GraphicKind, aspectValue: number, subtitleBottomPct: number, up = false) =>
	graphicPlace({ kind, look, aspectValue, subtitleBottomPct, up });
const P = 9 / 16;

describe("graphicPlace, portrait", () => {
	it("puts the pill and follow card on the spec's row", () => {
		const pill = place("pill", P, 62.5);
		expect(pill.edge).toBe("centre");
		expect(pill.y).toBeCloseTo(71.09, 2);
		expect(pill.heightUnits).toBe(61.875);
		expect(pill.widthUnits).toBe(438.75);
		expect(place("follow", P, 62.5)).toEqual(pill);
	});
	it("hangs the steps list under the subtitle", () => {
		const steps = place("steps", P, 62.5);
		expect(steps.edge).toBe("top");
		expect(steps.y).toBeCloseTo(63.333, 3);
		// 126.0 to the floor at y 1440, less the 6 px margin (3.375 units) a fitted plate keeps.
		expect(steps.heightUnits).toBeCloseTo(122.6, 1);
	});
	it("puts the lower third where the subtitle was and the title in the middle", () => {
		const lower = place("lower-third", P, 62.5);
		expect(lower.edge).toBe("bottom");
		expect(lower.y).toBe(62.5);
		expect(place("title", P, 62.5).y).toBe(50);
	});
	it("moves under an up subtitle", () => {
		const bottom = 25.5;
		for (const kind of ["pill", "follow", "steps"] as const) {
			const p = place(kind, P, bottom, true);
			expect(p.edge).toBe("top");
			expect(p.y).toBeCloseTo(26.333, 3);
			expect(p.y).toBeGreaterThan(bottom + 0.1);
		}
		// The room ends 6 px (0.3125 %) above the floor: a fitted plate keeps a margin like emphasis.
		expect(place("steps", P, bottom, true).heightUnits).toBeCloseTo(
			(75 - 0.3125 - 26.333) * 10.8,
			2,
		);
		const lower = place("lower-third", P, bottom, true);
		expect(lower.edge).toBe("top");
		expect(lower.y).toBe(15.625);
		expect(place("title", P, bottom, true).y).toBe(50);
	});
	it("leaves a gap of at least 2 px under a two-line subtitle of 39 units", () => {
		const bottom = upSubtitleBottomPct({ aspectValue: P, blockPct: 9.875 });
		expect(bottom).toBeCloseTo(UP_INSET_PORTRAIT_PCT + 9.875, 6);
		const top = place("pill", P, bottom, true).y;
		expect(((top - bottom) / 100) * 1920).toBeGreaterThanOrEqual(2);
	});
	it("uses the portrait numbers for 1:1 and 4:5", () => {
		expect(place("pill", 1, 62.5)).toEqual(place("pill", P, 62.5));
		expect(place("steps", 0.8, 62.5)).toEqual(place("steps", P, 62.5));
	});
});

describe("graphicPlace, landscape", () => {
	const A = 16 / 9;
	it("puts the pill at the bottom, as wide as the column", () => {
		const pill = place("pill", A, 80);
		expect(pill.edge).toBe("bottom");
		expect(pill.y).toBe(84);
		expect(pill.widthUnits).toBe(limitUnits(look, A));
	});
	it("anchors the steps list and the lower third at the left", () => {
		const steps = place("steps", A, 80);
		expect(steps).toMatchObject({ anchorH: "left", x: 6.1, edge: "top", y: 52, floorPct: 84 });
		expect(place("lower-third", A, 80)).toMatchObject({
			anchorH: "left",
			x: 6.1,
			edge: "bottom",
			y: 86,
		});
		expect(place("title", A, 80).y).toBe(50);
	});
	it("steps under an up subtitle", () => {
		expect(place("lower-third", A, 20, true)).toMatchObject({ edge: "top", y: 6 });
		expect(place("pill", A, 20, true).edge).toBe("top");
	});
});

describe("safe-frame invariant", () => {
	for (const up of [false, true]) {
		it(`keeps every portrait plate inside the safe frame (up ${up})`, () => {
			for (const kind of GRAPHIC_KINDS) {
				const p = place(kind, P, up ? 25.5 : 62.5, up);
				const half = (p.widthUnits / 607.5) * 50;
				expect(p.x - half).toBeGreaterThanOrEqual((65 / 1080) * 100 - 1e-9);
				expect(p.x + half).toBeLessThanOrEqual((930 / 1080) * 100 + 1e-9);
				const h = (p.heightUnits ?? 0) / 10.8;
				const bottom = p.edge === "top" ? p.y + h : p.edge === "centre" ? p.y + h / 2 : p.y;
				expect(p.floorPct).toBeLessThanOrEqual(75);
				expect(bottom).toBeLessThanOrEqual(p.floorPct + 1e-9);
			}
		});
	}
});
