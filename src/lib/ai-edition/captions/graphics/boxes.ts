// What each graphic occupies, in % of the frame, and which of them sit on one another. Pure: the
// layouts are the ones the regions are drawn from (`regions.ts`, `emphasis/regions.ts`), so a box
// is where its drawing is. The paused preview outlines the colliding boxes (Task 14); nothing here
// draws.

import type { Look } from "../../looks/model";
import type { AxcutDocument } from "../../schema";
import { twoLineBlockPct } from "../cues";
import type { EmphasisPiece } from "../emphasis/blocks";
import { BOTTOM_MARGIN_UNITS, placeLockups } from "../emphasis/regions";
import type { CaptionPlace } from "../faceSafe";
import type { CaptionSettings } from "../settings";
import { layOutPiece, stepsHeightUnits, stepsSpans } from "./regions";
import type { GraphicPiece } from "./timing";

export interface GraphicBox {
	id: string;
	group: "graphic" | "emphasis" | "free";
	/** `${assetId}/${entryId}`: entry ids repeat per transcript (`sg_1` on every asset), so the asset is part of the key. */
	entry: string;
	startMs: number;
	endMs: number;
	/** % of the frame. */
	rect: { x: number; y: number; w: number; h: number };
}

const UNITS_PER_PCT_H = 10.8;
/** Two pixels of the 1080 by 1920 reference, in % of the frame's width and of its height. */
const TOLERANCE_W_PCT = (2 / 1080) * 100;
const TOLERANCE_H_PCT = (2 / 1920) * 100;

type Place = (startMs: number, endMs: number, insetY: number, blockPct: number) => CaptionPlace;

/**
 * One box per text region step and per image of every graphic piece: the plate, not the region's
 * padded box. `settings` is the caption settings the regions take (the subtitle's block decides
 * where the graphics that hang under it sit).
 */
export function graphicBoxes(args: {
	pieces: readonly GraphicPiece[];
	look: Look;
	aspectValue: number;
	settings: CaptionSettings;
}): GraphicBox[] {
	const { pieces, look, aspectValue, settings } = args;
	const blockPct = twoLineBlockPct(settings, aspectValue);
	const boxes: GraphicBox[] = [];
	for (const piece of pieces) {
		const { block } = piece;
		const layout = layOutPiece({ piece, look, aspectValue, settings, blockPct });
		const entry = `${block.assetId}/${block.entryId}`;
		const id = `sg-${block.assetId}-${block.entryId}`;
		if (block.kind === "steps") {
			for (const span of stepsSpans(piece, layout.lines.length)) {
				if (!(span.endMs > span.startMs)) continue;
				boxes.push({
					id: `${id}-card-${piece.index}`,
					group: "graphic",
					entry,
					startMs: span.startMs,
					endMs: span.endMs,
					rect: { ...layout.rect, h: stepsHeightUnits(layout, span.row + 1) / UNITS_PER_PCT_H },
				});
			}
			continue;
		}
		boxes.push({
			id: `${id}-card-${piece.index}`,
			group: "graphic",
			entry,
			startMs: piece.startMs,
			endMs: piece.endMs,
			rect: { ...layout.rect },
		});
		if (layout.image) {
			boxes.push({
				id: `${id}-image-${piece.index}`,
				group: "graphic",
				entry,
				startMs: piece.startMs,
				endMs: piece.endMs,
				rect: { ...layout.image },
			});
		}
	}
	return boxes;
}

/**
 * The lockup's ink of every lockup piece: `layOutLockup`'s width centred on x 50, its height up
 * from the bottom edge `emphasisRegions` puts it at. One box per piece, from the piece's start to
 * its end (a line that comes in later is inside it). `guard` as `emphasisRegions` takes it.
 */
export function emphasisBoxes(args: {
	pieces: readonly EmphasisPiece[];
	look: Look;
	aspectValue: number;
	settings: CaptionSettings;
	guard?: Place | null;
}): GraphicBox[] {
	// A frame is 1080 units high and aspect * 1080 wide: 1 % of the width is aspect * 10.8 units.
	const unitsPerPctW = args.aspectValue * 10.8;
	return placeLockups(args).map(({ piece, lockup, place, bottomEdgePct }) => {
		const w = lockup.widthUnits / unitsPerPctW;
		const h = lockup.heightUnits / UNITS_PER_PCT_H;
		// `emphasisRegions` draws the ink this far above the bottom edge (scaled by the guard).
		const inkBottom = bottomEdgePct - (BOTTOM_MARGIN_UNITS * place.scale) / UNITS_PER_PCT_H;
		return {
			id: `emph-${piece.block.assetId}-${piece.block.entryId}-${piece.index}`,
			group: "emphasis",
			entry: `${piece.block.assetId}/${piece.block.entryId}`,
			startMs: piece.startMs,
			endMs: piece.endMs,
			rect: { x: 50 - w / 2, y: inkBottom - h, w, h },
		};
	});
}

/**
 * The annotations placed on the output frame that are keycaps, images or text; not a blur, a PiP
 * or an arrow, and not one on the footage. Ruling: a PiP is a layout region and an arrow is meant
 * to overlay content, so neither warns. The subtitle's own annotations are the subtitle, which
 * steps aside by design. Times are the annotation's, on the ruler.
 */
export function freeBoxes(document: AxcutDocument): GraphicBox[] {
	const boxes: GraphicBox[] = [];
	for (const annotation of document.annotations) {
		if (annotation.space !== "frame") continue;
		if (annotation.type !== "text" && annotation.type !== "image") continue;
		if (annotation.annotationSource === "auto-caption") continue;
		boxes.push({
			id: annotation.id,
			group: "free",
			entry: annotation.id,
			startMs: annotation.startMs,
			endMs: annotation.endMs,
			rect: {
				x: annotation.position.x,
				y: annotation.position.y,
				w: annotation.size.width,
				h: annotation.size.height,
			},
		});
	}
	return boxes;
}

const COLLIDING = new Set(["graphic|graphic", "graphic|emphasis", "graphic|free", "emphasis|free"]);

/**
 * The pairs of boxes live at `atMs` (start inclusive, end exclusive) of different entries that
 * overlap by more than 2 px of the 1080 by 1920 reference in both axes. Emphasis with emphasis and
 * free with free are not collisions: a lockup's lines and the keycaps of one key group touch by
 * design (Decision 12).
 */
export function findCollisions(
	boxes: readonly GraphicBox[],
	atMs: number,
): Array<{ a: GraphicBox; b: GraphicBox }> {
	const live = boxes.filter((box) => box.startMs <= atMs && atMs < box.endMs);
	const found: Array<{ a: GraphicBox; b: GraphicBox }> = [];
	for (let i = 0; i < live.length; i++) {
		for (let j = i + 1; j < live.length; j++) {
			const a = live[i];
			const b = live[j];
			if (a.entry === b.entry) continue;
			if (!COLLIDING.has(`${a.group}|${b.group}`) && !COLLIDING.has(`${b.group}|${a.group}`))
				continue;
			const overlapW =
				Math.min(a.rect.x + a.rect.w, b.rect.x + b.rect.w) - Math.max(a.rect.x, b.rect.x);
			const overlapH =
				Math.min(a.rect.y + a.rect.h, b.rect.y + b.rect.h) - Math.max(a.rect.y, b.rect.y);
			if (overlapW > TOLERANCE_W_PCT && overlapH > TOLERANCE_H_PCT) found.push({ a, b });
		}
	}
	return found;
}
