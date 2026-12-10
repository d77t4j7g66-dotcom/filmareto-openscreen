import { describe, expect, it } from "vitest";
import { builtInLook } from "../../looks/catalog";
import type { Look } from "../../looks/model";
import { twoLineBlockPct } from "../cues";
import { type CaptionSettings, getCaptionSettings } from "../settings";
import { graphicsDocument } from "./graphicsDocument.testutil";
import { SPEECH_GRAPHIC_Z_INDEX_BASE } from "./kinds";
import { layOutGraphic } from "./layout";
import type { GraphicKind } from "./model";
import { graphicPlace, upSubtitleBottomPct } from "./places";
import { graphicMotion, graphicRegions, plateDropUnits, stepsHeightUnits } from "./regions";
import type { GraphicPiece } from "./timing";

const P = 9 / 16;
const look = (id: string): Look => {
	const found = builtInLook(id);
	if (!found) throw new Error(id);
	return found;
};
const settingsOf = (over: Partial<CaptionSettings> = {}): CaptionSettings => ({
	...getCaptionSettings(graphicsDocument(), P),
	insetY: 37.5,
	anchorV: "bottom",
	...over,
});

function piece(
	kind: GraphicKind,
	fields: Record<string, string>,
	over: Partial<GraphicPiece> & { rows?: string[]; up?: boolean } = {},
): GraphicPiece {
	const rows = (over.rows ?? []).map((text, i) => ({
		text,
		startSec: i,
		endSec: i + 0.4,
	}));
	return {
		block: {
			entryId: "sg_1",
			assetId: "asset_1",
			kind,
			fields,
			rows,
			words: [],
			startSec: 0,
			endSec: 2,
			up: over.up ?? false,
		},
		index: 0,
		startMs: 0,
		endMs: 1200,
		entrance: true,
		exit: true,
		rowStartsMs: [],
		...(({ rows: _r, up: _u, ...rest }) => rest)(over),
	};
}

const run = (
	pieces: GraphicPiece[],
	over: { look?: Look; settings?: CaptionSettings; aspectValue?: number } = {},
) =>
	graphicRegions({
		pieces,
		look: over.look ?? look("filmareto"),
		aspectValue: over.aspectValue ?? P,
		settings: over.settings ?? settingsOf(),
	});

const SUBTITLE_BOTTOM = 62.5;
const layoutOf = (
	kind: GraphicKind,
	fields: Record<string, string>,
	rows: string[] = [],
	l = look("filmareto"),
	hasImage = false,
) =>
	layOutGraphic({
		aspectValue: P,
		kind,
		fields,
		rows,
		hasImage,
		look: l,
		place: graphicPlace({
			kind,
			look: l,
			aspectValue: P,
			subtitleBottomPct: SUBTITLE_BOTTOM,
			up: false,
		}),
	});

/**
 * Where the compositor draws the plate of a text region: it centres the text block in the region's
 * box and draws the plate round the ink, which puts the plate's centre `plateDropUnits` below the
 * box's centre (measured on the real compositor, see regions.ts). % of the frame's height.
 */
const drawnPlate = (
	r: { position: { y: number }; size: { height: number } },
	family: string,
	fontSize: number,
	plateHeightPct: number,
) => {
	const centre = r.position.y + r.size.height / 2 + plateDropUnits(family, fontSize) / 10.8;
	return { top: centre - plateHeightPct / 2, bottom: centre + plateHeightPct / 2 };
};
const LOOK_IDS = ["filmareto", "plain", "neon", "editorial", "tutorial"];

describe("graphicMotion", () => {
	it("is the look's label and card frames over its fps", () => {
		expect(graphicMotion(look("filmareto"))).toEqual({
			label: { inMs: 266.7, outMs: 200 },
			card: { inMs: 333.3, outMs: 250 },
		});
	});
});

