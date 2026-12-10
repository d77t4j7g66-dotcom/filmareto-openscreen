// The words the captions pane marks as doubtful, so he looks at them first. Pure: the spell check
// and the script match are done elsewhere and handed in as sets.

import type { AxcutTranscript } from "../schema";
import { bareWord, flat } from "./greekText";

/** A word the transcriber was less sure of than this is a doubt. */
export const LOW_CONFIDENCE = 0.5;

/**
 * The words worth a second look, as `${assetId}:${wordId}`.
 *
 * A word is a doubt when the spell checker rejected it, when the transcriber's confidence in it is
 * below `LOW_CONFIDENCE`, or when the script nearly matched it (`nearMisses`, already in the same
 * key form).
 *
 * Never a doubt: a word whose flat form is one of his own (`ownWords`: the script's and the key
 * words'), a word with `source: "user"` (he fixed it, or the script did), a word he hid from the
 * captions, and a word that is only punctuation. What he decided is not for the checker to reopen.
 *
 * THE SPELL CHECK, for the caller. `misspelled` holds spellings, not flat forms: the dictionary
 * rejects «πρωτο» and accepts «πρώτο», and `flat` reads both as «πρωτο», so a set of flat forms
 * could not tell them apart. So ask the dictionary about `bareWord(word.text)` (the word as
 * written, tonos and case kept, punctuation off) through `checkSpelling`, and build `misspelled`
 * from the KEYS of its answer, unchanged. A word is matched when `misspelled` has its
 * `bareWord(text)`, exactly. `ownWords` stays flat forms (`flat()`): his own spelling wins
 * whatever case and tonos the transcript gave the word.
 */
export function captionDoubts(input: {
	transcripts: readonly AxcutTranscript[];
	misspelled: ReadonlySet<string>;
	nearMisses: ReadonlySet<string>;
	ownWords: ReadonlySet<string>;
}): Set<string> {
	const doubts = new Set<string>();
	for (const transcript of input.transcripts) {
		for (const word of transcript.words) {
			if (word.caption?.hidden || word.source === "user") continue;
			const form = flat(word.text);
			if (form === "" || input.ownWords.has(form)) continue;
			const key = `${transcript.assetId}:${word.id}`;
			const spelling = bareWord(word.text);
			if (
				(spelling !== "" && input.misspelled.has(spelling)) ||
				(word.confidence !== undefined && word.confidence < LOW_CONFIDENCE) ||
				input.nearMisses.has(key)
			) {
				doubts.add(key);
			}
		}
	}
	return doubts;
}
