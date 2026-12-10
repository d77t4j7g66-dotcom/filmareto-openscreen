// Typed read/write layer over `document.legacyEditor.captions`.
//
// Captions are NOT annotations. An annotation is a piece of content the user
// authored and placed on the timeline; a caption is a *rendering* of the
// transcript — the transcript stays the single source of truth and this object
// only says how it should look and where. Nothing here stores caption text.
//
// Same envelope + same access pattern as `store/editorSettings.ts` (the
// `legacyEditor` passthrough blob), so caption settings round-trip through save
// / load / undo with every other appearance setting and need no schema bump.

import { DEFAULT_TEXT_FONT_FAMILY, resolveTextFontFamily } from "@/lib/textFonts";
import { clamp } from "@/utils/math";
import { applyLookPatch, splitPatchForLook } from "../looks/patch";
import { lookKindForAspect, readProjectLook } from "../looks/read";
import { resolveLookSettings } from "../looks/resolve";
import type { AxcutDocument } from "../schema";
import { textForPlate } from "../textContrast";
import { type TranscriptLane, voiceoverPlacements } from "../timeline/aggregated-transcript";
import {
	CAPTION_INSET_X_MAX,
	CAPTION_INSET_Y_MAX,
	CAPTION_LANDSCAPE_ASPECT,
	CAPTION_MAX_CHARS_PER_LINE_MAX,
	CAPTION_MAX_CHARS_PER_LINE_MIN,
	CAPTION_PLATE_OPACITY_MAX,
	CAPTION_PLATE_OPACITY_MIN,
} from "./limits";
import { CAPTION_STYLE_FIT, CAPTION_STYLES, type CaptionStyleId } from "./styleCatalog";
import { CAPTION_WORDS_PER_LINE_MAX, CAPTION_WORDS_PER_LINE_MIN } from "./wordsPerLine";

export {
	CAPTION_FONT_SIZE_MAX,
	CAPTION_FONT_SIZE_MIN,
	CAPTION_INSET_X_MAX,
	CAPTION_INSET_Y_MAX,
	CAPTION_MAX_CHARS_PER_LINE_MAX,
	CAPTION_MAX_CHARS_PER_LINE_MIN,
	CAPTION_PLATE_OPACITY_MAX,
	CAPTION_PLATE_OPACITY_MIN,
} from "./limits";
export {
	CAPTION_STYLES,
	type CaptionStyleId,
	TITLE_STYLE_IDS,
} from "./styleCatalog";

/**
 * Which frame edge the caption block is pinned to. The block grows AWAY from it:
 * a bottom-anchored caption extends upward as its text wraps, so the anchored
 * edge never moves.
 *
 * This is the whole redesign in one field. The old model placed a fixed-height
 * band and let each renderer centre the ink inside it — and a centred block moves
 * BOTH its edges when it grows, which is why widening the band used to shift the
 * caption vertically and why no setting could hold it against an edge.
 *
 * `tts:displayAlign` (TTML/IMSC), `\an2` vs `\an8` (ASS), `line:0`/`line:-1`
 * (WebVTT) are the same idea; bottom-anchored growth is the default in all of
 * them. There is deliberately no "middle": it is the old pathology given a name
 * (XSL 1.1 defines `display-align: center` as keeping both edge distances equal),
 * and a bottom anchor with a large `insetY` reaches the same place while still
 * growing upward.
 */
export type CaptionAnchorV = "bottom" | "top";

/**
 * Which edge of the caption block is pinned horizontally — and, for a wrapped
 * caption, the ragged edge.
 *
 * One property, as in ASS, where the `\an` digit is the only horizontal control
 * the format has. It replaces BOTH the old `textAlign` (which aligned text inside
 * an invisible band) and the old `offsetX` (which moved that band): two controls
 * that fought over one visual outcome, neither of which could be understood
 * without seeing the band.
 */
export type CaptionAnchorH = "left" | "center" | "right";

/** "upper" also drops Greek accents, as capitals do. */
export type CaptionTextCase = "as-spoken" | "upper";

/**
 * One word of each caption stands out, the longest. `big-word`: big, in a serif, on a line of its
 * own, the rest small around it. `key-word`: lit up with a glow.
 */
export type CaptionEmphasis = "none" | "big-word" | "key-word";

/** Colour inside the letters. `palettes`: one ramp per line, repeating. */
export interface CaptionFill {
	kind: "gradient" | "plasma" | "none";
	palettes: string[][];
	/** Degrees: 90 runs top to bottom. */
	angle?: number;
	/** Trips through the ramp per second. */
	flow?: number;
	/** How big a wave of plasma is, in font sizes. */
	scale?: number;
	/** The inside of a stroke burns towards white. 0 to 1. */
	core?: number;
}

/** What the letters do beyond colour. The compositor draws it: `crates/compositor/src/text_fx.rs`. */
export interface CaptionFx {
	fill?: CaptionFill;
	/** Real light. `colors`: one per line, repeating. `em`: how far it reaches. */
	glow?: { colors: string[]; em: number; strength: number; night?: number };
	/** A glint that crosses the letters. */
	shine?: {
		color: string;
		periodMs: number;
		sweepMs: number;
		em: number;
		angle: number;
		strength: number;
	};
	hardShadow?: { color: string; xEm: number; yEm: number };
	/** Light from the top left on the letters' edges. 0 to 1. */
	bevel?: number;
	trackingEm?: number;
	/** A box behind each line. */
	linePlate?: {
		color: string;
		radiusEm: number;
		padXEm: number;
		padYEm: number;
		block?: boolean;
		/** An outline round the plate, in em of the font. */
		stroke?: { color: string; em: number };
	};
	/** Line spacing as a multiple of the font's own. */
	leading?: number;
	/** How the block arrives. */
	enter?: "blur" | "wipe";
}