describe("graphicRegions", () => {
	it("draws a Pill as one plate of text", () => {
		const regions = run([piece("pill", { text: "Φταίει το πρώτο" })]);
		expect(regions).toHaveLength(1);
		const [r] = regions;
		expect(r.id).toBe("sg-asset_1-sg_1-card-0");
		expect(r.type).toBe("text");
		expect(r.content).toBe("Φταίει το πρώτο");
		expect(r.startMs).toBe(0);
		expect(r.endMs).toBe(1200);
		expect(r.style.fontFamily).toBe("Geologica Black");
		expect(r.style.color).toBe("#FFFFFF");
		expect(r.style.textAnimation).toBe("fade");
		expect(r.style.backgroundColor).toBe("transparent");
		expect(r.style.fontWeight).toBe("normal");
		expect(r.animationMs).toBe(266.7);
		expect(r.animationOutMs).toBe(200);
		expect(r.fx?.linePlate?.color).toBe("rgba(255, 122, 26, 1)");
		expect(r.fx?.linePlate?.block).toBe(true);
		expect(r.fx?.linePlate).not.toHaveProperty("stroke");
		expect(r.zIndex).toBeGreaterThanOrEqual(160_000);
		expect(r).not.toHaveProperty("fontFallback");
		expect(r.space).toBe("frame");
		expect(r.verticalAlign).toBe("center");
		expect(r).not.toHaveProperty("annotationSource");
	});

	it("centres the box on the plate, moved by where the compositor draws the plate in it", () => {
		const [r] = run([piece("pill", { text: "Φταίει το πρώτο" })]);
		const layout = layoutOf("pill", { text: "Φταίει το πρώτο" });
		const plateCentre = layout.rect.y + layout.rect.h / 2;
		const expected = plateCentre - plateDropUnits("Geologica Black", layout.fontSize) / 10.8;
		expect(r.position.y + r.size.height / 2).toBeCloseTo(expected, 1);
		expect(Math.abs(r.position.y + r.size.height / 2 - expected)).toBeLessThan(0.05);
		expect(r.position.x + r.size.width / 2).toBeCloseTo(50, 1);
		expect(Math.abs(r.position.x + r.size.width / 2 - 50)).toBeLessThan(0.01);
		// 0.2 em each side across, 0.3 em each side down
		expect(r.size.width).toBeCloseTo(layout.rect.w + (0.4 * layout.fontSize) / 6.075, 3);
		expect(r.size.height).toBeCloseTo(layout.rect.h + (0.6 * layout.fontSize) / 10.8, 3);
	});

	it("has no fade for a middle piece", () => {
		const [r] = run([piece("pill", { text: "A" }, { entrance: false, exit: false })]);
		expect(r.animationMs).toBe(0);
		expect(r.animationOutMs).toBe(0);
		expect(r.style.textAnimation).toBe("none");
	});

	it("fades a Title with the card timings", () => {
		const [r] = run([piece("title", { text: "Scale" })]);
		expect(r.animationMs).toBe(333.3);
		expect(r.animationOutMs).toBe(250);
	});

	it("sizes the role line of a Lower third with a run", () => {
		const [r] = run([piece("lower-third", { name: "Φίλιππος", role: "Διευθυντής" })]);
		expect(r.content).toBe("Φίλιππος\nΔιευθυντής");
		expect(r.runs).toHaveLength(1);
		expect(r.runs?.[0].sizeMul).toBeCloseTo(22 / 30, 3);
		expect(r.runs?.[0].start).toBe(r.content.indexOf("\n") + 1);
		expect(r.runs?.[0].len).toBe("Διευθυντής".length);
		expect(r.fx?.leading).toBeGreaterThan(0);
	});

	describe("Steps list", () => {
		const steps = (over: Partial<GraphicPiece> = {}) =>
			piece(
				"steps",
				{},
				{ rows: ["A", "B", "C"], rowStartsMs: [0, 400, 900], endMs: 2000, ...over },
			);

		it("is one region per step, the card growing downward", () => {
			const rs = run([steps()]);
			expect(rs.map((r) => r.id)).toEqual(Array(3).fill("sg-asset_1-sg_1-card-0"));
			expect(rs.map((r) => r.content)).toEqual(["A", "A\nB", "A\nB\nC"]);
			expect(rs.map((r) => [r.startMs, r.endMs])).toEqual([
				[0, 400],
				[400, 900],
				[900, 2000],
			]);
			for (const r of rs) {
				expect(r.position.x).toBeCloseTo(rs[0].position.x, 9);
				expect(r.size.width).toBeCloseTo(rs[0].size.width, 9);
				expect(r.position.y).toBeCloseTo(rs[0].position.y, 9);
				expect(r.zIndex).toBe(rs[0].zIndex);
			}
			expect(rs[1].size.height).toBeGreaterThan(rs[0].size.height);
			expect(rs[2].size.height).toBeGreaterThan(rs[1].size.height);
		});

		it("fades in on the first step only and out on the last only", () => {
			const rs = run([steps()]);
			expect(rs.map((r) => r.animationMs)).toEqual([333.3, 0, 0]);
			expect(rs.map((r) => r.animationOutMs)).toEqual([0, 0, 250]);
			expect(rs.map((r) => r.style.textAnimation)).toEqual(["fade", "none", "fade"]);
		});

		it("drops a step that starts at the piece's end", () => {
			const rs = run([steps({ rowStartsMs: [0, 400, 2000] })]);
			expect(rs.map((r) => r.content)).toEqual(["A", "A\nB"]);
			expect(rs[1].endMs).toBe(2000);
			expect(rs[1].animationOutMs).toBe(250);
		});

		it("is left-aligned with the plate inside the box", () => {
			const rs = run([steps()]);
			const layout = layoutOf("steps", {}, ["A", "B", "C"]);
			const size = layout.fontSize;
			const em = (value: number) => (value * size) / 6.075;
			const [r] = rs;
			expect(r.style.textAlign).toBe("left");
			expect(r.position.x + em(0.2) - em(layout.plate.padXEm)).toBeCloseTo(layout.rect.x, 6);
			expect(r.position.x + r.size.width).toBeGreaterThanOrEqual(
				layout.rect.x + layout.rect.w - 1e-9,
			);
		});
	});

	it("adds an image region above a Title", () => {
		const image = "data:image/png;base64,AAAA";
		const rs = run([piece("title", { text: "Scale", image })]);
		expect(rs).toHaveLength(2);
		expect(rs[1].type).toBe("image");
		expect(rs[1].content).toBe(image);
		expect(rs[1].zIndex).toBe(rs[0].zIndex + 1);
		expect(rs[1].id).toBe("sg-asset_1-sg_1-image-0");
		expect(rs[1].space).toBe("frame");
		expect(rs[1].style.textAnimation).toBe("fade");
	});

	describe("up", () => {
		it("puts a Pill under the lifted subtitle", () => {
			const settings = settingsOf();
			const blockPct = twoLineBlockPct(settings, P);
			const [r] = run([piece("pill", { text: "A" }, { up: true })], { settings });
			const layout = layoutOf("pill", { text: "A" });
			const plateTop = drawnPlate(r, "Geologica Black", layout.fontSize, layout.rect.h).top;
			const bottom = upSubtitleBottomPct({ aspectValue: P, blockPct });
			expect(Math.abs(plateTop - (bottom + 0.833))).toBeLessThan(0.1);
			expect(plateTop).toBeGreaterThan(bottom);
		});

		it("puts a Pill under a subtitle pinned to the top", () => {
			const settings = settingsOf({ anchorV: "top", insetY: 10 });
			const bottom = 10 + twoLineBlockPct(settings, P);
			const [r] = run([piece("pill", { text: "A" })], { settings });
			const layout = layoutOf("pill", { text: "A" });
			const plateTop = drawnPlate(r, "Geologica Black", layout.fontSize, layout.rect.h).top;
			expect(Math.abs(plateTop - (bottom + 0.833))).toBeLessThan(0.1);
		});
	});

	it("draws the stroke of a look that has one, and its fallback font", () => {
		const editorial = look("editorial");
		const [r] = run([piece("pill", { text: "Scale" })], { look: editorial });
		expect(r.fx?.linePlate?.stroke?.color).toBe("#FFFFFF");
		expect(r.fx?.linePlate?.stroke?.em).toBeCloseTo((2 * 0.5625) / 30, 3);
		expect(r.fx?.linePlate?.color).toBe("rgba(0, 0, 0, 0.35)");
		expect(r.style.fontFamily).toBe("Inter");
		expect(r.style.fontWeight).toBe("bold");
		const mac: Look = {
			...look("filmareto"),
			graphics: {
				...look("filmareto").graphics,
				titleFont: { family: "CF Asty Std Black", fallback: "Geologica Black" },
			},
		};
		const [m] = run([piece("pill", { text: "Scale" })], { look: mac });
		expect(m.fontFallback).toBe("Geologica Black");
		expect(m.style.fontFamily).toBe("CF Asty Std Black");
	});

	it("keeps every plate inside the safe frame at 9/16, at every step", () => {
		const longest = "Παραμετροποίηση εφέ κίνησης και μετάβασης στο πρόγραμμα";
		const cases: GraphicPiece[] = [
			piece("pill", { text: longest }),
			piece("title", { text: longest, image: "data:image/png;base64,AAAA" }),
			piece("lower-third", { name: longest, role: longest }),
			piece("follow", { name: longest, tag: longest }),
			piece(
				"steps",
				{},
				{
					rows: [longest, longest, longest, longest],
					rowStartsMs: [0, 300, 600, 900],
					endMs: 2000,
				},
			),
		];
		for (const l of ["filmareto", "editorial", "neon"].map(look)) {
			for (const p of cases) {
				for (const r of run([p], { look: l })) {
					const size = typeof r.style.fontSize === "number" ? r.style.fontSize : 30;
					if (r.type === "image") continue;
					const padY = 0.3 * size;
					const left = r.position.x;
					const right = r.position.x + r.size.width;
					const top = r.position.y + padY / 10.8;
					const bottom = r.position.y + r.size.height - padY / 10.8;
					// the plate: the box minus its 0.2 em side margins (a left-aligned plate starts at
					// its box's left plus 0.2 em minus its pad; its right edge is the box's)
					const centred = r.style.textAlign !== "left";
					const plateLeft = centred ? left + (0.2 * size) / 6.075 : left;
					const plateRight = centred ? right - (0.2 * size) / 6.075 : right;
					expect(plateLeft).toBeGreaterThanOrEqual(6.02 - 0.01);
					expect(plateRight).toBeLessThanOrEqual(86.11 + 0.01);
					expect(top).toBeGreaterThanOrEqual(14.06 - 0.01);
					expect(bottom).toBeLessThanOrEqual(75 + 0.01);
				}
			}
		}
	});

	it("numbers z-indexes upward from the base", () => {
		const rs = run([piece("pill", { text: "A" }), piece("pill", { text: "B" }, { index: 1 })]);
		expect(rs[0].zIndex).toBe(SPEECH_GRAPHIC_Z_INDEX_BASE);
		expect(rs[1].zIndex).toBe(SPEECH_GRAPHIC_Z_INDEX_BASE + 1);
		expect(rs[1].id).toBe("sg-asset_1-sg_1-card-1");
	});
});

