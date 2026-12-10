// The five looks that ship with the app, as data: the styles of the Filmareto Captions plugin
// (plan, Task 2), each number with its source in a comment.
//
//   spec    = docs/superpowers/specs/2026-11-23-captions-and-graphics-system-design.md
//   plugin  = the Filmareto Captions plugin (`rant_graphics.py`, `caption_styles.json`, `rant_style.json`)
//   rule    = `motion_design_rules.md`
//   ruling  = the captions part 2 plan, ruling 8 (a value the spec does not give), 7 (portrait
//             positions) or 17 (subtitle motion)
//
// Where the sizes come from: the plugin sizes 0.1 (Filmareto caption) and 0.075 (Plain's box and the
// small default) are fractions of a line height. K_PX is 845.7 px per unit on a 1080-wide frame, a
// line height is 1.21 em (Inter), and the app's `fontSize` is px at 1080 high on a frame 1920 high
// (x 1920 / 1080). So 0.1 gives 39 and 0.075 gives 30. Plain's pill radius 22 px and padding
// [30, 20] px over a 53.3 px em give 0.41, 0.56 and 0.38 em. Tutorial's 36 is 64 px on 1080 wide,
// inside the rule's 44 to 70 px.

import { CAPTION_FLOOR_INSET } from "../captions/limits";
import type { FontRef, Look, LookPlacement, LookSubtitle } from "./model";

export const DEFAULT_LOOK_ID = "filmareto";

/** The fallback of a family that ships is that family: it cannot be missing. */
const shipped = (family: string): FontRef => ({ family, fallback: family });

const GEOLOGICA_BLACK = "Geologica Black";
const ORANGE = "#FF7A1A"; // spec, Filmareto's accent
const CYAN = "#40D9FF"; // spec, Neon's accent
const WHITE = "#FFFFFF";
const BLACK = "#000000";

/** The same for all five. Spec: 2 to 3 words a line, up to 22 letters. */
const LINES = {
	maxWordsPerLine: 3, // spec
	maxCharsPerLine: 22, // spec
	keepPunctuation: "?!;", // plugin rules
	breakAtPunctuation: true, // plugin rules
} as const;

/**
 * `ease`: a soft entrance of `frames.label[0]` frames (8, 266.7 ms) and an exit of
 * `round(8 x exitRatio)` = 6 frames (200 ms), only where the caption leaves into silence.
 * `cut`: a hard change. Ruling 17.
 */
const motion = (subtitle: "cut" | "ease"): Look["motion"] => ({
	fps: 30, // spec, rules
	easeIn: "power3.out", // rules: never elastic or bounce
	easeOut: "power3.in", // rules
	exitRatio: 0.75, // rules
	frames: {
		feedback: [3, 5], // rules
		label: [8, 10], // rules
		card: [10, 15], // rules
		big: [15, 24], // rules
	},
	subtitle,
});

/**
 * Ruling 7. Portrait: the bottom edge at y 1200 (`insetY` 37.5), so a one-line pill centres near
 * y 1150, the spec's subtitle height. 6.1% is 65.9 px, the safe frame's left margin (a
 * right-anchored caption reads 13.89% instead, so its box ends at x 930: `resolveLookSettings`).
 * The column is 720 px, inside the spec's 780 px limit: Plain's pill pads 19 px past the column on
 * each side, so a wider one would leave x 150 to 930. The face guard's floor is `insetY` 25, y 1440,
 * the safe frame's bottom. Landscape keeps today's values.
 */
const PORTRAIT: LookPlacement = {
	anchorV: "bottom",
	insetY: 37.5, // ruling 7
	anchorH: "center",
	insetX: 6.1, // ruling 7
	columnPct: 66.67, // ruling 7
	floorInsetY: 25, // ruling 7
};
const LANDSCAPE: LookPlacement = {
	anchorV: "bottom",
	insetY: 1.5, // today's `defaultCaptionInsetY`
	anchorH: "center",
	insetX: 10, // today's `defaultCaptionInsetX`
	columnPct: 68, // today's `captionSafeColumn`
	floorInsetY: CAPTION_FLOOR_INSET, // 11, today's face guard floor
};