export interface CaptionSettings {
	/** Master show/hide for the whole caption layer (preview AND export). */
	enabled: boolean;
	/**
	 * Which language to display. `null` = the transcript's own language, i.e. the
	 * SSOT text verbatim. Any other value selects a non-destructive translation
	 * layer (see `translations.ts`) — the transcript is never rewritten.
	 */
	language: string | null;
	/**
	 * Which lane's transcript the captions are read from (issue #560).
	 *
	 * A DOCUMENT fact, not a view preference, for the same reason `language` is one: it
	 * decides the text that gets burnt into the exported file. `buildSceneDescription`
	 * takes the document as its only input and one of its callers is the headless CLI
	 * exporter — a lane living in React state would caption the preview from one lane and
	 * the exported file from the other, with nothing to notice the difference.
	 *
	 * Read it through {@link resolveCaptionLane}, never directly: a stored "voiceover" on
	 * a project whose last voiceover pill has been deleted has to fall back, and the
	 * fallback has to happen where both the pane and the exporter can see it.
	 */
	captionLane: TranscriptLane;
	/** Pixels at a 1080-high frame, the same convention as `AnnotationTextStyle.fontSize`
	 *  — both the preview overlay and the compositor scale it by the height of the box
	 *  they draw into (see `annotationScale.ts`), so it is resolution-free. */
	fontSize: number;
	fontFamily: string;
	fontWeight: "normal" | "bold";
	color: string;
	/** When false the text draws straight over the video with no plate behind it. */
	backgroundEnabled: boolean;
	/** Hex, no alpha — the alpha comes from `backgroundOpacity`. */
	backgroundColor: string;
	/** 0–1. */
	backgroundOpacity: number;
	anchorV: CaptionAnchorV;
	/** Distance from the frame edge named by `anchorV` to the near edge of what is
	 *  actually DRAWN — the plate when the background is on, the glyph block when it
	 *  is off — in % of frame height. Always ≥ 0: it is a margin from a named edge,
	 *  which is how every subtitle format states position (ASS `MarginV`, WebVTT
	 *  `line`, TTML `tts:origin`) and why nothing here is ever a signed number.
	 *  0 puts the caption flush against the frame edge; 50 puts that edge on the
	 *  frame's midline. */
	insetY: number;
	anchorH: CaptionAnchorH;
	/** The same idea on the horizontal axis (ASS `MarginL` / `MarginR`): distance
	 *  from the frame edge named by `anchorH` to the near edge of the drawn block.
	 *  Ignored when `anchorH` is `"center"` — a centred block has no edge to measure
	 *  from, so the inspector hides the control rather than offering a dead one. */
	insetX: number;
	/** Lower bound on words shown at once. */
	minWordsPerLine: number;
	/** Upper bound on words shown at once. */
	maxWordsPerLine: number;
	textCase: CaptionTextCase;
	/** The word being said takes this colour. Null: no colour change. */
	activeWordColor: string | null;
	/** The word being said sits on a pill of this colour. Null: no pill. */
	activeWordPill: string | null;
	emphasis: CaptionEmphasis;
	/** The colour of the `emphasis` word. */
	emphasisColor: string;
	/** An outline round the letters, as a fraction of the font size. 0: none. */
	strokeEm: number;
	/** A soft shadow, for text with no plate behind it. */
	shadow: boolean;
	/** Each new caption comes in with a quick pop. */
	pop: boolean;
	/** No full stops or commas: on screen a few words at a time they only add noise. */
	dropPunctuation: boolean;
	emphasisFont: string;
	emphasisItalic: boolean;
	/** The `big-word` in font sizes. */
	emphasisSize: number;
	strokeColor: string;
	fx: CaptionFx | null;
	/** The word being said grows to this, for a moment. 1: not at all. */
	activeWordPop: number;
	/** And stays this much bigger while it is said. */
	activeWordHold: number;
	activeWordGlow: string | null;
	/** The pill glides from the last word instead of jumping. */
	pillSlides: boolean;
	/** Words appear as they are said, each already in its place. */
	build: boolean;
	pastWordColor: string | null;
	futureWordColor: string | null;
	/** Any two words or more take two even lines. */
	twoLines: boolean;
	/** An emoji with the phrases Claude gave one to. */
	emoji: boolean;
	/** Moves down when a zoom would put the caption on the mouth. */
	avoidFace: boolean;
	/**
	 * Which rules cut the transcript into lines. `"plugin"` is the line engine; `"legacy"` is
	 * the words-per-line grouping older projects were made with. A project that already stores
	 * captions but no choice reads `"legacy"`, so opening it changes nothing on screen. A
	 * project with no stored captions starts on `"plugin"`, and a line edit (`wordEdits.ts`)
	 * moves a legacy project to it.
	 */
	lineRules: CaptionLineRules;
	/** The most characters a line holds (plugin rules). */
	maxCharsPerLine: number;
	/** The punctuation marks a line keeps on screen; every other one is dropped (plugin rules). */
	keepPunctuation: string;
	/** A sentence end closes the line (plugin rules). */
	breakAtPunctuation: boolean;
	/**
	 * The fields below are RESOLVED ONLY: `getCaptionSettings` fills them from the project's
	 * look, and they are `null` for a project with no look. They are never stored and never read
	 * from the blob, so a patch must not write them either.
	 *
	 * The frame the caption keeps to: the column it wraps in (% of the frame width) and the lowest
	 * the face guard may push it, % up from the bottom (the pill's own bottom padding included).
	 */
	safe: { columnPct: number; floorInsetY: number } | null;
	/** The shipped family drawn in place of `fontFamily` when that font is not installed. */
	fontFallback: string | null;
	/** Em per letter to measure `fontFamily` at when the app does not ship it. */
	letterEm: number | null;
	/** How a line arrives and leaves, in milliseconds (`"cut"`: not at all). */
	motion: {
		kind: "cut" | "ease";
		enterMs: number;
		exitMs: number;
		/** The compositor animation an eased look plays; absent is `fade`. */
		entrance?: string;
	} | null;
	/**
	 * The emphasis colour, and the face a Key word in line is drawn in (resolved only, like the
	 * four above): `null` for a project with no look. `sizeMul` is how much bigger than the
	 * subtitle the marked word is.
	 */
	accent: {
		color: string;
		inline: { fontFamily: string; fontFallback: string | null; sizeMul: number };
	} | null;
}

