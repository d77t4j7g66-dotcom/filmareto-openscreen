// The edits a user (or a tool) makes to the speech graphics of a document: set, edit the fields,
// change the kind, edit a steps row, remove.
//
// Like emphasis/ops.ts, every one is a pure `(document, ...) => document`, writes through
// `withTranscript` (so the legacy `document.transcript` mirror cannot drift), and returns the very
// same document when nothing changes. A request the look or the words cannot take throws a
// `GraphicError` whose message names the fix; nothing is written then.

import { withTranscript } from "../../document/transcript";
import { readProjectLook } from "../../looks/read";
import type { AxcutDocument, AxcutTranscript } from "../../schema";
import { isGeneratedAssetId } from "../../timeline/clip-parts";
import { isDrawnWord } from "../emphasis/ops";
import { GRAPHIC_FIELDS, GRAPHIC_WORDS, STEPS_SPAN_MAX_S } from "./kinds";
import {
	GRAPHIC_IMAGE_MAX,
	GRAPHIC_KINDS,
	GRAPHIC_ROW_TEXT_MAX,
	GRAPHIC_ROWS_MAX,
	type GraphicEntry,
	type GraphicKind,
	graphicKindOf,
	graphicWordIds,
	nextGraphicId,
	readGraphics,
	withGraphics,
} from "./model";

export class GraphicError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "GraphicError";
	}
}

export interface GraphicTarget {
	assetId: string;
	fromWordId: string;
	toWordId: string;
}

type Words = AxcutTranscript["words"];

function fieldSpec(kind: GraphicKind, key: string) {
	return GRAPHIC_FIELDS[kind].find((field) => field.key === key);
}

function cut(value: string, max: number): string {
	return value.trim().slice(0, max);
}

/** The fields a range of words gives a kind before anything is typed. */
export function defaultGraphicFields(
	kind: GraphicKind,
	words: readonly string[],
): Record<string, string> {
	const joined = words.join(" ");
	if (kind === "pill" || kind === "title") {
		const text = cut(joined, fieldSpec(kind, "text")?.max ?? 0);
		return text ? { text } : {};
	}
	if (kind === "lower-third" || kind === "follow") {
		const name = cut(joined, fieldSpec(kind, "name")?.max ?? 0);
		return name ? { name } : {};
	}
	return {};
}

function requireLook(document: AxcutDocument): void {
	if (!readProjectLook(document)) {
		throw new GraphicError("Choose a look first (look): graphics need one.");
	}
}

function transcriptOf(document: AxcutDocument, assetId: string): AxcutTranscript {
	if (isGeneratedAssetId(assetId)) {
		throw new GraphicError(
			`Cannot add a graphic to "${assetId}": it is generated media, and graphics go on recorded speech.`,
		);
	}
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) {
		throw new GraphicError(`Cannot add a graphic to asset "${assetId}": it has no transcript.`);
	}
	return transcript;
}

function wordsAvailable(kind: GraphicKind): string {
	const [min, max] = GRAPHIC_WORDS[kind];
	return `${min} to ${max} words`;
}

function checkKnown(kind: string): asserts kind is GraphicKind {
	if (!(GRAPHIC_KINDS as readonly string[]).includes(kind)) {
		throw new GraphicError(
			`"${kind}" is not a graphic kind: use pill, steps, title, lower-third or follow.`,
		);
	}
}

function checkCount(kind: GraphicKind, count: number): void {
	checkKnown(kind);
	const [min, max] = GRAPHIC_WORDS[kind];
	if (count >= min && count <= max) return;
	if (kind === "steps") {
		throw new GraphicError(`a steps row takes ${wordsAvailable(kind)}: this row has ${count}.`);
	}
	throw new GraphicError(`a ${kind} takes ${wordsAvailable(kind)}: this range has ${count}.`);
}

/** A value for a field: cut to the field's length; empty means "no value"; an image is checked. */
function cleanValue(kind: GraphicKind, key: string, value: string): string | null {
	const spec = fieldSpec(kind, key);
	if (!spec) throw new GraphicError(`${kind} has no ${key}.`);
	if (key === "image") {
		if (value.trim() === "") return null;
		if (!value.startsWith("data:image/")) {
			throw new GraphicError("An image must be a data:image/ URL: pick an image file.");
		}
		if (value.length > GRAPHIC_IMAGE_MAX) {
			throw new GraphicError(
				`This image is too large: a graphic's image is at most ${GRAPHIC_IMAGE_MAX} characters.`,
			);
		}
		return value;
	}
	const clean = cut(value, spec.max);
	return clean === "" ? null : clean;
}