/** What the five differ by. */
interface Variant {
	id: string;
	name: string;
	subtitle: Pick<
		LookSubtitle,
		| "fontFamily"
		| "fontWeight"
		| "fontSize"
		| "color"
		| "textCase"
		| "strokeEm"
		| "shadow"
		| "fx"
		| "activeWordColor"
		| "pastWordColor"
		| "futureWordColor"
	>;
	subtitleMotion: "cut" | "ease";
	emphasis: Pick<Look["emphasis"], "color" | "kinds">;
	graphics: Pick<Look["graphics"], "fill" | "fillOpacity" | "text" | "stroke" | "keycaps"> & {
		/** A family that ships; the look's `titleFont` is `{ family, fallback: family }`. */
		titleFont: string;
	};
}

function lookOf(variant: Variant): Look {
	const { subtitle, emphasis, graphics } = variant;
	return {
		version: 1,
		id: variant.id,
		name: variant.name,
		source: "app",
		subtitle: {
			fontFamily: subtitle.fontFamily,
			fontFallback: GEOLOGICA_BLACK, // a shipped family: the stand-in when a Mac font is missing
			fontWeight: subtitle.fontWeight,
			fontSize: subtitle.fontSize,
			color: subtitle.color,
			textCase: subtitle.textCase,
			backgroundEnabled: false, // the plate of Plain is `fx.linePlate`, hugging each line
			backgroundColor: BLACK,
			backgroundOpacity: 0.55, // ruling 8; the plate is off, this is what Customize starts a plate from
			strokeEm: subtitle.strokeEm,
			strokeColor: BLACK,
			shadow: subtitle.shadow,
			activeWordColor: subtitle.activeWordColor,
			activeWordPill: null,
			activeWordPop: 1, // 1 is no growth: no overshoot, ruling 17
			activeWordHold: 1, // 1 is no growth, ruling 17
			activeWordGlow: null,
			pillSlides: false,
			build: false,
			pastWordColor: subtitle.pastWordColor,
			futureWordColor: subtitle.futureWordColor,
			twoLines: false,
			fx: subtitle.fx,
		},
		lines: { ...LINES },
		emphasis: {
			color: emphasis.color,
			kinds: [...emphasis.kinds],
			fonts: {
				big: shipped(GEOLOGICA_BLACK), // spec
				// A macOS font; LT Remark Black Italic is the stand-in, and is shipped (spec).
				serif: { family: "Baskerville Bold Italic", fallback: "LT Remark Black Italic" },
				wide: shipped("Syne ExtraBold"), // spec
			},
			// Plugin box `@`.
			box: { fill: emphasis.color, text: WHITE, radiusPx: 14, padPx: [34, 20] },
		},
		graphics: {
			fill: graphics.fill,
			fillOpacity: graphics.fillOpacity,
			text: graphics.text,
			stroke: graphics.stroke,
			radiusPx: 22, // plugin lito box
			titleFont: shipped(graphics.titleFont),
			keycaps: graphics.keycaps,
		},
		motion: motion(variant.subtitleMotion),
		positions: { portrait: { ...PORTRAIT }, landscape: { ...LANDSCAPE } },
	};
}