export type CaptionLineRules = "plugin" | "legacy";

export const DEFAULT_CAPTION_SETTINGS: CaptionSettings = {
	enabled: false,
	language: null,
	captionLane: "recording",
	fontSize: 48,
	fontFamily: DEFAULT_TEXT_FONT_FAMILY,
	fontWeight: "bold",
	color: "#ffffff",
	backgroundEnabled: true,
	backgroundColor: "#000000",
	backgroundOpacity: 0.55,
	anchorV: "bottom",
	// Overridden per output aspect on first read (`defaultCaptionInsetY` /
	// `defaultCaptionInsetX`); these are the landscape values, and the ones a document
	// keeps once anything has been written.
	insetY: 1.5,
	anchorH: "center",
	insetX: 10,
	minWordsPerLine: 2,
	maxWordsPerLine: 7,
	textCase: "as-spoken",
	activeWordColor: null,
	activeWordPill: null,
	emphasis: "none",
	emphasisColor: "#ff8a2a",
	strokeEm: 0,
	shadow: false,
	pop: false,
	dropPunctuation: false,
	emphasisFont: "Georgia",
	emphasisItalic: true,
	emphasisSize: 2,
	strokeColor: "#000000",
	fx: null,
	activeWordPop: 1,
	activeWordHold: 1,
	activeWordGlow: null,
	pillSlides: false,
	build: false,
	pastWordColor: null,
	futureWordColor: null,
	twoLines: false,
	emoji: false,
	avoidFace: true,
	lineRules: "plugin",
	maxCharsPerLine: 22,
	keepPunctuation: "?!;",
	breakAtPunctuation: true,
	safe: null,
	fontFallback: null,
	letterEm: null,
	motion: null,
	accent: null,
};

/** The named caption plates. Colour only: the opacity is its own bounded slider. */
export const CAPTION_PLATES = { dark: "#000000", light: "#ffffff" } as const;

export type CaptionPlate = "none" | keyof typeof CAPTION_PLATES;

/** The named plate these settings carry, or `"custom"` for an older free colour. */
export function captionPlateOf(settings: CaptionSettings): CaptionPlate | "custom" {
	if (!settings.backgroundEnabled) return "none";
	const color = settings.backgroundColor.toLowerCase();
	if (color === CAPTION_PLATES.dark) return "dark";
	if (color === CAPTION_PLATES.light) return "light";
	return "custom";
}

/**
 * The colour the caption's text sits on, as the compositor draws it: the pill of a look
 * (`fx.linePlate`, drawn over the block plate and under the text), else the block plate, else
 * `"transparent"`. What the contrast guard must read the text against. `pill: false` leaves the
 * pill out, for a project with no look: an old style's Text colour row keeps judging against the
 * block plate alone, as it always did.
 */
export function captionTextPlate(settings: CaptionSettings, pill = true): string {
	const pillColor = pill ? settings.fx?.linePlate?.color : undefined;
	if (pillColor) return pillColor;
	return settings.backgroundEnabled ? settings.backgroundColor : "transparent";
}

/** Choosing a plate turns it on (or off), and moves text that would vanish on it. */
export function captionPlatePatch(
	settings: CaptionSettings,
	plate: CaptionPlate,
): CaptionSettingsPatch {
	if (plate === "none") return { backgroundEnabled: false };
	const backgroundColor = CAPTION_PLATES[plate];
	return {
		backgroundEnabled: true,
		backgroundColor,
		color: textForPlate(settings.color, backgroundColor),
	};
}

/** The look fields a named style sets together. Placement and line length are not look. */
export type CaptionLook = Pick<
	CaptionSettings,
	| "fontFamily"
	| "fontWeight"
	| "fontSize"
	| "color"
	| "backgroundEnabled"
	| "backgroundColor"
	| "backgroundOpacity"
	| "textCase"
	| "activeWordColor"
	| "activeWordPill"
	| "emphasis"
	| "emphasisColor"
	| "emphasisFont"
	| "emphasisItalic"
	| "emphasisSize"
	| "strokeEm"
	| "strokeColor"
	| "shadow"
	| "pop"
	| "dropPunctuation"
	| "fx"
	| "activeWordPop"
	| "activeWordHold"
	| "activeWordGlow"
	| "pillSlides"
	| "build"
	| "pastWordColor"
	| "futureWordColor"
	| "twoLines"
	| "emoji"
>;

/** Everything picking a style sets. */
export function captionStylePatch(id: CaptionStyleId, aspectValue: number): CaptionSettingsPatch {
	const fit = CAPTION_STYLE_FIT[id];
	return {
		...CAPTION_STYLES[id],
		minWordsPerLine: fit.min,
		maxWordsPerLine: fit.max,
		...(aspectValue < 1 ? { insetY: fit.insetY ?? defaultCaptionInsetY(aspectValue) } : {}),
	};
}

/**
 * A title in a style's look. A title has no words being said, so only the look carries over; its
 * text stays as typed, and it is bigger than a caption because it holds the frame alone.
 */
export function titleStylePatch(id: CaptionStyleId): Record<string, unknown> {
	const look: CaptionLook = CAPTION_STYLES[id];
	return {
		fontFamily: look.fontFamily,
		fontWeight: look.fontWeight,
		fontSize: Math.round(look.fontSize * 1.25),
		color: look.color,
		backgroundColor: "transparent",
		fx: look.fx ?? undefined,
		strokeEm: look.strokeEm || undefined,
		strokeColor: look.strokeEm ? look.strokeColor : undefined,
		shadow: look.shadow || undefined,
	};
}

/** Whether this look needs to know which word is said when. */
export function captionUsesWordTimes(settings: CaptionSettings): boolean {
	return (
		Boolean(
			settings.activeWordColor ||
				settings.activeWordPill ||
				settings.activeWordGlow ||
				settings.pastWordColor ||
				settings.futureWordColor,
		) ||
		settings.emphasis !== "none" ||
		settings.build ||
		settings.twoLines ||
		settings.activeWordPop !== 1 ||
		settings.activeWordHold !== 1
	);
}

