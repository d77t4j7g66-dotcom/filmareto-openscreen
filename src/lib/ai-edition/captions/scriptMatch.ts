// The script and key words box, the prompt it feeds, and the match that corrects the spelling
// of a transcript from the script. PURE: it reads words and returns a plan, and writes nothing.
//
// Layering: this module imports only schema types, `document/script`, `greekText` and `endMarks`. It must
// not import `document/transcript.ts`, which runs this match when a transcription lands
// (`applyTranscriptionResult`) and is imported by the caption edits that run it again from a
// button (`withScriptMatched`): a module they would both have to import each other through is a
// cycle. The plan is written by `applyScriptEdits`, over there.
//
// The script corrects SPELLING and nothing else. It never adds a word he did not say, never
// moves a word in time, never changes a word he wrote by hand, and says nothing about what he
// improvised: below the threshold it changes nothing at all.

import { scenesOf } from "../document/script";
import type { AxcutDocument, AxcutWord } from "../schema";
import { keepEndMarks } from "./endMarks";
import { flat } from "./greekText";

/** How alike a phrase must read before the script's spelling replaces what was heard. From the
 *  Filmareto Captions plugin, which measured it. */
export const SCRIPT_MATCH = 0.6;

/** From here a phrase that did not match is still worth showing: it is nearly the script. */
export const SCRIPT_NEAR_MISS = 0.45;

/** A script is read in order: a sentence is looked for in this many words after the last one that
 *  was found, which keeps a ten-minute take fast. */
const SEARCH_WORDS = 60;

/** A sentence of this many words or fewer says too little to be told from any word he said: a
 *  «Ναι.» he did not say reads 0.667 like the «και» next to it. */
const SHORT_SENTENCE_WORDS = 2;

/** So it is looked for only where it is due: starting among the first this many heard words after
 *  the last match, not among the next 60... */
const SHORT_SEARCH_WORDS = 3;

/** ...and it has to read this much like the script, not 0.6. */
const SHORT_SCRIPT_MATCH = 0.8;

/** The first and the last heard word of a window must read this much like the sentence's first and
 *  last word. A window that cleared 0.6 as a whole can still be shifted by a word he skipped, and the
 *  skip shows at the ends. */
const ANCHOR_MATCH = 0.5;

/** A comma-piece of more than this many words is a sentence, not a name. */
const KEYWORD_MAX_WORDS = 5;

/**
 * The longest script box text, in characters: a script of a long take, with room to spare. The box
 * takes no more than this, and `setCaptionScript` refuses more.
 */
export const CAPTION_SCRIPT_MAX = 30000;

const wordCount = (text: string): number => text.split(/\s+/).filter(Boolean).length;
const hasLetterOrDigit = (text: string): boolean => /[\p{L}\p{N}]/u.test(text);

// ─── the box ────────────────────────────────────────────────────────────────

/**
 * What was pasted into the box, split into the script and the key words.
 *
 * Line by line: a line is cut at its commas, and when any of those pieces is longer than a name
 * (more than 5 words) the WHOLE line is script, commas and all. Otherwise its pieces are key
 * words, trimmed, in order. The script is its lines joined by a newline.
 */
export function splitScriptBox(text: string): { script: string; keywords: string[] } {
	const scriptLines: string[] = [];
	const keywords: string[] = [];
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line) continue;
		const pieces = line.split(",").map((piece) => piece.trim());
		if (pieces.some((piece) => wordCount(piece) > KEYWORD_MAX_WORDS)) {
			scriptLines.push(line);
			continue;
		}
		for (const piece of pieces) {
			if (hasLetterOrDigit(piece)) keywords.push(piece);
		}
	}
	return { script: scriptLines.join("\n"), keywords };
}

/**
 * Everything the project says he will say: the teleprompter's scenes, then the script part of
 * the box, one per line. The key words are not in it: they spell nothing out. A scene with
 * nothing written yet adds nothing (its name is not something he says).
 */
export function scriptTextOf(document: AxcutDocument): string {
	const scenes = scenesOf(document)
		.map((scene) => scene.text.trim())
		.filter(Boolean);
	const { script } = splitScriptBox(document.project.captionScript ?? "");
	return [...scenes, script].filter(Boolean).join("\n");
}

