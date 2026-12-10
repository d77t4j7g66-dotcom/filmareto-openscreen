// The one set of rules for the name of a font a look names: what the Captions pane's field and the
// `fontFamily` argument of `setCaptionSettings` both read, so the two cannot disagree. Pure.
//
// A look may name any font installed on the Mac (CF Asty), so a name is not checked against the
// app's list. It is cleaned (trimmed, at most 80 characters), a family the app ships is written the
// way the app spells it whatever case it came in (it is then a shipped family, not a font to ask
// the machine about), and the four families with no Greek letters are refused: no look may use one.
// Imports `./model` by file path, never the `./index` barrel.

import { TEXT_FONT_FAMILIES } from "@/lib/textFonts";
import { FONTS_WITHOUT_GREEK, LOOK_TEXT_LIMITS } from "./model";

/** The longest font name taken: what a font's name may be, with room to spare. */
export const LOOK_FONT_NAME_MAX = LOOK_TEXT_LIMITS.font;

/** The families the app ships, by the name in lower case. */
const SHIPPED_SPELLING: ReadonlyMap<string, string> = new Map(
	TEXT_FONT_FAMILIES.map((family) => [family.toLowerCase(), family]),
);

/**
 * What was typed, as a font name: trimmed and cut to `LOOK_FONT_NAME_MAX` characters, and, when it
 * names a family the app ships in any case, written as the app spells it. The name of a font from
 * the Mac is kept as typed. `""` when nothing is left.
 */
export function fontNameOf(input: string): string {
	const typed = input.trim().slice(0, LOOK_FONT_NAME_MAX).trim();
	return SHIPPED_SPELLING.get(typed.toLowerCase()) ?? typed;
}

/** The name a look keeps, or why it keeps none. A refusal for no Greek names the font as the app
 *  spells it, for the note that says so. */
export type LookFontName =
	| { name: string }
	| { refusal: "empty" }
	| { refusal: "noGreek"; name: string };

/**
 * The name a look may keep for `input`: `fontNameOf` of it, refused when it is empty or one of the
 * four families with no Greek (`FONTS_WITHOUT_GREEK`) in any case. A project with no look is not
 * bound by the Greek rule: the caller reads `fontNameOf` there.
 */
export function lookFontName(input: string): LookFontName {
	const name = fontNameOf(input);
	if (name === "") return { refusal: "empty" };
	if ((FONTS_WITHOUT_GREEK as readonly string[]).includes(name)) {
		return { refusal: "noGreek", name };
	}
	return { name };
}