/**
 * Whether the captions' lines come from the line engine: the plugin line rules, on the original
 * language. A translation never does: its words are not the transcript's, and the engine reads
 * only the transcript's.
 */
export function captionUsesLineEngine(
	settings: Partial<Pick<CaptionSettings, "lineRules" | "language">>,
): boolean {
	return settings.lineRules === "plugin" && (settings.language ?? null) === null;
}

/**
 * A piece of a caption as it is shown. Capitals lose the accents Greek capitals do not carry. A
 * question or an exclamation keeps its mark, and Greek writes the question mark as ";".
 *
 * Text the line engine wrote (`captionUsesLineEngine`) comes back as it is: the engine has already
 * decided the case, the tonos and the marks, and deciding them again here would turn «ΝΑΪ» into
 * «ΝΑΙ» and drop a «…» the look keeps. Settings that say nothing about the line rules are the
 * legacy ones.
 */
export function captionShown(
	text: string,
	settings: Pick<CaptionSettings, "textCase" | "dropPunctuation"> &
		Partial<Pick<CaptionSettings, "lineRules" | "language">>,
): string {
	if (captionUsesLineEngine(settings)) return text;
	const plain = settings.dropPunctuation ? text.replace(/[.,·:\u2026]+(?=\s|$)/g, "") : text;
	if (settings.textCase !== "upper") return plain;
	return plain
		.toLocaleUpperCase("el")
		.normalize("NFD")
		.replace(/([\u0370-\u03ff])[\u0301\u0308]/g, "$1")
		.normalize("NFC");
}

/** The named style these settings match exactly, or `null` once anything was tuned. */
export function captionStyleOf(settings: CaptionSettings): CaptionStyleId | null {
	for (const [id, look] of Object.entries(CAPTION_STYLES) as [CaptionStyleId, CaptionLook][]) {
		const matches = (Object.keys(look) as (keyof CaptionLook)[]).every((key) => {
			const want = look[key];
			if (typeof want === "string") {
				return String(settings[key]).toLowerCase() === want.toLowerCase();
			}
			// A look's light and colours are one value: equal as a whole or not at all.
			if (want && typeof want === "object") {
				return JSON.stringify(settings[key]) === JSON.stringify(want);
			}
			return settings[key] === want;
		});
		if (matches) return id;
	}
	return null;
}

/**
 * A stored opacity read into the bounded range. Below 20% the plate was all but invisible,
 * which is what "off" draws; between 20 and 40% the nearest valid value is 40%.
 */
function readPlate(
	enabled: boolean,
	opacity: number,
): Pick<CaptionSettings, "backgroundEnabled" | "backgroundOpacity"> {
	if (enabled && opacity < 0.2) {
		return {
			backgroundEnabled: false,
			backgroundOpacity: DEFAULT_CAPTION_SETTINGS.backgroundOpacity,
		};
	}
	return {
		backgroundEnabled: enabled,
		backgroundOpacity: clamp(opacity, CAPTION_PLATE_OPACITY_MIN, CAPTION_PLATE_OPACITY_MAX),
	};
}

/** Reference frame height the px-valued settings are authored against, matching
 *  `annotationScale.ts` — `fontSize` is "pixels at a 1080-high frame". */
const CAPTION_REFERENCE_FRAME_HEIGHT = 1080;

/** Line box as a multiple of the font size, taken as an UPPER BOUND across the three
 *  rasterizers (cosmic-text is 1.4, DirectWrite and CoreText both lower). It only
 *  sizes the box's headroom, never the caption's position — see `captionBoxRect`. */
const CAPTION_LINE_HEIGHT_EM = 1.5;

/** Vertical padding the background plate adds above AND below the text block,
 *  as a multiple of the font size — `text_plate.rs::PAD_Y_EM`. */
const CAPTION_PLATE_PAD_Y_EM = 0.1;

/**
 * Visual lines the box is sized to hold.
 *
 * HEADROOM, NOT A POSITION. Because the block is anchored to one edge of this box,
 * getting the height wrong no longer moves the caption — it only changes how many
 * lines can be drawn before the renderer clips. That is the entire point of the
 * redesign: the old `CAPTION_BAND_CAPACITY_LINES = 2` *positioned* the ink (the band
 * was fixed and the ink centred inside it), so being wrong about it moved the
 * subtitle.
 *
 * Three is ample: `deriveCaptionCues` already groups the transcript into cues of
 * `minWordsPerLine`..`maxWordsPerLine` words, so one cue is one logical line and only
 * wraps when the column is narrow or the font large. At the default 48px this is 20%
 * of frame height — slightly LESS than the 22% band it replaces, so the per-cue
 * texture gets marginally smaller rather than larger.
 */
const CAPTION_BOX_LINES = 3;

/**
 * The column captions are laid out in, as % of frame width. This IS the max-width —
 * derived from the output aspect, never stored, never exposed as a control.
 *
 * It used to be a `width` slider, which was the most confusing control in the pane:
 * the background plate hugs the TEXT, so moving it changed nothing visible until the
 * text happened to be long enough to wrap. It only ever constrained wrapping, which
 * is a question about how much text is on screen — and that is already answered,
 * legibly, by `minWordsPerLine` / `maxWordsPerLine`.
 *
 * The numbers are the BBC line-length table: 68% of a 16:9 frame (≈45 characters at
 * 48px on 1080p, inside the Netflix 42 / BBC 37 band the editorial specs legislate),
 * 90% for squarer and vertical frames. Centred, a 16:9 column runs 16%→84%, inside
 * BBC's 12.5/87.5 title-safe box.
 */
export function captionSafeColumn(aspectValue: number): { x: number; width: number } {
	return aspectValue >= CAPTION_LANDSCAPE_ASPECT ? { x: 16, width: 68 } : { x: 5, width: 90 };
}

