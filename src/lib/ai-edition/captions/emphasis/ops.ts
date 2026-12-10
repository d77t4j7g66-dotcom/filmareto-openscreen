// The edits a user (or a tool) makes to the emphasis of a document: set, change, keep, remove.
//
// Every one is a pure `(document, ...) => document`, writes through `withTranscript` (so the legacy
// `document.transcript` mirror cannot drift), and returns the very same document when nothing
// changes. A state it cannot read, or a request the look or the words cannot take, throws an
// `EmphasisError` whose message names the fix; nothing is written then.

import { resolveAspectRatioValue } from "../../document/outputFormat";
import { withTranscript } from "../../document/transcript";
import { type EmphasisKind, emphasisKindsOf, type Look } from "../../looks/model";
import { readProjectLook } from "../../looks/read";
import type { AxcutDocument, AxcutTranscript } from "../../schema";
import { getEditorSettings } from "../../store/editorSettings";
import { isGeneratedAssetId } from "../../timeline/clip-parts";
import { captionLanePlacements, captionLinesByAsset, captionPhrases } from "../cues";
import { getCaptionInsights, insightKey } from "../insights";
import { getCaptionSettings } from "../settings";
import { limitUnits } from "./fit";
import { EMPHASIS_WORDS } from "./kinds";
import {
	EMPHASIS_TEXT_MAX,
	type EmphasisEntry,
	emphasisKindOf,
	nextEmphasisId,
	readEmphasis,
	withEmphasis,
} from "./model";
import { kindAvailability, type PickWord, pickKind } from "./pick";
import { type SuggestWord, suggestEmphasis } from "./suggest";

export class EmphasisError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "EmphasisError";
	}
}

export interface EmphasisTarget {
	assetId: string;
	fromWordId: string;
	toWordId: string;
}

function lookOf(document: AxcutDocument): Look {
	const look = readProjectLook(document);
	if (!look) throw new EmphasisError("Choose a look first (look): emphasis needs one.");
	if (emphasisKindsOf(look).length === 0) {
		throw new EmphasisError(
			`The look "${look.name}" has no emphasis kinds: choose another look, or turn kinds on in its emphasis settings.`,
		);
	}
	return look;
}

function transcriptOf(document: AxcutDocument, assetId: string): AxcutTranscript {
	if (isGeneratedAssetId(assetId)) {
		throw new EmphasisError(
			`Cannot emphasise "${assetId}": it is generated media, and emphasis goes on recorded speech.`,
		);
	}
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) {
		throw new EmphasisError(`Cannot emphasise asset "${assetId}": it has no transcript.`);
	}
	return transcript;
}

function wordsAvailable(kind: EmphasisKind): string {
	const [min, max] = EMPHASIS_WORDS[kind];
	if (min === max) return `${min} word`;
	return `${min} to ${max} words`;
}

/** Refuses an explicit kind the look does not list, or one the words cannot take. */
function checkKind(look: Look, kind: EmphasisKind, words: readonly PickWord[]): void {
	const allowed = emphasisKindsOf(look);
	if (!allowed.includes(kind)) {
		throw new EmphasisError(
			`The look "${look.name}" does not offer "${kind}": it offers ${allowed.join(", ")}.`,
		);
	}
	const availability = kindAvailability(words, kind);
	if (availability.ok) return;
	if (availability.reason === "number") {
		throw new EmphasisError(`"counter" needs a number: the first word has none.`);
	}
	throw new EmphasisError(
		`"${kind}" takes ${wordsAvailable(kind)}: this range has ${words.length}.`,
	);
}

/** A word the captions draw: not hidden, not blank, not typed in (the set blocks.ts reads too). */
export function isDrawnWord(word: AxcutTranscript["words"][number]): boolean {
	return word.text.trim() !== "" && !word.caption?.hidden && word.source !== "synth";
}

function pickWords(words: readonly { id: string; text: string }[]): PickWord[] {
	return words.map((word) => ({ wordId: word.id, text: word.text }));
}

function sameEntry(a: EmphasisEntry, b: EmphasisEntry): boolean {
	return (
		a.fromWordId === b.fromWordId &&
		a.toWordId === b.toWordId &&
		a.kind === b.kind &&
		a.suggested === b.suggested &&
		(a.text ?? null) === (b.text ?? null)
	);
}

