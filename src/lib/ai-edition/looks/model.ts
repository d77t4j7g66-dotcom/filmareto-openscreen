// What a look is: one place that dresses the subtitles of a video, and holds what the emphasis
// (part 3) and the tutorial graphics (part 4) will read. Pure data and readers, nothing here draws.
//
// A look is stored by copy (`project.look`, `looks.json`), so everything that reads one reads
// something an older or a newer build, or a hand, may have written. `readLook` is the one door:
// it refuses what is not a look (the caller then draws as an old project does, never refuses a
// file) and pulls every number into `LOOK_BOUNDS`, so a look can never put a caption outside the
// frame. Strings that may grow (emphasis kinds, keycap theme, subtitle motion) are stored as
// strings and read through `emphasisKindsOf`, `keycapThemeOf` and `subtitleMotionOf`, so a later
// part can add one without an older build refusing the look.

import { z } from "zod";
import { TEXT_FONT_FAMILIES, type TextFontFamily } from "@/lib/textFonts";
import { clamp } from "@/utils/math";
import {
	CAPTION_INSET_X_MAX,
	CAPTION_INSET_Y_MAX,
	CAPTION_MAX_CHARS_PER_LINE_MAX,
	CAPTION_MAX_CHARS_PER_LINE_MIN,
	CAPTION_PLATE_OPACITY_MAX,
	CAPTION_PLATE_OPACITY_MIN,
} from "../captions/limits";
import type {
	CaptionAnchorH,
	CaptionAnchorV,
	CaptionFill,
	CaptionFx,
	CaptionTextCase,
} from "../captions/settings";
import { CAPTION_WORDS_PER_LINE_MAX, CAPTION_WORDS_PER_LINE_MIN } from "../captions/wordsPerLine";

export const LOOK_VERSION = 1;

/** `app`: one of the five that ship. `mine`: one the owner saved. */
export type LookSource = "app" | "mine";

/**
 * A font by name. `family` may be any font installed on the Mac, so an own look can use CF Asty;
 * `fallback` is what the compositor draws when it is not there (a shipped family, which cannot be
 * missing).
 */
export interface FontRef {
	family: string;
	fallback: string;
}

/** The subtitle's own face, in the names `CaptionSettings` uses, so the two overlay without a map. */
export interface LookSubtitle {
	fontFamily: string;
	fontFallback: string;
	fontWeight: "normal" | "bold";
	/** Pixels at a 1080-high frame, as in `CaptionSettings`. */
	fontSize: number;
	color: string;
	textCase: CaptionTextCase;
	backgroundEnabled: boolean;
	backgroundColor: string;
	backgroundOpacity: number;
	strokeEm: number;
	strokeColor: string;
	shadow: boolean;
	activeWordColor: string | null;
	activeWordPill: string | null;
	activeWordPop: number;
	activeWordHold: number;
	activeWordGlow: string | null;
	pillSlides: boolean;
	build: boolean;
	pastWordColor: string | null;
	futureWordColor: string | null;
	twoLines: boolean;
	fx: CaptionFx | null;
	/** Em per letter the look measures its font at, when it knows better than the app's estimate.
	 *  Honoured for any font. A font the app does not ship and that says nothing is measured at 0.7. */
	letterEm?: number;
}

/** How the transcript breaks into lines (the plugin's rules, as in `CaptionSettings`). */
export interface LookLines {
	maxWordsPerLine: number;
	maxCharsPerLine: number;
	keepPunctuation: string;
	breakAtPunctuation: boolean;
}

/** Where the caption sits for one output shape, in the units `CaptionSettings` uses. */
export interface LookPlacement {
	anchorV: CaptionAnchorV;
	insetY: number;
	anchorH: CaptionAnchorH;
	insetX: number;
	/** The width the caption wraps in, in % of the frame. */
	columnPct: number;
	/** The lowest the face guard may push the caption, % up from the bottom. */
	floorInsetY: number;
}

/** What part 3 draws for a word that stands out. */
export interface LookEmphasis {
	color: string;
	/** Ids of the kinds the look offers; read through `emphasisKindsOf`. */
	kinds: string[];
	fonts: { big: FontRef; serif: FontRef; wide: FontRef };
	box: { fill: string; text: string; radiusPx: number; padPx: [number, number] };
}