/** Default distance from the anchored edge, in % of frame height.
 *
 *  The landscape value is picked against the editor's DEFAULT PADDING rather than from
 *  a broadcast spec: the footage sits inset inside the frame, so a caption a hair off
 *  the frame edge lands where the eye expects it *relative to the picture*. It was
 *  chosen by looking at a 16:9 export.
 *
 *  Vertical keeps a much larger inset, and for an unrelated reason: the bottom eighth
 *  of a 9:16 export is where TikTok, Reels and Shorts draw their own chrome over the
 *  video, so a caption sitting a hair off that edge is a caption behind a UI. Nobody
 *  has eyeballed this one — it is the conservative value, and the slider is right
 *  there if it proves wrong. */
export function defaultCaptionInsetY(aspectValue: number): number {
	return aspectValue >= CAPTION_LANDSCAPE_ASPECT ? 1.5 : 12.5;
}

/** Default distance for the horizontal anchor, in % of frame width. Same source as the
 *  landscape `insetY`: it matches the default padding, not the safe column's own margin,
 *  which is why it is stated here rather than borrowed from `captionSafeColumn`. */
export function defaultCaptionInsetX(aspectValue: number): number {
	return aspectValue >= CAPTION_LANDSCAPE_ASPECT ? 10 : 5;
}

/** Where the caption box sits, as percentages of the OUTPUT FRAME.
 *
 *  Not of the screen rect: captions are subtitles, so they belong to the frame the
 *  viewer sees and must hold still when padding resizes the footage underneath them.
 *  `cues.ts` stamps the regions it builds from this with `space: "frame"`, which is
 *  what tells the compositor to measure them against the frame. */
export interface CaptionBoxRect {
	x: number;
	y: number;
	width: number;
	height: number;
	/** Which edge of the drawn block the compositor pins to this box. Travels to the
	 *  rasterizers as `verticalAlign`; absent there means "centre", which is the
	 *  behaviour every annotation still gets. */
	verticalAlign: CaptionAnchorV;
}

/**
 * The box a caption is laid out in, and the edge its drawn block is pinned to.
 *
 * The invariant this exists to guarantee, and the one the tests assert:
 *
 * > Bottom anchor: the drawn block's bottom edge is at `100 − insetY` % of frame
 * > height. Top anchor: its top edge is at `insetY` %. For every font size, every
 * > background state, every word count, every wrap outcome, every output resolution.
 *
 * Nothing in that sentence mentions line height, line count or the plate — and no
 * estimate of the block's height participates in placing it. The height below is only
 * how much room the block gets before it would be clipped, which is why being wrong
 * about it is now cheap.
 */
export function captionBoxRect(settings: CaptionSettings, aspectValue: number): CaptionBoxRect {
	// A look names its own column (`safe`, resolved for this shape of frame), centred; a project
	// with no look takes the one the aspect gives.
	const column = settings.safe
		? { x: (100 - settings.safe.columnPct) / 2, width: settings.safe.columnPct }
		: captionSafeColumn(aspectValue);
	const insetY = clamp(settings.insetY, 0, CAPTION_INSET_Y_MAX);
	const insetX = clamp(settings.insetX, 0, CAPTION_INSET_X_MAX);

	// Room for `CAPTION_BOX_LINES` lines plus the plate's own padding, capped so the
	// box itself never leaves the frame.
	const lines = CAPTION_BOX_LINES * CAPTION_LINE_HEIGHT_EM;
	const plate = settings.backgroundEnabled ? 2 * CAPTION_PLATE_PAD_Y_EM : 0;
	const capacityPct =
		((clamp(settings.fontSize, 12, 200) * (lines + plate)) / CAPTION_REFERENCE_FRAME_HEIGHT) * 100;
	const height = clamp(capacityPct, 10, 100 - insetY);

	// Left/right narrow the box rather than pushing it off-frame: the column is a MAX
	// width, so moving the pinned edge inward simply leaves less room to wrap in — and
	// that is visible in the guide overlay, unlike a range that silently shrinks.
	const width = settings.anchorH === "center" ? column.width : Math.min(column.width, 100 - insetX);
	const x =
		settings.anchorH === "left"
			? insetX
			: settings.anchorH === "right"
				? 100 - insetX - width
				: (100 - width) / 2;

	return {
		x,
		y: settings.anchorV === "bottom" ? 100 - insetY - height : insetY,
		width,
		height,
		verticalAlign: settings.anchorV,
	};
}

const ANCHORS_V: readonly CaptionAnchorV[] = ["bottom", "top"];
const ANCHORS_H: readonly CaptionAnchorH[] = ["left", "center", "right"];

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function readNumber(value: unknown, fallback: number, min: number, max: number): number {
	return isFiniteNumber(value) ? clamp(value, min, max) : fallback;
}

function readBoolean(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

function readString(value: unknown, fallback: string): string {
	return typeof value === "string" && value.length > 0 ? value : fallback;
}

function readEnum<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
	return typeof value === "string" && (allowed as readonly string[]).includes(value)
		? (value as T)
		: fallback;
}

/** The project's `legacyEditor` passthrough blob, or null when it has none. */
export function legacyBlob(doc: AxcutDocument | null | undefined): Record<string, unknown> | null {
	const legacy = doc?.legacyEditor;
	return typeof legacy === "object" && legacy !== null && !Array.isArray(legacy)
		? (legacy as Record<string, unknown>)
		: null;
}

/** The caption settings as stored in the project, before any reader has touched them. */
export function storedCaptions(
	doc: AxcutDocument | null | undefined,
): Record<string, unknown> | null {
	const stored = legacyBlob(doc)?.captions;
	return typeof stored === "object" && stored !== null && !Array.isArray(stored)
		? (stored as Record<string, unknown>)
		: null;
}

/** Geometry of the band this file used to draw, kept only to migrate documents that
 *  still store it. A fixed 22%-tall box with `CAPTION_EDGE_MARGIN_PCT = 3` of margin,
 *  whose ink every renderer centred — the arrangement the anchor model replaces. */