/**
 * The words he owns, as `flat` forms: every word of the script, every key word, and each key word
 * whole (one transcript word can hold «Κοσμο ντάτα»). None of them is ever a doubt
 * (`captionDoubts`). `scriptText` is {@link scriptTextOf} of the project and `captionScript` the
 * text of its box.
 */
export function ownWordsOf(scriptText: string, captionScript: string): Set<string> {
	const own = new Set<string>();
	const add = (text: string) => {
		const form = flat(text);
		if (form !== "") own.add(form);
	};
	for (const token of scriptText.split(/\s+/)) add(token);
	for (const keyword of splitScriptBox(captionScript).keywords) {
		add(keyword);
		for (const token of keyword.split(/\s+/)) add(token);
	}
	return own;
}

/** The English terms of a script: what Whisper gets wrong most, and all a prompt has room for. */
const LATIN_WORD = /[A-Za-z][A-Za-z0-9-]+/g;

/**
 * The names and terms Whisper is told to expect: the project's own list first, then the box's key
 * words, then the Latin-letter words of the script, each once (whatever its case: the first
 * spelling stands), cut to `maxChars`. `undefined` when there is nothing to say.
 *
 * Whisper reads at most the last 223 tokens of its prompt, so the cut keeps the start: what
 * the user listed himself outranks what was found in a script.
 */
export function transcriptionPrompt(document: AxcutDocument, maxChars = 600): string | undefined {
	const vocabulary = (document.project.vocabulary ?? "").split(/[,\n]/);
	const { keywords } = splitScriptBox(document.project.captionScript ?? "");
	const latin = scriptTextOf(document).match(LATIN_WORD) ?? [];
	const seen = new Set<string>();
	const terms: string[] = [];
	for (const raw of [...vocabulary, ...keywords, ...latin]) {
		const term = raw.trim();
		const key = term.toLowerCase();
		if (!term || seen.has(key)) continue;
		seen.add(key);
		terms.push(term);
	}
	const prompt = terms.join(", ").slice(0, maxChars);
	return prompt === "" ? undefined : prompt;
}

// ─── similarity ─────────────────────────────────────────────────────────────

/**
 * The edit distance of two strings, or a number above `limit` as soon as it is certain the
 * distance is above it: a phrase that cannot be the one needs no exact score. Two rows, over
 * UTF-16 units: `flat()` has left nothing a unit cannot say.
 */
function editDistance(a: string, b: string, limit = Number.POSITIVE_INFINITY): number {
	if (a === b) return 0;
	if (a.length === 0) return b.length;
	if (b.length === 0) return a.length;
	if (Math.abs(a.length - b.length) > limit) return limit + 1;
	let previous = new Int32Array(b.length + 1);
	let current = new Int32Array(b.length + 1);
	for (let j = 0; j <= b.length; j++) previous[j] = j;
	for (let i = 1; i <= a.length; i++) {
		current[0] = i;
		const unit = a.charCodeAt(i - 1);
		let rowMinimum = i;
		for (let j = 1; j <= b.length; j++) {
			let best = (previous[j - 1] ?? 0) + (unit === b.charCodeAt(j - 1) ? 0 : 1);
			const above = (previous[j] ?? 0) + 1;
			if (above < best) best = above;
			const left = (current[j - 1] ?? 0) + 1;
			if (left < best) best = left;
			current[j] = best;
			if (best < rowMinimum) rowMinimum = best;
		}
		// No path to the corner can cost less than the cheapest cell of a row.
		if (rowMinimum > limit) return limit + 1;
		[previous, current] = [current, previous];
	}
	return previous[b.length] ?? 0;
}

/** {@link similarity} of two texts that are `flat()` already. */
function flatSimilarity(a: string, b: string): number {
	const longest = Math.max(a.length, b.length);
	// Written as (longest - distance) / longest, not 1 - distance / longest: 9 / 20 is the double
	// 0.45 exactly, where 1 - 11 / 20 falls just under it.
	return longest === 0 ? 1 : (longest - editDistance(a, b)) / longest;
}

/**
 * How alike two texts read: 1 minus the edit distance over the length of the longer, on their
 * `flat()` forms, so case, tonos and punctuation do not count. 1 is the same text, 0 shares
 * nothing.
 */
export function similarity(a: string, b: string): number {
	return flatSimilarity(flat(a), flat(b));
}

// ─── the match ──────────────────────────────────────────────────────────────