/** Set the emphasis of a range of words: `kind` or `"auto"` (the picker chooses). Touching entries are replaced. */
export function setCaptionEmphasis(
	document: AxcutDocument,
	target: EmphasisTarget,
	kind: EmphasisKind | "auto",
	options: { text?: string; suggested?: boolean } = {},
): AxcutDocument {
	const look = lookOf(document);
	const transcript = transcriptOf(document, target.assetId);
	const position = (wordId: string): number => {
		const at = transcript.words.findIndex((word) => word.id === wordId);
		if (at < 0) {
			throw new EmphasisError(
				`Cannot emphasise unknown word "${wordId}" of asset "${target.assetId}".`,
			);
		}
		return at;
	};
	let from = position(target.fromWordId);
	let to = position(target.toWordId);
	if (from > to) {
		throw new EmphasisError(
			`The range runs backwards: "${target.fromWordId}" comes after "${target.toWordId}".`,
		);
	}
	// Only the drawn words count, as in the menu: a hidden or typed-in word inside is skipped.
	const drawn: number[] = [];
	for (let at = from; at <= to; at++) if (isDrawnWord(transcript.words[at])) drawn.push(at);
	if (drawn.length === 0) {
		throw new EmphasisError("These words have no text to emphasise: pick shown, recorded words.");
	}
	from = drawn[0];
	to = drawn[drawn.length - 1];
	const range = drawn.map((at) => transcript.words[at]);
	const entries = readEmphasis(transcript);
	const index = new Map(transcript.words.map((word, at) => [word.id, at]));
	const span = (entry: EmphasisEntry): [number, number] => [
		index.get(entry.fromWordId) as number,
		index.get(entry.toWordId) as number,
	];
	let chosen: EmphasisKind;
	if (kind === "auto") {
		const aspect = resolveAspectRatioValue(document, getEditorSettings(document).aspectRatio);
		const used: Partial<Record<EmphasisKind, number>> = {};
		for (const t of document.transcripts) {
			for (const entry of readEmphasis(t)) {
				const known = emphasisKindOf(entry);
				if (!entry.suggested && known) used[known] = (used[known] ?? 0) + 1;
			}
		}
		let previous: EmphasisKind | null = null;
		for (const entry of entries) {
			if (entry.suggested) continue;
			if (span(entry)[1] < from) previous = emphasisKindOf(entry);
		}
		const picked = pickKind(pickWords(range), {
			look,
			limit: limitUnits(look, aspect),
			used,
			previous,
		});
		chosen = picked.kind;
		to = drawn[picked.to];
		from = drawn[picked.from];
	} else {
		checkKind(look, kind, pickWords(range));
		chosen = kind;
	}
	const text = options.text?.trim().slice(0, EMPHASIS_TEXT_MAX);
	const made: EmphasisEntry = {
		id: "",
		fromWordId: transcript.words[from].id,
		toWordId: transcript.words[to].id,
		kind: chosen,
		suggested: options.suggested === true,
		...(text ? { text } : {}),
	};
	const kept = entries.filter((entry) => {
		const [a, b] = span(entry);
		return b < from || a > to;
	});
	if (entries.some((entry) => !entry.suggested && sameEntry({ ...made, id: entry.id }, entry))) {
		return document;
	}
	made.id = nextEmphasisId(entries);
	const next = [...kept, made].sort((a, b) => span(a)[0] - span(b)[0]);
	return withTranscript(document, withEmphasis(transcript, next));
}

/** Remove one entry. The same document when the asset or the entry is not there. */
export function removeCaptionEmphasis(
	document: AxcutDocument,
	assetId: string,
	entryId: string,
): AxcutDocument {
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) return document;
	const entries = readEmphasis(transcript);
	if (!entries.some((entry) => entry.id === entryId)) return document;
	return withTranscript(
		document,
		withEmphasis(
			transcript,
			entries.filter((entry) => entry.id !== entryId),
		),
	);
}

/** Give an entry another kind over the same words; a suggestion becomes kept. */
export function changeCaptionEmphasisKind(
	document: AxcutDocument,
	assetId: string,
	entryId: string,
	kind: EmphasisKind,
): AxcutDocument {
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) return document;
	const entries = readEmphasis(transcript);
	const entry = entries.find((e) => e.id === entryId);
	if (!entry) return document;
	const look = lookOf(document);
	const from = transcript.words.findIndex((word) => word.id === entry.fromWordId);
	const to = transcript.words.findIndex((word) => word.id === entry.toWordId);
	checkKind(look, kind, pickWords(transcript.words.slice(from, to + 1).filter(isDrawnWord)));
	if (entry.kind === kind && !entry.suggested) return document;
	return withTranscript(
		document,
		withEmphasis(
			transcript,
			entries.map((e) => (e.id === entryId ? { ...e, kind, suggested: false } : e)),
		),
	);
}

function mapTranscripts(
	document: AxcutDocument,
	assetId: string | null,
	change: (entries: EmphasisEntry[]) => EmphasisEntry[],
): AxcutDocument {
	let result = document;
	for (const transcript of document.transcripts) {
		if (assetId !== null && transcript.assetId !== assetId) continue;
		const entries = readEmphasis(transcript);
		const next = change(entries);
		if (next.length === entries.length && next.every((entry, i) => entry === entries[i])) continue;
		result = withTranscript(result, withEmphasis(transcript, next));
	}
	return result;
}

