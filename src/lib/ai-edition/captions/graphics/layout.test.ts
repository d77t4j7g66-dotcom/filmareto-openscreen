import { describe, expect, it } from "vitest";
import { builtInLook } from "../../looks/catalog";
import type { Look } from "../../looks/model";
import { fontBoxOf } from "../emphasis/metrics";
import { type GraphicLayoutInput, layOutGraphic } from "./layout";
import type { GraphicKind } from "./model";
import { type GraphicPlace, graphicPlace } from "./places";

const look = (id: string): Look => {
	const found = builtInLook(id);
	if (!found) throw new Error(id);
	return found;
};
const P = 9 / 16;
const placeOf = (
	kind: GraphicKind,
	l: Look,
	args: { aspect?: number; bottom?: number; up?: boolean } = {},
): GraphicPlace =>
	graphicPlace({
		kind,
		look: l,
		aspectValue: args.aspect ?? P,
		subtitleBottomPct: args.bottom ?? 62.5,
		up: args.up ?? false,
	});
const lay = (
	kind: GraphicKind,
	fields: Record<string, string>,
	over: Partial<GraphicLayoutInput> & { l?: Look; place?: GraphicPlace; aspect?: number } = {},
) => {
	const l = over.l ?? look("filmareto");
	return layOutGraphic({
		kind,
		fields,
		rows: over.rows ?? [],
		hasImage: over.hasImage ?? false,
		look: l,
		place: over.place ?? placeOf(kind, l, { aspect: over.aspect }),
		aspectValue: over.aspect ?? P,
	});
};
const centreX = (r: { rect: { x: number; w: number } }) => r.rect.x + r.rect.w / 2;
const bottomOf = (r: { rect: { y: number; h: number } }) => r.rect.y + r.rect.h;

describe("Pill", () => {
	it("is one line on the spec's row", () => {
		const r = lay("pill", { text: "Scale 170 → 100" });
		expect(r.lines).toEqual(["Scale 170 → 100"]);
		expect(r.fontSize).toBe(30);
		expect(r.scale).toBe(1);
		expect(r.leading).toBe(0);
		expect(r.widthUnits).toBeCloseTo(272.6, 0);
		expect(r.heightUnits).toBeCloseTo(51.6, 1);
		expect(centreX(r)).toBeCloseTo(50, 2);
		expect(r.rect.y + r.rect.h / 2).toBeCloseTo(71.09, 1);
		expect(r.plate.color).toBe("rgba(255, 122, 26, 1)");
		expect(r.plate.stroke).toBeUndefined();
		expect(r.plate.block).toBe(true);
		expect(r.overflow).toBe(false);
	});
	it("takes the stroke of a look that has one", () => {
		const r = lay("pill", { text: "Scale 170 → 100" }, { l: look("tutorial") });
		expect(r.plate.stroke?.color).toBe("#FFFFFF");
		expect(r.plate.stroke?.em).toBeCloseTo((3 * 0.5625) / 30, 3);
	});
	it("shrinks a long word instead of wrapping, with either font", () => {
		for (const id of ["filmareto", "tutorial"]) {
			const r = lay("pill", { text: "ΠΑΡΑΜΕΤΡΟΠΟΙΗΣΗ ΠΑΡΑΜΕΤΡΟΠΟΙΗΣΗ" }, { l: look(id) });
			expect(r.fontSize).toBeLessThan(30);
			expect(r.widthUnits).toBeLessThanOrEqual(438.75);
			expect(r.lines).toHaveLength(1);
			expect(r.scale).toBeCloseTo(r.fontSize / 30, 6);
		}
	});
});

