// How the captions cut a transcript into lines: the Filmareto Captions plugin's line rules as a
// pure function. Words in, timed lines out; no store, no document, no I/O. The caption cues
// (`cues.ts`), the line list in the pane and anything else that has to agree on where a line
// ends all read the lines from here, so they cannot disagree.
//
// The rules, in the order they apply:
//   1. The user's own cut (`breakAfter`) and join (`noBreak`) beat everything else.
//   2. A run of words becomes a line when it is full (words or letters), when the speaker took
//      a breath, or when a sentence ends. A line never ends on a leaning word («για», «να»,
//      «το»…), on the first word of a name or of a fixed phrase, or between a word and a
//      «σου» that belongs to it: the word that does not belong there goes down to the next line.
//   3. A line too short to read joins its neighbour, unless the user cut it, or unless the two
//      would not fit together.
//   4. A line is on screen from its first word until the next line starts, and for at most
//      MAX_HOLD seconds after its own last word.

import type { AxcutWord } from "../schema";
import { flat } from "./greekText";

export interface LineWord {
	/** The transcript word this one came from; a multi-word fix shares it between its pieces. */
	wordId: string;
	text: string;
	startSec: number;
	endSec: number;
	/** The user's own cut after this word. */
	breakAfter?: boolean;
	/** The user's own join of this word to the next one. */
	noBreak?: boolean;
	/** The user's "captions up here": the line that starts at this word goes to the top. */
	up?: true;
	confidence?: number;
}

export interface LineOptions {
	maxWords: number;
	maxChars: number;
	/** A word that ends in . , ; : ! ? … ends its line. */
	breakAtPunctuation: boolean;
	/** The closing marks that stay on screen; the rest are dropped. «...» counts as «…». */
	keepPunctuation: string;
	upperCase: boolean;
	/** Names and fixed phrases that must not be split across two lines. */
	phrases: readonly string[];
}

export interface CaptionLine {
	startSec: number;
	endSec: number;
	text: string;
	words: LineWord[];
}

/** A breath this long (seconds) starts a new line, whatever the limits say. */
const PAUSE = 0.35;
/** A line shorter than this cannot be read: it joins the line beside it. */
const MIN_LINE = 0.45;
/** Two lines that start closer than this are really one. */
const VISIBLE = 0.1;
/** The longest a line stays up after its last word. */
const MAX_HOLD = 1.0;
/** Absorbs the float noise of times that were seconds / 1000 to begin with. */
const EPS = 1e-9;

/** Words that lean on the one after them. Compared through `flat`, so case and tonos do not matter. */
const LEANING_WORDS = new Set(
	`ο η το τη οι τα του της των τον την τους τις ένας μια μία ένα έναν ενός μιας
	στο στη στην στον στους στις στα στου στης στων σε από προς για με χωρίς μετά πριν κατά παρά αντί
	μέχρι ως έως δίχως και κι αλλά ή είτε ούτε μήτε ότι πως που όταν αφού επειδή γιατί αν εάν ενώ καθώς
	όπως όσο μήπως να θα ας μη μην δεν μου σου μας σας πιο πάρα κάθε όλο όλη όλα αυτό αυτή αυτός αυτά
	εκείνο εκείνη`
		.split(/\s+/)
		.map(flat),
);

/** These lean on the word before them («την άποψή σου») unless that word leans forward itself. */
const BOTH_WAYS = new Set(["μου", "σου", "μας", "σας"].map(flat));

/** The marks that end a clause. */
const CLAUSE_MARKS = ".,;:!?…";
/** The marks that end a sentence: what follows starts a new one. */
const SENTENCE_MARKS = ".!?…;";
/** The marks `showWord` takes off the front and back of a word. */
const EDGE_MARKS = `.,;:!?…«»"“”()[]`;

function tidy(text: string): string {
	// NFC also turns the Greek question mark (U+037E) into the ordinary semicolon.
	return text.normalize("NFC").trim();
}

