// The fit rule: how much of its designed size a kind keeps when its words must fit the caption's
// width. Widths come from the font table (`metrics.ts`), measured tight (`TRACKING_EM`) and, for a
// font that may be missing on the Mac (Baskerville), with the wider of the font and its fallback,
// so the same words fit with either.

import type { Look } from "../../looks/model";
import { lookKindForAspect } from "../../looks/read";
import { shownWordText } from "../lines";
import { counterParts } from "./counter";
import {
	type BigKind,
	EMPHASIS_DESIGN,
	EMPHASIS_WORDS,
	PX_PER_UNIT,
	TRACKING_EM,
	WIDTH_PORTRAIT_UNITS,
} from "./kinds";
import { lineWidthUnits } from "./metrics";

/**
 * The compositor insets a text box by 0.2 em a side (the plate margin, `text_plate.rs`), so a line
 * wraps when it is wider than the region's width less 0.4 em of its own font size. `sizeForRoom`
 * counts it, for `kindFit` and for the drawn size alike. The rest is a slack for kerning pairs the font table does not hold: a measured line must never wrap.
 */
export const BOX_INSET_EM = 0.2;
export const FIT_SLACK = 0.02;

/** The size at which a line of `perUnit` width per unit of size, plus the inset, fills `room`. */
export function sizeForRoom(room: number, perUnit: number): number {
	const denominator = perUnit + 2 * BOX_INSET_EM;
	return denominator > 0 ? (room * (1 - FIT_SLACK)) / denominator : Infinity;
}

/** The width a lockup may have, in app font units: 780 px in portrait, the caption's column otherwise. */
export function limitUnits(look: Look, aspectValue: number): number {
	if (lookKindForAspect(aspectValue) === "portrait") return WIDTH_PORTRAIT_UNITS;
	return (look.positions.landscape.columnPct / 100) * aspectValue * 1080;
}

/** One word as a big kind draws it: no marks, in capitals (without the tonos) when the kind is. */
export function showBig(kind: BigKind, text: string): string {
	return shownWordText(text, { keepPunctuation: "", upperCase: EMPHASIS_DESIGN[kind].upper });
}

/**
 * The lines a big kind sets its words in. `shown` are the words as `showBig` has them (not the raw
 * ones). Wide, Capitals, Serif word and Invert break three words or more after the second; every
 * other case is one line.
 */
export function bigLines(kind: BigKind, shown: readonly string[]): string[] {
	const breaks =
		kind === "wide" || kind === "capitals" || kind === "serif-word" || kind === "invert";
	if (breaks && shown.length >= 3) return [shown.slice(0, 2).join(" "), shown.slice(2).join(" ")];
	return [shown.join(" ")];
}

/** The family a big kind draws in, and the stand-in when it names a font the Mac may not have. */
export function fontOf(look: Look, kind: BigKind): { family: string; fallback: string | null } {
	const ref = look.emphasis.fonts[EMPHASIS_DESIGN[kind].font];
	const fallback = ref.fallback && ref.fallback !== ref.family ? ref.fallback : null;
	return { family: ref.family, fallback };
}

/** The room a kind's text has: the limit, less a Box's two paddings (never under a quarter of it). */
function availableUnits(kind: BigKind, look: Look, limit: number): number {
	if (kind !== "box") return limit;
	const pad = Math.max(0, look.emphasis.box.padPx[0]) * PX_PER_UNIT;
	return Math.max(limit - 2 * pad, limit / 4);
}

/**
 * How much of its designed size a kind keeps for these words: 1 when they fit the limit, less when
 * not, 0 when the count is not the kind's or (Counter) there is no number. `words` are the RAW
 * words as the transcript has them; this function shows them itself (`showBig`).
 */
export function kindFit(
	kind: BigKind,
	words: readonly string[],
	look: Look,
	limit: number,
): number {
	const [min, max] = EMPHASIS_WORDS[kind];
	if (words.length < min || words.length > max) return 0;
	const shown = words.map((word) => showBig(kind, word));
	let lines: string[];
	if (kind === "counter") {
		const parts = counterParts(shown);
		if (!parts) return 0;
		lines = [`${parts.prefix}${parts.value}${parts.suffix}`];
	} else {
		lines = bigLines(kind, shown);
	}
	const { family, fallback } = fontOf(look, kind);
	const { sizeUnits, upper } = EMPHASIS_DESIGN[kind];
	let widest = 0;
	for (const line of lines) {
		for (const name of fallback ? [family, fallback] : [family]) {
			const width = lineWidthUnits(line, name, sizeUnits, { trackingEm: TRACKING_EM, upper });
			if (width > widest) widest = width;
		}
	}
	if (widest <= 0) return 1;
	// The measure the drawing uses (`lockup.ts`): the inset and the slack count, so the share of
	// its designed size a kind keeps here is the share it is drawn at.
	return Math.min(
		1,
		sizeForRoom(availableUnits(kind, look, limit), widest / sizeUnits) / sizeUnits,
	);
}