describe("Steps list", () => {
	const rows3 = ["Open Effects", "Pick Scale", "Set 170"];
	const rows4 = [...rows3, "Done"];
	const place = (heightUnits: number | null, l = look("filmareto")) => ({
		...placeOf("steps", l),
		heightUnits,
	});
	it("keeps its size when it fits", () => {
		const r = lay("steps", {}, { rows: rows3, place: place(126) });
		expect(r.lines).toEqual(rows3);
		expect(r.scale).toBe(1);
		expect(r.fontSize).toBe(26);
		expect(r.heightUnits).toBeCloseTo(120.1, 0);
		expect(r.overflow).toBe(false);
		expect(r.rect.y).toBeCloseTo(63.33, 2);
		expect(r.textAlign).toBe("left");
		expect(r.leading).toBeCloseTo(
			1.3 / (fontBoxOf("Geologica Black").ascentEm + fontBoxOf("Geologica Black").descentEm),
			3,
		);
	});
	it("shrinks to fit the height", () => {
		const r = lay("steps", {}, { rows: rows4, place: place(126) });
		expect(r.scale).toBeCloseTo(0.818, 2);
		expect(r.heightUnits).toBeLessThanOrEqual(126);
		expect(r.fontSize).toBeCloseTo(21.3, 1);
	});
	it("never goes under the minimum: it is moved up to the floor and flagged", () => {
		// a subtitle that sits low: 60 units of room under it, from 69.44 % down to the floor at 75
		const p = { ...place(60), y: 75 - 60 / 10.8 };
		const r = lay("steps", {}, { rows: rows4, place: p });
		expect(r.scale).toBeCloseTo(0.8, 6);
		expect(r.overflow).toBe(true);
		// Moved up to the floor, and its margin above it (6 px of 1920).
		expect(bottomOf(r)).toBeCloseTo(p.floorPct - p.marginPct, 2);
	});
});

describe("Title", () => {
	it("breaks a long title into two lines", () => {
		const r = lay("title", { text: "Παραμετροποίηση εφέ κίνησης και μετάβασης" });
		expect(r.lines).toHaveLength(2);
		for (const line of r.lines) expect(line.trim()).not.toBe("");
		expect(r.widthUnits).toBeLessThanOrEqual(438.75);
		expect(r.leading).toBeGreaterThan(0);
	});
	it("keeps a short title on one line at 44", () => {
		const r = lay("title", { text: "Scale" });
		expect(r.lines).toEqual(["Scale"]);
		expect(r.fontSize).toBe(44);
		expect(r.image).toBeNull();
	});
	it("puts a square image above the plate", () => {
		const r = lay("title", { text: "Scale" }, { hasImage: true });
		const image = r.image;
		if (!image) throw new Error("no image");
		expect(image.w * 6.075).toBeCloseTo(image.h * 10.8, 1);
		expect(image.y + image.h).toBeLessThanOrEqual(r.rect.y);
		expect(image.x).toBeGreaterThanOrEqual((65 / 1080) * 100 - 0.01);
		expect(image.x + image.w).toBeLessThanOrEqual((930 / 1080) * 100 + 0.01);
	});
});

describe("Lower third and Follow", () => {
	const fields = { name: "Φίλιππος Παπαδόπουλος", role: "Διευθυντής" };
	it("is two lines, centred, its bottom on the subtitle's", () => {
		const r = lay("lower-third", fields);
		expect(r.lines).toEqual(["Φίλιππος Παπαδόπουλος", "Διευθυντής"]);
		expect(r.sizeMul[0]).toBe(1);
		expect(r.sizeMul[1]).toBeCloseTo(22 / 30, 3);
		expect(r.fontSize).toBeLessThanOrEqual(30);
		expect(centreX(r)).toBeCloseTo(50, 2);
		expect(bottomOf(r)).toBeCloseTo(62.5, 1);
	});
	it("is left-aligned in landscape", () => {
		const l = look("filmareto");
		const r = lay("lower-third", fields, { place: placeOf("lower-third", l, { aspect: 16 / 9 }) });
		expect(r.rect.x).toBeCloseTo(6.1, 2);
		expect(r.textAlign).toBe("left");
	});
	it("puts the image left of the plate, as tall as the plate", () => {
		const r = lay("lower-third", fields, { hasImage: true });
		const image = r.image;
		if (!image) throw new Error("no image");
		expect(image.x + image.w).toBeLessThan(r.rect.x);
		expect(image.h).toBeCloseTo(r.rect.h, 4);
		expect(image.w * 6.075).toBeCloseTo(image.h * 10.8, 1);
		expect(image.x).toBeGreaterThanOrEqual(6.02);
		expect(r.rect.x + r.rect.w).toBeLessThanOrEqual(86.12);
	});
	it("centres the follow card on the pill's place", () => {
		const r = lay("follow", { name: "Filmareto", tag: "@filmareto" });
		expect(r.lines).toEqual(["Filmareto", "@filmareto"]);
		expect(centreX(r)).toBeCloseTo(50, 2);
		expect(r.rect.y + r.rect.h / 2).toBeCloseTo(71.09, 1);
	});
});

