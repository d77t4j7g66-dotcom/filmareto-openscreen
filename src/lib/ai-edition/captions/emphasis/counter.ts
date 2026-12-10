// The number a Counter counts to. Kept apart from `pick.ts` (which re-exports it) because the fit
// rule needs it and the picker needs the fit rule.

export interface CounterParts {
	prefix: string;
	value: number;
	suffix: string;
}

const MAX_DIGITS = 9;
const TRAILING_MARKS = /[.,;:!?…]+$/;

/**
 * A word that is a number: digits, optionally grouped in threes by `.` or `,` (`1.000`), a prefix
 * of non-digits (`€`) and a rest (`%`, `+`). `2,5`, `2.5` and `1.0000` are not numbers here, and a
 * number of more than 9 digits is not either (precision, and `1e21` would print).
 */
export function parseCounter(text: string): { prefix: string; value: number; rest: string } | null {
	const word = text.normalize("NFC").trim().replace(TRAILING_MARKS, "");
	const match = /^(\D*)(\d+(?:[.,]\d+)*)(\D*)$/.exec(word);
	if (!match) return null;
	const [, prefix, number, rest] = match;
	if (/[.,]/.test(number) && !/^\d{1,3}(?:[.,]\d{3})+$/.test(number)) return null;
	const digits = number.replace(/[.,]/g, "");
	if (digits.length > MAX_DIGITS) return null;
	return { prefix, value: Number(digits), rest };
}

/**
 * The parts of a Counter's text from its words: the first is the number, the second (optional) its
 * label. The suffix is the number's own rest, or a space and the label. The capitals are the
 * drawing's, not this function's.
 */
export function counterParts(words: readonly string[]): CounterParts | null {
	const number = parseCounter(words[0] ?? "");
	if (!number) return null;
	const label = words[1];
	const suffix = number.rest !== "" ? number.rest : label ? ` ${label}` : "";
	return { prefix: number.prefix, value: number.value, suffix };
}