const LEGACY_BAND_HEIGHT_PCT = 22;
const LEGACY_EDGE_MARGIN_PCT = 3;
const LEGACY_LINE_HEIGHT_EM = 1.4;
const LEGACY_CAPACITY_LINES = 2;

/**
 * Reconstruct where a pre-anchor document actually DREW its caption, and pin whichever
 * edge was closer to its frame edge.
 *
 * Migrating the fields would be meaningless — `verticalPosition` + `offsetY` describe a
 * band, and the band is gone. What survives is the pixels: the old band was a fixed
 * 22% box with the ink centred inside it, so the drawn block's top and bottom edges are
 * fully recoverable from the four settings that decided them. Pinning the nearer edge
 * is exactly what an anchor is, so a migrated caption does not move on screen.
 *
 * Returns `null` when the document stores nothing from the old model, which is the
 * common case after the first save and makes this inert.
 */
function migrateLegacyPlacement(
	raw: Record<string, unknown>,
	fontSize: number,
	backgroundEnabled: boolean,
	fallbackInsetY: number,
): Pick<CaptionSettings, "anchorV" | "insetY" | "anchorH" | "insetX"> | null {
	const legacyVertical = raw.verticalPosition;
	const hasLegacy =
		typeof legacyVertical === "string" ||
		isFiniteNumber(raw.offsetY) ||
		isFiniteNumber(raw.offsetX) ||
		isFiniteNumber(raw.width);
	if (!hasLegacy) return null;

	// The old band's anchor, before the user's nudge.
	const width = clamp(isFiniteNumber(raw.width) ? raw.width : 80, 20, 100);
	const anchorY =
		legacyVertical === "top"
			? LEGACY_EDGE_MARGIN_PCT
			: legacyVertical === "middle"
				? (100 - LEGACY_BAND_HEIGHT_PCT) / 2
				: 100 - LEGACY_BAND_HEIGHT_PCT - LEGACY_EDGE_MARGIN_PCT;
	const anchorX = (100 - width) / 2;

	// The ink the old model actually drew: a block of this height, centred in the band.
	const inkPx =
		clamp(fontSize, 12, 200) *
		(LEGACY_CAPACITY_LINES * LEGACY_LINE_HEIGHT_EM + (backgroundEnabled ? 0.2 : 0));
	const inkHeight = Math.min(
		LEGACY_BAND_HEIGHT_PCT,
		(inkPx / CAPTION_REFERENCE_FRAME_HEIGHT) * 100,
	);
	const overhang = Math.max(0, (LEGACY_BAND_HEIGHT_PCT - inkHeight) / 2);

	const offsetY = clamp(
		isFiniteNumber(raw.offsetY) ? raw.offsetY : 0,
		-overhang - anchorY,
		100 - LEGACY_BAND_HEIGHT_PCT + overhang - anchorY,
	);
	const bandY = anchorY + offsetY;
	const inkTop = bandY + (LEGACY_BAND_HEIGHT_PCT - inkHeight) / 2;
	const inkBottom = inkTop + inkHeight;

	// Pin the edge the caption was nearer to; ties go to the bottom, the default.
	const distanceToTop = inkTop;
	const distanceToBottom = 100 - inkBottom;
	const anchorV: CaptionAnchorV = distanceToTop < distanceToBottom ? "top" : "bottom";
	const insetY = clamp(
		anchorV === "top" ? distanceToTop : distanceToBottom,
		0,
		CAPTION_INSET_Y_MAX,
	);

	// Horizontally the old model had two controls fighting: `offsetX` moved the band and
	// `textAlign` moved the text inside it. What the viewer saw is the combination, so
	// take the one anchor nearest to where the ink actually sat.
	const offsetX = clamp(
		isFiniteNumber(raw.offsetX) ? raw.offsetX : 0,
		-anchorX,
		100 - width - anchorX,
	);
	const bandX = anchorX + offsetX;
	const legacyAlign = raw.textAlign;
	const inkCentre =
		legacyAlign === "left" ? bandX : legacyAlign === "right" ? bandX + width : bandX + width / 2;
	const anchorH: CaptionAnchorH =
		inkCentre < 100 / 3 ? "left" : inkCentre > (2 * 100) / 3 ? "right" : "center";
	// And the distance from that edge to where the band actually sat — the same
	// reproduce-the-pixels rule as the vertical half. Returning 0 here would have
	// snapped every migrated left/right caption flush to the frame edge, which is a
	// place the old band almost never was.
	const insetX = clamp(
		anchorH === "left" ? bandX : anchorH === "right" ? 100 - (bandX + width) : 0,
		0,
		CAPTION_INSET_X_MAX,
	);

	return {
		anchorV,
		insetY: Number.isFinite(insetY) ? insetY : fallbackInsetY,
		anchorH,
		insetX,
	};
}

/**
 * The caption settings as the project STORES them, migrating a pre-anchor document on the way
 * through. The project's look is not in them: read it through `getCaptionSettings`, which is what
 * a renderer, a preview or a pane wants. This is the base of every write (`patchCaptionSettings`),
 * so a toggle can never copy a look's values into the blob.
 *
 * `aspectValue` only decides the DEFAULT inset for a document that has never carried
 * caption settings — a 5% inset is right for landscape and lands under the platform
 * chrome on a 9:16 export. Once anything is written, the stored value wins.
 */