function sameFields(a: Record<string, string>, b: Record<string, string>): boolean {
	const keys = Object.keys(a);
	return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

function write(
	document: AxcutDocument,
	transcript: AxcutTranscript,
	entries: readonly GraphicEntry[],
): AxcutDocument {
	const next = withGraphics(transcript, entries);
	return next === transcript ? document : withTranscript(document, next);
}

function positionsOf(transcript: AxcutTranscript): Map<string, number> {
	return new Map(transcript.words.map((word, at) => [word.id, at]));
}

function byPosition(entries: GraphicEntry[], position: Map<string, number>): GraphicEntry[] {
	return entries
		.map((entry, i) => ({ entry, i, at: position.get(entry.fromWordId) ?? 0 }))
		.sort((a, b) => a.at - b.at || a.i - b.i)
		.map((item) => item.entry);
}

function rangeOf(
	transcript: AxcutTranscript,
	target: GraphicTarget,
	position: Map<string, number>,
): { drawn: Words } {
	const find = (wordId: string): number => {
		const at = position.get(wordId);
		if (at === undefined) {
			throw new GraphicError(
				`Cannot add a graphic to unknown word "${wordId}" of asset "${target.assetId}".`,
			);
		}
		return at;
	};
	const from = find(target.fromWordId);
	const to = find(target.toWordId);
	if (from > to) {
		throw new GraphicError(
			`The range runs backwards: "${target.fromWordId}" comes after "${target.toWordId}".`,
		);
	}
	const drawn = transcript.words.slice(from, to + 1).filter(isDrawnWord);
	if (drawn.length === 0) {
		throw new GraphicError("These words have no text to show: pick shown, recorded words.");
	}
	return { drawn };
}

function stepsFields(kind: GraphicKind, fields: Readonly<Record<string, string>>): string | null {
	// Steps has no fields of its own; `text` is the row's text.
	for (const key of Object.keys(fields)) {
		if (kind === "steps" && key !== "text") throw new GraphicError(`steps has no ${key}.`);
	}
	return fields.text === undefined ? null : cut(fields.text, GRAPHIC_ROW_TEXT_MAX) || null;
}

function startOf(transcript: AxcutTranscript, wordId: string): number {
	return transcript.words.find((word) => word.id === wordId)?.startSec ?? 0;
}

function setStepsRow(
	document: AxcutDocument,
	transcript: AxcutTranscript,
	entries: GraphicEntry[],
	position: Map<string, number>,
	anchor: Words[number],
	text: string,
): AxcutDocument {
	// A word that already anchors a row: the row's text changes.
	const holder = entries.find(
		(entry) => entry.kind === "steps" && entry.rows?.some((row) => row.wordId === anchor.id),
	);
	if (holder) {
		return write(
			document,
			transcript,
			entries.map((entry) =>
				entry === holder
					? {
							...entry,
							rows: (entry.rows ?? []).map((row) =>
								row.wordId === anchor.id ? { ...row, text } : row,
							),
						}
					: entry,
			),
		);
	}
	const at = position.get(anchor.id) as number;
	const time = anchor.startSec;
	const joinable = entries.find((entry) => {
		const rows = entry.rows;
		if (entry.kind !== "steps" || !rows || rows.length === 0) return false;
		const first = position.get(rows[0].wordId) as number;
		const last = position.get(rows[rows.length - 1].wordId) as number;
		if (at >= first && at <= last) return true;
		if (at > last) return time - startOf(transcript, rows[0].wordId) <= STEPS_SPAN_MAX_S;
		return startOf(transcript, rows[rows.length - 1].wordId) - time <= STEPS_SPAN_MAX_S;
	});
	if (!joinable) {
		return write(
			document,
			transcript,
			byPosition(
				[
					...entries,
					{
						id: nextGraphicId(entries),
						kind: "steps",
						fromWordId: anchor.id,
						toWordId: anchor.id,
						fields: {},
						rows: [{ wordId: anchor.id, text }],
					},
				],
				position,
			),
		);
	}
	const rows = joinable.rows ?? [];
	if (rows.length >= GRAPHIC_ROWS_MAX) {
		throw new GraphicError("A steps list holds at most 4 rows: remove one first.");
	}
	const merged = [...rows, { wordId: anchor.id, text }].sort(
		(a, b) => (position.get(a.wordId) as number) - (position.get(b.wordId) as number),
	);
	return write(
		document,
		transcript,
		byPosition(
			entries.map((entry) =>
				entry === joinable
					? {
							...entry,
							fromWordId: merged[0].wordId,
							toWordId: merged[merged.length - 1].wordId,
							rows: merged,
						}
					: entry,
			),
			position,
		),
	);
}

/**
 * Give a range of words a graphic of `kind`. A pill, title, lower third or follow card replaces the
 * entries of its own kind that share a word with the range; a steps row joins a list near it.
 */
export function setSpeechGraphic(
	document: AxcutDocument,
	target: GraphicTarget,
	kind: GraphicKind,
	options: { fields?: Readonly<Record<string, string>> } = {},
): AxcutDocument {
	checkKnown(kind);
	requireLook(document);
	const transcript = transcriptOf(document, target.assetId);
	const position = positionsOf(transcript);
	const { drawn } = rangeOf(transcript, target, position);
	checkCount(kind, drawn.length);
	const entries = readGraphics(transcript);
	const given = options.fields ?? {};

	if (kind === "steps") {
		const own = stepsFields(kind, given);
		const text = own ?? cut(drawn.map((w) => w.text).join(" "), GRAPHIC_ROW_TEXT_MAX);
		return setStepsRow(document, transcript, entries, position, drawn[0], text);
	}

	const fields = defaultGraphicFields(
		kind,
		drawn.map((w) => w.text),
	);
	for (const [key, value] of Object.entries(given)) {
		const clean = cleanValue(kind, key, value);
		if (clean === null) delete fields[key];
		else fields[key] = clean;
	}
	const from = position.get(drawn[0].id) as number;
	const to = position.get(drawn[drawn.length - 1].id) as number;
	const shares = (entry: GraphicEntry): boolean => {
		const a = position.get(entry.fromWordId) as number;
		const b = position.get(entry.toWordId) as number;
		return entry.kind === kind && a <= to && b >= from;
	};
	const replaced = entries.filter(shares);
	const kept = entries.filter((entry) => !shares(entry));
	const id = replaced.length > 0 ? replaced[0].id : nextGraphicId(kept);
	const entry: GraphicEntry = {
		id,
		fromWordId: drawn[0].id,
		toWordId: drawn[drawn.length - 1].id,
		kind,
		fields,
	};
	// The entry takes the place in the list of the first one it replaces, so re-applying it does not
	// reorder entries that tie on a word (`byPosition` keeps the order of ties).
	const slot = replaced.length > 0 ? entries.indexOf(replaced[0]) : -1;
	const next =
		slot >= 0
			? entries.flatMap((other, i) => (i === slot ? [entry] : shares(other) ? [] : [other]))
			: [...kept, entry];
	return write(document, transcript, byPosition(next, position));
}

/** Change the fields of an entry: a value sets a key, `null` clears it. */
export function setGraphicFields(
	document: AxcutDocument,
	assetId: string,
	entryId: string,
	fields: Readonly<Record<string, string | null>>,
): AxcutDocument {
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) return document;
	const entries = readGraphics(transcript);
	const entry = entries.find((e) => e.id === entryId);
	if (!entry) return document;
	const kind = graphicKindOf(entry);
	if (!kind) {
		throw new GraphicError(`The graphic "${entryId}" is of a kind this version cannot edit.`);
	}
	const next = { ...entry.fields };
	for (const [key, value] of Object.entries(fields)) {
		const clean = cleanValue(kind, key, value ?? "");
		if (clean === null) delete next[key];
		else next[key] = clean;
	}
	if (sameFields(next, entry.fields)) return document;
	return write(
		document,
		transcript,
		entries.map((e) => (e === entry ? { ...e, fields: next } : e)),
	);
}

