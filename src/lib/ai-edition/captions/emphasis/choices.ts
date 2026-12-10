// What the caption list offers for a line, or for a range of words: the look's kinds, each with the
// words it would take, or the reason it cannot. The list only draws it; the writes are `ops.ts`.

import type { EmphasisKind, Look } from "../../looks/model";
import { EMPHASIS_WORDS } from "./kinds";
import { bestWordIndex, kindAvailability, type PickWord, rangeForKind } from "./pick";

export interface EmphasisChoice {
	/** `"auto"`: the picker chooses the kind. */
	kind: EmphasisKind | "auto";
	/** The words it takes; null when it is not available. */
	range: { fromWordId: string; toWordId: string } | null;
	/** Why it is not available: the count (`min`, `max`) is the kind's own, whatever the reason. */
	disabled: null | { reason: "words" | "number" | "fit"; min: number; max: number };
}

/** The fit rule: a big kind that would keep too little of its size is greyed (`kindAvailability`). */
export interface EmphasisFit {
	look: Look;
	limit: number;
}

const rangeOf = (
	words: readonly PickWord[],
	from: number,
	to: number,
): { fromWordId: string; toWordId: string } => ({
	fromWordId: words[from].wordId,
	toWordId: words[to].wordId,
});

function unavailable(
	kind: EmphasisKind,
	reason: "words" | "number" | "fit",
): Pick<EmphasisChoice, "range" | "disabled"> {
	const [min, max] = EMPHASIS_WORDS[kind];
	return { range: null, disabled: { reason, min, max } };
}

/**
 * [auto, ...the look's kinds in its order] for a whole line. `auto` takes the counter's words when
 * the line has a number and the look allows a counter, else the best word. A kind takes what
 * `rangeForKind` gives; with none it is disabled with the reason `kindAvailability` gives on the whole
 * line. With `fit`, a kind whose words are too long for it is disabled with `"fit"`.
 */
export function rowEmphasisChoices(
	words: readonly PickWord[],
	kinds: readonly EmphasisKind[],
	fit?: EmphasisFit,
): EmphasisChoice[] {
	if (words.length === 0) return [];
	const counter = kinds.includes("counter") ? rangeForKind(words, "counter") : null;
	const best = bestWordIndex(words);
	const auto = counter ?? { from: best, to: best };
	const choices: EmphasisChoice[] = [
		{ kind: "auto", range: rangeOf(words, auto.from, auto.to), disabled: null },
	];
	for (const kind of kinds) {
		const span = rangeForKind(words, kind);
		if (!span) {
			// No counter range: the line has no number (whatever its length). Any other kind: the count.
			const whole = kindAvailability(words, kind);
			const reason = kind === "counter" ? "number" : whole.ok ? "words" : whole.reason;
			choices.push({ kind, ...unavailable(kind, reason) });
			continue;
		}
		const taken = kindAvailability(words.slice(span.from, span.to + 1), kind, fit);
		choices.push(
			taken.ok
				? { kind, range: rangeOf(words, span.from, span.to), disabled: null }
				: { kind, ...unavailable(kind, taken.reason) },
		);
	}
	return choices;
}

/**
 * The same list for words taken as they are (a selection, or a whole entry): every kind is enabled
 * when `kindAvailability` accepts the words, and `auto` always is.
 */
export function rangeEmphasisChoices(
	words: readonly PickWord[],
	kinds: readonly EmphasisKind[],
	fit?: EmphasisFit,
): EmphasisChoice[] {
	if (words.length === 0) return [];
	const range = rangeOf(words, 0, words.length - 1);
	const choices: EmphasisChoice[] = [{ kind: "auto", range, disabled: null }];
	for (const kind of kinds) {
		const taken = kindAvailability(words, kind, fit);
		choices.push(
			taken.ok ? { kind, range, disabled: null } : { kind, ...unavailable(kind, taken.reason) },
		);
	}
	return choices;
}