/** A stretch of heard words read against a sentence: where it starts, how many words, how alike,
 *  and which of them (an index into all the words, -1 for none) the script has no word for. */
interface Window {
	score: number;
	start: number;
	length: number;
	extra: number;
}

/** A word the match writes: its new text, or `""` to leave it out of the captions. */
export interface ScriptEdit {
	wordId: string;
	text: string;
}

/**
 * Sentences end at `. ! ? ; …` (and the closing marks after them) when white space follows, so a
 * dot inside a word («whisper.cpp», «2.5») is not an end; and at a line break, since a scene or a
 * line of the box need not end with a mark.
 */
const SENTENCE_END = /(?<=[.!?;…][)"'»”’]*)\s+|\n/u;

/**
 * A sentence of more than this many tokens is matched in chunks. The cost of reading a sentence
 * grows with the square of its length (every window is a whole-sentence edit distance), so a script
 * with no full stops, or one very long sentence, would hold the main thread for seconds.
 */
const CHUNK_TOKENS = 40;

/** A token that ends a clause: a comma or a semicolon, with any closing quote or bracket after it. */
const CLAUSE_END = /[,;][)"'»”’]*$/u;

/** Cut a run of tokens into equal parts of at most {@link CHUNK_TOKENS}. */
function splitByCount(tokens: string[]): string[][] {
	if (tokens.length <= CHUNK_TOKENS) return [tokens];
	const parts = Math.ceil(tokens.length / CHUNK_TOKENS);
	const size = Math.ceil(tokens.length / parts);
	return Array.from({ length: parts }, (_, part) => tokens.slice(part * size, (part + 1) * size));
}

/**
 * A sentence as the chunks it is matched in: itself when it is {@link CHUNK_TOKENS} tokens or
 * fewer. A longer one is cut after its commas and semicolons first, the clauses that are still too
 * long are cut by count (in equal parts), and neighbouring pieces are put back together up to the
 * limit, so a long sentence of short clauses does not become a hundred tiny ones.
 *
 * No chunk of two tokens or fewer is left over: it would be matched as a short sentence (a start
 * among the first 3 heard words, a score of 0.8), which says too little about a piece of a long one.
 * It goes with its neighbour, and the chunk may then run a token or two over the limit.
 */
function chunksOf(tokens: string[]): string[][] {
	if (tokens.length <= CHUNK_TOKENS) return [tokens];
	const clauses: string[][] = [];
	let from = 0;
	tokens.forEach((token, index) => {
		if (CLAUSE_END.test(token) || index === tokens.length - 1) {
			clauses.push(tokens.slice(from, index + 1));
			from = index + 1;
		}
	});
	const chunks: string[][] = [];
	for (const piece of clauses.flatMap(splitByCount)) {
		const last = chunks[chunks.length - 1];
		if (last && last.length + piece.length <= CHUNK_TOKENS) last.push(...piece);
		else chunks.push([...piece]);
	}
	for (let at = chunks.length - 1; at >= 0 && chunks.length > 1; at--) {
		const chunk = chunks[at];
		if (!chunk || chunk.length > SHORT_SENTENCE_WORDS) continue;
		const into = chunks[at === 0 ? 1 : at - 1];
		if (!into) continue;
		if (at === 0) into.unshift(...chunk);
		else into.push(...chunk);
		chunks.splice(at, 1);
	}
	return chunks;
}

/**
 * What he says in each sentence, token by token, marks as written. A dash is not a word. A sentence
 * of more than {@link CHUNK_TOKENS} tokens comes as several (see {@link chunksOf}).
 */
function sentencesOf(script: string): string[][] {
	return script
		.split(SENTENCE_END)
		.map((sentence) => sentence.split(/\s+/).filter((token) => flat(token) !== ""))
		.filter((tokens) => tokens.length > 0)
		.flatMap(chunksOf);
}

/**
 * The marks around a word are not its spelling, and neither is how its accents are encoded: «ί» as
 * one letter or as a letter and a combining accent is one spelling.
 */
const edgeMarks = /^\p{P}+|\p{P}+$/gu;
const spelling = (text: string): string => text.normalize("NFC").trim().replace(edgeMarks, "");

/** His own words, and the ones nobody said, are never the script's to change. */
function isProtected(word: AxcutWord): boolean {
	return word.source === "synth" || (word.source === "user" && word.fix === undefined);
}

/**
 * Which of these heard words is the one the script has no word for: the one that least resembles
 * ANY of its tokens. Of two that resemble them equally little it is the later, as `fixCaptionWords`
 * leaves out the last when a line is typed shorter.
 */
function extraWord(heard: readonly string[], tokens: readonly string[]): number {
	let extra = 0;
	let least = Number.POSITIVE_INFINITY;
	heard.forEach((word, index) => {
		let closest = 0;
		for (const token of tokens) {
			const score = flatSimilarity(word, token);
			if (score > closest) closest = score;
		}
		if (closest <= least) {
			least = closest;
			extra = index;
		}
	});
	return extra;
}

const GREEK_LETTER = /\p{Script=Greek}/u;
const LATIN_LETTER = /\p{Script=Latin}/u;

/** Which alphabet a `flat()` word is written in, when it is only one of the two. */
function alphabetOf(text: string): "greek" | "latin" | undefined {
	const greek = GREEK_LETTER.test(text);
	const latin = LATIN_LETTER.test(text);
	if (greek && !latin) return "greek";
	if (latin && !greek) return "latin";
	return undefined;
}

/**
 * Whether a heard word can stand where the script has this one, at an end of a sentence. The two
 * must read at least 0.5 alike, except that a word heard in Greek letters for one the script writes
 * in Latin ones (or the other way round: «κοσμοντάτα» for «Cosmodata») passes, since `flat()` cannot
 * score a transliterated name.
 */
function anchorHolds(heard: string, token: string): boolean {
	const heardAlphabet = alphabetOf(heard);
	const tokenAlphabet = alphabetOf(token);
	if (heardAlphabet && tokenAlphabet && heardAlphabet !== tokenAlphabet) return true;
	return flatSimilarity(heard, token) >= ANCHOR_MATCH;
}

/**
 * Whether the two ends of a window read like the two ends of the sentence: the first heard word
 * against the first script word and the last against the last, once the word the script has no word
 * for (`extra`, -1 for none) is taken out. A word he skipped in the middle of a sentence shifts every
 * word after it by one, and the window then ends one word into the next sentence, where the last
 * pair no longer fits.
 */
function endsHold(
	heardFlat: readonly string[],
	tokensFlat: readonly string[],
	start: number,
	length: number,
	extra: number,
): boolean {
	let first = start;
	let last = start + length - 1;
	if (first === extra) first += 1;
	if (last === extra) last -= 1;
	return (
		anchorHolds(heardFlat[first] ?? "", tokensFlat[0] ?? "") &&
		anchorHolds(heardFlat[last] ?? "", tokensFlat[tokensFlat.length - 1] ?? "")
	);
}

/**
 * Plan the corrections a script makes to a transcript's spelling.
 *
 * The match edits the user's transcript on every transcription, so it is conservative: when he
 * departs from the script, the words are left alone.
 *
 * The script is read in order, one sentence at a time. A sentence of more than 40 words is read
 * in chunks, cut after its commas and semicolons and then by count (`chunksOf`), each matched as
 * a sentence of its own: the cost of a sentence grows with the square of its length. For a sentence of n words the heard words
 * are tried in windows of n and n + 1 (never fewer: the script must not add a word he did not
 * say), starting no more than 60 words after the last window that matched, and each is scored
 * with {@link similarity} on its joined text. The best one is the sentence when
 *
 * - it scores 0.6 or more, and
 * - its two ends hold: the first heard word against the first script word, and the last against
 *   the last (with the extra word of a window of n + 1 taken out), each read at least 0.5 alike,
 *   unless one is written in Greek letters and the other in Latin ones (a name: it cannot be scored).
 *
 * A sentence of one or two words may only start among the first 3 heard words after the last
 * match, and must score 0.8 or more. Then:
 *
 * - a window of n words takes the sentence's words one for one;
 * - a window of n + 1 has one word the script has no word for, which is hidden (`text: ""`), and
 *   the others take the sentence's words in order.
 *
 * A heard word that already spells its script word the same, ignoring the marks around it, is
 * left alone, and that is exact: «premiere» for «Premiere» is a correction. A word of the user's
 * own (`source: "user"` with no `fix`) keeps its place in the window and is never changed or hidden;
 * one the script fixed earlier may be fixed again. The replacement is the script's word as
 * written, marks and all; when the script's word has no mark at its end, the end marks of the
 * heard word stay (`keepEndMarks`: the same rule as a word retyped in the caption list).
 *
 * A sentence of three words or more that finds no such window changes nothing, and when its
 * best window scored 0.45 or more (the sentence it nearly is, or it is one with its ends off) the
 * words of that window are returned in `nearMisses` (ids), minus any that a later sentence matched.
 * A shorter sentence says too little for a doubt and returns none. Only a match claims words and
 * moves the search on, so a word is never given to two sentences.
 *
 * Words are read in the order given. Nothing is added, removed or retimed.
 */
export function planScriptMatch(
	words: readonly AxcutWord[],
	script: string,
): { edits: ScriptEdit[]; nearMisses: string[] } {
	const edits: ScriptEdit[] = [];
	const sentences = sentencesOf(script);
	if (sentences.length === 0 || words.length === 0) return { edits, nearMisses: [] };

	// `flat()` once per word: a window is built a hundred times, and a word is in many of them.
	const heardFlat = words.map((word) => flat(word.text));
	const claimed = new Set<number>();
	const nearMissed: number[] = [];
	let cursor = 0;

	for (const tokens of sentences) {
		if (cursor >= words.length) break;
		const short = tokens.length <= SHORT_SENTENCE_WORDS;
		const tokensFlat = tokens.map((token) => flat(token));
		const target = tokensFlat.join(" ");
		// The best window whose ends hold, and the best window at all (for the doubt list).
		let fits: Window | undefined;
		let closest: Window | undefined;

		const lastStart = Math.min(cursor + (short ? SHORT_SEARCH_WORDS : SEARCH_WORDS), words.length);
		search: for (let start = cursor; start < lastStart; start++) {
			for (const length of [tokens.length, tokens.length + 1]) {
				if (start + length > words.length) continue;
				const window = heardFlat
					.slice(start, start + length)
					.filter((text) => text !== "")
					.join(" ");
				const longest = Math.max(window.length, target.length);
				// Only a window that can beat the best so far, and reach the near-miss line, is worth
				// scoring exactly: this is what keeps a long take quick.
				const floor = fits ? fits.score : SCRIPT_NEAR_MISS;
				const limit = Math.floor((1 - floor) * longest) + 1;
				const score = (longest - editDistance(window, target, limit)) / longest;
				if (score < SCRIPT_NEAR_MISS) continue;
				if (!closest || score > closest.score) closest = { score, start, length, extra: -1 };
				// An earlier window wins a tie, and a window of n words one of n + 1.
				if (fits && score <= fits.score) continue;
				const extra =
					length > tokens.length
						? start + extraWord(heardFlat.slice(start, start + length), tokensFlat)
						: -1;
				if (!endsHold(heardFlat, tokensFlat, start, length, extra)) continue;
				fits = { score, start, length, extra };
				// Nothing beats the same text.
				if (score === 1) break search;
			}
		}

		if (!fits || fits.score < (short ? SHORT_SCRIPT_MATCH : SCRIPT_MATCH)) {
			if (!short && closest) {
				for (let index = closest.start; index < closest.start + closest.length; index++) {
					nearMissed.push(index);
				}
			}
			continue;
		}

		const end = fits.start + fits.length;
		let slot = 0;
		for (let index = fits.start; index < end; index++) {
			claimed.add(index);
			const word = words[index];
			if (!word || isProtected(word)) {
				if (index !== fits.extra) slot++;
				continue;
			}
			if (index === fits.extra) {
				if (word.caption?.hidden !== true) edits.push({ wordId: word.id, text: "" });
				continue;
			}
			const token = tokens[slot++];
			if (token !== undefined && spelling(word.text) !== spelling(token)) {
				// The script's word as written; when it has no mark at its end, the heard word keeps the
				// one it had (the mark that ends the sentence is what the line rules read).
				edits.push({ wordId: word.id, text: keepEndMarks(token, word.text) });
			}
		}
		cursor = end;
	}

	const nearMisses: string[] = [];
	const listed = new Set<number>();
	for (const index of nearMissed) {
		const word = words[index];
		if (!word || claimed.has(index) || listed.has(index)) continue;
		listed.add(index);
		nearMisses.push(word.id);
	}
	return { edits, nearMisses };
}
