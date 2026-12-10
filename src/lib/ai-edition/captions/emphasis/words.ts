// The words the emphasis picker scores: the Filmareto Captions plugin's `bare`, its list of power
// words and its `suggest()` scoring (rant_graphics.py), kept here as one table.

import { leansOnNext } from "../lines";

/** Lower case, no tonos or dialytika, and every ς read as σ (the plugin's `bare`). */
export function bareGreek(text: string): string {
	return text.normalize("NFD").replace(/[́̈]/g, "").normalize("NFC").toLowerCase().replace(/ς/g, "σ");
}

/** The letters, digits and `%'-` of a word, in `bareGreek` form: what the scoring reads. */
export function plainOf(text: string): string {
	return bareGreek(text.replace(/[^\p{L}\p{N}%'-]/gu, ""));
}

/** The plugin's power words, in `bareGreek` form. */
export const POWER: ReadonlySet<string> = new Set(
	`ποτέ πάντα κανείς κανένας καμία τίποτα όλοι όλα μόνο μόνος ακριβώς αμέσως τζάμπα δωρεάν λάθος λάθη
	μυστικό κόλπο πρώτο πρώτη τελευταίο τελευταία καλύτερο καλύτερη χειρότερο χειρότερη εύκολο εύκολα
	δύσκολο δύσκολα γρήγορα σημαντικό σημαντικότερο προσοχή στοπ τέλος διπλάσιο μισό εκατομμύρια
	χιλιάδες τεράστιο τεράστια απίστευτο απίστευτα τέλειο φανταστικό ζωή χρήματα λεφτά πελάτες
	αποτέλεσμα αποτελέσματα`
		.split(/\s+/)
		.map(bareGreek),
);

/** A Greek verb ending, on `plainOf` text: such a word is rarely the one to stress. */
export const VERB_END =
	/(ω|εισ|ει|ουμε|ετε|ειτε|ουν|ησα|ηκε|αμε|ατε|ανε|ηκα|ουσα|ται|νται|ηκαν|ησαν)$/;

export const INTENSIFIERS: ReadonlySet<string> = new Set(["πιο", "τοσο", "πολυ"]);
export const LATIN_WORD = /^[a-z][a-z'-]*$/;

/** Whether a word (as the transcript has it) can carry emphasis: it says something and is no number. */
export function isContentWord(raw: string): boolean {
	return plainOf(raw) !== "" && !leansOnNext(raw) && !/\d/.test(raw);
}

export interface WordScoreContext {
	/** The speech is Greek: a Latin word in it is a name or a term. */
	greek: boolean;
	endsSentence: boolean;
	repeated: boolean;
}

/** How much the word at `i` of `plain` (`plainOf` forms) deserves to stand out. */
export function wordScore(plain: readonly string[], i: number, context: WordScoreContext): number {
	const word = plain[i] ?? "";
	if (/\d/.test(word)) return 9;
	if (context.greek && LATIN_WORD.test(word)) return 6;
	const verb = VERB_END.test(word);
	const length = [...word].length;
	let score = 0;
	if (POWER.has(word)) score += 5;
	if (i > 0 && INTENSIFIERS.has(plain[i - 1]) && length > 3) score += 3;
	if (length >= 9 && !verb) score += 4;
	if (context.endsSentence && length >= 5 && !verb) score += 2;
	if (context.repeated && length >= 6) score += 1;
	return score;
}
