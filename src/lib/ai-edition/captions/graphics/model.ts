// The graphic entry on a transcript: a range of words that gets a graphic of the look (a pill, a
// steps list, a title, a lower third, a follow card) drawn beside the captions.
//
// The schema stores the list as `unknown[]` (`transcripts[].graphics`), so one bad entry never
// refuses a file. Everything that reads it goes through `readGraphics`, which validates, clamps and
// normalises: what comes out is always well formed, and what is wrong is dropped, not repaired.
// The reader is the only place a field value is trimmed or cut.

import type { AxcutTranscript } from "../../schema";

export const GRAPHIC_KINDS = ["pill", "steps", "title", "lower-third", "follow"] as const;
export type GraphicKind = (typeof GRAPHIC_KINDS)[number];

export interface GraphicRow {
	wordId: string;
	text: string;
}

export interface GraphicEntry {
	id: string;
	fromWordId: string;
	toWordId: string;
	/** A kind this build does not know is kept (a newer build may have it), not drawn. */
	kind: string;
	/** Keys in {@link GRAPHIC_FIELD_KEYS} only. */
	fields: Record<string, string>;
	/** A Steps list only: one anchor word per row, in word order. */
	rows?: GraphicRow[];
}

export const GRAPHIC_ENTRIES_MAX = 200;
export const GRAPHIC_ID_MAX = 64;
export const GRAPHIC_KIND_MAX = 32;
export const GRAPHIC_FIELD_KEYS = ["text", "name", "role", "tag", "image"] as const;
export const GRAPHIC_TEXT_MAX = 120;
export const GRAPHIC_NAME_MAX = 60;
export const GRAPHIC_ROW_TEXT_MAX = 60;
/** Characters of a data URL. */
export const GRAPHIC_IMAGE_MAX = 200_000;
export const GRAPHIC_ROWS_MAX = 4;

const FIELD_MAX: Record<(typeof GRAPHIC_FIELD_KEYS)[number], number> = {
	text: GRAPHIC_TEXT_MAX,
	name: GRAPHIC_NAME_MAX,
	role: GRAPHIC_NAME_MAX,
	tag: GRAPHIC_NAME_MAX,
	image: GRAPHIC_IMAGE_MAX,
};

interface Candidate {
	entry: GraphicEntry;
	from: number;
}

function readFields(raw: unknown): Record<string, string> {
	const fields: Record<string, string> = {};
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return fields;
	const stored = raw as Record<string, unknown>;
	for (const key of GRAPHIC_FIELD_KEYS) {
		const value = stored[key];
		if (typeof value !== "string") continue;
		if (key === "image") {
			if (value.startsWith("data:image/") && value.length <= GRAPHIC_IMAGE_MAX)
				fields.image = value;
			continue;
		}
		const clean = value.trim().slice(0, FIELD_MAX[key]);
		if (clean.length > 0) fields[key] = clean;
	}
	return fields;
}

/** The rows that are well formed, in strictly increasing word order, at most four. */
function readRows(raw: unknown, position: Map<string, number>): GraphicRow[] {
	if (!Array.isArray(raw)) return [];
	const rows: GraphicRow[] = [];
	let last = -1;
	for (const item of raw) {
		if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
		const { wordId, text } = item as Record<string, unknown>;
		if (typeof wordId !== "string" || typeof text !== "string") continue;
		const at = position.get(wordId);
		if (at === undefined || at <= last) continue;
		const clean = text.trim().slice(0, GRAPHIC_ROW_TEXT_MAX);
		if (clean.length === 0) continue;
		rows.push({ wordId, text: clean });
		last = at;
		if (rows.length === GRAPHIC_ROWS_MAX) break;
	}
	return rows;
}

/**
 * The entries of a transcript that are well formed, sorted by the position of their first word.
 * An entry is dropped when its id, words or kind are not what they must be, when its id repeats
 * (the first stays), when its words are not in the transcript or run backwards, or, for a Steps
 * list, when no row is left (its own from/to must be words of the transcript even though its rows
 * then set the range). Entries may share words. Rows and extra keys of a kind this build does not
 * know are dropped on a round trip: accepted data loss. At most {@link GRAPHIC_ENTRIES_MAX} stay.
 */
