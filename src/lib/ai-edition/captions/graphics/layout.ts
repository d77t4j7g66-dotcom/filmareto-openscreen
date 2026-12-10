// Where a graphic's plate sits and how big its text is. Pure: measured with the part 3 font table,
// in app font units (1 px of the 1080 by 1920 reference is 0.5625 units; 1 % of the frame's width
// is aspect * 10.8 units (6.075 at 9:16) and 1 % of its height 10.8). The drawing reads the result.

import { lookGraphicsStyle } from "../../looks/graphicsStyle";
import type { Look } from "../../looks/model";
import { FIT_SLACK, sizeForRoom } from "../emphasis/fit";
import { PX_PER_UNIT } from "../emphasis/kinds";
import { widestUnits } from "../emphasis/lockup";
import { fontBoxOf } from "../emphasis/metrics";
import { DESIGN, STEPS_SCALE_MIN } from "./kinds";
import type { GraphicKind } from "./model";
import type { GraphicPlace } from "./places";

export interface GraphicLayoutInput {
	kind: GraphicKind;
	fields: Readonly<Record<string, string>>;
	rows: readonly string[];
	hasImage: boolean;
	look: Look;
	place: GraphicPlace;
	/** The frame's width over its height: it sets how many units 1 % of the width is. */
	aspectValue: number;
}

export interface GraphicLayout {
	kind: GraphicKind;
	/** Top to bottom; a Pill never has two, a Title at most two, a Steps row is one line. */
	lines: string[];
	/** Per line, against `fontSize` (1 for the first). */
	sizeMul: number[];
	/** App font units of the first line, after the fit. */
	fontSize: number;
	/** 1, or the Steps list's fit (its height part never under STEPS_SCALE_MIN) / the width fit over the design size. */
	scale: number;
	/** The compositor's `fx.leading`: row pitch over the font's own line spacing; 0 for one line. */
	leading: number;
	plate: {
		color: string;
		radiusEm: number;
		padXEm: number;
		padYEm: number;
		block: true;
		stroke?: { color: string; em: number };
	};
	textAlign: "center" | "left";
	/** The plate, % of the frame (x, y its top-left). */
	rect: { x: number; y: number; w: number; h: number };
	widthUnits: number;
	heightUnits: number;
	/** % of the frame. */
	image: { x: number; y: number; w: number; h: number } | null;
	/** The plate could not stay above place.floorPct: it is moved up to it (less the margin) and flagged. */
	overflow: boolean;
}

/** A frame is 1080 units high and aspect * 1080 wide: 1 % of its width is aspect * 10.8 units. */
export const unitsPerPctW = (aspectValue: number): number => aspectValue * 10.8;
const UNITS_PER_PCT_H = 10.8;
/** A Title's image at scale 1, and the gap between an image and its plate, app font units. */
const TITLE_IMAGE_UNITS = 64;
const IMAGE_GAP_UNITS = 8;
const EPS = 1e-6;

interface Spec {
	lines: string[];
	mul: number[];
	design: number;
	padXEm: number;
	padYEm: number;
}

function sizeMulOf(kind: GraphicKind, count: number): number[] {
	if (count < 2) return [1];
	if (kind === "lower-third") return [1, DESIGN.lowerRole / DESIGN.lowerName];
	if (kind === "follow") return [1, DESIGN.followTag / DESIGN.followName];
	return Array.from({ length: count }, () => 1);
}

/** Title: break at the space nearest the middle. Null when there is no space. */
function breakNearMiddle(text: string): [string, string] | null {
	const middle = text.length / 2;
	let best = -1;
	for (let i = 0; i < text.length; i++) {
		if (text[i] !== " ") continue;
		if (best < 0 || Math.abs(i - middle) < Math.abs(best - middle)) best = i;
	}
	if (best <= 0 || best >= text.length - 1) return null;
	return [text.slice(0, best), text.slice(best + 1)];
}

