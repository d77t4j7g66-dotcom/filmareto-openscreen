import { describe, expect, it } from "vitest";
import { builtInLook } from "../../looks/catalog";
import type { Look } from "../../looks/model";
import type { AxcutDocument } from "../../schema";
import { deriveCaptionLayers } from "../cues";
import { emphasisDocument, entry } from "../emphasis/emphasisDocument.testutil";
import { BOTTOM_MARGIN_UNITS, placeLockups } from "../emphasis/regions";
import { type CaptionSettings, getCaptionSettings } from "../settings";
import { emphasisBoxes, findCollisions, freeBoxes, type GraphicBox, graphicBoxes } from "./boxes";
import { graphicsDocument } from "./graphicsDocument.testutil";
import { layOutGraphic } from "./layout";
import type { GraphicKind } from "./model";
import { graphicPlace } from "./places";
import type { GraphicPiece } from "./timing";

const P = 9 / 16;
const look = (id: string): Look => {
	const found = builtInLook(id);
	if (!found) throw new Error(id);
	return found;
};
const filmareto = look("filmareto");
const settings: CaptionSettings = {
	...getCaptionSettings(graphicsDocument(), P),
	insetY: 37.5,
	anchorV: "bottom",
};

function piece(
	kind: GraphicKind,
	fields: Record<string, string>,
	over: Partial<GraphicPiece> & { rows?: string[]; entryId?: string } = {},
): GraphicPiece {
	const rows = (over.rows ?? []).map((text, i) => ({ text, startSec: i, endSec: i + 0.4 }));
	const { rows: _r, entryId, ...rest } = over;
	return {
		block: {
			entryId: entryId ?? "sg_1",
			assetId: "asset_1",
			kind,
			fields,
			rows,
			words: [],
			startSec: 0,
			endSec: 2,
			up: false,
		},
		index: 0,
		startMs: 0,
		endMs: 1200,
		entrance: true,
		exit: true,
		rowStartsMs: [],
		...rest,
	};
}

const boxesOf = (pieces: GraphicPiece[]) =>
	graphicBoxes({ pieces, look: filmareto, aspectValue: P, settings });

const box = (
	id: string,
	group: GraphicBox["group"],
	entryId: string,
	rect: GraphicBox["rect"],
	startMs = 0,
	endMs = 1000,
): GraphicBox => ({ id, group, entry: entryId, startMs, endMs, rect });

describe("graphicBoxes", () => {
	it("gives a Pill one box, the layout's plate rect", () => {
		const boxes = boxesOf([piece("pill", { text: "Φταίει το πρώτο" })]);
		expect(boxes).toHaveLength(1);
		const layout = layOutGraphic({
			aspectValue: P,
			kind: "pill",
			fields: { text: "Φταίει το πρώτο" },
			rows: [],
			hasImage: false,
			look: filmareto,
			place: graphicPlace({
				kind: "pill",
				look: filmareto,
				aspectValue: P,
				subtitleBottomPct: 62.5,
				up: false,
			}),
		});
		expect(boxes[0].group).toBe("graphic");
		expect(boxes[0].entry).toBe("asset_1/sg_1");
		expect(boxes[0].rect).toEqual(layout.rect);
		expect([boxes[0].startMs, boxes[0].endMs]).toEqual([0, 1200]);
	});

	it("gives a three-step Steps list three boxes whose times chain", () => {
		const boxes = boxesOf([
			piece("steps", {}, { rows: ["Ένα", "Δύο", "Τρία"], rowStartsMs: [0, 400, 800] }),
		]);
		expect(boxes.map((b) => [b.startMs, b.endMs])).toEqual([
			[0, 400],
			[400, 800],
			[800, 1200],
		]);
		expect(boxes[0].rect.y).toBeCloseTo(boxes[2].rect.y, 6);
		expect(boxes[2].rect.h).toBeGreaterThan(boxes[0].rect.h);
	});

	it("gives a Title with an image two boxes of one entry", () => {
		const boxes = boxesOf([
			piece("title", { text: "Ένας τίτλος", image: "data:image/png;base64,AA" }),
		]);
		expect(boxes).toHaveLength(2);
		expect(new Set(boxes.map((b) => b.entry)).size).toBe(1);
		expect(boxes[1].rect.y + boxes[1].rect.h).toBeLessThanOrEqual(boxes[0].rect.y + 1e-6);
	});
});

describe("emphasisBoxes", () => {
	it("is the lockup's ink, centred, ending at the regions' bottom edge", () => {
		const doc = emphasisDocument({
			look: "filmareto",
			entries: [entry("emph_1", "w3", "w4", "wide")],
		});
		const s = getCaptionSettings(doc, P);
		const { pieces } = deriveCaptionLayers(doc, s, {});
		expect(pieces.length).toBeGreaterThan(0);
		const boxes = emphasisBoxes({ pieces, look: filmareto, aspectValue: P, settings: s });
		expect(boxes).toHaveLength(pieces.length);
		expect(boxes[0].group).toBe("emphasis");
		expect(boxes[0].entry).toBe("asset_1/emph_1");
		expect(boxes[0].rect.x + boxes[0].rect.w / 2).toBeCloseTo(50, 6);
	});
});

