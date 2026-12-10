// Lockup blocks: where a big emphasis entry takes the place of the subtitle, and which entries
// step aside for it. Pure, in SOURCE seconds; the ruler mapping is passed in by the caller
// (`cues.ts`), so nothing here imports it.
//
// An entry that is drawn big claims the lines it touches: they leave the subtitle, the words
// beside the range (a few before, a few after) go into its lockup, and the words beyond those
// caps stay as lines of their own when they fit before the block (words past the `after` cap
// are not shown: the block lasts to the end of the line). A Key word in line entry is a mark inside the subtitle and
// claims nothing; it is not drawn when a big entry took its line.

import type { CaptionLine, LineWord } from "../lines";
import { type BigKind, isBigKind } from "./kinds";
import type { DrawnEntry } from "./resolve";

/** `text` is the transcript's word; `shown` is the word as the subtitle shows it. */
export interface BlockWord {
	wordId: string;
	text: string;
	shown: string;
	startSec: number;
	endSec: number;
}

export interface EmphasisBlock {
	entryId: string;
	assetId: string;
	kind: BigKind;
	before: BlockWord[];
	core: BlockWord[];
	after: BlockWord[];
	startSec: number;
	endSec: number;
	text?: string;
	/** The block's first word carries "captions up here": the lockup sits at the top. */
	up?: true;
}

/** The most words of the line before the range, and after it, that go into the lockup. */
export const BEFORE_MAX = 4;
export const AFTER_MAX = 3;

export interface PlannedEmphasis {
	/** In source seconds. */
	blocks: EmphasisBlock[];
	/** The subtitle's lines with the lockup words gone; leftovers before the block are lines of their own, leftovers after it are not shown. */
	lines: Map<string, CaptionLine[]>;
	/** Asset -> word id -> entry id, for each Key word in line that is drawn. */
	inline: Map<string, Map<string, string>>;
	/** Entry ids that are not drawn: another entry took their line. */
	covered: Set<string>;
}

interface Shown {
	word: LineWord;
	shown: string;
}

function blockWord({ word, shown }: Shown): BlockWord {
	return {
		wordId: word.wordId,
		text: word.text,
		shown,
		startSec: word.startSec,
		endSec: word.endSec,
	};
}

/** A line made of leftover words only: its text is the words as they are shown. */
function leftoverLine(words: Shown[], startSec: number, endSec: number): CaptionLine | null {
	if (words.length === 0 || endSec <= startSec) return null;
	return {
		startSec,
		endSec,
		text: words.map((w) => w.shown).join(" "),
		words: words.map((w) => w.word),
	};
}