export function getStoredCaptionSettings(
	doc: AxcutDocument | null | undefined,
	aspectValue = 16 / 9,
): CaptionSettings {
	const raw = storedCaptions(doc);
	const d = DEFAULT_CAPTION_SETTINGS;
	const defaultInsetY = defaultCaptionInsetY(aspectValue);
	if (!raw) return { ...d, insetY: defaultInsetY, insetX: defaultCaptionInsetX(aspectValue) };

	const minWords = Math.round(
		readNumber(
			raw.minWordsPerLine,
			d.minWordsPerLine,
			CAPTION_WORDS_PER_LINE_MIN,
			CAPTION_WORDS_PER_LINE_MAX,
		),
	);
	const maxWords = Math.round(
		readNumber(
			raw.maxWordsPerLine,
			d.maxWordsPerLine,
			CAPTION_WORDS_PER_LINE_MIN,
			CAPTION_WORDS_PER_LINE_MAX,
		),
	);
	// A stored blob with no choice is a project made before the line engine: it keeps the
	// rules it was made with (decision 11). Only a project with NO blob, handled above,
	// starts on the new ones.
	const lineRules = readEnum(raw.lineRules, LINE_RULES, "legacy");
	const fontSize = readNumber(raw.fontSize, d.fontSize, 12, 200);
	const plate = readPlate(
		readBoolean(raw.backgroundEnabled, d.backgroundEnabled),
		readNumber(raw.backgroundOpacity, d.backgroundOpacity, 0, 1),
	);
	const { backgroundEnabled } = plate;

	// New fields win whenever they are present, so the migration runs once and is inert
	// afterwards; it only speaks for a document that still carries the old ones.
	const legacy = migrateLegacyPlacement(raw, fontSize, backgroundEnabled, defaultInsetY);
	const placement = {
		anchorV: readEnum(raw.anchorV, ANCHORS_V, legacy?.anchorV ?? d.anchorV),
		insetY: readNumber(raw.insetY, legacy?.insetY ?? defaultInsetY, 0, CAPTION_INSET_Y_MAX),
		anchorH: readEnum(raw.anchorH, ANCHORS_H, legacy?.anchorH ?? d.anchorH),
		insetX: readNumber(
			raw.insetX,
			legacy?.insetX ?? defaultCaptionInsetX(aspectValue),
			0,
			CAPTION_INSET_X_MAX,
		),
	};

	return {
		enabled: readBoolean(raw.enabled, d.enabled),
		// `null` is a meaningful value here ("show the original"), so an explicit
		// null must survive; only a missing/garbage entry falls back to the default.
		language: raw.language === null || typeof raw.language === "string" ? raw.language : d.language,
		// Through the enum guard, so a hand-edited passthrough blob cannot inject a lane
		// that `lanePlacements` would not recognise.
		captionLane: readEnum(raw.captionLane, CAPTION_LANES, d.captionLane),
		fontSize,
		// A family that no longer ships reads as the default: the compositor could not draw it,
		// and the picker has no entry to show for it.
		fontFamily: resolveTextFontFamily(raw.fontFamily),
		fontWeight: readEnum(raw.fontWeight, ["normal", "bold"] as const, d.fontWeight),
		color: readString(raw.color, d.color),
		...plate,
		backgroundColor: readString(raw.backgroundColor, d.backgroundColor),
		...placement,
		minWordsPerLine: Math.min(minWords, maxWords),
		// The old grouping reads both bounds, so a pair set the wrong way round is swapped. The line
		// engine reads only the maximum, so under the plugin rules that is kept as stored (a maximum
		// of 1 under a stored minimum of 2 is "one word per line", not a pair to put in order).
		maxWordsPerLine: lineRules === "plugin" ? maxWords : Math.max(minWords, maxWords),
		textCase: readEnum(raw.textCase, ["as-spoken", "upper"] as const, d.textCase),
		activeWordColor: typeof raw.activeWordColor === "string" ? raw.activeWordColor : null,
		activeWordPill: typeof raw.activeWordPill === "string" ? raw.activeWordPill : null,
		emphasis: readEnum(raw.emphasis, ["none", "big-word", "key-word"] as const, d.emphasis),
		emphasisColor: readString(raw.emphasisColor, d.emphasisColor),
		strokeEm: readNumber(raw.strokeEm, d.strokeEm, 0, 0.3),
		shadow: readBoolean(raw.shadow, d.shadow),
		pop: readBoolean(raw.pop, d.pop),
		dropPunctuation: readBoolean(raw.dropPunctuation, d.dropPunctuation),
		emphasisFont: readString(raw.emphasisFont, d.emphasisFont),
		emphasisItalic: readBoolean(raw.emphasisItalic, d.emphasisItalic),
		emphasisSize: readNumber(raw.emphasisSize, d.emphasisSize, 1, 4),
		strokeColor: readString(raw.strokeColor, d.strokeColor),
		fx: raw.fx && typeof raw.fx === "object" ? (raw.fx as CaptionFx) : null,
		activeWordPop: readNumber(raw.activeWordPop, d.activeWordPop, 1, 2),
		activeWordHold: readNumber(raw.activeWordHold, d.activeWordHold, 1, 2),
		activeWordGlow: typeof raw.activeWordGlow === "string" ? raw.activeWordGlow : null,
		pillSlides: readBoolean(raw.pillSlides, d.pillSlides),
		build: readBoolean(raw.build, d.build),
		pastWordColor: typeof raw.pastWordColor === "string" ? raw.pastWordColor : null,
		futureWordColor: typeof raw.futureWordColor === "string" ? raw.futureWordColor : null,
		twoLines: readBoolean(raw.twoLines, d.twoLines),
		emoji: readBoolean(raw.emoji, d.emoji),
		avoidFace: readBoolean(raw.avoidFace, d.avoidFace),
		lineRules,
		maxCharsPerLine: Math.round(
			readNumber(
				raw.maxCharsPerLine,
				d.maxCharsPerLine,
				CAPTION_MAX_CHARS_PER_LINE_MIN,
				CAPTION_MAX_CHARS_PER_LINE_MAX,
			),
		),
		// An empty string is a real choice (keep no mark), so not `readString`, which reads it
		// as missing.
		keepPunctuation:
			typeof raw.keepPunctuation === "string" ? raw.keepPunctuation : d.keepPunctuation,
		breakAtPunctuation: readBoolean(raw.breakAtPunctuation, d.breakAtPunctuation),
		// Resolved only: never read from the blob.
		safe: null,
		fontFallback: null,
		letterEm: null,
		motion: null,
		accent: null,
	};
}

