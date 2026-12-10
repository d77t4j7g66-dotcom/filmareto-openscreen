// The marks that end a sentence or a clause, and what to do with them when a word is respelled.
// No imports on purpose, like `greekText.ts`: the caption list (a word retyped) and the script match
// (a word spelled from the script) both use it, and `scriptMatch.ts` must not import the modules that
// import it back.

/** The marks that end a sentence or a clause. A closing quote or bracket is not one. */
const END_MARKS = new Set([".", ",", ";", ":", "!", "?", "…"]);

/** The run of end marks a text finishes with, as written ("" when it ends in anything else). */
export function endMarksOf(text: string): string {
	let start = text.length;
	while (start > 0 && END_MARKS.has(text[start - 1] ?? "")) start -= 1;
	return text.slice(start);
}

/**
 * What a word respelled as `typed` should say, given the text it had (`original`): the typed text,
 * and the end marks of the original when the typed one has none.
 *
 * A word is respelled to fix its letters, and the line rules read the mark that ends the sentence:
 * without it the line would run on across the sentence end. A typed text that ends in a mark is
 * used as typed, so the mark can be changed or replaced; an empty one stays empty (it hides the
 * word). Only the END counts, so for a text of several words the whole text is looked at, and
 * punctuation in front is left as typed. To take a mark away, edit the word in the Transcript
 * pane.
 */
export function keepEndMarks(typed: string, original: string): string {
	const text = typed.trim();
	if (text === "" || endMarksOf(text) !== "") return typed;
	return `${text}${endMarksOf(original.trim())}`;
}