function planAsset(
	assetId: string,
	assetLines: readonly CaptionLine[],
	entries: readonly DrawnEntry[],
	shown: (word: LineWord) => string,
	plan: PlannedEmphasis,
): CaptionLine[] {
	// Entries in transcript order: by the first of their words among the lines' words.
	const firstAt = new Map<string, number>();
	let n = 0;
	for (const line of assetLines) {
		for (const word of line.words) {
			if (!firstAt.has(word.wordId)) firstAt.set(word.wordId, n);
			n++;
		}
	}
	const ordered = entries
		.map((entry) => ({
			entry,
			at: Math.min(...entry.wordIds.map((id) => firstAt.get(id) ?? Number.POSITIVE_INFINITY)),
		}))
		.filter((item) => Number.isFinite(item.at))
		.sort((a, b) => a.at - b.at);

	const claimed = new Set<number>();
	const leftovers: CaptionLine[] = [];
	const pendingInline: Array<{ entry: DrawnEntry; touched: number[] }> = [];
	const inline = new Map<string, string>();

	for (const { entry } of ordered) {
		const ids = new Set(entry.wordIds);
		const touched: number[] = [];
		assetLines.forEach((line, index) => {
			if (line.words.some((word) => ids.has(word.wordId))) touched.push(index);
		});
		if (touched.length === 0) continue;

		if (!isBigKind(entry.kind)) {
			if (touched.some((index) => claimed.has(index))) {
				plan.covered.add(entry.entryId);
				continue;
			}
			for (const index of touched) {
				for (const word of assetLines[index].words) {
					if (ids.has(word.wordId)) inline.set(word.wordId, entry.entryId);
				}
			}
			pendingInline.push({ entry, touched });
			continue;
		}

		if (touched.some((index) => claimed.has(index))) {
			plan.covered.add(entry.entryId);
			continue;
		}
		const visible = (index: number): Shown[] =>
			assetLines[index].words
				.map((word) => ({ word, shown: shown(word) }))
				.filter((item) => item.shown !== "");
		const first = touched[0];
		const last = touched[touched.length - 1];
		const core: Shown[] = touched.flatMap((index) =>
			visible(index).filter((item) => ids.has(item.word.wordId)),
		);
		// A range whose words all show nothing draws nothing: skipped, not covered.
		if (core.length === 0) continue;

		const firstWords = visible(first);
		const at = firstWords.findIndex((item) => ids.has(item.word.wordId));
		const beforeFrom = Math.max(0, at - BEFORE_MAX);
		const before = firstWords.slice(beforeFrom, at);
		const leftBefore = firstWords.slice(0, beforeFrom);

		const lastWords = visible(last);
		let lastAt = -1;
		lastWords.forEach((item, i) => {
			if (ids.has(item.word.wordId)) lastAt = i;
		});
		const after = lastWords.slice(lastAt + 1, lastAt + 1 + AFTER_MAX);

		const startSec = (before[0] ?? core[0]).word.startSec;
		const endSec = assetLines[last].endSec;
		plan.blocks.push({
			entryId: entry.entryId,
			assetId,
			kind: entry.kind as BigKind,
			before: before.map(blockWord),
			core: core.map(blockWord),
			after: after.map(blockWord),
			startSec,
			endSec,
			...(entry.text !== undefined ? { text: entry.text } : {}),
			...((before[0] ?? core[0]).word.up ? { up: true as const } : {}),
		});
		for (const index of touched) claimed.add(index);

		// A leftover before ends where the lockup starts. The words past the `after` cap have no
		// time left (the block lasts to the end of the line), so they are not shown.
		const lineBefore =
			leftBefore.length > 0
				? leftoverLine(leftBefore, leftBefore[0].word.startSec, startSec)
				: null;
		if (lineBefore) leftovers.push(lineBefore);
	}

	// A second pass: a mark in a line a big entry took afterwards, whatever the order of the
	// entries, is not drawn.
	for (const { entry, touched } of pendingInline) {
		if (!touched.some((index) => claimed.has(index))) continue;
		plan.covered.add(entry.entryId);
		for (const [wordId, entryId] of [...inline]) {
			if (entryId === entry.entryId) inline.delete(wordId);
		}
	}
	if (inline.size > 0) plan.inline.set(assetId, inline);

	return [...assetLines.filter((_, index) => !claimed.has(index)), ...leftovers]
		.map((line, i) => ({ line, i }))
		.sort((a, b) => a.line.startSec - b.line.startSec || a.i - b.i)
		.map((item) => item.line);
}

export function planEmphasis(args: {
	lines: ReadonlyMap<string, readonly CaptionLine[]>;
	drawn: ReadonlyMap<string, readonly DrawnEntry[]>;
	shown: (word: LineWord) => string;
	/** Asset -> entry ids a graphic that steps the subtitle aside already covers: not planned, covered. */
	covered?: ReadonlyMap<string, ReadonlySet<string>>;
}): PlannedEmphasis {
	const plan: PlannedEmphasis = {
		blocks: [],
		lines: new Map(),
		inline: new Map(),
		covered: new Set(),
	};
	for (const [assetId, assetLines] of args.lines) {
		const preset = args.covered?.get(assetId);
		const all = args.drawn.get(assetId) ?? [];
		const entries = preset ? all.filter((entry) => !preset.has(entry.entryId)) : all;
		if (preset)
			for (const entry of all) if (preset.has(entry.entryId)) plan.covered.add(entry.entryId);
		plan.lines.set(
			assetId,
			entries.length === 0
				? [...assetLines]
				: planAsset(assetId, assetLines, entries, args.shown, plan),
		);
	}
	return plan;
}

/** A piece of a lockup on the ruler. `index` counts the block's pieces from 0. */
export interface EmphasisPiece {
	block: EmphasisBlock;
	index: number;
	startMs: number;
	endMs: number;
	aboveStartMs: number;
	bigStartMs: number;
	belowStartMs: number;
	entrance: boolean;
	exit: boolean;
}

export const MIN_STAY_MS = 1000;
export const MAX_STAY_MS = 3000;
export const HOOK_MAX_STAY_MS = 4000;
export const HOOK_WITHIN_MS = 8000;

/**
 * Where the last piece of a lockup ends: at least a second after it starts when silence follows,
 * never over the next line, never more than three seconds (four for the hook).
 */
export function stayEnd(
	startMs: number,
	endMs: number,
	nextStartMs: number,
	hook: boolean,
): number {
	return Math.min(
		Math.max(endMs, Math.min(startMs + MIN_STAY_MS, nextStartMs)),
		startMs + (hook ? HOOK_MAX_STAY_MS : MAX_STAY_MS),
	);
}