/**
 * Give a single-range entry another kind over its drawn words, as if that kind were set there: the
 * fields the new kind has stay, the entry keeps its id, and the other entries of the new kind that
 * share a drawn word go (other kinds stay).
 */
export function changeSpeechGraphicKind(
	document: AxcutDocument,
	assetId: string,
	entryId: string,
	kind: Exclude<GraphicKind, "steps">,
): AxcutDocument {
	checkKnown(kind);
	if ((kind as GraphicKind) === "steps") {
		throw new GraphicError("A steps list is made of rows: add one with a steps row on the words.");
	}
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) return document;
	const entries = readGraphics(transcript);
	const entry = entries.find((e) => e.id === entryId);
	if (!entry) return document;
	if (entry.kind === "steps") {
		throw new GraphicError(
			"A steps list cannot change kind: remove it and set the graphic you want.",
		);
	}
	requireLook(document);
	const ids = graphicWordIds(transcript, entry);
	const shown = transcript.words.filter((word) => ids.includes(word.id) && isDrawnWord(word));
	checkCount(kind, shown.length);
	if (shown.length === 0) {
		throw new GraphicError("These words have no text to show: pick shown, recorded words.");
	}
	const position = positionsOf(transcript);
	const from = position.get(shown[0].id) as number;
	const to = position.get(shown[shown.length - 1].id) as number;
	const carried: Record<string, string> = {};
	const source = { ...entry.fields };
	if (source.name === undefined && source.text !== undefined && fieldSpec(kind, "name")) {
		source.name = source.text;
	}
	if (source.text === undefined && source.name !== undefined && fieldSpec(kind, "text")) {
		source.text = source.name;
	}
	for (const [key, value] of Object.entries(source)) {
		const spec = fieldSpec(kind, key);
		if (!spec) continue;
		const clean = key === "image" ? value : cut(value, spec.max);
		if (clean) carried[key] = clean;
	}
	const shares = (other: GraphicEntry): boolean => {
		if (other === entry || other.kind !== kind) return false;
		const a = position.get(other.fromWordId) as number;
		const b = position.get(other.toWordId) as number;
		return a <= to && b >= from;
	};
	const next: GraphicEntry = {
		id: entry.id,
		fromWordId: shown[0].id,
		toWordId: shown[shown.length - 1].id,
		kind,
		fields: carried,
	};
	return write(
		document,
		transcript,
		byPosition(
			entries.filter((e) => !shares(e)).map((e) => (e === entry ? next : e)),
			position,
		),
	);
}

