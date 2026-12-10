// The look laid over the stored caption settings: the whole overlay, and the only place that
// computes it. `captions/settings.ts` (`getCaptionSettings`) is its one caller.
//
// Imports only types from `captions/settings.ts`, so `settings.ts` can import this file at
// runtime without a cycle. The look must come from `readLook` (as `readProjectLook` gives it): its
// numbers are then already whole and inside `LOOK_BOUNDS`, and nothing here clamps them again.

import { TEXT_FONT_FAMILIES } from "@/lib/textFonts";
import { INLINE_SIZE_MUL } from "../captions/emphasis/kinds";
import { CAPTION_INSET_Y_MAX } from "../captions/limits";
import type { CaptionSettings } from "../captions/settings";
import {
	emphasisKindsOf,
	LOOK_BOUNDS,
	type Look,
	PORTRAIT_FRAME,
	subtitleEntranceOf,
} from "./model";
import { lookKindForAspect } from "./read";

/** Em per letter of a font the app does not ship, when the look does not say: wider than every face
 *  that ships, so a line breaks early rather than overflows. */
export const UNSHIPPED_FONT_LETTER_EM = 0.7;

/** The reference frame height `fontSize` is authored against, as in `settings.ts`. */
const REFERENCE_FRAME_HEIGHT = 1080;

/** The text layout already reserves this much of an em on each side of a line for its plate. The
 *  pill pads `padXEm`, so it reaches past the box by the difference. */
const LINE_PLATE_LAYOUT_PAD_EM = 0.2;

/** Pixels of the 1080-wide portrait frame in 1% of its width. */
const PX_PER_PCT_X = PORTRAIT_FRAME.width / 100;

/** The least margin from the left edge for a left-anchored box to start at the safe frame's left
 *  edge (x 65), in % of the width, rounded up to hundredths so the box never starts before it. */
const PORTRAIT_LEFT_MARGIN_MIN = Math.ceil((PORTRAIT_FRAME.safe.x[0] / PX_PER_PCT_X) * 100) / 100;

/** The same from the right edge, so a right-anchored box ends at or before the safe frame's right
 *  edge (x 930). */
const PORTRAIT_RIGHT_MARGIN_MIN =
	Math.ceil((100 - PORTRAIT_FRAME.safe.x[1] / PX_PER_PCT_X) * 100) / 100;

/** The safe frame's right edge (x 930) in % of the width, rounded down: 86.11. A left-anchored box
 *  that starts at its margin ends at or before it when the column is no wider than what is left. */
const PORTRAIT_RIGHT_EDGE_PCT = Math.floor((PORTRAIT_FRAME.safe.x[1] / PX_PER_PCT_X) * 100) / 100;

const roundToTenth = (value: number): number => Math.round(value * 10) / 10;

/** The look's subtitle entrance and exit in milliseconds. A hard cut has none. */
function motionOf(look: Look): NonNullable<CaptionSettings["motion"]> {
	const entrance = subtitleEntranceOf(look);
	if (entrance === "none") return { kind: "cut", enterMs: 0, exitMs: 0 };
	const enterMs = (look.motion.frames.label[0] / look.motion.fps) * 1000;
	return {
		kind: "ease",
		enterMs: roundToTenth(enterMs),
		// Typing played backwards would un-type the line: it leaves on a cut.
		exitMs: entrance === "typewriter" ? 0 : roundToTenth(enterMs * look.motion.exitRatio),
		...(entrance === "fade" ? {} : { entrance }),
	};
}

/**
 * The emphasis colour and the face of a Key word in line. A look that lists Key word in line draws
 * it in its serif, a little bigger; one that does not (the fallback kind) draws it in the
 * subtitle's own face at the subtitle's size.
 */
function accentOf(look: Look): NonNullable<CaptionSettings["accent"]> {
	const { serif } = look.emphasis.fonts;
	const lists = emphasisKindsOf(look).includes("key-word");
	return {
		color: look.emphasis.color,
		inline: lists
			? { fontFamily: serif.family, fontFallback: serif.fallback || null, sizeMul: INLINE_SIZE_MUL }
			: {
					fontFamily: look.subtitle.fontFamily,
					fontFallback: look.subtitle.fontFallback || null,
					sizeMul: 1,
				},
	};
}

/**
 * What a look sets on the caption settings for a frame of this aspect. It lists every key it sets,
 * so a key it does not list (Show captions, the lane, the face guard, Claude's emoji) is the
 * stored blob's.
 *
 * The font name is the look's own: it is not run through `resolveTextFontFamily`, which would turn
 * a font installed on the Mac (CF Asty) into Inter. `fontFallback` and `letterEm` carry what the
 * renderer needs for such a font: the shipped face to draw when it is missing, and how wide to
 * measure it. A `letterEm` the look states is the look's word and is used for any font, shipped or
 * not; only a font that is not shipped and says nothing is measured at 0.7 em.
 *
 * The portrait frame is the one with a safe frame to keep to, so there a caption anchored to the
 * bottom never sits lower than its own face floor: the floor includes the line plate's bottom
 * padding, and a Position at the bottom of the range would otherwise put the pill's lower edge
 * below y 1440. (A caption anchored to the top measures from the other edge: the floor is not its.)
 * The same holds sideways. A line plate's pill reaches past the box, so its column narrows by the
 * reach on both sides (a centred caption then stays within 390 px of x 540); and a left or right
 * anchor keeps its margin off those edges and its column no wider than what is left, so the whole
 * box stays inside x 65 to 930. A centred caption's margin is not read, so it is left as the look
 * has it.
 */