export function readGraphics(
	transcript: Pick<AxcutTranscript, "words" | "graphics">,
): GraphicEntry[] {
	const stored: unknown = transcript.graphics;
	if (!Array.isArray(stored) || stored.length === 0) return [];
	const position = new Map<string, number>();
	transcript.words.forEach((word, index) => {
		if (!position.has(word.id)) position.set(word.id, index);
	});
	const seenIds = new Set<string>();
	const candidates: Candidate[] = [];
	for (const raw of stored) {
		if (candidates.length === GRAPHIC_ENTRIES_MAX) break;
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
		const { id, fromWordId, toWordId, kind, fields, rows } = raw as Record<string, unknown>;
		if (typeof id !== "string" || id.length === 0 || id.length > GRAPHIC_ID_MAX) continue;
		if (typeof fromWordId !== "string" || typeof toWordId !== "string") continue;
		if (typeof kind !== "string" || kind.length === 0 || kind.length > GRAPHIC_KIND_MAX) continue;
		let from = position.get(fromWordId);
		const to = position.get(toWordId);
		if (from === undefined || to === undefined || from > to) continue;
		if (seenIds.has(id)) continue;
		const entry: GraphicEntry = { id, fromWordId, toWordId, kind, fields: readFields(fields) };
		if (kind === "steps") {
			const kept = readRows(rows, position);
			if (kept.length === 0) continue;
			entry.rows = kept;
			entry.fromWordId = kept[0].wordId;
			entry.toWordId = kept[kept.length - 1].wordId;
			from = position.get(entry.fromWordId) as number;
		}
		seenIds.add(id);
		candidates.push({ entry, from });
	}
	// Array.prototype.sort is stable: entries that start on the same word keep their stored order.
	candidates.sort((a, b) => a.from - b.from);
	return candidates.map((candidate) => candidate.entry);
}

function sameValue(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const keysA = Object.keys(a);
	if (keysA.length !== Object.keys(b).length) return false;
	return keysA.every(
		(key) =>
			key in b &&
			sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
	);
}

/**
 * The transcript carrying these entries; `[]` removes the key. A new object and `transcript` is
 * untouched, except that the same `transcript` comes back when nothing would change (no key to
 * remove, or the entries equal the stored ones), so callers can skip a no-op write by identity.
 */
export function withGraphics(
	transcript: AxcutTranscript,
	entries: readonly GraphicEntry[],
): AxcutTranscript {
	if (entries.length === 0) {
		if (!("graphics" in transcript)) return transcript;
	} else if (sameValue(transcript.graphics, entries)) {
		return transcript;
	}
	const { graphics: _previous, ...rest } = transcript;
	return entries.length === 0
		? rest
		: {
				...rest,
				graphics: entries.map((entry) => ({
					...entry,
					fields: { ...entry.fields },
					...(entry.rows ? { rows: entry.rows.map((row) => ({ ...row })) } : {}),
				})),
			};
}

/** `sg_<n>`, n one past the highest number in use; `sg_1` when there is none. */
export function nextGraphicId(entries: readonly GraphicEntry[]): string {
	let max = 0;
	for (const { id } of entries) {
		const match = /^sg_(\d+)$/.exec(id);
		if (!match) continue;
		const n = Number(match[1]);
		if (Number.isSafeInteger(n) && n > max) max = n;
	}
	return `sg_${max + 1}`;
}

/** The kind when this build knows it, else `null`. */
export function graphicKindOf(entry: Pick<GraphicEntry, "kind">): GraphicKind | null {
	const known: readonly string[] = GRAPHIC_KINDS;
	return known.includes(entry.kind) ? (entry.kind as GraphicKind) : null;
}

/** The ids of the words from `fromWordId` to `toWordId`, in transcript order, both included. */
export function graphicWordIds(
	transcript: Pick<AxcutTranscript, "words">,
	entry: Pick<GraphicEntry, "fromWordId" | "toWordId">,
): string[] {
	const from = transcript.words.findIndex((word) => word.id === entry.fromWordId);
	const to = transcript.words.findIndex((word) => word.id === entry.toWordId);
	if (from === -1 || to === -1 || from > to) return [];
	return transcript.words.slice(from, to + 1).map((word) => word.id);
}
