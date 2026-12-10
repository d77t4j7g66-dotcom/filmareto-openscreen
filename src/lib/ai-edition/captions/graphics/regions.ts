// The speech graphics of a video as caption regions: a plate of text (and, for a Title, an image
// above it) with the look's entrance and exit fades. A Steps list is the stepped regions of one
// card. Pure; the geometry is `layout.ts`, the drawing is the compositor's text path.

import { lookGraphicsStyle } from "../../looks/graphicsStyle";
import type { Look } from "../../looks/model";
import { type CaptionTextRegion, type CaptionTextRun, twoLineBlockPct } from "../cues";
import { fontBoxOf } from "../emphasis/metrics";
import type { CaptionSettings } from "../settings";
import { DESIGN, SPEECH_GRAPHIC_Z_INDEX_BASE } from "./kinds";
import { type GraphicLayout, layOutGraphic, unitsPerPctW } from "./layout";
import { graphicPlace, upSubtitleBottomPct } from "./places";
import type { GraphicPiece } from "./timing";

export interface GraphicMotion {
	label: { inMs: number; outMs: number };
	card: { inMs: number; outMs: number };
}

const round1 = (value: number): number => Math.round(value * 10) / 10;
const UNITS_PER_PCT_H = 10.8;
/** The compositor lays text in a frame inset this much (em of the font) from the region's box. */
const FRAME_INSET_EM = 0.2;
/** The box stands this far (em) above and below the plate. */
const BOX_PAD_Y_EM = 0.3;

/**
 * How long the labels (Pill, Follow) and the cards (Title, Lower third, Steps list) take to come
 * in and to go out, in milliseconds: the look's frames at its fps, out = in times `exitRatio`.
 */
export function graphicMotion(look: Look): GraphicMotion {
	const { fps, exitRatio, frames } = look.motion;
	const of = (frameCount: number) => {
		const inMs = (frameCount / fps) * 1000;
		return { inMs: round1(inMs), outMs: round1(inMs * exitRatio) };
	};
	return { label: of(frames.label[0]), card: of(frames.card[0]) };
}

/**
 * How far below the text box's centre the compositor draws the plate's centre, app font units, for
 * a font of `size`. Measured: Geologica Black and Syne 0.083 em, Inter 0.115 em, LT Remark 0.119 em,
 * Baskerville 0.108 em, from 30 to 100 px and for one line to four, so `0.357 - descent`.
 */
export const PLATE_DROP_BASE_EM = 0.357;
export function plateDropUnits(family: string, size: number): number {
	return (PLATE_DROP_BASE_EM - fontBoxOf(family).descentEm) * size;
}

/** A run over each later line of a text whose lines differ in size. */
function sizeRuns(lines: readonly string[], sizeMul: readonly number[]): CaptionTextRun[] {
	const runs: CaptionTextRun[] = [];
	let at = 0;
	lines.forEach((line, i) => {
		const mul = sizeMul[i] ?? 1;
		if (i > 0 && mul !== 1 && line.length > 0)
			runs.push({ start: at, len: line.length, sizeMul: mul });
		at += line.length + 1;
	});
	return runs;
}

/** The plate's height of the first `count` rows of a Steps list, app font units. */
export function stepsHeightUnits(layout: GraphicLayout, count: number): number {
	const { padYEm } = layout.plate;
	return ((count - 1) * DESIGN.row.pitchEm + DESIGN.inkEm + 2 * padYEm) * layout.fontSize;
}

/** The layout a piece is drawn from (`graphicRegions` and the collision boxes read this one). */
export function layOutPiece(args: {
	piece: GraphicPiece;
	look: Look;
	aspectValue: number;
	settings: Pick<CaptionSettings, "insetY" | "anchorV">;
	blockPct: number;
}): GraphicLayout {
	const { piece, look, aspectValue, settings, blockPct } = args;
	const { block } = piece;
	const up = block.up || settings.anchorV === "top";
	const subtitleBottomPct =
		settings.anchorV === "top"
			? settings.insetY + blockPct
			: block.up
				? upSubtitleBottomPct({ aspectValue, blockPct })
				: 100 - settings.insetY;
	const rows = block.kind === "steps" ? block.rows.map((row) => row.text) : [];
	const image = block.fields.image;
	return layOutGraphic({
		aspectValue,
		kind: block.kind,
		fields: block.fields,
		rows,
		hasImage: typeof image === "string" && image !== "",
		look,
		place: graphicPlace({ kind: block.kind, look, aspectValue, subtitleBottomPct, up }),
	});
}

/**
 * The rows of a Steps list that start before the piece ends, each with its span (step `row` shows
 * rows 0 to `row`). A span can be empty: callers skip those, but count them for first and last.
 */
export function stepsSpans(
	piece: GraphicPiece,
	rowCount: number,
): Array<{ row: number; startMs: number; endMs: number }> {
	const starts = piece.rowStartsMs.slice(0, rowCount);
	const drawn: number[] = [];
	starts.forEach((startMs, i) => {
		if (startMs < piece.endMs) drawn.push(i);
	});
	const spans: Array<{ row: number; startMs: number; endMs: number }> = [];
	for (const i of drawn) {
		const startMs = starts[i];
		const nextStart = starts[i + 1];
		const endMs = nextStart !== undefined ? Math.min(nextStart, piece.endMs) : piece.endMs;
		spans.push({ row: i, startMs, endMs });
	}
	return spans;
}

/**
 * The regions of every graphic piece, in the order of the pieces. Ids are
 * `sg-${assetId}-${entryId}-card-${index}` (a Steps list's stepped regions share it) and
 * `...-image-${index}`. The subtitle's real bottom edge decides where the graphics that hang under
 * it sit; a block with `up`, or a caption pinned to the top, is under the lifted subtitle.
 */
