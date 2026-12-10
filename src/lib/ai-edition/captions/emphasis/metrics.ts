// A synchronous text measurer for the emphasis layout: advance widths read once from the font
// files (and the system Baskerville) by scripts/gen-emphasis-metrics.py, so no canvas is needed.

import { LETTER_WIDTH } from "../letterWidth";
import data from "./fontMetrics.data.json";

export interface FontBox {
	ascentEm: number;
	descentEm: number;
	capEm: number;
}

interface TableFont {
	unitsPerEm: number;
	ascent: number;
	descent: number;
	capHeight: number;
	advances: Record<string, number>;
}

const FONTS = data.fonts as Record<string, TableFont>;

/** The four families the table holds. */
export const TABLE_FAMILIES: readonly string[] = Object.keys(FONTS).sort();

const DEFAULT_BOX: FontBox = { ascentEm: 0.95, descentEm: 0.25, capEm: 0.7 };

/** A character no font of the table has is drawn by a fallback font: counted as an em. */
const MISSING_ADVANCE_EM = 1;

/** The vertical box of a family, in em; a family with no table gets a typical one. */
export function fontBoxOf(family: string): FontBox {
	const font = FONTS[family];
	if (!font) return { ...DEFAULT_BOX };
	return {
		ascentEm: font.ascent / font.unitsPerEm,
		descentEm: font.descent / font.unitsPerEm,
		capEm: font.capHeight / font.unitsPerEm,
	};
}

/** The width of a line, in the units of `sizeUnits`. */
export function lineWidthUnits(
	text: string,
	family: string,
	sizeUnits: number,
	options: { trackingEm?: number; letterEm?: number | null; upper?: boolean } = {},
): number {
	const tracking = options.trackingEm ?? 0;
	const font = FONTS[family];
	let count = 0;
	let width = 0;
	if (font) {
		for (const char of text) {
			count++;
			const advance = font.advances[char];
			width += (advance === undefined ? MISSING_ADVANCE_EM : advance / font.unitsPerEm) * sizeUnits;
		}
	} else {
		for (const _ of text) count++;
		const letter = options.letterEm ?? LETTER_WIDTH[family] ?? 0.58;
		width = count * letter * (options.upper ? 1.12 : 1) * sizeUnits;
	}
	return width + count * tracking * sizeUnits;
}