/**
 * The caption settings the renderer reads: the stored blob with the project's look laid over it
 * (`resolveLookSettings`, for the shape of this frame), or the stored blob alone when the project
 * has no look or carries one that is not a look. This is the one seam: every reader of the
 * settings goes through it, and a project with no look draws exactly as it always did.
 *
 * A look decides the face, the lines, the place and the old emphasis switch; the blob keeps what is
 * not a look setting (Show captions, the lane, the face guard, Claude's emoji).
 */
export function getCaptionSettings(
	doc: AxcutDocument | null | undefined,
	aspectValue = 16 / 9,
): CaptionSettings {
	const stored = getStoredCaptionSettings(doc, aspectValue);
	const look = readProjectLook(doc);
	return look ? { ...stored, ...resolveLookSettings(look, aspectValue) } : stored;
}

const LINE_RULES = ["plugin", "legacy"] as const;

const CAPTION_LANES = ["recording", "voiceover"] as const;

/**
 * The lane the captions are ACTUALLY read from — the stored choice, or "recording" when
 * that choice no longer names anything.
 *
 * In the pure layer on purpose. The transcript pane had this fallback in React state,
 * and `buildSceneDescription` never runs React: a document that stored "voiceover" after
 * its last voiceover pill was deleted would have exported zero captions while the pane
 * quietly showed the recording's.
 */
export function resolveCaptionLane(
	doc: AxcutDocument | null | undefined,
	settings: CaptionSettings,
): TranscriptLane {
	if (settings.captionLane !== "voiceover") return "recording";
	return voiceoverPlacements(doc?.audioTracks ?? []).length > 0 ? "voiceover" : "recording";
}

export type CaptionSettingsPatch = Partial<CaptionSettings>;

/** The settings a look resolves and the blob never stores (see `CaptionSettings.safe`). */
const RESOLVED_ONLY_KEYS: readonly string[] = [
	"safe",
	"fontFallback",
	"letterEm",
	"motion",
	"accent",
];

/**
 * The document with these settings as its stored blob. The five that are resolved from a look are
 * left out: the blob holds what the project stores, and nothing a look can answer for.
 */
function withStoredBlob(doc: AxcutDocument, settings: CaptionSettings): AxcutDocument {
	const captions = Object.fromEntries(
		Object.entries(settings).filter(([key]) => !RESOLVED_ONLY_KEYS.includes(key)),
	);
	return {
		...doc,
		legacyEditor: {
			...(legacyBlob(doc) ?? {}),
			captions,
		} as Record<string, unknown>,
	};
}

/**
 * Apply a patch and return the new document. Pure — no persistence.
 *
 * Every write starts from the STORED settings (`getStoredCaptionSettings`), never from what the
 * renderer reads (`getCaptionSettings`): the look laid over the blob must not be copied into it,
 * or a later Customize, or a second look, would be shadowed by stale values.
 *
 * A project with no look writes the whole patch into the stored blob, as it always did. A project
 * with a look (`project.look`) sends each setting to its owner (`splitPatchForLook`): the
 * subtitle's face, the line rules and the place of the current shape of frame go into the look's
 * copy, which is rewritten only when the patch carries one of them; Show captions, the lane, the
 * face guard and Claude's emoji go into the blob; the rest is not kept, because a look never reads
 * it. The look is clamped into `LOOK_BOUNDS` on the way.
 *
 * There is no re-clamping pass any more, and that absence is the point: an inset is a
 * distance from a named edge, so it means the same thing whatever the font size, the
 * background or the other axis does. The old offsets had to be re-clamped on every
 * patch because their reachable span moved with four other fields — which is also why
 * they could not be shown to a user as a plain number.
 */
export function patchCaptionSettings(
	doc: AxcutDocument,
	patch: CaptionSettingsPatch,
	aspectValue = 16 / 9,
): AxcutDocument {
	// The aspect matters on the FIRST write to a document that has never carried
	// caption settings: that write is what materialises the defaults, and a portrait
	// export wants a much larger inset than a landscape one. Reading without it here
	// would freeze the landscape default into a 9:16 project — the exact failure the
	// aspect-derived default exists to prevent.
	const stored = getStoredCaptionSettings(doc, aspectValue);
	const look = readProjectLook(doc);

	if (!look) {
		const next: CaptionSettings = { ...stored, ...patch };
		next.insetY = clamp(next.insetY, 0, CAPTION_INSET_Y_MAX);
		next.insetX = clamp(next.insetX, 0, CAPTION_INSET_X_MAX);
		next.backgroundOpacity = clamp(
			next.backgroundOpacity,
			CAPTION_PLATE_OPACITY_MIN,
			CAPTION_PLATE_OPACITY_MAX,
		);
		return withStoredBlob(doc, next);
	}

	const parts = splitPatchForLook(patch);
	const written = withStoredBlob(doc, { ...stored, ...parts.stored });
	const ownsLook = [parts.subtitle, parts.lines, parts.placement].some(
		(part) => Object.keys(part).length > 0,
	);
	if (!ownsLook) return written;
	return {
		...written,
		project: {
			...written.project,
			look: applyLookPatch(look, parts, lookKindForAspect(aspectValue)),
		},
	};
}

/** `backgroundColor` + `backgroundOpacity` as one CSS/canvas colour, or
 *  `"transparent"` when the plate is off. */
export function captionBackgroundCss(settings: CaptionSettings): string {
	if (!settings.backgroundEnabled) return "transparent";
	const hex = settings.backgroundColor.replace("#", "");
	const full =
		hex.length === 3
			? hex
					.split("")
					.map((c) => c + c)
					.join("")
			: hex;
	const r = Number.parseInt(full.slice(0, 2), 16);
	const g = Number.parseInt(full.slice(2, 4), 16);
	const b = Number.parseInt(full.slice(4, 6), 16);
	if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
		return `rgba(0, 0, 0, ${clamp(settings.backgroundOpacity, 0, 1)})`;
	}
	return `rgba(${r}, ${g}, ${b}, ${clamp(settings.backgroundOpacity, 0, 1)})`;
}