function endsWithAnyOf(text: string, marks: string): boolean {
	const last = tidy(text).slice(-1);
	return last !== "" && marks.includes(last);
}

/** Whether the word leans on the one after it, going by its own spelling alone. */
export function leansOnNext(text: string): boolean {
	const raw = tidy(text);
	// A mark after the word already closes the thought.
	if (endsWithAnyOf(raw, CLAUSE_MARKS)) return false;
	// An elision («μ' αρέσει») is cut off from the word it belongs with.
	if (/['’]$/.test(raw)) return true;
	const key = flat(raw);
	return key !== "" && LEANING_WORDS.has(key);
}

/**
 * A word that can be half of a name: it starts with a capital and has small letters after it
 * («Κώστας»). A word in capitals only («ΣΗΜΕΡΑ», «Ο») says nothing about being a name, or a text
 * set in capitals would be one long name.
 */
function startsWithCapital(text: string): boolean {
	const word = tidy(text).replace(/^[^\p{L}\p{N}]+/u, "");
	const first = [...word][0];
	if (first === undefined || first === first.toLowerCase() || first !== first.toUpperCase()) {
		return false;
	}
	const letters = word.replace(/[^\p{L}]/gu, "");
	return letters !== letters.toUpperCase();
}

/** Marks the words a line may not end on, because they open a phrase or a name. */
function wordsGluedToNext(words: readonly LineWord[], phrases: readonly string[]): boolean[] {
	const glued = words.map(() => false);
	const keys = words.map((word) => flat(word.text));
	for (const phrase of phrases) {
		const parts = flat(phrase).split(" ");
		if (parts.length < 2) continue;
		for (let at = 0; at + parts.length <= keys.length; at++) {
			if (parts.every((part, k) => keys[at + k] === part)) {
				for (let k = 0; k < parts.length - 1; k++) glued[at + k] = true;
			}
		}
	}
	// «Effect Controls»: two capitals in a row are one name, unless the first is only the capital
	// a sentence starts with. A word that ends a sentence is never glued to the next one: this
	// deliberately differs from the plugin, whose rule glued «Θεσσαλονίκη.» to a following «Ο».
	for (let i = 0; i + 1 < words.length; i++) {
		const startsSentence = i === 0 || endsWithAnyOf(words[i - 1].text, SENTENCE_MARKS);
		if (
			!startsSentence &&
			!endsWithAnyOf(words[i].text, SENTENCE_MARKS) &&
			startsWithCapital(words[i].text) &&
			startsWithCapital(words[i + 1].text)
		) {
			glued[i] = true;
		}
	}
	return glued;
}

function keptMarks(keepPunctuation: string): Set<string> {
	const marks = tidy(keepPunctuation).replace(/\.{3}/g, "…");
	return new Set([...marks].filter((mark) => !/\s/.test(mark)));
}

/**
 * One word as it reads on screen: no quotes or brackets in front, and no closing marks except
 * the ones the look keeps. Marks inside the word («3.5») stay.
 */
export function showWord(text: string, keepPunctuation: string): string {
	const raw = tidy(text);
	let from = 0;
	let to = raw.length;
	while (from < to && EDGE_MARKS.includes(raw[from])) from++;
	while (to > from && EDGE_MARKS.includes(raw[to - 1])) to--;
	const body = raw.slice(from, to);
	if (!body) return "";
	const keep = keptMarks(keepPunctuation);
	const closing = raw.slice(to).replace(/\.{3,}/g, "…");
	return body + [...closing].filter((mark) => keep.has(mark)).join("");
}

function withoutTonos(text: string): string {
	// Only the tonos goes: the dialytika stays, as in «ΝΑΪ».
	return text
		.normalize("NFD")
		.replace(/\u0301/g, "")
		.normalize("NFC");
}

/**
 * One word as a line's text has it: `showWord`, then capitals without the tonos when the look is
 * in capitals. The engine builds every line's text from this, and a caller that lays a line's words
 * out one by one must use it too, or the words and the line's text would drift apart.
 */
export function shownWordText(
	text: string,
	options: Pick<LineOptions, "keepPunctuation" | "upperCase">,
): string {
	const shown = showWord(text, options.keepPunctuation);
	return options.upperCase ? withoutTonos(shown).toUpperCase() : shown;
}

/** A run of words that will become a line: words `first..last`, shown from `start` to `end`. */
interface Span {
	first: number;
	last: number;
	start: number;
	end: number;
}

export function buildCaptionLines(words: readonly LineWord[], options: LineOptions): CaptionLine[] {
	if (words.length === 0) return [];
	const { maxWords, maxChars } = options;

	const label = words.map((word) => shownWordText(word.text, options));
	const textOf = (first: number, last: number) =>
		label
			.slice(first, last + 1)
			.filter(Boolean)
			.join(" ");

	const leaning = words.map((word) => leansOnNext(word.text));
	const leansHere = words.map(
		(word, i) => leaning[i] && !(BOTH_WAYS.has(flat(word.text)) && i > 0 && !leaning[i - 1]),
	);
	const glued = wordsGluedToNext(words, options.phrases);
	const cannotEnd = (i: number) => leansHere[i] || glued[i];
	const cutAfter = (span: Span) => words[span.last].breakAfter === true;

	// 1. Walk the words, closing a line wherever the rules say it may end.
	const spans: Span[] = [];
	let from = 0;
	const close = (at: number, isFinal: boolean) => {
		let to = at;
		if (!isFinal) {
			// Words a line may not end on go down to the next one, unless he joined them to
			// the word before.
			while (to > from && !words[to - 1].noBreak && cannotEnd(to)) to--;
		}
		if (textOf(from, to)) {
			spans.push({ first: from, last: to, start: words[from].startSec, end: words[to].endSec });
		}
		from = to + 1;
	};

	for (let i = 0; i < words.length; i++) {
		const word = words[i];
		if (word.breakAfter) {
			close(i, true);
			continue;
		}
		const next = words[i + 1];
		if (!next) {
			close(i, true);
			continue;
		}
		if (word.noBreak) continue;

		const breath = next.startSec - word.endSec >= PAUSE - EPS;
		const full =
			i - from + 1 >= maxWords ||
			textOf(from, i).length >= maxChars ||
			textOf(from, i + 1).length > maxChars;
		const endsSentence = options.breakAtPunctuation && endsWithAnyOf(word.text, CLAUSE_MARKS);
		// Nothing but words that cannot end a line so far: the line runs on to the word they
		// lean on, past the limits if it has to.
		let stranded = true;
		for (let k = from; k <= i && stranded; k++) stranded = cannotEnd(k);
		// The limit fell just before a «σου» that belongs to this word, so it comes along.
		const owesEnclitic =
			!breath &&
			!endsWithAnyOf(word.text, CLAUSE_MARKS) &&
			!leansHere[i] &&
			BOTH_WAYS.has(flat(next.text));

		if ((breath || full || endsSentence) && !stranded && !owesEnclitic) close(i, false);
	}

	// 2. A line too short to read joins the line before it, or the one after it when it is the
	// first, as long as the two fit the limits and have no breath between them.
	const isShort = (span: Span) => span.end - span.start < MIN_LINE - EPS;
	const fitsOneLine = (a: Span, b: Span) =>
		b.last - a.first + 1 <= maxWords && textOf(a.first, b.last).length <= maxChars;
	const touching = (a: Span, b: Span) => b.start - a.end < PAUSE - EPS;

	const joined: Span[] = [];
	for (const span of spans) {
		const before = joined[joined.length - 1];
		if (
			before &&
			isShort(span) &&
			!cutAfter(before) &&
			!cutAfter(span) &&
			touching(before, span) &&
			fitsOneLine(before, span)
		) {
			before.last = span.last;
			before.end = span.end;
		} else {
			joined.push(span);
		}
	}
	while (
		joined.length > 1 &&
		isShort(joined[0]) &&
		!cutAfter(joined[0]) &&
		!cutAfter(joined[1]) &&
		touching(joined[0], joined[1]) &&
		fitsOneLine(joined[0], joined[1])
	) {
		joined[1].first = joined[0].first;
		joined[1].start = joined[0].start;
		joined.shift();
	}

	// 3. Time. A line that starts at the same moment as the one before has no time of its own,
	// and neither has one that starts less than VISIBLE after it: they become one line. The
	// exception is a line he cut: its neighbour waits VISIBLE and is seen after it.
	const placed: Span[] = [];
	for (let k = 0; k < joined.length; k++) {
		const span = joined[k];
		const before = placed[placed.length - 1];
		if (before && before.start >= span.start) {
			span.first = before.first;
			span.start = before.start;
			placed.pop();
		}
		const after = joined[k + 1];
		if (after && after.start - span.start < VISIBLE - EPS) {
			if (cutAfter(span) && after.end - span.start > 2 * VISIBLE) {
				after.start = span.start + VISIBLE;
			} else {
				after.first = span.first;
				after.start = Math.min(span.start, after.start);
				continue;
			}
		}
		span.end = Math.min(after ? after.start : Number.POSITIVE_INFINITY, span.end + MAX_HOLD);
		placed.push(span);
	}

	return placed.map((span) => ({
		startSec: span.start,
		endSec: span.end,
		text: textOf(span.first, span.last),
		words: words.slice(span.first, span.last + 1),
	}));
}

const round3 = (sec: number) => Math.round(sec * 1000) / 1000;

/** The weight of a piece when a word's time is shared out between its pieces: its letters. */
function lettersIn(piece: string): number {
	return Math.max(1, [...piece].filter((ch) => /[\p{L}\p{N}]/u.test(ch)).length);
}

function lineWordsOf(word: AxcutWord, pieces: string[]): LineWord[] {
	const weight = pieces.map(lettersIn);
	const total = weight.reduce((sum, w) => sum + w, 0);
	const span = word.endSec - word.startSec;
	let before = 0;
	return pieces.map((text, k) => {
		const isLast = k === pieces.length - 1;
		const startSec = k === 0 ? word.startSec : round3(word.startSec + (span * before) / total);
		before += weight[k];
		const endSec = isLast ? word.endSec : round3(word.startSec + (span * before) / total);
		const piece: LineWord = {
			wordId: word.id,
			text,
			startSec: Math.min(startSec, endSec),
			endSec,
		};
		// His cut comes after the whole word; his join holds the whole word to what follows.
		if (isLast && word.caption?.breakAfter) piece.breakAfter = true;
		if (word.caption?.noBreak) piece.noBreak = true;
		// A fixed word's pieces all carry it, so the first piece of a line says so too.
		if (word.caption?.up) piece.up = true;
		if (word.confidence !== undefined) piece.confidence = word.confidence;
		return piece;
	});
}

/**
 * The transcript's words as the captions see them: the ones he hid are left out (and his cut on
 * one moves back to the word before it, so only that line changes), and a word whose text was
 * fixed into several words becomes one LineWord for each, sharing the word's time by letters.
 */
export function displayWords(words: readonly AxcutWord[]): LineWord[] {
	const out: LineWord[] = [];
	for (const word of words) {
		const pieces = word.text.split(/\s+/).filter(Boolean);
		if (word.caption?.hidden || pieces.length === 0) {
			const previous = out[out.length - 1];
			if (word.caption?.breakAfter && previous) previous.breakAfter = true;
			continue;
		}
		out.push(...lineWordsOf(word, pieces));
	}
	return out;
}