/** What part 4 draws for the tutorial's cards, labels and keycaps. */
export interface LookGraphics {
	fill: string;
	fillOpacity: number;
	text: string;
	stroke: { color: string; widthPx: number } | null;
	radiusPx: number;
	titleFont: FontRef;
	/** The keycap theme; read through `keycapThemeOf`. */
	keycaps: string;
}

/** Timings in frames at `fps`, and the curves (GSAP names). */
export interface LookMotion {
	fps: number;
	easeIn: string;
	easeOut: string;
	exitRatio: number;
	frames: {
		feedback: [number, number];
		label: [number, number];
		card: [number, number];
		big: [number, number];
	};
	/** `"cut"` or `"ease"`; read through `subtitleMotionOf`. */
	subtitle?: string;
	/** How the subtitle comes in, one of `SUBTITLE_ENTRANCES`; read through `subtitleEntranceOf`.
	 *  Absent on the five looks: they keep `subtitle`'s cut or fade. */
	entrance?: string;
}

export interface Look {
	version: 1;
	id: string;
	name: string;
	source: LookSource;
	subtitle: LookSubtitle;
	lines: LookLines;
	emphasis: LookEmphasis;
	graphics: LookGraphics;
	motion: LookMotion;
	positions: { portrait: LookPlacement; landscape: LookPlacement };
}

export const EMPHASIS_KINDS = [
	"wide",
	"capitals",
	"serif-word",
	"box",
	"key-word",
	"counter",
	"invert",
] as const;
export type EmphasisKind = (typeof EMPHASIS_KINDS)[number];

/** The families the spec keeps out of every look: they have no lower-case Greek. */
export const FONTS_WITHOUT_GREEK = ["Lora", "Oswald", "Caveat", "IBM Plex Mono"] as const;

/** The shipped families a look may name: the other fifteen. */
export function greekFontFamilies(): TextFontFamily[] {
	const without: readonly string[] = FONTS_WITHOUT_GREEK;
	return TEXT_FONT_FAMILIES.filter((family) => !without.includes(family));
}

/**
 * The 9:16 frame the spec designs in, in pixels of a 1080 by 1920 frame. A caption stays inside
 * `safe`; anything centred sits on `centreX` with a half-width of at most `maxHalfWidth`.
 */
export const PORTRAIT_FRAME = {
	width: 1080,
	height: 1920,
	safe: { x: [65, 930], y: [270, 1440] },
	centreX: 540,
	maxHalfWidth: 390,
	subtitleCentreY: 1150,
	pillY: [1310, 1420],
	pipBottomY: 814,
} as const;

type Bounds = readonly [min: number, max: number];

/**
 * The one place a look number is limited. `clampLook` applies it on every read and after every
 * patch. The 12 to 200 of the font size is the stored-settings reader's range; the pane's 16 to 140
 * slider is a separate range of the UI.
 */
