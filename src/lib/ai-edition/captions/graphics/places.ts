// Where each graphic sits in the frame. Pure numbers: the drawing reads them.
//
// Units: 1 px of the 1080 by 1920 reference is 0.5625 app font units; a frame is 1080 units high,
// so 1 % of the height is 10.8 units.

import type { Look } from "../../looks/model";
import { lookKindForAspect } from "../../looks/read";
import { limitUnits } from "../emphasis/fit";
import { PX_PER_UNIT, WIDTH_PORTRAIT_UNITS } from "../emphasis/kinds";
import type { CaptionSettings } from "../settings";
import { STEPS_GAP_PX } from "./kinds";
import type { GraphicKind } from "./model";

export interface GraphicPlace {
	anchorH: "center" | "left";
	/** % of frame width: the centre (center) or the left edge (left). */
	x: number;
	/** Which edge of the plate `y` is. */
	edge: "top" | "centre" | "bottom";
	/** % of frame height. */
	y: number;
	/** The widest the plate may be, app font units. */
	widthUnits: number;
	/** The tallest (Steps list), null when nothing limits it. */
	heightUnits: number | null;
	/** The lowest edge the plate may reach, % of frame height. */
	floorPct: number;
	/** How far above `floorPct` a plate fitted to the floor stops, % of frame height (portrait only). */
	marginPct: number;
}

/** Up: y 300 of 1920, inside the safe frame's top (270). `upCaptionSettings` and the captions-up flag use it. */
export const UP_INSET_PORTRAIT_PCT = 15.625;
/** Up, landscape: Decision 14 (the owner checks it). */
export const UP_INSET_LANDSCAPE_PCT = 6;

/** Units per 1 % of the frame's height. */
const UNITS_PER_PCT = 10.8;
/** Portrait: the pill row is y 1310 to 1420, centred on 1365 (spec). */
const PILL_Y_PORTRAIT_PCT = 1365 / 19.2;
const PILL_HEIGHT_UNITS = 110 * PX_PER_UNIT;
/** Portrait: the lowest edge a graphic reaches, y 1440 of 1920 (spec: the safe frame's bottom). */
const FLOOR_PORTRAIT_PCT = 75;
/**
 * Portrait: a plate that is fitted to the floor (a Steps list's room, a plate moved up to it) stops
 * this far above it, 6 px of the 1080 by 1920 reference like the emphasis lockups keep
 * (`BOTTOM_MARGIN_UNITS` in emphasis/regions.ts): the drawn plate agrees with the model to a pixel
 * or two, and its bottom must never pass y 1440.
 */
export const BOTTOM_MARGIN_PORTRAIT_PCT = (6 / 1920) * 100;
const TITLE_Y_PCT = 50;
const GAP_PCT = (STEPS_GAP_PX / 1920) * 100;
/** Landscape numbers: Decision 14. */
const LANDSCAPE = {
	pillY: 84,
	stepsX: 6.1,
	stepsTop: 52,
	stepsFloor: 84,
	lowerX: 6.1,
	lowerBottom: 86,
} as const;

/**
 * The settings of a caption that sits up: pinned to the top, `insetY` the up inset of the frame's
 * shape. The face guard is not asked for it: nothing sits above the top of a frame.
 */
export function upCaptionSettings(settings: CaptionSettings, aspectValue: number): CaptionSettings {
	return {
		...settings,
		anchorV: "top",
		insetY:
			lookKindForAspect(aspectValue) === "portrait"
				? UP_INSET_PORTRAIT_PCT
				: UP_INSET_LANDSCAPE_PCT,
	};
}

/** The up inset of the frame's shape plus the subtitle block's height (a cue has at most two lines). */
export function upSubtitleBottomPct(args: { aspectValue: number; blockPct: number }): number {
	const inset =
		lookKindForAspect(args.aspectValue) === "portrait"
			? UP_INSET_PORTRAIT_PCT
			: UP_INSET_LANDSCAPE_PCT;
	return inset + args.blockPct;
}

const stepsHeight = (y: number, floor: number, margin: number): number =>
	Math.max(0, (floor - margin - y) * UNITS_PER_PCT);

/** `subtitleBottomPct` is the subtitle's REAL bottom edge, down or up. */
export function graphicPlace(args: {
	kind: GraphicKind;
	look: Look;
	aspectValue: number;
	subtitleBottomPct: number;
	up: boolean;
}): GraphicPlace {
	const { kind, look, aspectValue, subtitleBottomPct, up } = args;
	const landscape = lookKindForAspect(aspectValue) === "landscape";
	const widthUnits = landscape ? limitUnits(look, aspectValue) : WIDTH_PORTRAIT_UNITS;
	const upInset = landscape ? UP_INSET_LANDSCAPE_PCT : UP_INSET_PORTRAIT_PCT;
	const underSubtitle = subtitleBottomPct + GAP_PCT;
	const centred = { anchorH: "center", x: 50, widthUnits } as const;
	const marginPct = landscape ? 0 : BOTTOM_MARGIN_PORTRAIT_PCT;

	if (kind === "title") {
		return {
			...centred,
			edge: "centre",
			y: TITLE_Y_PCT,
			heightUnits: null,
			floorPct: landscape ? 100 : FLOOR_PORTRAIT_PCT,
			marginPct,
		};
	}

	if (kind === "lower-third") {
		const left = landscape
			? ({ anchorH: "left", x: LANDSCAPE.lowerX, widthUnits } as const)
			: centred;
		const lowerFloor = landscape ? LANDSCAPE.lowerBottom : FLOOR_PORTRAIT_PCT;
		if (up) {
			return {
				...left,
				edge: "top",
				y: upInset,
				heightUnits: null,
				floorPct: lowerFloor,
				marginPct,
			};
		}
		return {
			...left,
			edge: "bottom",
			y: landscape ? LANDSCAPE.lowerBottom : subtitleBottomPct,
			heightUnits: null,
			floorPct: lowerFloor,
			marginPct,
		};
	}

	const floor = landscape ? LANDSCAPE.stepsFloor : FLOOR_PORTRAIT_PCT;

	if (kind === "steps") {
		const left = landscape
			? ({ anchorH: "left", x: LANDSCAPE.stepsX, widthUnits } as const)
			: centred;
		const y = up ? underSubtitle : landscape ? LANDSCAPE.stepsTop : underSubtitle;
		return {
			...left,
			edge: "top",
			y,
			heightUnits: stepsHeight(y, floor, marginPct),
			floorPct: floor,
			marginPct,
		};
	}

	// pill and follow
	const heightUnits = landscape ? null : PILL_HEIGHT_UNITS;
	const label = { heightUnits, floorPct: floor, marginPct };
	if (up) return { ...centred, edge: "top", y: underSubtitle, ...label };
	if (landscape) return { ...centred, edge: "bottom", y: LANDSCAPE.pillY, ...label };
	return { ...centred, edge: "centre", y: PILL_Y_PORTRAIT_PCT, ...label };
}