export function layOutGraphic(input: GraphicLayoutInput): GraphicLayout {
	const { kind, fields, rows, hasImage, look, place, aspectValue } = input;
	const UNITS_PER_PCT_W = unitsPerPctW(aspectValue);
	const style = lookGraphicsStyle(look);
	const families = [style.font.family, ...(style.font.fallback ? [style.font.fallback] : [])];
	const box = fontBoxOf(style.font.family);
	const lineSpacingEm = box.ascentEm + box.descentEm;
	const field = (key: string): string => (fields[key] ?? "").trim();
	const perUnit = (spec: Spec): number =>
		Math.max(
			...spec.lines.map((line, i) => widestUnits([line], families, false, 0) * (spec.mul[i] ?? 1)),
		);
	const pitchEm = DESIGN.row.pitchEm;

	const specOf = (): Spec => {
		if (kind === "steps") {
			const lines = rows.length > 0 ? [...rows] : [""];
			return {
				lines,
				mul: lines.map(() => 1),
				design: DESIGN.row.sizeUnits,
				padXEm: DESIGN.row.padXEm,
				padYEm: DESIGN.row.padYEm,
			};
		}
		if (kind === "title") {
			return {
				lines: [field("text")],
				mul: [1],
				design: DESIGN.title.sizeUnits,
				padXEm: DESIGN.title.padXEm,
				padYEm: DESIGN.title.padYEm,
			};
		}
		if (kind === "lower-third" || kind === "follow") {
			const first = field("name");
			const second = field(kind === "follow" ? "tag" : "role");
			const lines = second === "" ? [first] : [first, second];
			const pad = kind === "follow" ? DESIGN.pill : DESIGN.title;
			return {
				lines,
				mul: sizeMulOf(kind, lines.length),
				design: DESIGN.lowerName,
				padXEm: pad.padXEm,
				padYEm: pad.padYEm,
			};
		}
		return {
			lines: [field("text")],
			mul: [1],
			design: DESIGN.pill.sizeUnits,
			padXEm: DESIGN.pill.padXEm,
			padYEm: DESIGN.pill.padYEm,
		};
	};

	/** The plate's height in em of the first line's size: pitches, the two end ink boxes, the pads. */
	const heightEm = (spec: Spec): number => {
		const n = spec.lines.length;
		let pitch = 0;
		for (let i = 1; i < n; i++)
			pitch += pitchEm * (((spec.mul[i - 1] ?? 1) + (spec.mul[i] ?? 1)) / 2);
		const ends = (DESIGN.inkEm * ((spec.mul[0] ?? 1) + (spec.mul[n - 1] ?? 1))) / 2;
		const only = n === 1 ? DESIGN.inkEm * (spec.mul[0] ?? 1) : 0;
		return pitch + (n === 1 ? only : ends) + 2 * spec.padYEm;
	};

	// Lower third's image sits left of the plate and is as tall as it: side = k * size, so the
	// text room shrinks by k * size + gap, which `sizeForRoom` takes as a wider text per unit.
	const sideBesideEm = (spec: Spec): number =>
		kind === "lower-third" && hasImage ? heightEm(spec) : 0;
	const fitSize = (spec: Spec): number => {
		const per = perUnit(spec) + 2 * spec.padXEm;
		if (kind === "lower-third" && hasImage) {
			const room = place.widthUnits - IMAGE_GAP_UNITS;
			return sizeForRoom(room, per + (1 - FIT_SLACK) * sideBesideEm(spec));
		}
		return sizeForRoom(place.widthUnits, per);
	};

	let spec = specOf();
	if (kind === "title") {
		const oneLine = Math.min(spec.design, fitSize(spec));
		if (oneLine < spec.design) {
			const parts = breakNearMiddle(spec.lines[0] ?? "");
			if (parts) spec = { ...spec, lines: [...parts], mul: [1, 1] };
		}
	}

	const widthSize = Math.min(spec.design, fitSize(spec));
	let heightScale = 1;
	if (kind === "steps" && place.heightUnits !== null) {
		const needed = heightEm(spec) * spec.design;
		if (needed > 0)
			heightScale = Math.max(STEPS_SCALE_MIN, Math.min(1, place.heightUnits / needed));
	}
	const fontSize = Math.min(widthSize, spec.design * heightScale);
	const scale = fontSize / spec.design;

	const widthUnits = (perUnit(spec) + 2 * spec.padXEm) * fontSize;
	let heightUnits = heightEm(spec) * fontSize;
	// A height fit that was not clamped lands exactly on the room (no float overshoot).
	if (kind === "steps" && place.heightUnits !== null && heightScale > STEPS_SCALE_MIN) {
		heightUnits = Math.min(heightUnits, place.heightUnits);
	}
	const w = widthUnits / UNITS_PER_PCT_W;
	const h = heightUnits / UNITS_PER_PCT_H;

	// Horizontal: the plate, or (Lower third with an image) the image and the plate as one group.
	const sideUnits = kind === "lower-third" && hasImage ? heightUnits : 0;
	const groupW = w + (sideUnits > 0 ? (sideUnits + IMAGE_GAP_UNITS) / UNITS_PER_PCT_W : 0);
	const left = place.anchorH === "center" ? place.x - groupW / 2 : place.x;
	const plateX = left + groupW - w;

	// Vertical.
	let y = place.edge === "top" ? place.y : place.edge === "centre" ? place.y - h / 2 : place.y - h;
	let overflow = false;
	if (y + h > place.floorPct + EPS) {
		// Moved up to the floor, and a margin above it (portrait): the drawn plate never passes it.
		y = place.floorPct - place.marginPct - h;
		overflow = true;
	}

	let image: GraphicLayout["image"] = null;
	if (hasImage && kind === "title") {
		const side = TITLE_IMAGE_UNITS * scale;
		const iw = side / UNITS_PER_PCT_W;
		const ih = side / UNITS_PER_PCT_H;
		image = {
			x: plateX + w / 2 - iw / 2,
			y: y - IMAGE_GAP_UNITS / UNITS_PER_PCT_H - ih,
			w: iw,
			h: ih,
		};
	} else if (sideUnits > 0) {
		image = { x: left, y, w: sideUnits / UNITS_PER_PCT_W, h };
	}

	const n = spec.lines.length;
	const stroke = style.stroke
		? { color: style.stroke.color, em: (style.stroke.widthPx * PX_PER_UNIT) / fontSize }
		: undefined;
	return {
		kind,
		lines: spec.lines,
		sizeMul: spec.mul,
		fontSize,
		scale,
		leading: n > 1 && lineSpacingEm > 0 ? pitchEm / lineSpacingEm : 0,
		plate: {
			color: style.plate,
			radiusEm: (style.radiusPx * PX_PER_UNIT) / fontSize,
			padXEm: spec.padXEm,
			padYEm: spec.padYEm,
			block: true,
			...(stroke ? { stroke } : {}),
		},
		textAlign: kind === "steps" ? "left" : place.anchorH,
		rect: { x: plateX, y, w, h },
		widthUnits,
		heightUnits,
		image,
		overflow,
	};
}