export const LOOK_BOUNDS = {
	fontSize: [12, 200],
	strokeEm: [0, 0.3],
	// The numbers inside `subtitle.fx.linePlate`, in em of the font size (the five looks use 0.38 to
	// 0.56): the only `fx` numbers a later task reads. The compositor reads each as an f32, and
	// the face guard's floor and the pill's geometry are computed from them.
	linePlateRadiusEm: [0, 2],
	linePlatePadXEm: [0, 2],
	linePlatePadYEm: [0, 2],
	// The other numbers inside `subtitle.fx`, which a look in `looks.json` may carry by hand. Every
	// range holds every value of the old caption styles (`styleCatalog.ts`), so a copied style reads
	// back unchanged. What the ends are for:
	//  - `trackingEm` is added to the width of a letter that `cues.ts` lays lines out with
	//    (`letterEm` is at least 0.2), so the sum stays above 0;
	//  - the glow's `em` sets the blur radius and the hard shadow's `xEm` and `yEm` the number of
	//    passes over the picture the compositor makes (one per pixel of reach): unbounded, they hang
	//    an export;
	//  - the shine's period and sweep are divisors, so they cannot be 0; its angle goes through
	//    `tan`, so it stays clear of 90.
	fx: {
		trackingEm: [-0.05, 0.5],
		leading: [0, 2], // 0: the font's own line spacing
		bevel: [0, 1],
		glowEm: [0, 2],
		glowStrength: [0, 2],
		glowNight: [0, 1],
		shinePeriodMs: [100, 60000],
		shineSweepMs: [1, 60000],
		shineEm: [0, 2],
		shineAngle: [-80, 80],
		shineStrength: [0, 2],
		hardShadowEm: [-1, 1],
		fillAngle: [-360, 360],
		fillFlow: [-10, 10],
		fillScale: [0.1, 20],
		fillCore: [0, 1],
	},
	// The most colours a glow or a ramp of a fill keeps, and the most ramps a fill keeps.
	fxGlowColors: 8,
	fxRampColors: 16,
	fxRamps: 8,
	backgroundOpacity: [CAPTION_PLATE_OPACITY_MIN, CAPTION_PLATE_OPACITY_MAX],
	activeWord: [1, 2],
	letterEm: [0.2, 2],
	maxWordsPerLine: [CAPTION_WORDS_PER_LINE_MIN, CAPTION_WORDS_PER_LINE_MAX],
	maxCharsPerLine: [CAPTION_MAX_CHARS_PER_LINE_MIN, CAPTION_MAX_CHARS_PER_LINE_MAX],
	keepPunctuationLength: 8,
	insetY: {
		// 25 is y 1440, the safe frame's bottom edge: a Position choice never puts the bottom
		// edge of a portrait caption anchored to the bottom below it. (Anchored to the top, the
		// inset is measured from the other edge and this bound does not keep it inside.)
		portrait: [25, CAPTION_INSET_Y_MAX],
		landscape: [0, CAPTION_INSET_Y_MAX],
	},
	insetX: [0, CAPTION_INSET_X_MAX],
	columnPct: {
		// 780 px of 1080, the spec's limit.
		portrait: [20, 72.22],
		landscape: [20, 90],
	},
	floorInsetY: {
		// 25 is y 1440, the safe frame's bottom edge.
		portrait: [25, CAPTION_INSET_Y_MAX],
		landscape: [0, CAPTION_INSET_Y_MAX],
	},
	fps: [1, 120],
	exitRatio: [0, 2],
	frame: [0, 120],
	fillOpacity: [0, 1],
	radiusPx: [0, 200],
	strokeWidthPx: [0, 50],
	boxRadiusPx: [0, 200],
	boxPadPx: [0, 200],
} as const satisfies Record<string, Bounds | number | Record<string, Bounds>>;

/**
 * How long the strings of a look may be, in code points (an emoji counts once, and is never cut
 * through): `clampLook` cuts every one of them on every read and after every patch, so a hand-edited
 * project or `looks.json` cannot send a runaway string to the model (`getCaptions`) or the pane.
 *  - `name`, `id` and `font` are the limits the pane, the store and the tools already apply to what
 *    is typed (`LOOK_NAME_MAX`, `LOOK_ID_MAX`, `LOOK_FONT_NAME_MAX` are these three);
 *  - `color` is for every colour string, the effects' included: the longest of the five looks and
 *    of the old caption styles is `rgba(255, 255, 255, 0.75)`, 25 long, so 40 leaves room for a
 *    hand-written one;
 *  - `kinds` is how many emphasis kinds a look keeps and `kind` how long one id is (the longest
 *    kind this build knows is 10).
 */
export const LOOK_TEXT_LIMITS = {
	name: 40,
	id: 64,
	font: 80,
	color: 40,
	kinds: 16,
	kind: 32,
} as const;

// Every number is `.finite()`: NaN and an infinite value make the look unreadable (the caller
// draws as an old project), where a clamp would have to invent a number.
const finite = z.number().finite();
const pair = z.tuple([finite, finite]);
const fontRef = z.object({ family: z.string(), fallback: z.string() });
const placement = z.object({
	anchorV: z.enum(["bottom", "top"]),
	insetY: finite,
	anchorH: z.enum(["left", "center", "right"]),
	insetX: finite,
	columnPct: finite,
	floorInsetY: finite,
});

/**
 * `fx` is read leniently here: any plain object passes and an `fx` that is not one refuses the look.
 * `fxOf` then rebuilds it from the keys this build knows (`clampLook`).
 */
