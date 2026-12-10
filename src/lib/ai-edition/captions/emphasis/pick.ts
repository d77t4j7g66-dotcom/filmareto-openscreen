// Which kind a stretch of words gets, and which words a kind takes: the picker of the plugin
// (rant_graphics.py `suggest()`), with the spec's fit rule.

import { type EmphasisKind, emphasisKindsOf, type Look } from "../../looks/model";
import { type CounterParts, counterParts, parseCounter } from "./counter";
import { kindFit } from "./fit";
import { EMPHASIS_WORDS, FIT_MIN, isBigKind } from "./kinds";
import { isContentWord, plainOf, VERB_END, wordScore } from "./words";

export { type CounterParts, counterParts, parseCounter };

/** A word as the transcript has it. */
export interface PickWord {
	wordId: string;
	text: string;
}

const SENTENCE_END = /[.!?…;]$/;

/**
 * Whether the words may take the kind. With `fit`, a big kind whose text would keep less than
 * `FIT_MIN` of its size is `"fit"` ("Too long for this kind"): the row menu greys it; the tools
 * still take it (it is then drawn at that smaller size, under the subtitle's if it must: a line
 * always fits on one line). Greying, picking and drawing share one measure, `kindFit`.
 */
export function kindAvailability(
	words: readonly PickWord[],
	kind: EmphasisKind,
	fit?: { look: Look; limit: number },
): { ok: true } | { ok: false; reason: "words" | "number" | "fit" } {
	const [min, max] = EMPHASIS_WORDS[kind];
	if (words.length < min || words.length > max) return { ok: false, reason: "words" };
	if (kind === "counter" && parseCounter(words[0].text) === null) {
		return { ok: false, reason: "number" };
	}
	if (fit && isBigKind(kind)) {
		const value = kindFit(
			kind,
			words.map((word) => word.text),
			fit.look,
			fit.limit,
		);
		if (value < FIT_MIN) return { ok: false, reason: "fit" };
	}
	return { ok: true };
}

/** The index of the word that deserves to stand out: highest score, then the longer word, then the first. */
export function bestWordIndex(words: readonly PickWord[]): number {
	if (words.length === 0) return 0;
	const plain = words.map((word) => plainOf(word.text));
	const counts = new Map<string, number>();
	for (const word of plain) counts.set(word, (counts.get(word) ?? 0) + 1);
	const greek = words.some((word) => /\p{Script=Greek}/u.test(word.text));
	let best = 0;
	let bestScore = Number.NEGATIVE_INFINITY;
	let bestLength = -1;
	plain.forEach((word, i) => {
		const score = wordScore(plain, i, {
			greek,
			endsSentence: SENTENCE_END.test(words[i].text.trim()),
			repeated: (counts.get(word) ?? 0) > 1,
		});
		const length = [...word].length;
		if (score > bestScore || (score === bestScore && length > bestLength)) {
			best = i;
			bestScore = score;
			bestLength = length;
		}
	});
	return best;
}

/** The words a kind takes out of a line (the whole-line choice), or null when it takes none. */
export function rangeForKind(
	words: readonly PickWord[],
	kind: EmphasisKind,
): { from: number; to: number } | null {
	if (words.length === 0) return null;
	if (kind === "box") {
		const [min, max] = EMPHASIS_WORDS.box;
		return words.length >= min && words.length <= max ? { from: 0, to: words.length - 1 } : null;
	}
	if (kind === "counter") {
		const at = words.findIndex((word) => parseCounter(word.text) !== null);
		if (at < 0) return null;
		const label = words[at + 1];
		const takesLabel =
			label !== undefined &&
			isContentWord(label.text) &&
			!VERB_END.test(plainOf(label.text)) &&
			!SENTENCE_END.test(words[at].text.trim());
		return { from: at, to: takesLabel ? at + 1 : at };
	}
	const best = bestWordIndex(words);
	return { from: best, to: best };
}

export interface PickContext {
	look: Look;
	/** The width a lockup may have: `limitUnits`. */
	limit: number;
	/** How often each kind is already used in the document. */
	used: Readonly<Partial<Record<EmphasisKind, number>>>;
	/** The kind of the entry before this one, in time. */
	previous: EmphasisKind | null;
}

/**
 * The kind for these words. Candidates: the look's big kinds (in its order) that take the words
 * and keep at least `FIT_MIN` of their size. Counter first when it is one; else the kinds sorted by
 * not being the previous one, least used, best fit, the look's order. None: Key word in line on the
 * best word, even for a look that does not list it.
 */
export function pickKind(
	words: readonly PickWord[],
	context: PickContext,
): { kind: EmphasisKind; from: number; to: number } {
	const raw = words.map((word) => word.text);
	const whole = { from: 0, to: words.length - 1 };
	const candidates = emphasisKindsOf(context.look)
		.filter(isBigKind)
		.map((kind, position) => ({
			kind,
			position,
			fit: kindFit(kind, raw, context.look, context.limit),
		}))
		.filter((entry) => entry.fit >= FIT_MIN && kindAvailability(words, entry.kind).ok === true);
	if (candidates.some((entry) => entry.kind === "counter")) return { kind: "counter", ...whole };
	candidates.sort(
		(a, b) =>
			Number(a.kind === context.previous) - Number(b.kind === context.previous) ||
			(context.used[a.kind] ?? 0) - (context.used[b.kind] ?? 0) ||
			b.fit - a.fit ||
			a.position - b.position,
	);
	if (candidates.length > 0) return { kind: candidates[0].kind, ...whole };
	const best = bestWordIndex(words);
	return { kind: "key-word", from: best, to: best };
}