describe("emphasisBoxes: the ink's place", () => {
	const doc = emphasisDocument({
		look: "filmareto",
		entries: [entry("emph_1", "w3", "w4", "wide")],
	});
	const s = getCaptionSettings(doc, P);
	const { pieces } = deriveCaptionLayers(doc, s, {});
	const args = { pieces, look: filmareto, aspectValue: P, settings: s };
	const inkBottom = (bottomEdgePct: number, scale: number) =>
		bottomEdgePct - (BOTTOM_MARGIN_UNITS * scale) / 10.8;

	it("ends the margin above the bottom edge", () => {
		const [placed] = placeLockups(args);
		const [b] = emphasisBoxes(args);
		expect(b.rect.y + b.rect.h).toBeCloseTo(inkBottom(placed.bottomEdgePct, 1), 9);
		expect(placed.bottomEdgePct).toBeCloseTo(100 - s.insetY, 9);
	});

	it("follows a top-anchored caption", () => {
		const top = { ...args, settings: { ...s, anchorV: "top" as const, insetY: 10 } };
		const [placed] = placeLockups(top);
		const [b] = emphasisBoxes(top);
		expect(b.rect.y + b.rect.h).toBeCloseTo(inkBottom(placed.bottomEdgePct, 1), 9);
		expect(b.rect.y).toBeGreaterThanOrEqual(10 - 1e-6);
	});

	it("scales the margin and the size with a guard's scale below 1", () => {
		const guard = (_a: number, _b: number, insetY: number) => ({ insetY: insetY + 5, scale: 0.8 });
		const [plain] = emphasisBoxes(args);
		const [b] = emphasisBoxes({ ...args, guard });
		const [placed] = placeLockups({ ...args, guard });
		expect(placed.place.scale).toBe(0.8);
		expect(b.rect.y + b.rect.h).toBeCloseTo(inkBottom(100 - (s.insetY + 5), 0.8), 9);
		expect(b.rect.h).toBeLessThan(plain.rect.h);
	});

	it("takes its width from the aspect (16:9)", () => {
		const wide = 16 / 9;
		const ws = getCaptionSettings(doc, wide);
		const wideArgs = { pieces, look: filmareto, aspectValue: wide, settings: ws };
		const [placed] = placeLockups(wideArgs);
		const [b] = emphasisBoxes(wideArgs);
		expect(b.rect.w).toBeCloseTo(placed.lockup.widthUnits / (wide * 10.8), 9);
	});

	it("collides with a keycap drawn over it, not with one far above", () => {
		const [b] = emphasisBoxes(args);
		const on = box(
			"k",
			"free",
			"k1",
			{ x: b.rect.x, y: b.rect.y, w: 10, h: 2 },
			b.startMs,
			b.endMs,
		);
		const far = box("k", "free", "k2", { x: b.rect.x, y: 1, w: 10, h: 2 }, b.startMs, b.endMs);
		expect(findCollisions([b, on], b.startMs)).toHaveLength(1);
		expect(findCollisions([b, far], b.startMs)).toEqual([]);
	});
});

describe("freeBoxes", () => {
	const ann = (over: Record<string, unknown>) => ({
		id: "a1",
		startMs: 100,
		endMs: 900,
		type: "image",
		content: "",
		space: "frame",
		position: { x: 40, y: 71.1 },
		size: { width: 20, height: 5 },
		style: {},
		zIndex: 1,
		...over,
	});
	const docWith = (list: unknown[]): AxcutDocument =>
		({ ...graphicsDocument(), annotations: list }) as unknown as AxcutDocument;

	it("takes keycaps, images and text on the frame", () => {
		const boxes = freeBoxes(
			docWith([
				ann({ id: "k", annotationSource: "keycap", type: "text" }),
				ann({ id: "i" }),
				ann({ id: "t", type: "text" }),
			]),
		);
		expect(boxes.map((b) => b.entry)).toEqual(["k", "i", "t"]);
		expect(boxes[0]).toMatchObject({
			group: "free",
			startMs: 100,
			endMs: 900,
			rect: { x: 40, y: 71.1, w: 20, h: 5 },
		});
	});

	it("leaves out a blur, a PiP, an arrow and an annotation on the footage", () => {
		const boxes = freeBoxes(
			docWith([
				ann({ id: "b", type: "blur" }),
				ann({ id: "p", type: "pip" }),
				ann({ id: "f", type: "figure" }),
				ann({ id: "g", space: undefined }),
			]),
		);
		expect(boxes).toEqual([]);
	});
});

