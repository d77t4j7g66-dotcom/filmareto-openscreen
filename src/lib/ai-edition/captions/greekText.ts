// Greek text comparison for the captions. No imports on purpose: `document/transcript.ts`
// and the caption modules both need it, and a module they would have to import each
// other through is a cycle.

/**
 * The form of a word two spellings of it share: what the caption code compares on, never
 * what it shows.
 *
 * Lower case, no tonos or dialytika (decomposed, then the combining marks dropped), every
 * final ς read as σ, no punctuation, and runs of white space made one space. So «Για»,
 * «ΓΙΑ» and «για» are one word, «Θεσσαλονίκη» is «ΘΕΣΣΑΛΟΝΙΚΗ», and «τέλος.» is «ΤΕΛΟΣ».
 *
 * The ς is replaced everywhere, not only at the end of a word: JS lower-cases a capital Σ
 * at the end of a word to ς on its own, so a capitalised word would otherwise differ from
 * the small one on that letter alone.
 */
export function flat(text: string): string {
	return text
		.normalize("NFD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/ς/g, "σ")
		.replace(/\p{P}/gu, "")
		.replace(/\s+/g, " ")
		.trim();
}

/**
 * A word as the spell check is asked about it: what he can read, with the punctuation taken
 * off. Where `flat` is for comparing, this is for asking a dictionary, so it keeps everything
 * the dictionary decides on: the case, the tonos and dialytika, the final ς. «Θεσαλονίκι,» is
 * «Θεσαλονίκι», and «πρωτο» stays unlike «πρώτο» (flat reads both as «πρωτο»).
 *
 * Kept: letters, combining marks, digits, the apostrophes ' and ’ (the elision of «σ'αγαπώ»,
 * «απ’»), the white space inside, and a hyphen inside a word. Dropped: any other mark, and a
 * hyphen or white space at either end. The classes are the Filmareto Captions plugin's.
 */
export function bareWord(text: string): string {
	return text.replace(/[^\p{L}\p{N}\p{M}'’\s-]/gu, "").replace(/^[\s-]+|[\s-]+$/g, "");
}