const fxSchema = z.custom<CaptionFx | null>(
	(value) => value === null || (typeof value === "object" && !Array.isArray(value)),
);

export const lookSchema: z.ZodType<Look> = z.object({
	version: z.literal(LOOK_VERSION),
	id: z.string(),
	name: z.string(),
	source: z.enum(["app", "mine"]),
	subtitle: z.object({
		fontFamily: z.string(),
		fontFallback: z.string(),
		fontWeight: z.enum(["normal", "bold"]),
		fontSize: finite,
		color: z.string(),
		textCase: z.enum(["as-spoken", "upper"]),
		backgroundEnabled: z.boolean(),
		backgroundColor: z.string(),
		backgroundOpacity: finite,
		strokeEm: finite,
		strokeColor: z.string(),
		shadow: z.boolean(),
		activeWordColor: z.string().nullable(),
		activeWordPill: z.string().nullable(),
		activeWordPop: finite,
		activeWordHold: finite,
		activeWordGlow: z.string().nullable(),
		pillSlides: z.boolean(),
		build: z.boolean(),
		pastWordColor: z.string().nullable(),
		futureWordColor: z.string().nullable(),
		twoLines: z.boolean(),
		fx: fxSchema,
		letterEm: finite.optional(),
	}),
	lines: z.object({
		maxWordsPerLine: finite,
		maxCharsPerLine: finite,
		keepPunctuation: z.string(),
		breakAtPunctuation: z.boolean(),
	}),
	emphasis: z.object({
		color: z.string(),
		kinds: z.array(z.string()),
		fonts: z.object({ big: fontRef, serif: fontRef, wide: fontRef }),
		box: z.object({ fill: z.string(), text: z.string(), radiusPx: finite, padPx: pair }),
	}),
	graphics: z.object({
		fill: z.string(),
		fillOpacity: finite,
		text: z.string(),
		stroke: z.object({ color: z.string(), widthPx: finite }).nullable(),
		radiusPx: finite,
		titleFont: fontRef,
		keycaps: z.string(),
	}),
	motion: z.object({
		fps: finite,
		easeIn: z.string(),
		easeOut: z.string(),
		exitRatio: finite,
		frames: z.object({ feedback: pair, label: pair, card: pair, big: pair }),
		subtitle: z.string().optional(),
		entrance: z.string().optional(),
	}),
	positions: z.object({ portrait: placement, landscape: placement }),
});

const within = (value: number, [min, max]: Bounds): number => clamp(value, min, max);

const frames = (value: readonly [number, number]): [number, number] => [
	within(value[0], LOOK_BOUNDS.frame),
	within(value[1], LOOK_BOUNDS.frame),
];

const placed = (value: LookPlacement, shape: "portrait" | "landscape"): LookPlacement => ({
	...value,
	insetY: within(value.insetY, LOOK_BOUNDS.insetY[shape]),
	insetX: within(value.insetX, LOOK_BOUNDS.insetX),
	columnPct: within(value.columnPct, LOOK_BOUNDS.columnPct[shape]),
	floorInsetY: within(value.floorInsetY, LOOK_BOUNDS.floorInsetY[shape]),
});

/**
 * `text` cut to at most `max` code points, never through a surrogate pair. Anything that is not a
 * string is passed on as it is: the type says it cannot happen, and `readLook` refuses such a look,
 * where a throw here would be a new way for a stored look to break a caller.
 */
function cut<T>(text: T, max: number): T {
	if (typeof text !== "string" || text.length <= max) return text;
	return Array.from(text).slice(0, max).join("") as T;
}

const cutFont = <T>(name: T): T => cut(name, LOOK_TEXT_LIMITS.font);
const cutColor = <T>(color: T): T => cut(color, LOOK_TEXT_LIMITS.color);

const fontRefCopy = (ref: FontRef): FontRef => ({
	family: cutFont(ref.family),
	fallback: cutFont(ref.fallback),
});

const isNumber = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value);

/**
 * A plate with every number finite and inside `LOOK_BOUNDS`, or null when the value is not a plate
 * (a number, a string, a missing or non-numeric field, a colour that is not a string). A plate that
 * is half a plate is not drawn, rather than drawn with a number the reader invented.
 */