export function resolveLookSettings(look: Look, aspectValue: number): Partial<CaptionSettings> {
	const { subtitle, lines } = look;
	const kind = lookKindForAspect(aspectValue);
	const place = look.positions[kind];
	const linePlate = subtitle.fx?.linePlate;
	const shipped = (TEXT_FONT_FAMILIES as readonly string[]).includes(subtitle.fontFamily);

	// The pill pads below the glyph block, and the face guard's floor is the block's: the floor
	// moves up by that padding, so the pill, not only the letters, stays above the safe frame's
	// bottom edge.
	const plateBelowPct = linePlate
		? ((linePlate.padYEm * subtitle.fontSize) / REFERENCE_FRAME_HEIGHT) * 100
		: 0;

	// The padding can carry the floor past what a Position may be (50), so it is held there first.
	const floorInsetY = Math.min(place.floorInsetY + plateBelowPct, CAPTION_INSET_Y_MAX);
	const insetY =
		kind === "portrait" && place.anchorV === "bottom"
			? Math.max(place.insetY, floorInsetY)
			: place.insetY;

	let columnPct = place.columnPct;
	let insetX = place.insetX;
	if (kind === "portrait") {
		if (linePlate) {
			const reachPx =
				Math.max(0, linePlate.padXEm - LINE_PLATE_LAYOUT_PAD_EM) *
				subtitle.fontSize *
				(PORTRAIT_FRAME.height / REFERENCE_FRAME_HEIGHT);
			// Rounded down to hundredths, so the pill is never wider than the limit; and never below
			// the least column a look may have.
			const fits =
				Math.floor(((2 * PORTRAIT_FRAME.maxHalfWidth - 2 * reachPx) / PX_PER_PCT_X) * 100) / 100;
			columnPct = Math.max(LOOK_BOUNDS.columnPct.portrait[0], Math.min(columnPct, fits));
		}
		if (place.anchorH === "left") insetX = Math.max(insetX, PORTRAIT_LEFT_MARGIN_MIN);
		if (place.anchorH === "right") insetX = Math.max(insetX, PORTRAIT_RIGHT_MARGIN_MIN);
		// The whole box inside x 65 to 930: the column is no wider than what is left between the
		// margin and the far edge. The margin's widest value is 25, so the room is never under 61%
		// and the column's least (20) is never reached: the column is narrowed, the margin kept.
		if (place.anchorH === "left") columnPct = Math.min(columnPct, PORTRAIT_RIGHT_EDGE_PCT - insetX);
		if (place.anchorH === "right") {
			columnPct = Math.min(columnPct, 100 - insetX - PORTRAIT_LEFT_MARGIN_MIN);
		}
	}

	return {
		fontFamily: subtitle.fontFamily,
		fontWeight: subtitle.fontWeight,
		fontSize: subtitle.fontSize,
		color: subtitle.color,
		textCase: subtitle.textCase,
		backgroundEnabled: subtitle.backgroundEnabled,
		backgroundColor: subtitle.backgroundColor,
		backgroundOpacity: subtitle.backgroundOpacity,
		strokeEm: subtitle.strokeEm,
		strokeColor: subtitle.strokeColor,
		shadow: subtitle.shadow,
		activeWordColor: subtitle.activeWordColor,
		activeWordPill: subtitle.activeWordPill,
		activeWordPop: subtitle.activeWordPop,
		activeWordHold: subtitle.activeWordHold,
		activeWordGlow: subtitle.activeWordGlow,
		pillSlides: subtitle.pillSlides,
		build: subtitle.build,
		pastWordColor: subtitle.pastWordColor,
		futureWordColor: subtitle.futureWordColor,
		twoLines: subtitle.twoLines,
		fx: subtitle.fx,
		// No look overshoots (ruling 17), and the old big-word and key-word paths wait for part 3.
		pop: false,
		emphasis: "none",
		dropPunctuation: false,
		// The line engine reads only the maximum; a look never sets a minimum.
		maxWordsPerLine: lines.maxWordsPerLine,
		minWordsPerLine: 1,
		maxCharsPerLine: lines.maxCharsPerLine,
		keepPunctuation: lines.keepPunctuation,
		breakAtPunctuation: lines.breakAtPunctuation,
		// A look is read by the line engine, on the transcript's own words.
		lineRules: "plugin",
		language: null,
		anchorV: place.anchorV,
		insetY,
		anchorH: place.anchorH,
		insetX,
		safe: { columnPct, floorInsetY },
		fontFallback: subtitle.fontFallback,
		letterEm: subtitle.letterEm ?? (shipped ? null : UNSHIPPED_FONT_LETTER_EM),
		motion: motionOf(look),
		accent: accentOf(look),
	};
}