describe("graphicRegions in 16:9", () => {
	const W = 16 / 9;
	const landscape = (pieces: GraphicPiece[]) =>
		run(pieces, { aspectValue: W, settings: getCaptionSettings(graphicsDocument(), W) });
	it("a Pill's box is the plate inflated by 0.2 em of 19.2 units a percent, inside the frame", () => {
		const [r] = landscape([piece("pill", { text: "Φταίει το πρώτο" })]);
		const layout = layOutGraphic({
			aspectValue: W,
			kind: "pill",
			fields: { text: "Φταίει το πρώτο" },
			rows: [],
			hasImage: false,
			look: look("filmareto"),
			place: graphicPlace({
				kind: "pill",
				look: look("filmareto"),
				aspectValue: W,
				subtitleBottomPct: 62.5,
				up: false,
			}),
		});
		expect(r.size.width).toBeCloseTo(layout.rect.w + (0.4 * layout.fontSize) / (W * 10.8), 3);
		expect(r.position.x).toBeGreaterThanOrEqual(0);
		expect(r.position.x + r.size.width).toBeLessThanOrEqual(100);
		expect(r.size.width).toBeLessThan(60);
	});
	it("a Lower third's left-aligned box starts near the landscape anchor and ends inside the frame", () => {
		const [r] = landscape([
			piece("lower-third", { name: "Konstantinos Papadopoulos", role: "Founder" }),
		]);
		expect(r.style.textAlign).toBe("left");
		expect(r.position.x).toBeGreaterThan(5);
		expect(r.position.x).toBeLessThan(7);
		expect(r.position.x + r.size.width).toBeLessThanOrEqual(100);
	});
});