function linePlateOf(value: unknown): NonNullable<CaptionFx["linePlate"]> | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	const { color, radiusEm, padXEm, padYEm, block } = value as Record<string, unknown>;
	if (typeof color !== "string") return null;
	if (!isNumber(radiusEm) || !isNumber(padXEm) || !isNumber(padYEm)) return null;
	return {
		color: cutColor(color),
		radiusEm: within(radiusEm, LOOK_BOUNDS.linePlateRadiusEm),
		padXEm: within(padXEm, LOOK_BOUNDS.linePlatePadXEm),
		padYEm: within(padYEm, LOOK_BOUNDS.linePlatePadYEm),
		...(typeof block === "boolean" ? { block } : {}),
	};
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isString = (value: unknown): value is string => typeof value === "string";

/** A number inside `bounds`, or undefined when the value is not a finite number. */
const numberIn = (value: unknown, bounds: Bounds): number | undefined =>
	isNumber(value) ? within(value, bounds) : undefined;

/** The colours of an array, at most `max` of them, each cut; null when it is not an array of strings. */
function colorsOf(value: unknown, max: number): string[] | null {
	return Array.isArray(value) && value.every(isString)
		? value.slice(0, max).map((color) => cutColor(color))
		: null;
}

/** The keys of `entries` whose value is not undefined. */
function defined<T extends object>(entries: T): T {
	return Object.fromEntries(Object.entries(entries).filter(([, v]) => v !== undefined)) as T;
}

function glowOf(value: unknown): CaptionFx["glow"] | null {
	if (!isRecord(value)) return null;
	const colors = colorsOf(value.colors, LOOK_BOUNDS.fxGlowColors);
	const em = numberIn(value.em, LOOK_BOUNDS.fx.glowEm);
	const strength = numberIn(value.strength, LOOK_BOUNDS.fx.glowStrength);
	if (!colors || em === undefined || strength === undefined) return null;
	return defined({ colors, em, strength, night: numberIn(value.night, LOOK_BOUNDS.fx.glowNight) });
}

function shineOf(value: unknown): CaptionFx["shine"] | null {
	if (!isRecord(value) || !isString(value.color)) return null;
	const periodMs = numberIn(value.periodMs, LOOK_BOUNDS.fx.shinePeriodMs);
	const sweepMs = numberIn(value.sweepMs, LOOK_BOUNDS.fx.shineSweepMs);
	const em = numberIn(value.em, LOOK_BOUNDS.fx.shineEm);
	const angle = numberIn(value.angle, LOOK_BOUNDS.fx.shineAngle);
	const strength = numberIn(value.strength, LOOK_BOUNDS.fx.shineStrength);
	if ([periodMs, sweepMs, em, angle, strength].some((n) => n === undefined)) return null;
	return {
		color: cutColor(value.color),
		periodMs: periodMs as number,
		sweepMs: sweepMs as number,
		em: em as number,
		angle: angle as number,
		strength: strength as number,
	};
}

function hardShadowOf(value: unknown): CaptionFx["hardShadow"] | null {
	if (!isRecord(value) || !isString(value.color)) return null;
	const xEm = numberIn(value.xEm, LOOK_BOUNDS.fx.hardShadowEm);
	const yEm = numberIn(value.yEm, LOOK_BOUNDS.fx.hardShadowEm);
	return xEm === undefined || yEm === undefined ? null : { color: cutColor(value.color), xEm, yEm };
}

function fillOf(value: unknown): CaptionFx["fill"] | null {
	if (!isRecord(value) || !Array.isArray(value.palettes)) return null;
	const { kind } = value;
	if (kind !== "gradient" && kind !== "plasma" && kind !== "none") return null;
	const palettes = value.palettes
		.slice(0, LOOK_BOUNDS.fxRamps)
		.map((ramp) => colorsOf(ramp, LOOK_BOUNDS.fxRampColors));
	if (palettes.some((ramp) => ramp === null)) return null;
	return defined<CaptionFill>({
		kind,
		palettes: palettes as string[][],
		angle: numberIn(value.angle, LOOK_BOUNDS.fx.fillAngle),
		flow: numberIn(value.flow, LOOK_BOUNDS.fx.fillFlow),
		scale: numberIn(value.scale, LOOK_BOUNDS.fx.fillScale),
		core: numberIn(value.core, LOOK_BOUNDS.fx.fillCore),
	});
}

