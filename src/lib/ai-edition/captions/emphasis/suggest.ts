// Which words get emphasis, by the rules of the Filmareto Captions plugin (rant_graphics.py
// `suggest()` and `pick_roles()`): candidates scored, picked with a rhythm, then given a kind.
// Pure: words in, word ranges out. `suggestCaptionEmphasis` (ops.ts) applies it to a document.

import { type EmphasisKind, emphasisKindsOf, type Look } from "../../looks/model";
import { isBigKind } from "./kinds";
import { type PickWord, pickKind } from "./pick";
import {
	bareGreek,
	INTENSIFIERS,
	isContentWord,
	LATIN_WORD,
	plainOf,
	VERB_END,
	wordScore,
} from "./words";

export interface SuggestWord {
	wordId: string;
	text: string;
	startSec: number;
	endSec: number;
}

export interface SuggestInput {
	/** The asset's words that have text and are not hidden, in transcript order. */
	words: readonly SuggestWord[];
	/** For each word, the number of its caption line. */
	lineOf: readonly number[];
	/** The script box's key words. */
	keywords: readonly string[];
	/** Word ids Claude marked. */
	claudeKeys: ReadonlySet<string>;
	look: Look;
	limit: number;
	/** Kept entries, as word indexes. */
	taken: ReadonlyArray<{ from: number; to: number; kind: EmphasisKind }>;
}

export interface Suggestion {
	from: number;
	to: number;
	kind: EmphasisKind;
}

/** Two picked big ones are at least this far apart, in seconds. */
export const GAP_S = 6;
/** The most picks per minute of speech. */
export const PER_MIN = 8;
/** Key word in line stays this far from anything else, in seconds. */
export const INLINE_GAP_S = 2.5;
/** The fewest letters of a word that gets Key word in line on its own. */
export const INLINE_LETTERS = 8;
export const CLAUDE_KEY_SCORE = 8;
export const KEYWORD_SCORE = 10;

/** A score at or above this skips only the overlap check. */
const SURE_SCORE = 9;
const HOOK_WORDS = 14;
const SENTENCE_END = /[.!?…;]$/;
const CALLS_TO_ACTION: ReadonlySet<string> = new Set(
	["ακολούθησε", "κάνε", "εγγράψου", "σχολίασε", "κατέβασε"].map(bareGreek),
);

interface Range {
	from: number;
	to: number;
}

interface Candidate extends Range {
	score: number;
}

interface Pick extends Range {
	/** Fixed: a kept entry, the call to action, Key word in line. `null`: `pickKind` chooses. */
	kind: EmphasisKind | null;
	/** A kept entry: not suggested again, counts for the cap. */
	taken: boolean;
}

