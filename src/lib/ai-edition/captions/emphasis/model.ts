// The emphasis entry on a transcript: a range of words that gets another caption graphic.
//
// The schema stores the list as `unknown[]` (`transcripts[].emphasis`), so one bad entry never
// refuses a file. Everything that reads it goes through `readEmphasis`, which validates, clamps and
// normalises: what comes out is always well formed, and what is wrong is dropped, not repaired.

import { EMPHASIS_KINDS, type EmphasisKind } from "../../looks/model";
import type { AxcutTranscript } from "../../schema";

export interface EmphasisEntry {
	id: string;
	fromWordId: string;
	toWordId: string;
	/** A kind of the look. A kind this build does not know is kept (a newer build may), not drawn. */
	kind: string;
	/** Replaces the big words' text when drawn. No UI edits it. */
	text?: string;
	/** Claude's suggestion, not yet kept: never drawn. */
	suggested: boolean;
}

export const EMPHASIS_ENTRIES_MAX = 500;
export const EMPHASIS_ID_MAX = 64;
export const EMPHASIS_KIND_MAX = 32;
export const EMPHASIS_TEXT_MAX = 120;

interface Candidate {
	entry: EmphasisEntry;
	from: number;
	to: number;
}

/**
 * The entries of a transcript that are well formed, sorted by the position of their first word.
 * An entry is dropped when its id, words or kind are not what they must be, when its id repeats
 * (the first stays), when its words are not in the transcript or run backwards, or when it shares a
 * word with an entry that starts earlier. At most {@link EMPHASIS_ENTRIES_MAX} stay.
 */
export function readEmphasis(
	transcript: Pick<AxcutTranscript, "words" | "emphasis">,
): EmphasisEntry[] {
	const stored: unknown = transcript.emphasis;
	if (!Array.isArray(stored) || stored.length === 0) return [];
	const position = new Map<string, number>();
	transcript.words.forEach((word, index) => {
		if (!position.has(word.id)) position.set(word.id, index);
	});
	const seenIds = new Set<string>();
	const candidates: Candidate[] = [];
	for (const raw of stored) {
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
		const { id, fromWordId, toWordId, kind, text, suggested } = raw as Record<string, unknown>;
		if (typeof id !== "string" || id.length === 0 || id.length > EMPHASIS_ID_MAX) continue;
		if (typeof fromWordId !== "string" || typeof toWordId !== "string") continue;
		if (typeof kind !== "string" || kind.length === 0 || kind.length > EMPHASIS_KIND_MAX) continue;
		const from = position.get(fromWordId);
		const to = position.get(toWordId);
		if (from === undefined || to === undefined || from > to) continue;
		if (seenIds.has(id)) continue;
		seenIds.add(id);
		const entry: EmphasisEntry = { id, fromWordId, toWordId, kind, suggested: suggested === true };
		if (typeof text === "string") {
			const clean = text.trim().slice(0, EMPHASIS_TEXT_MAX);
			if (clean.length > 0) entry.text = clean;
		}
		candidates.push({ entry, from, to });
	}
	// Array.prototype.sort is stable: entries that start on the same word keep their stored order.
	candidates.sort((a, b) => a.from - b.from);
	const kept: EmphasisEntry[] = [];
	let lastTo = -1;
	for (const candidate of candidates) {
		if (candidate.from <= lastTo) continue;
		kept.push(candidate.entry);
		lastTo = candidate.to;
		if (kept.length === EMPHASIS_ENTRIES_MAX) break;
	}
	return kept;
}

/** The transcript carrying these entries; `[]` removes the key. A new object, `transcript` is untouched. */
export function withEmphasis(
	transcript: AxcutTranscript,
	entries: readonly EmphasisEntry[],
): AxcutTranscript {
	const { emphasis: _previous, ...rest } = transcript;
	return entries.length === 0
		? rest
		: { ...rest, emphasis: entries.map((entry) => ({ ...entry })) };
}

/** The ids of the words from `fromWordId` to `toWordId`, in transcript order, both included. */
export function entryWordIds(
	transcript: Pick<AxcutTranscript, "words">,
	entry: Pick<EmphasisEntry, "fromWordId" | "toWordId">,
): string[] {
	const from = transcript.words.findIndex((word) => word.id === entry.fromWordId);
	const to = transcript.words.findIndex((word) => word.id === entry.toWordId);
	if (from === -1 || to === -1 || from > to) return [];
	return transcript.words.slice(from, to + 1).map((word) => word.id);
}

/** `emph_<n>`, n one past the highest number in use; `emph_1` when there is none. */
export function nextEmphasisId(entries: readonly EmphasisEntry[]): string {
	let max = 0;
	for (const { id } of entries) {
		const match = /^emph_(\d+)$/.exec(id);
		if (!match) continue;
		const n = Number(match[1]);
		if (Number.isSafeInteger(n) && n > max) max = n;
	}
	return `emph_${max + 1}`;
}

/** The kind when this build knows it, else `null`. */
export function emphasisKindOf(entry: Pick<EmphasisEntry, "kind">): EmphasisKind | null {
	const known: readonly string[] = EMPHASIS_KINDS;
	return known.includes(entry.kind) ? (entry.kind as EmphasisKind) : null;
}