describe("findCollisions", () => {
	const pill = () => piece("pill", { text: "Φταίει το πρώτο" });
	const pairs = (boxes: GraphicBox[], at: number) =>
		findCollisions(boxes, at).map(({ a, b }) => [a.entry, b.entry]);

	it("a Pill and a Steps list collide once both are live", () => {
		const boxes = boxesOf([
			pill(),
			piece(
				"steps",
				{},
				{
					entryId: "sg_2",
					rows: ["Ένα", "Δύο", "Τρία"],
					rowStartsMs: [500, 500, 500],
					startMs: 500,
				},
			),
		]);
		expect(pairs(boxes, 400)).toEqual([]);
		expect(pairs(boxes, 600)).toEqual([["asset_1/sg_1", "asset_1/sg_2"]]);
	});

	it("a Title and a Pill do not collide", () => {
		const boxes = boxesOf([pill(), piece("title", { text: "Τίτλος" }, { entryId: "sg_2" })]);
		expect(pairs(boxes, 100)).toEqual([]);
	});

	it("a Lower third ending at 62.5 % and a Steps list from 63.33 % do not collide", () => {
		const boxes = boxesOf([
			piece("lower-third", { name: "Όνομα", role: "Ρόλος" }),
			piece("steps", {}, { entryId: "sg_2", rows: ["Ένα", "Δύο", "Τρία"], rowStartsMs: [0, 0, 0] }),
		]);
		expect(pairs(boxes, 100)).toEqual([]);
	});

	it("a Pill and a keycap at y 71.1 % collide", () => {
		const boxes = [...boxesOf([pill()]), box("k", "free", "k1", { x: 40, y: 71.1, w: 20, h: 5 })];
		expect(pairs(boxes, 100)).toHaveLength(1);
	});

	it("boxes of one entry never collide", () => {
		const boxes = boxesOf([
			piece("title", { text: "Ένας τίτλος", image: "data:image/png;base64,AA" }),
		]);
		const lapped = boxes.map((b) => ({ ...b, rect: { x: 10, y: 10, w: 50, h: 50 } }));
		expect(pairs(lapped, 100)).toEqual([]);
	});

	it("two keycaps never collide", () => {
		const a = box("a", "free", "k1", { x: 10, y: 10, w: 20, h: 10 });
		const b = box("b", "free", "k2", { x: 15, y: 12, w: 20, h: 10 });
		expect(findCollisions([a, b], 100)).toEqual([]);
	});

	it("keeps a 2 px tolerance in both axes", () => {
		const g = box("g", "graphic", "g1", { x: 10, y: 10, w: 30, h: 10 });
		const near = box("e", "emphasis", "e1", { x: 10, y: 19.95, w: 30, h: 10 });
		const over = box("e", "emphasis", "e1", { x: 10, y: 19.84, w: 30, h: 10 });
		const side = box("e", "emphasis", "e1", { x: 39.9, y: 10, w: 30, h: 10 });
		expect(findCollisions([g, near], 100)).toEqual([]);
		expect(findCollisions([g, over], 100)).toHaveLength(1);
		expect(findCollisions([g, side], 100)).toEqual([]);
	});

	it("uses start inclusive and end exclusive, and checks emphasis against free", () => {
		const e = box("e", "emphasis", "e1", { x: 10, y: 10, w: 30, h: 10 }, 0, 500);
		const f = box("f", "free", "f1", { x: 10, y: 10, w: 30, h: 10 }, 500, 900);
		expect(findCollisions([e, f], 499)).toEqual([]);
		expect(findCollisions([e, f], 500)).toEqual([]);
		const f2 = { ...f, startMs: 0 };
		expect(findCollisions([e, f2], 499)).toHaveLength(1);
		expect(findCollisions([e, f2], 500)).toEqual([]);
	});

	it("does not pair emphasis with emphasis", () => {
		const a = box("a", "emphasis", "e1", { x: 10, y: 10, w: 30, h: 10 });
		const b = box("b", "emphasis", "e2", { x: 10, y: 10, w: 30, h: 10 });
		expect(findCollisions([a, b], 100)).toEqual([]);
	});
});

describe("graphicBoxes in 16:9", () => {
	it("gives a Lower third's plate its units over aspect * 10.8, left of the frame's right edge", () => {
		const W = 16 / 9;
		const [box] = graphicBoxes({
			pieces: [piece("lower-third", { name: "Konstantinos Papadopoulos", role: "Founder" })],
			look: filmareto,
			aspectValue: W,
			settings,
		});
		expect(box.rect.x).toBeCloseTo(6.1, 6);
		expect(box.rect.x + box.rect.w).toBeLessThan(100);
		expect(box.rect.w).toBeLessThan(45);
	});
});