/**
 * The look's `fx`, rebuilt from the keys this build knows and nothing else: the compositor reads
 * `fx` into a typed struct and drops all of it when one piece is wrong, so a piece that is not what
 * it should be is dropped here (the rest stays), every number is pulled into `LOOK_BOUNDS`, every
 * colour is cut to `LOOK_TEXT_LIMITS.color`, and a key this build does not know is not carried (the same as the rest of the look, which `lookSchema`
 * strips; a newer build's key is lost on a save, see decision 13).
 */
function fxOf(fx: CaptionFx | null): CaptionFx | null {
	if (!fx) return null;
	// Through JSON, so nothing is shared with the look given, and a NaN or an infinity is a null.
	const raw = JSON.parse(JSON.stringify(fx)) as Record<string, unknown>;
	return defined({
		fill: fillOf(raw.fill) ?? undefined,
		glow: glowOf(raw.glow) ?? undefined,
		shine: shineOf(raw.shine) ?? undefined,
		hardShadow: hardShadowOf(raw.hardShadow) ?? undefined,
		bevel: numberIn(raw.bevel, LOOK_BOUNDS.fx.bevel),
		trackingEm: numberIn(raw.trackingEm, LOOK_BOUNDS.fx.trackingEm),
		linePlate: linePlateOf(raw.linePlate) ?? undefined,
		leading: numberIn(raw.leading, LOOK_BOUNDS.fx.leading),
		enter: raw.enter === "blur" || raw.enter === "wipe" ? raw.enter : undefined,
	}) as CaptionFx;
}

/**
 * Every number of the look into `LOOK_BOUNDS`, and every string that reaches the model or the pane
 * cut to `LOOK_TEXT_LIMITS` (the name, the id, the font names, the colours and the emphasis kinds:
 * a string over its cap is cut, a list of kinds over 16 is truncated, nothing throws), in a new
 * object that shares nothing with the one given (so a caller may keep editing either). A number
 * that is not finite reads as the lowest the field allows; `readLook` refuses such a look before it
 * gets here.
 */