export function graphicRegions(args: {
	pieces: readonly GraphicPiece[];
	look: Look;
	aspectValue: number;
	settings: CaptionSettings;
}): CaptionTextRegion[] {
	const { pieces, look, aspectValue, settings } = args;
	const style = lookGraphicsStyle(look);
	const motion = graphicMotion(look);
	const blockPct = twoLineBlockPct(settings, aspectValue);
	const regions: CaptionTextRegion[] = [];
	let n = 0;

	for (const piece of pieces) {
		const { block } = piece;
		const image = block.fields.image;
		const layout = layOutPiece({ piece, look, aspectValue, settings, blockPct });
		const UNITS_PER_PCT_W = unitsPerPctW(aspectValue);
		const label = block.kind === "pill" || block.kind === "follow";
		const ease = label ? motion.label : motion.card;
		const size = layout.fontSize;
		const em = (value: number) => value * size;
		const left = layout.textAlign === "left";
		// The box. Centred text: the plate inflated by the frame inset across (0.2 em each side) and
		// 0.3 em down. Left-aligned: the text frame's left edge is the plate's left plus its pad, so
		// the box starts a frame inset before it and ends at the plate's right edge (ink + padX).
		const boxX = left
			? layout.rect.x + (em(layout.plate.padXEm) - em(FRAME_INSET_EM)) / UNITS_PER_PCT_W
			: layout.rect.x - em(FRAME_INSET_EM) / UNITS_PER_PCT_W;
		const boxW = left
			? (layout.widthUnits - em(layout.plate.padXEm) + em(FRAME_INSET_EM)) / UNITS_PER_PCT_W
			: layout.rect.w + (2 * em(FRAME_INSET_EM)) / UNITS_PER_PCT_W;
		// The compositor centres the text block in the box and draws the plate round the ink of its
		// lines, which lands the plate's centre this far BELOW the box's centre (measured on the
		// compositor's plate for every shipped font, 0.357 em less the font's descent).
		const family = style.font.family;
		const shiftPct = plateDropUnits(family, size) / UNITS_PER_PCT_H;

		const text = (
			lines: readonly string[],
			plateHeightPct: number,
			startMs: number,
			endMs: number,
			inMs: number,
			outMs: number,
			zIndex: number,
		): CaptionTextRegion => {
			const plateCentre = layout.rect.y + plateHeightPct / 2;
			const heightPct = plateHeightPct + (2 * em(BOX_PAD_Y_EM)) / UNITS_PER_PCT_H;
			const fades = inMs > 0 || outMs > 0;
			const runs = sizeRuns(lines, layout.sizeMul);
			return {
				space: "frame",
				verticalAlign: "center",
				id: `sg-${block.assetId}-${block.entryId}-card-${piece.index}`,
				startMs,
				endMs,
				type: "text",
				content: lines.join("\n"),
				position: { x: boxX, y: plateCentre - shiftPct - heightPct / 2 },
				size: { width: boxW, height: heightPct },
				style: {
					color: style.text,
					backgroundColor: "transparent",
					fontSize: size,
					fontFamily: family,
					fontWeight: style.font.bold ? "bold" : "normal",
					fontStyle: "normal",
					textDecoration: "none",
					textAlign: layout.textAlign,
					textAnimation: fades ? "fade" : "none",
				},
				zIndex,
				...(runs.length > 0 ? { runs } : {}),
				fx: { linePlate: layout.plate, leading: layout.leading },
				...(style.font.fallback ? { fontFallback: style.font.fallback } : {}),
				animationMs: inMs,
				animationOutMs: outMs,
			};
		};

		const zIndex = SPEECH_GRAPHIC_Z_INDEX_BASE + n++;
		const wholeInMs = piece.entrance ? ease.inMs : 0;
		const wholeOutMs = piece.exit ? ease.outMs : 0;

		if (block.kind === "steps") {
			// Laid out once for all the rows: the scale and the width are the final ones, so the card
			// does not jump; step k draws the first k rows from the same top edge.
			const drawn = stepsSpans(piece, layout.lines.length);
			drawn.forEach(({ row: i, startMs, endMs }, position) => {
				if (!(endMs > startMs)) return;
				const first = position === 0;
				const last = position === drawn.length - 1;
				const heightPct = stepsHeightUnits(layout, i + 1) / UNITS_PER_PCT_H;
				regions.push(
					text(
						layout.lines.slice(0, i + 1),
						heightPct,
						startMs,
						endMs,
						first ? wholeInMs : 0,
						last ? wholeOutMs : 0,
						zIndex,
					),
				);
			});
			continue;
		}

		regions.push(
			text(layout.lines, layout.rect.h, piece.startMs, piece.endMs, wholeInMs, wholeOutMs, zIndex),
		);
		if (layout.image && typeof image === "string" && image !== "") {
			const fades = wholeInMs > 0 || wholeOutMs > 0;
			regions.push({
				space: "frame",
				verticalAlign: "center",
				id: `sg-${block.assetId}-${block.entryId}-image-${piece.index}`,
				startMs: piece.startMs,
				endMs: piece.endMs,
				type: "image",
				content: image,
				position: { x: layout.image.x, y: layout.image.y },
				size: { width: layout.image.w, height: layout.image.h },
				style: {
					color: style.text,
					backgroundColor: "transparent",
					fontSize: size,
					fontFamily: style.font.family,
					fontWeight: "normal",
					fontStyle: "normal",
					textDecoration: "none",
					textAlign: "center",
					textAnimation: fades ? "fade" : "none",
				},
				zIndex: zIndex + 1,
			});
			n++;
		}
	}
	return regions;
}
