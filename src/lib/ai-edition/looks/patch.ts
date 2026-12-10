// Where an edit of the caption settings goes on a project that carries a look. A look owns the
// subtitle's face, its line rules and its place; every other setting is the stored blob's or is not
// kept at all. `captions/settings.ts` (`patchCaptionSettings`) is the one caller.
//
// Imports only types from `captions/settings.ts`, so `settings.ts` can import this file at runtime
// without a cycle.

import { TEXT_FONT_FAMILIES } from "@/lib/textFonts";
import type { CaptionFx, CaptionSettings, CaptionSettingsPatch } from "../captions/settings";
import {
	clampLook,
	EMPHASIS_KINDS,
	type Look,
	type LookLines,
	type LookPlacement,
	type LookSubtitle,
} from "./model";
import { UNSHIPPED_FONT_LETTER_EM } from "./resolve";

/** The shipped face every look names as the stand-in for its font: drawn when that font is not on
 *  the machine. The five looks carry it, and so does a look whose font is changed. */
export const LOOK_FALLBACK_FONT = "Geologica Black";

/** The settings of a look's place: the four a Position control writes. */
type PlaceKeys = "anchorV" | "insetY" | "anchorH" | "insetX";

/**
 * A patch cut by owner. `subtitle`, `lines` and `placement` go into the look's copy; `stored` goes
 * into the stored blob. What no one keeps is not in any of them.
 */
export interface LookPatchParts {
	subtitle: Partial<LookSubtitle>;
	lines: Partial<LookLines>;
	placement: Partial<Pick<LookPlacement, PlaceKeys>>;
	stored: CaptionSettingsPatch;
}

type Owner = "subtitle" | "lines" | "placement" | "stored" | "dropped";

/**
 * Who keeps each setting of `CaptionSettings`. A `Record` over every key, so a setting added to
 * `CaptionSettings` without a line here is a type error: nothing is routed by accident.
 *
 * `dropped` on a project with a look: what the line engine and the renderer of a look never read
 * (the minimum words per line, the language, the line rules, the old emphasis, the pop: a look never
 * overshoots), and the four settings that are resolved from the look and never stored.
 */
const OWNER: Record<keyof CaptionSettings, Owner> = {
	fontFamily: "subtitle",
	fontWeight: "subtitle",
	fontSize: "subtitle",
	color: "subtitle",
	textCase: "subtitle",
	backgroundEnabled: "subtitle",
	backgroundColor: "subtitle",
	backgroundOpacity: "subtitle",
	strokeEm: "subtitle",
	strokeColor: "subtitle",
	shadow: "subtitle",
	activeWordColor: "subtitle",
	activeWordPill: "subtitle",
	activeWordPop: "subtitle",
	activeWordHold: "subtitle",
	activeWordGlow: "subtitle",
	pillSlides: "subtitle",
	build: "subtitle",
	pastWordColor: "subtitle",
	futureWordColor: "subtitle",
	twoLines: "subtitle",
	fx: "subtitle",

	maxWordsPerLine: "lines",
	maxCharsPerLine: "lines",
	keepPunctuation: "lines",
	breakAtPunctuation: "lines",

	anchorV: "placement",
	insetY: "placement",
	anchorH: "placement",
	insetX: "placement",

	enabled: "stored",
	captionLane: "stored",
	avoidFace: "stored",
	emoji: "stored",

	minWordsPerLine: "dropped",
	language: "dropped",
	lineRules: "dropped",
	emphasis: "dropped",
	emphasisColor: "dropped",
	emphasisFont: "dropped",
	emphasisItalic: "dropped",
	emphasisSize: "dropped",
	dropPunctuation: "dropped",
	pop: "dropped",
	safe: "dropped",
	fontFallback: "dropped",
	letterEm: "dropped",
	motion: "dropped",
	accent: "dropped",
};

/** The keys the table names. A `Set`, so `constructor` and `__proto__` are not found through the prototype. */
const KNOWN_KEYS: ReadonlySet<string> = new Set(Object.keys(OWNER));

/**
 * Cut a patch by who keeps each setting. A setting whose value is `undefined` says nothing, and a
 * key the table does not know is dropped: both are passed over, not written.
 */