describe("plateDropUnits", () => {
	// Measured on the compositor's real plate (a Rust probe: text block centred in a box, plate round
	// the ink of one to four lines, 30 to 100 px), em of the font size, plate centre below box centre.
	it("is what the compositor draws, per shipped font", () => {
		const measured: Array<[string, number]> = [
			["Geologica Black", 0.0833],
			["Syne ExtraBold", 0.0833],
			["Inter", 0.1157],
			["LT Remark Black Italic", 0.12],
			["Baskerville Bold Italic", 0.105],
		];
		for (const [family, em] of measured) {
			expect(plateDropUnits(family, 100) / 100, family).toBeCloseTo(em, 2);
		}
	});
	it("scales with the size", () => {
		expect(plateDropUnits("Inter", 60)).toBeCloseTo(plateDropUnits("Inter", 30) * 2, 6);
	});
});

describe("plate position of a mixed-size graphic, by hand", () => {
	// Hand derivation, no call to plateDropUnits for the expected numbers. Table descent (hhea):
	// Geologica Black 550/2000 = 0.275, Inter 494/2048 = 0.2412. Drop = (0.357 - descent) x the
	// first line's size (name 30 units): Geologica 0.082 x 30 = 2.46, Inter 0.1158 x 30 = 3.47.
	// The Rust probe with a name of s and a role of 0.733 s (Lower third / Follow) drew the plate
	// 0.075 to 0.092 em of s below the box's centre in Geologica and 0.108 to 0.113 in Inter: within
	// 0.7 px of these at 60 px, so the first line's size alone carries it, the role's does not move it.
	it("puts the plate 2.46 units (Geologica) or 3.47 (Inter) under the box centre", () => {
		expect(plateDropUnits("Geologica Black", 30)).toBeCloseTo(2.46, 1);
		expect(plateDropUnits("Inter", 30)).toBeCloseTo(3.47, 1);
		const cases: [GraphicKind, Record<string, string>][] = [
			["lower-third", { name: "Ana", role: "Chef" }],
			["follow", { name: "Filmareto", tag: "@filmareto" }],
		];
		for (const [id, drop] of [
			["filmareto", 2.46],
			["editorial", 3.47],
		] as const) {
			for (const [kind, fields] of cases) {
				const l = look(id);
				const layout = layoutOf(kind, fields, [], l);
				expect(layout.sizeMul).toHaveLength(2);
				const [r] = run([piece(kind, fields)], { look: l });
				const boxCentre = r.position.y + r.size.height / 2;
				const plateCentre = layout.rect.y + layout.rect.h / 2;
				// Same fontSize 30 for the name at full size.
				expect(layout.fontSize).toBeCloseTo(30, 6);
				expect((plateCentre - boxCentre) * 10.8, `${id} ${kind}`).toBeCloseTo(drop, 1);
			}
		}
	});
});