/** The five, in the order the pane lists them. Read them through `builtInLook`. */
export const BUILT_IN_LOOKS: readonly Look[] = [
	lookOf({
		id: "filmareto",
		name: "Filmareto",
		subtitle: {
			fontFamily: GEOLOGICA_BLACK, // spec
			fontWeight: "normal",
			fontSize: 39, // plugin 0.1
			color: WHITE, // spec
			textCase: "upper", // spec
			strokeEm: 0.06, // ruling 8
			shadow: true, // ruling 8
			fx: null,
			activeWordColor: null,
			pastWordColor: null,
			futureWordColor: null,
		},
		subtitleMotion: "ease", // ruling 17
		emphasis: { color: ORANGE, kinds: ["wide", "box", "counter"] }, // spec
		graphics: {
			fill: ORANGE, // spec's accent
			fillOpacity: 1, // ruling 8
			text: WHITE,
			stroke: null,
			titleFont: GEOLOGICA_BLACK,
			keycaps: "dark",
		},
	}),
	lookOf({
		id: "plain",
		name: "Plain",
		subtitle: {
			fontFamily: GEOLOGICA_BLACK, // spec
			fontWeight: "normal",
			fontSize: 30, // plugin 0.075
			color: BLACK, // spec: black letters on a white plate
			textCase: "upper", // spec
			strokeEm: 0, // ruling 8
			shadow: false, // ruling 8
			// Plugin: the pill's 22 px radius and [30, 20] px padding over a 53.3 px em.
			fx: { linePlate: { color: WHITE, radiusEm: 0.41, padXEm: 0.56, padYEm: 0.38 } },
			activeWordColor: null,
			pastWordColor: null,
			futureWordColor: null,
		},
		subtitleMotion: "ease", // ruling 17
		emphasis: { color: ORANGE, kinds: [] }, // spec: Plain has no emphasis
		graphics: {
			fill: WHITE,
			fillOpacity: 1, // ruling 8
			text: BLACK,
			stroke: null,
			titleFont: GEOLOGICA_BLACK,
			keycaps: "light",
		},
	}),
	lookOf({
		id: "editorial",
		name: "Editorial",
		subtitle: {
			fontFamily: "Inter", // ruling 8
			fontWeight: "normal",
			fontSize: 30, // plugin 0.075, the small default
			color: WHITE,
			textCase: "as-spoken",
			strokeEm: 0.04, // ruling 8
			shadow: true,
			fx: null,
			activeWordColor: null,
			pastWordColor: null,
			futureWordColor: null,
		},
		subtitleMotion: "ease", // ruling 17
		emphasis: { color: ORANGE, kinds: ["key-word", "serif-word", "counter"] }, // spec
		graphics: {
			fill: BLACK, // ruling 8
			fillOpacity: 0.35, // ruling 8
			text: WHITE,
			stroke: { color: WHITE, widthPx: 2 }, // ruling 8
			titleFont: "Inter",
			keycaps: "dark",
		},
	}),
	lookOf({
		id: "neon",
		name: "Neon",
		subtitle: {
			fontFamily: "Source Sans Black", // ruling 8
			fontWeight: "normal",
			fontSize: 30, // plugin 0.075, the small default
			color: WHITE,
			textCase: "as-spoken",
			strokeEm: 0.04, // ruling 8
			shadow: true,
			fx: null,
			activeWordColor: null,
			pastWordColor: null,
			futureWordColor: null,
		},
		subtitleMotion: "ease", // ruling 17
		emphasis: { color: CYAN, kinds: ["serif-word", "wide", "counter"] }, // spec
		graphics: {
			fill: "#0B0F14", // ruling 8
			fillOpacity: 1, // ruling 8
			text: WHITE,
			stroke: { color: CYAN, widthPx: 3 }, // ruling 8
			titleFont: "Syne ExtraBold", // ruling 8
			keycaps: "dark",
		},
	}),
	lookOf({
		id: "tutorial",
		name: "Tutorial",
		subtitle: {
			fontFamily: "Inter", // ruling 8
			fontWeight: "bold",
			fontSize: 36, // 64 px on 1080 wide, inside the rule's 44 to 70 px
			color: WHITE,
			textCase: "as-spoken",
			strokeEm: 0.04, // ruling 8
			shadow: true,
			fx: null,
			activeWordColor: WHITE,
			pastWordColor: "rgba(255, 255, 255, 0.75)",
			futureWordColor: "rgba(255, 255, 255, 0.4)",
		},
		subtitleMotion: "cut", // ruling 17
		emphasis: { color: ORANGE, kinds: ["key-word", "counter"] }, // spec
		graphics: {
			fill: "#14161B", // ruling 8
			fillOpacity: 1, // ruling 8
			text: WHITE,
			stroke: { color: WHITE, widthPx: 3 }, // ruling 8
			titleFont: "Inter",
			keycaps: "dark",
		},
	}),
];

/** A built-in look by id, as a deep copy: a caller can never change the catalog. */
export function builtInLook(id: string): Look | null {
	const look = BUILT_IN_LOOKS.find((candidate) => candidate.id === id);
	return look ? (JSON.parse(JSON.stringify(look)) as Look) : null;
}