/** Keep suggestions (`suggested: false`): the named ones, or every one; on one asset, or on all (`null`). */
export function keepCaptionEmphasis(
	document: AxcutDocument,
	assetId: string | null,
	entryIds?: readonly string[],
): AxcutDocument {
	const only = entryIds ? new Set(entryIds) : null;
	return mapTranscripts(document, assetId, (entries) =>
		entries.map((entry) =>
			entry.suggested && (only === null || only.has(entry.id))
				? { ...entry, suggested: false }
				: entry,
		),
	);
}

/** Remove the suggested entries, on one asset or on all (`null`); the kept ones stay. */
export function clearCaptionSuggestions(
	document: AxcutDocument,
	assetId: string | null,
): AxcutDocument {
	return mapTranscripts(document, assetId, (entries) =>
		entries.some((entry) => entry.suggested)
			? entries.filter((entry) => !entry.suggested)
			: entries,
	);
}

/**
 * Suggest emphasis for every asset the captions are read from, by the plugin's rules (`suggest.ts`):
 * the asset's suggested entries are replaced by the new ones, the kept ones stay and no suggestion
 * touches them. The same document when nothing changes. A look with no kinds suggests nothing.
 */
export function suggestCaptionEmphasis(document: AxcutDocument): AxcutDocument {
	const look = readProjectLook(document);
	if (!look) throw new EmphasisError("Choose a look first (look): emphasis needs one.");
	if (emphasisKindsOf(look).length === 0) return document;
	const aspect = resolveAspectRatioValue(document, getEditorSettings(document).aspectRatio);
	const settings = getCaptionSettings(document, aspect);
	const { placements } = captionLanePlacements(document, settings);
	const linesByAsset = captionLinesByAsset(
		document,
		settings,
		{},
		placements,
		captionPhrases(document),
	);
	const insights = getCaptionInsights(document);
	const keywords = captionPhrases(document);
	const limit = limitUnits(look, aspect);
	let result = document;
	for (const [assetId, lines] of linesByAsset) {
		const transcript = result.transcripts.find((t) => t.assetId === assetId);
		if (!transcript || isGeneratedAssetId(assetId)) continue;
		const entries = readEmphasis(transcript);
		const position = new Map(transcript.words.map((word, at) => [word.id, at]));
		const listed = transcript.words.filter(
			(word) => word.text.trim() !== "" && !word.caption?.hidden && word.source !== "synth",
		);
		const words: SuggestWord[] = listed.map((word) => ({
			wordId: word.id,
			text: word.text,
			startSec: word.startSec,
			endSec: word.endSec,
		}));
		const lineOfWord = new Map<string, number>();
		lines.forEach((line, n) => {
			for (const word of line.words)
				if (!lineOfWord.has(word.wordId)) lineOfWord.set(word.wordId, n);
		});
		const lineAt = (word: SuggestWord): number => {
			const known = lineOfWord.get(word.wordId);
			if (known !== undefined) return known;
			const timed = lines.findIndex(
				(line) => word.startSec >= line.startSec - 1e-6 && word.startSec < line.endSec + 1e-6,
			);
			return timed >= 0 ? timed : -1 - (position.get(word.wordId) ?? 0);
		};
		const kept = entries.filter((entry) => !entry.suggested);
		const taken = kept.flatMap((entry) => {
			const a = position.get(entry.fromWordId) as number;
			const b = position.get(entry.toWordId) as number;
			const from = listed.findIndex((word) => (position.get(word.id) as number) >= a);
			let to = -1;
			listed.forEach((word, at) => {
				if ((position.get(word.id) as number) <= b) to = at;
			});
			const kind = emphasisKindOf(entry) ?? "key-word";
			return from >= 0 && to >= from ? [{ from, to, kind }] : [];
		});
		const keys = new Set(insights[assetId]?.keys ?? []);
		const suggestions = suggestEmphasis({
			words,
			lineOf: words.map(lineAt),
			keywords,
			claudeKeys: new Set(
				words.filter((w) => keys.has(insightKey(w.startSec))).map((w) => w.wordId),
			),
			look,
			limit,
			taken,
		});
		const next = [...kept];
		for (const { from, to, kind } of suggestions) {
			const fromId = words[from].wordId;
			const toId = words[to].wordId;
			const a = position.get(fromId) as number;
			const b = position.get(toId) as number;
			const touches = kept.some(
				(entry) =>
					(position.get(entry.fromWordId) as number) <= b &&
					a <= (position.get(entry.toWordId) as number),
			);
			if (touches) continue;
			next.push({
				id: nextEmphasisId(next),
				fromWordId: fromId,
				toWordId: toId,
				kind,
				suggested: true,
			});
		}
		next.sort(
			(x, y) => (position.get(x.fromWordId) as number) - (position.get(y.fromWordId) as number),
		);
		if (
			next.length === entries.length &&
			next.every((entry, i) => sameEntry(entry, entries[i]) && entry.id === entries[i].id)
		) {
			continue;
		}
		result = withTranscript(result, withEmphasis(transcript, next));
	}
	return result;
}