export function suggestEmphasis(input: SuggestInput): Suggestion[] {
	const { words, lineOf, look } = input;
	if (words.length === 0 || emphasisKindsOf(look).length === 0) return [];
	const lists = (kind: EmphasisKind): boolean => emphasisKindsOf(look).includes(kind);
	const plain = words.map((word) => plainOf(word.text));
	const greek = words.some((word) => /\p{Script=Greek}/u.test(word.text));
	const endsSentence = words.map((word) => SENTENCE_END.test(word.text.trim()));
	const counts = new Map<string, number>();
	for (const word of plain) counts.set(word, (counts.get(word) ?? 0) + 1);

	// ── candidates ──────────────────────────────────────────────────────────
	const byRange = new Map<string, Candidate>();
	const offer = (from: number, to: number, score: number): void => {
		if (score <= 0) return;
		const key = `${from}:${to}`;
		const known = byRange.get(key);
		if (!known || known.score < score) byRange.set(key, { from, to, score });
	};
	words.forEach((word, i) => {
		const digits = /\d/.test(word.text);
		if (!digits && !isContentWord(word.text)) return;
		const score = wordScore(plain, i, {
			greek,
			endsSentence: endsSentence[i],
			repeated: (counts.get(plain[i]) ?? 0) > 1,
		});
		let from = i;
		let to = i;
		if (digits) {
			const next = words[i + 1];
			if (next && !endsSentence[i] && isContentWord(next.text) && !VERB_END.test(plain[i + 1])) {
				to = i + 1;
			}
		} else if (greek && LATIN_WORD.test(plain[i])) {
			if (!endsSentence[i] && i + 1 < words.length && LATIN_WORD.test(plain[i + 1])) to = i + 1;
		} else if (i > 0 && INTENSIFIERS.has(plain[i - 1]) && [...plain[i]].length > 3) {
			from = i - 1;
		}
		offer(from, to, score);
		if (input.claudeKeys.has(word.wordId) && !digits) offer(i, i, CLAUDE_KEY_SCORE);
	});
	for (const keyword of input.keywords) {
		const parts = keyword.split(/\s+/).map(plainOf).filter(Boolean);
		if (parts.length === 0) continue;
		for (let i = 0; i + parts.length <= words.length; i++) {
			if (parts.every((part, k) => plain[i + k] === part)) {
				offer(i, i + parts.length - 1, KEYWORD_SCORE);
			}
		}
	}

	// ── what is picked, and the tests a candidate must pass ─────────────────
	const picks: Pick[] = input.taken.map(({ from, to, kind }) => ({ from, to, kind, taken: true }));
	const overlaps = (a: Range, b: Range): boolean => a.from <= b.to && b.from <= a.to;
	const free = (range: Range): boolean => !picks.some((pick) => overlaps(range, pick));
	/** The seconds between two ranges (negative when they overlap in time). */
	const apart = (range: Range, other: Range): number =>
		Math.max(
			words[range.from].startSec - words[other.to].endSec,
			words[other.from].startSec - words[range.to].endSec,
		);
	const linesOf = (range: Range): Set<number> => {
		const set = new Set<number>();
		for (let i = range.from; i <= range.to; i++) set.add(lineOf[i]);
		return set;
	};
	const sharesLine = (a: Range, b: Range): boolean => {
		const lines = linesOf(b);
		return [...linesOf(a)].some((line) => lines.has(line));
	};
	/** Only a big kind keeps the others away; a pick with no kind yet is taken to be big. */
	const isBig = (pick: Pick): boolean => pick.kind === null || isBigKind(pick.kind);

	const minutes = (words[words.length - 1].endSec - words[0].startSec) / 60;
	const cap = Math.max(1, Math.ceil(PER_MIN * minutes));
	const passes = (candidate: Candidate): boolean => {
		if (!free(candidate)) return false;
		if (candidate.score >= SURE_SCORE) return true;
		if (picks.length >= cap) return false;
		return picks.every(
			(pick) =>
				plain[pick.to] !== plain[candidate.to] &&
				!(isBig(pick) && apart(candidate, pick) < GAP_S) &&
				!sharesLine(candidate, pick),
		);
	};
	const add = (range: Range, kind: EmphasisKind | null): void => {
		picks.push({ from: range.from, to: range.to, kind, taken: false });
	};

	// The hook: the first sentence (up to HOOK_WORDS words) gets one at once.
	let hookEnd = 0;
	while (hookEnd < words.length - 1 && hookEnd < HOOK_WORDS - 1 && !endsSentence[hookEnd]) {
		hookEnd++;
	}
	const size = (c: Range): number => c.to - c.from;
	const better = (a: Candidate, b: Candidate): boolean =>
		a.score !== b.score
			? a.score > b.score
			: size(a) !== size(b)
				? size(a) > size(b)
				: a.from < b.from;
	let hook: Range | null = null;
	let hookCandidate: Candidate | null = null;
	for (const candidate of byRange.values()) {
		if (candidate.to > hookEnd || !free(candidate)) continue;
		if (hookCandidate === null || better(candidate, hookCandidate)) hookCandidate = candidate;
	}
	if (hookCandidate !== null) {
		hook = hookCandidate;
	} else {
		let longest = -1;
		for (let i = 0; i <= hookEnd; i++) {
			const length = [...plain[i]].length;
			if (isContentWord(words[i].text) && length > longest && free({ from: i, to: i })) {
				longest = length;
				hook = { from: i, to: i };
			}
		}
	}
	if (hook !== null && !picks.some((pick) => pick.taken && sharesLine(hook as Range, pick))) {
		add(hook, null);
	}

	const ordered = [...byRange.values()].sort((a, b) => b.score - a.score || a.from - b.from);
	for (const candidate of ordered) {
		if (passes(candidate)) add(candidate, null);
	}

	// The call to action, in the last line: one, and the gap does not apply. It is a Wide whatever
	// the fit: the spec's use of Wide, drawn smaller when the word is long.
	if (lists("wide")) {
		const last = Math.max(...lineOf);
		const at = words.findIndex((_, i) => lineOf[i] === last && CALLS_TO_ACTION.has(plain[i]));
		if (at >= 0) {
			const word = { from: at, to: at };
			const own = picks.find((pick) => !pick.taken && pick.from === at && pick.to === at);
			if (own) own.kind = "wide";
			else if (free(word)) add(word, "wide");
		}
	}

	// Key word in line: per sentence, its longest long word, away from everything else.
	if (lists("key-word")) {
		let start = 0;
		for (let i = 0; i < words.length; i++) {
			if (!endsSentence[i] && i < words.length - 1) continue;
			const options: number[] = [];
			for (let k = start; k <= i; k++) {
				if (isContentWord(words[k].text) && [...plain[k]].length >= INLINE_LETTERS) options.push(k);
			}
			options.sort((a, b) => [...plain[b]].length - [...plain[a]].length || a - b);
			const chosen = options.find(
				(k) =>
					free({ from: k, to: k }) &&
					picks.every((pick) => apart({ from: k, to: k }, pick) >= INLINE_GAP_S),
			);
			if (chosen !== undefined) add({ from: chosen, to: chosen }, "key-word");
			start = i + 1;
		}
	}

	// ── kinds, in order ─────────────────────────────────────────────────────
	picks.sort((a, b) => a.from - b.from);
	const used: Partial<Record<EmphasisKind, number>> = {};
	let previous: EmphasisKind | null = null;
	const out: Suggestion[] = [];
	for (const pick of picks) {
		let { from, to } = pick;
		let kind = pick.kind;
		if (!pick.taken) {
			const range: PickWord[] = words
				.slice(from, to + 1)
				.map(({ wordId, text }) => ({ wordId, text }));
			if (kind === null) {
				const picked = pickKind(range, { look, limit: input.limit, used, previous });
				kind = picked.kind;
				to = from + picked.to;
				from = from + picked.from;
			}
			out.push({ from, to, kind });
		}
		if (kind !== null) {
			used[kind] = (used[kind] ?? 0) + 1;
			previous = kind;
		}
	}
	return out;
}
