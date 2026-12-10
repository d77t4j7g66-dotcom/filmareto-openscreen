// READ ONLY: the translation an old project already has.
//
// The app no longer writes a translation: the Translate and Display controls and the three tools
// that wrote one are gone (captions part 2). What stays is the reading, because a project made
// before the looks keeps its translation in the file and keeps drawing it until a look is chosen
// (`getCaptionTranslations`, read by `useCaptions.ts`, `sceneDescription.ts`, `captionProject.ts`).
// Choosing a look sets `language` to `null`; the data stays in the file, unread.
//
// The rule it was built on still holds: **the transcript is the SSOT and is never rewritten**. A
// translation is a side table keyed by transcript segment id — timings, word boundaries and the
// original text stay untouched. Keying by segment id (not by caption line) was deliberate: caption
// lines are a derived, settings-dependent grouping, whereas a segment is a stable unit of the
// transcript.
//
// Stored in the `legacyEditor` passthrough envelope, like `settings.ts`.

import type { AxcutDocument, AxcutTranscript } from "../schema";

export interface CaptionTranslation {
	/** Language code as chosen by the user, e.g. `"fr"`, `"pt-BR"`. */
	language: string;
	/** Human-readable name for the picker, e.g. `"Français"`. */
	label: string;
	/** ISO timestamp of the last (re)translation. */
	updatedAt: string;
	/** Model that produced it, for provenance in the UI. */
	model?: string;
	/** assetId → (transcript segment id → translated text). */
	byAsset: Record<string, Record<string, string>>;
}

/** language code → translation. */
export type CaptionTranslations = Record<string, CaptionTranslation>;

function legacyBlob(doc: AxcutDocument | null | undefined): Record<string, unknown> | null {
	const legacy = doc?.legacyEditor;
	return typeof legacy === "object" && legacy !== null && !Array.isArray(legacy)
		? (legacy as Record<string, unknown>)
		: null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringMap(value: unknown): Record<string, string> {
	if (!isPlainObject(value)) return {};
	const out: Record<string, string> = {};
	for (const [key, entry] of Object.entries(value)) {
		if (typeof entry === "string") out[key] = entry;
	}
	return out;
}

export function getCaptionTranslations(doc: AxcutDocument | null | undefined): CaptionTranslations {
	const raw = legacyBlob(doc)?.captionTranslations;
	if (!isPlainObject(raw)) return {};

	const out: CaptionTranslations = {};
	for (const [language, entry] of Object.entries(raw)) {
		if (!isPlainObject(entry)) continue;
		const byAssetRaw = entry.byAsset;
		const byAsset: Record<string, Record<string, string>> = {};
		if (isPlainObject(byAssetRaw)) {
			for (const [assetId, segments] of Object.entries(byAssetRaw)) {
				byAsset[assetId] = readStringMap(segments);
			}
		}
		out[language] = {
			language,
			label: typeof entry.label === "string" && entry.label ? entry.label : language,
			updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : "",
			...(typeof entry.model === "string" ? { model: entry.model } : {}),
			byAsset,
		};
	}
	return out;
}

/**
 * The unit of translation: a run of consecutive transcript segments that reads
 * as one phrase.
 *
 * This exists because a Whisper transcript with word timestamps stores **one
 * segment per word** (see `document/transcribe.ts`). Translating segment by
 * segment would therefore translate word by word — which produces nonsense in
 * any language whose word order or agreement differs from the source, and puts
 * exactly one word on screen at a time. Grouping first is what makes both the
 * translation and its line layout correct.
 */
export interface CaptionTranslationUnit {
	/** Storage key. Derived from the first segment's id — stable across renders
	 *  and across settings changes, since it comes from the transcript alone. */
	id: string;
	segmentIds: string[];
	startSec: number;
	endSec: number;
	text: string;
}

/** A pause this long starts a new phrase even mid-sentence. */
const UNIT_BREAK_GAP_SEC = 0.6;
/** Hard cap so one unbroken monologue still gets translated in digestible parts. */
const UNIT_MAX_WORDS = 40;

/** Sentence-final punctuation, Latin + CJK, allowing trailing quotes/brackets. */
const SENTENCE_END = /[.!?…。！？](["'”’)\]]*)$/;

/**
 * Keys are prefixed so they can never collide with a bare segment id. An earlier
 * revision keyed translations per segment; without the prefix, one of those
 * word-sized translations would silently be read back as a whole phrase's text.
 */
function unitKey(firstSegmentId: string): string {
	return `u:${firstSegmentId}`;
}

/** Group a transcript into translation units, in time order. */
export function captionTranslationUnits(transcript: AxcutTranscript): CaptionTranslationUnit[] {
	const segments = [...transcript.segments]
		.filter((s) => s.text.trim())
		.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

	const units: CaptionTranslationUnit[] = [];
	let current: CaptionTranslationUnit | null = null;
	let wordCount = 0;

	const flush = () => {
		if (current) units.push(current);
		current = null;
		wordCount = 0;
	};

	for (const segment of segments) {
		const text = segment.text.trim();
		if (!current) {
			current = {
				id: unitKey(segment.id),
				segmentIds: [segment.id],
				startSec: segment.startSec,
				endSec: segment.endSec,
				text,
			};
			wordCount = text.split(/\s+/).length;
			continue;
		}

		if (segment.startSec - current.endSec >= UNIT_BREAK_GAP_SEC) {
			flush();
			current = {
				id: unitKey(segment.id),
				segmentIds: [segment.id],
				startSec: segment.startSec,
				endSec: segment.endSec,
				text,
			};
			wordCount = text.split(/\s+/).length;
			continue;
		}

		current.segmentIds.push(segment.id);
		current.endSec = Math.max(current.endSec, segment.endSec);
		current.text = `${current.text} ${text}`;
		wordCount += text.split(/\s+/).length;

		if (SENTENCE_END.test(current.text) || wordCount >= UNIT_MAX_WORDS) flush();
	}
	flush();

	return units;
}