describe("the drawn plate lands on the layout's rect", () => {
	// The manual pass (row 3) measured the drawn plates 3 to 5 px below their model: the model put
	// the plate's centre at the box's centre (plus a cap-height rule), the compositor draws it
	// 0.083 em (Geologica Black, Syne) to 0.115 em (Inter) lower.
	const CASES: [GraphicKind, Record<string, string>, string[]][] = [
		["pill", { text: "Scale 170 → 100" }, []],
		["title", { text: "Παραμετροποίηση εφέ" }, []],
		["lower-third", { name: "Φίλιππος Παπαδόπουλος", role: "Διευθυντής" }, []],
		["follow", { name: "Filmareto", tag: "@filmareto" }, []],
	];
	for (const id of LOOK_IDS) {
		it(`${id}: the drawn plate is the rect of every kind, to a hundredth of a percent`, () => {
			const l = look(id);
			const family = l.graphics.titleFont.family;
			for (const [kind, fields, rows] of CASES) {
				const layout = layoutOf(kind, fields, rows, l);
				const [r] = run([piece(kind, fields, { rows })], { look: l });
				const plate = drawnPlate(r, family, layout.fontSize, layout.rect.h);
				expect(plate.top, `${id} ${kind}`).toBeCloseTo(layout.rect.y, 1);
				expect(plate.bottom, `${id} ${kind}`).toBeCloseTo(layout.rect.y + layout.rect.h, 1);
				expect(Math.abs(plate.top - layout.rect.y)).toBeLessThan(0.02);
			}
		});

		it(`${id}: a 4-row Steps list ends above y 1440 with its margin, every row on show`, () => {
			const l = look(id);
			const family = l.graphics.titleFont.family;
			const rows = ["Άνοιξε το πρόγραμμα", "Διάλεξε Scale", "Βάλε 170", "Τέλος"];
			const layout = layoutOf("steps", {}, rows, l);
			const steps = piece("steps", {}, { rows });
			steps.rowStartsMs = [0, 300, 600, 900];
			const regions = run([steps], { look: l });
			expect(regions).toHaveLength(4);
			for (const [i, r] of regions.entries()) {
				const heightPct = (stepsHeightUnits(layout, i + 1) / 1080) * 100;
				const plate = drawnPlate(r, family, layout.fontSize, heightPct);
				// The first row's top is the layout's top for every step.
				expect(plate.top).toBeCloseTo(layout.rect.y, 1);
				// Before the fix this was y 1443 to 1445 (75.2 to 75.3 %); now at least 3 px short of 1440.
				expect(plate.bottom, `${id} row ${i + 1}`).toBeLessThanOrEqual(75 - 3 / 19.2);
			}
		});
	}

	it("a Follow card with a long Greek name and tag stays above y 1440, drawn", () => {
		for (const id of LOOK_IDS) {
			const l = look(id);
			const fields = {
				name: "Φίλιππος Παπαδόπουλος Ιωάννου",
				tag: "@filippos_papadopoulos_official",
			};
			const layout = layoutOf("follow", fields, [], l);
			const [r] = run([piece("follow", fields)], { look: l });
			const plate = drawnPlate(r, l.graphics.titleFont.family, layout.fontSize, layout.rect.h);
			expect(plate.bottom, id).toBeLessThanOrEqual(75);
		}
	});

	it("leaves a 3-row Steps list as it was: the margin does not move what already fits", () => {
		const rows = ["Άνοιξε το πρόγραμμα", "Διάλεξε Scale", "Βάλε 170"];
		for (const id of LOOK_IDS) {
			const l = look(id);
			const place = graphicPlace({
				kind: "steps",
				look: l,
				aspectValue: P,
				subtitleBottomPct: SUBTITLE_BOTTOM,
				up: false,
			});
			const without = { ...place, marginPct: 0, heightUnits: (place.heightUnits ?? 0) + 3.375 };
			const args = {
				kind: "steps" as const,
				fields: {},
				rows,
				hasImage: false,
				look: l,
				aspectValue: P,
			};
			expect(layOutGraphic({ ...args, place }), id).toEqual(
				layOutGraphic({ ...args, place: without }),
			);
		}
	});
});
