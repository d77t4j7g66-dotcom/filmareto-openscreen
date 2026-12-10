// Where a keycap sits and how tall it is. Pure numbers.
//
// No look: today's place (86, or 62 over the screen in the cutout layout). A looked portrait frame
// puts the caps on the pill's row (y 1365 of 1920, inside the safe frame) and lifts them above the
// subtitle when a pill, a steps list or a follow card is there. A looked landscape frame keeps
// today's place (Ruling 18); a graphic over it is flagged by the warn outline, not moved.

import type { GraphicPiece } from "../captions/graphics/timing";
import type { Look } from "../looks/model";
import { lookKindForAspect } from "../looks/read";

/** Today's place, % of the frame height. */
const LOW_PCT = 86;
const CUTOUT_PCT = 62;
/** The pill row's centre, y 1365 of 1920. */
const PILL_ROW_PCT = 1365 / 19.2;
/** Above the subtitle, y 1010 of 1920. */
const ABOVE_SUBTITLE_PCT = 1010 / 19.2;
/** Today's height, and a looked portrait frame's: 109 px of 1920, inside the 110 px pill band. */
const HEIGHT_PCT = 6.5;
const HEIGHT_LOOKED_PORTRAIT_PCT = 5.7;

/** The centre of a keycap row, % of the frame height. */
export function keycapCentreY(args: {
	aspectValue: number;
	look: Look | null;
	cutoutStack: boolean;
	busy: boolean;
}): number {
	if (args.cutoutStack) return CUTOUT_PCT;
	if (!args.look || lookKindForAspect(args.aspectValue) === "landscape") return LOW_PCT;
	return args.busy ? ABOVE_SUBTITLE_PCT : PILL_ROW_PCT;
}

/** The height of a keycap picture, % of the frame height. */
export function keycapHeightPct(args: { aspectValue: number; look: Look | null }): number {
	return args.look && lookKindForAspect(args.aspectValue) === "portrait"
		? HEIGHT_LOOKED_PORTRAIT_PCT
		: HEIGHT_PCT;
}

/** A Pill, a Steps list or a Follow card plays at any moment of [startMs, endMs). */
export function pillBusy(pieces: readonly GraphicPiece[], startMs: number, endMs: number): boolean {
	return pieces.some(
		(piece) =>
			(piece.block.kind === "pill" ||
				piece.block.kind === "steps" ||
				piece.block.kind === "follow") &&
			piece.startMs < endMs &&
			piece.endMs > startMs,
	);
}