export function clampLook(look: Look): Look {
	const { subtitle, lines, emphasis, graphics, motion, positions } = look;
	return {
		version: look.version,
		id: cut(look.id, LOOK_TEXT_LIMITS.id),
		name: cut(look.name, LOOK_TEXT_LIMITS.name),
		source: look.source,
		subtitle: {
			...subtitle,
			fontFamily: cutFont(subtitle.fontFamily),
			fontFallback: cutFont(subtitle.fontFallback),
			color: cutColor(subtitle.color),
			backgroundColor: cutColor(subtitle.backgroundColor),
			strokeColor: cutColor(subtitle.strokeColor),
			activeWordColor: cutColor(subtitle.activeWordColor),
			activeWordPill: cutColor(subtitle.activeWordPill),
			activeWordGlow: cutColor(subtitle.activeWordGlow),
			pastWordColor: cutColor(subtitle.pastWordColor),
			futureWordColor: cutColor(subtitle.futureWordColor),
			fontSize: within(subtitle.fontSize, LOOK_BOUNDS.fontSize),
			backgroundOpacity: within(subtitle.backgroundOpacity, LOOK_BOUNDS.backgroundOpacity),
			strokeEm: within(subtitle.strokeEm, LOOK_BOUNDS.strokeEm),
			activeWordPop: within(subtitle.activeWordPop, LOOK_BOUNDS.activeWord),
			activeWordHold: within(subtitle.activeWordHold, LOOK_BOUNDS.activeWord),
			fx: fxOf(subtitle.fx),
			...(subtitle.letterEm === undefined
				? {}
				: { letterEm: within(subtitle.letterEm, LOOK_BOUNDS.letterEm) }),
		},
		lines: {
			...lines,
			// Whole numbers: a line holds whole words and letters.
			maxWordsPerLine: Math.round(within(lines.maxWordsPerLine, LOOK_BOUNDS.maxWordsPerLine)),
			maxCharsPerLine: Math.round(within(lines.maxCharsPerLine, LOOK_BOUNDS.maxCharsPerLine)),
			keepPunctuation: Array.from(lines.keepPunctuation)
				.slice(0, LOOK_BOUNDS.keepPunctuationLength)
				.join(""),
		},
		emphasis: {
			...emphasis,
			color: cutColor(emphasis.color),
			kinds: emphasis.kinds
				.slice(0, LOOK_TEXT_LIMITS.kinds)
				.map((kind) => cut(kind, LOOK_TEXT_LIMITS.kind)),
			fonts: {
				big: fontRefCopy(emphasis.fonts.big),
				serif: fontRefCopy(emphasis.fonts.serif),
				wide: fontRefCopy(emphasis.fonts.wide),
			},
			box: {
				...emphasis.box,
				fill: cutColor(emphasis.box.fill),
				text: cutColor(emphasis.box.text),
				radiusPx: within(emphasis.box.radiusPx, LOOK_BOUNDS.boxRadiusPx),
				padPx: [
					within(emphasis.box.padPx[0], LOOK_BOUNDS.boxPadPx),
					within(emphasis.box.padPx[1], LOOK_BOUNDS.boxPadPx),
				],
			},
		},
		graphics: {
			...graphics,
			fill: cutColor(graphics.fill),
			text: cutColor(graphics.text),
			fillOpacity: within(graphics.fillOpacity, LOOK_BOUNDS.fillOpacity),
			radiusPx: within(graphics.radiusPx, LOOK_BOUNDS.radiusPx),
			stroke: graphics.stroke
				? {
						color: cutColor(graphics.stroke.color),
						widthPx: within(graphics.stroke.widthPx, LOOK_BOUNDS.strokeWidthPx),
					}
				: null,
			titleFont: fontRefCopy(graphics.titleFont),
		},
		motion: {
			...motion,
			fps: within(motion.fps, LOOK_BOUNDS.fps),
			exitRatio: within(motion.exitRatio, LOOK_BOUNDS.exitRatio),
			frames: {
				feedback: frames(motion.frames.feedback),
				label: frames(motion.frames.label),
				card: frames(motion.frames.card),
				big: frames(motion.frames.big),
			},
		},
		positions: {
			portrait: placed(positions.portrait, "portrait"),
			landscape: placed(positions.landscape, "landscape"),
		},
	};
}

/**
 * A look from whatever was stored: null for anything that is not one (garbage, a missing field, a
 * number that is not finite, another `version`), otherwise a new, clamped object. Stored data
 * never makes it throw.
 */
export function readLook(value: unknown): Look | null {
	const parsed = lookSchema.safeParse(value);
	return parsed.success ? clampLook(parsed.data) : null;
}

/** `"ease"` only when the look says so; anything else, an unknown word included, is a hard cut. */
export function subtitleMotionOf(look: Look): "cut" | "ease" {
	return look.motion.subtitle === "ease" ? "ease" : "cut";
}

/**
 * The entrances a subtitle can make: what the compositor already plays (`text_anim.rs`). `pop`
 * overshoots, so it is only ever the owner's pick, never a default.
 */
export const SUBTITLE_ENTRANCES = [
	"none",
	"fade",
	"rise",
	"slide-left",
	"pop",
	"typewriter",
] as const;
export type SubtitleEntrance = (typeof SUBTITLE_ENTRANCES)[number];

/** The look's entrance. A look that names none, or one this build does not know, keeps its
 *  `subtitle` motion: a fade when it eases, nothing when it cuts. */
export function subtitleEntranceOf(look: Look): SubtitleEntrance {
	const known: readonly string[] = SUBTITLE_ENTRANCES;
	const named = look.motion.entrance;
	if (named !== undefined && known.includes(named)) return named as SubtitleEntrance;
	return subtitleMotionOf(look) === "ease" ? "fade" : "none";
}

/** The emphasis kinds this build knows, in the look's order. */
export function emphasisKindsOf(look: Look): EmphasisKind[] {
	const known: readonly string[] = EMPHASIS_KINDS;
	return look.emphasis.kinds.filter((kind): kind is EmphasisKind => known.includes(kind));
}

/** `"light"` only when the look says so; anything else reads dark. */
export function keycapThemeOf(look: Look): "dark" | "light" {
	return look.graphics.keycaps === "light" ? "light" : "dark";
}