describe("safe frame and determinism", () => {
	const cases: [GraphicKind, Record<string, string>, string[]][] = [
		["pill", { text: "ΠΑΡΑΜΕΤΡΟΠΟΙΗΣΗ ΠΑΡΑΜΕΤΡΟΠΟΙΗΣΗ ΠΑΡΑΜΕΤΡΟΠΟΙΗΣΗ" }, []],
		["title", { text: "Παραμετροποίηση εφέ κίνησης και μετάβασης στο πρόγραμμα" }, []],
		["lower-third", { name: "Φίλιππος Παπαδόπουλος Ιωάννου", role: "Διευθυντής Πωλήσεων" }, []],
		["follow", { name: "Filmareto Official", tag: "@filmareto_official" }, []],
		["steps", {}, ["Open Effects", "Pick Scale", "Set 170"]],
	];
	for (const up of [false, true]) {
		for (const [kind, fields, rows] of cases) {
			it(`${kind} stays in the safe frame (up ${up})`, () => {
				const l = look("filmareto");
				const r = lay(kind, fields, {
					rows,
					place: placeOf(kind, l, { up, bottom: up ? 26 : 62.5 }),
				});
				expect(r.rect.x).toBeGreaterThanOrEqual(6.02 - 0.01);
				expect(r.rect.x + r.rect.w).toBeLessThanOrEqual(86.11 + 0.01);
				expect(r.rect.y).toBeGreaterThanOrEqual(14.06 - 0.01);
				expect(bottomOf(r)).toBeLessThanOrEqual(75 + 0.01);
				expect(r.overflow).toBe(false);
			});
		}
	}
	it("is deterministic", () => {
		expect(lay("lower-third", { name: "A B", role: "C" })).toEqual(
			lay("lower-third", { name: "A B", role: "C" }),
		);
	});
});

describe("16:9 is aspect-aware (1 % of the width is aspect * 10.8 units)", () => {
	const W = 16 / 9;
	const perPct = W * 10.8;
	it("a Pill's width in % is its units over 19.2, not 6.075", () => {
		const r = lay("pill", { text: "Scale 170 → 100" }, { aspect: W });
		expect(r.rect.w).toBeCloseTo(r.widthUnits / perPct, 6);
		expect(r.rect.w).toBeLessThan(r.widthUnits / 6.075 / 3);
		expect(centreX(r)).toBeCloseTo(50, 6);
	});
	it("a Lower third stays inside the frame from its landscape left anchor", () => {
		const r = lay(
			"lower-third",
			{ name: "Konstantinos Papadopoulos", role: "Founder" },
			{ aspect: W },
		);
		expect(r.rect.x).toBeCloseTo(6.1, 6);
		expect(r.rect.w).toBeCloseTo(r.widthUnits / perPct, 6);
		expect(r.rect.x + r.rect.w).toBeLessThan(100);
	});
	it("a Lower third with an image groups the image in 16:9 percent", () => {
		const r = lay(
			"lower-third",
			{ name: "Konstantinos Papadopoulos", role: "Founder" },
			{ aspect: W, hasImage: true },
		);
		expect(r.image).not.toBeNull();
		expect(r.image?.w).toBeCloseTo(r.heightUnits / perPct, 6);
		expect(r.image?.h).toBeCloseTo(r.rect.h, 6);
		expect((r.image?.x ?? 0) + (r.image?.w ?? 0) + 8 / perPct).toBeCloseTo(r.rect.x, 6);
	});
	it("a long Title is not wider than the frame, and its image is square in pixels", () => {
		const r = lay(
			"title",
			{ text: "A very long title that has to wrap onto two lines inside the frame" },
			{ aspect: W, hasImage: true },
		);
		expect(r.rect.w).toBeLessThanOrEqual(100);
		expect(r.rect.x).toBeGreaterThanOrEqual(0);
		expect(r.rect.x + r.rect.w).toBeLessThanOrEqual(100);
		// pixels: w% of 16 * k, h% of 9 * k
		expect((r.image?.w ?? 0) * W).toBeCloseTo((r.image?.h ?? 0) * 1, 6);
	});
	it("9:16 keeps 6.075", () => {
		const r = lay("pill", { text: "Scale 170 → 100" });
		expect(r.rect.w).toBeCloseTo(r.widthUnits / 6.075, 9);
	});
});