function stepsEntry(
	document: AxcutDocument,
	assetId: string,
	entryId: string,
): { transcript: AxcutTranscript; entries: GraphicEntry[]; entry: GraphicEntry } | null {
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) return null;
	const entries = readGraphics(transcript);
	const entry = entries.find((e) => e.id === entryId);
	return entry && entry.kind === "steps" && entry.rows ? { transcript, entries, entry } : null;
}

/** Change the text of one row of a steps list. */
export function setStepsRowText(
	document: AxcutDocument,
	assetId: string,
	entryId: string,
	rowWordId: string,
	text: string,
): AxcutDocument {
	const found = stepsEntry(document, assetId, entryId);
	if (!found) return document;
	const { transcript, entries, entry } = found;
	const clean = cut(text, GRAPHIC_ROW_TEXT_MAX);
	const row = entry.rows?.find((r) => r.wordId === rowWordId);
	if (!row || clean === "") return document;
	return write(
		document,
		transcript,
		entries.map((e) =>
			e === entry
				? { ...e, rows: (e.rows ?? []).map((r) => (r === row ? { ...r, text: clean } : r)) }
				: e,
		),
	);
}

/** Remove one row; the list's range follows its rows, and the last row removes the entry. */
export function removeStepsRow(
	document: AxcutDocument,
	assetId: string,
	entryId: string,
	rowWordId: string,
): AxcutDocument {
	const found = stepsEntry(document, assetId, entryId);
	if (!found) return document;
	const { transcript, entries, entry } = found;
	const rows = (entry.rows ?? []).filter((row) => row.wordId !== rowWordId);
	if (rows.length === (entry.rows ?? []).length) return document;
	if (rows.length === 0) return removeSpeechGraphic(document, assetId, entryId);
	return write(
		document,
		transcript,
		entries.map((e) =>
			e === entry
				? { ...e, fromWordId: rows[0].wordId, toWordId: rows[rows.length - 1].wordId, rows }
				: e,
		),
	);
}

/** Remove one entry. The same document when the asset or the entry is not there. */
export function removeSpeechGraphic(
	document: AxcutDocument,
	assetId: string,
	entryId: string,
): AxcutDocument {
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) return document;
	const entries = readGraphics(transcript);
	if (!entries.some((entry) => entry.id === entryId)) return document;
	return write(
		document,
		transcript,
		entries.filter((entry) => entry.id !== entryId),
	);
}
