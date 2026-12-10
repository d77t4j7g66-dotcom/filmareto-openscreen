import type { CaptionSettings } from "./settings";

/** How wide a letter is, in font sizes. Only where a line breaks and when a long word shrinks. */
export const LETTER_WIDTH: Record<string, number> = {
	"Open Sans Condensed": 0.44,
	"Open Sans Condensed ExtraBold": 0.46,
	"Geologica Black": 0.66,
	"LT Superior Black": 0.68,
	Oi: 0.86,
	"Syne ExtraBold": 0.72,
	"LT Remark Black Italic": 0.56,
	"LT Remark Italic": 0.46,
	"Pixeloid Sans": 0.72,
};

/**
 * How wide a letter of this look is, in font sizes. A cautious guess: the rasterizer does the real
 * measuring, this only decides where a line breaks and when a long word comes down in size.
 */
export function emPerLetter(settings: CaptionSettings): number {
	// A look's own width (`letterEm`) stands for the table; capitals and tracking still widen it.
	const base =
		typeof settings.letterEm === "number"
			? settings.letterEm
			: (LETTER_WIDTH[settings.fontFamily] ?? 0.58);
	const letter = base + (settings.fx?.trackingEm ?? 0);
	return settings.textCase === "upper" ? letter * 1.12 : letter;
}