export function splitPatchForLook(patch: CaptionSettingsPatch): LookPatchParts {
	const parts = { subtitle: {}, lines: {}, placement: {}, stored: {} } as Record<
		Exclude<Owner, "dropped">,
		Record<string, unknown>
	>;
	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined || !KNOWN_KEYS.has(key)) continue;
		const owner = OWNER[key as keyof CaptionSettings];
		if (owner !== "dropped") parts[owner][key] = value;
	}
	return parts as unknown as LookPatchParts;
}

/**
 * The subtitle with these parts applied. A change of `fontFamily` brings the two settings that go
 * with a font (a patch cannot carry them: they are resolved-only keys), so the look is never left
 * with the width of the font before it:
 *   - `fontFallback` is Geologica Black, the stand-in the five looks carry. A shipped family is
 *     never missing, so for it the stand-in is never drawn;
 *   - `letterEm`: a shipped family has none (the app's table measures it); a font from the Mac is
 *     measured at the width the look already states, or at 0.7 em (what `resolveLookSettings` reads
 *     for such a font when the look states none).
 * The same font named again changes neither.
 */
function applySubtitlePatch(look: Look, patch: Partial<LookSubtitle>): LookSubtitle {
	const subtitle: LookSubtitle = { ...look.subtitle, ...patch };
	const family = patch.fontFamily;
	if (family === undefined || family === look.subtitle.fontFamily) return subtitle;
	subtitle.fontFallback = LOOK_FALLBACK_FONT;
	if ((TEXT_FONT_FAMILIES as readonly string[]).includes(family)) {
		delete subtitle.letterEm;
	} else {
		subtitle.letterEm = look.subtitle.letterEm ?? UNSHIPPED_FONT_LETTER_EM;
	}
	return subtitle;
}

/**
 * `fx` without the pill (`linePlate`), and `null` when nothing else is left in it. A pill is the
 * line's own plate, drawn on top of the block plate and under the text.
 */
function withoutLinePlate(fx: CaptionFx | null): CaptionFx | null {
	if (!fx?.linePlate) return fx;
	const { linePlate: _pill, ...rest } = fx;
	return Object.keys(rest).length > 0 ? rest : null;
}

/**
 * The look with these parts applied: the subtitle and the lines as they stand, and the place for
 * the shape of the frame being edited (the other shape's place is not touched). A new look, clamped
 * into `LOOK_BOUNDS`, so a stored look is always in range; the look given is not changed.
 *
 * Choosing a Background REPLACES the pill of a look that draws one (Plain): a patch that turns the
 * block plate on drops `fx.linePlate` from the look, in the same write. The compositor draws the
 * block first, the pill over it, then the text, so a dark block with the text turned white would
 * leave white text on the white pill. A patch that carries its own `fx` is taken as written.
 * Turning the block plate off (None) changes nothing: the pill stays.
 */
export function applyLookPatch(
	look: Look,
	parts: LookPatchParts,
	kind: "portrait" | "landscape",
): Look {
	const subtitle = applySubtitlePatch(look, parts.subtitle);
	if (parts.subtitle.backgroundEnabled === true && !("fx" in parts.subtitle)) {
		subtitle.fx = withoutLinePlate(subtitle.fx);
	}
	return clampLook({
		...look,
		subtitle,
		lines: { ...look.lines, ...parts.lines },
		positions: {
			...look.positions,
			[kind]: { ...look.positions[kind], ...parts.placement },
		},
	});
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/**
 * The look with its emphasis kinds and color changed. `kinds` keeps only the ids this build knows,
 * each once, in the order given (a toggle appends or removes; nothing reorders). `color` is taken
 * only as `#rrggbb`, and the Box fill follows it when the fill was the old color (compared without
 * case), so a fill the user set apart stays. A new, clamped look; the one given is not changed.
 */
export function applyLookEmphasisPatch(
	look: Look,
	patch: { kinds?: readonly string[]; color?: string },
): Look {
	const known: readonly string[] = EMPHASIS_KINDS;
	const emphasis = { ...look.emphasis, box: { ...look.emphasis.box } };
	if (patch.kinds !== undefined) {
		emphasis.kinds = [...new Set(patch.kinds)].filter((kind) => known.includes(kind));
	}
	if (patch.color !== undefined && HEX_COLOR.test(patch.color)) {
		if (emphasis.box.fill.toLowerCase() === look.emphasis.color.toLowerCase()) {
			emphasis.box.fill = patch.color;
		}
		emphasis.color = patch.color;
	}
	return clampLook({ ...look, emphasis });
}
