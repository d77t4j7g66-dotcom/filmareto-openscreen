// When a speech graphic is up: source seconds first, then the pieces on the ruler that a clip seam
// (or a voiceover lane split) leaves. Pure; nothing here draws.

import type { AxcutTranscript } from "../../schema";
import type { TranscriptPlacement } from "../../timeline/aggregated-transcript";
import type { CaptionLine } from "../lines";
import { sourceSpanToTimelineSpans, wordStartOnSpanMs } from "../spanMapping";
import { TIMING } from "./kinds";
import type { GraphicKind } from "./model";
import type { DrawnGraphic } from "./resolve";

export interface GraphicBlock {
	entryId: string;
	assetId: string;
	kind: GraphicKind;
	fields: Record<string, string>;
	/** Steps list: one per row in order; others: []. */
	rows: Array<{ text: string; startSec: number; endSec: number }>;
	/** The entry's shown words (a Steps list: its rows' anchor words). */
	words: Array<{ wordId: string; startSec: number; endSec: number }>;
	/** Source seconds. */
	startSec: number;
	endSec: number;
	/** The first shown word carries `caption.up`. */
	up: boolean;
}

/** A block never ends under this, even when the next of its kind starts sooner. */
const BLOCK_MIN_S = 0.3;

type TimedWord = AxcutTranscript["words"][number];

const isShown = (word: TimedWord): boolean =>
	!word.caption?.hidden && !word.text.split(/\s+/).every((piece) => piece.length === 0);

function endOfLineHolding(lines: readonly CaptionLine[], wordId: string, fallback: number): number {
	for (const line of lines) {
		if (line.words.some((word) => word.wordId === wordId)) return line.endSec;
	}
	return fallback;
}

/** The end of a graphic from its own words, in source seconds, before the next one of its kind. */
function endOf(
	entry: DrawnGraphic,
	start: number,
	last: { wordId: string; endSec: number },
	lines: readonly CaptionLine[],
): number {
	const ms = (value: number) => value / 1000;
	switch (entry.kind) {
		case "pill": {
			const end = endOfLineHolding(lines, last.wordId, last.endSec);
			return Math.min(Math.max(end, start + ms(TIMING.pill.minMs)), start + ms(TIMING.pill.maxMs));
		}
		case "title": {
			const end = last.endSec + ms(TIMING.title.afterMs);
			return Math.min(
				Math.max(end, start + ms(TIMING.title.minMs)),
				start + ms(TIMING.title.maxMs),
			);
		}
		case "lower-third":
			return Math.min(
				Math.max(last.endSec, start + ms(TIMING.lowerThird.minMs)),
				start + ms(TIMING.lowerThird.maxMs),
			);
		case "follow":
			return Math.min(
				Math.max(last.endSec, start + ms(TIMING.follow.minMs)),
				start + ms(TIMING.follow.maxMs),
			);
		case "steps":
			return endOfLineHolding(lines, last.wordId, last.endSec) + ms(TIMING.steps.afterMs);
	}
}

/**
 * The graphics of one asset as blocks in source seconds, in the order they start. An entry with no
 * shown word is not planned. A block ends at most where the next block of its kind starts, and
 * never under {@link BLOCK_MIN_S}.
 */
export function planGraphics(args: {
	transcript: AxcutTranscript;
	entries: readonly DrawnGraphic[];
	lines: readonly CaptionLine[];
	/** Whether the words' `caption.up` counts: false for translated lines, which ignore it too. */
	useUp?: boolean;
}): GraphicBlock[] {
	const { transcript, entries, lines } = args;
	const useUp = args.useUp ?? true;
	const byId = new Map<string, TimedWord>();
	for (const word of transcript.words) if (!byId.has(word.id)) byId.set(word.id, word);
	const blocks: GraphicBlock[] = [];
	for (const entry of entries) {
		const picked: TimedWord[] =
			entry.kind === "steps"
				? entry.rows.flatMap((row) => {
						const word = byId.get(row.wordId);
						return word && isShown(word) ? [word] : [];
					})
				: entry.wordIds.flatMap((id) => {
						const word = byId.get(id);
						return word && isShown(word) ? [word] : [];
					});
		if (picked.length === 0) continue;
		const first = picked[0];
		const last = picked[picked.length - 1];
		const start = first.startSec;
		const end = endOf(entry, start, { wordId: last.id, endSec: last.endSec }, lines);
		blocks.push({
			entryId: entry.entryId,
			assetId: entry.assetId,
			kind: entry.kind,
			fields: { ...entry.fields },
			rows: entry.rows.flatMap((row) => {
				const word = byId.get(row.wordId);
				return word && isShown(word)
					? [{ text: row.text, startSec: word.startSec, endSec: word.endSec }]
					: [];
			}),
			words: picked.map((word) => ({
				wordId: word.id,
				startSec: word.startSec,
				endSec: word.endSec,
			})),
			startSec: start,
			endSec: Math.max(end, start + BLOCK_MIN_S),
			up: useUp && first.caption?.up === true,
		});
	}
	// Ties on the start go by id, so the earlier id comes first and ends where the later one starts.
	blocks.sort(
		(a, b) =>
			a.startSec - b.startSec || a.entryId.localeCompare(b.entryId, "en", { numeric: true }),
	);
	for (const [at, block] of blocks.entries()) {
		const following = blocks.slice(at + 1).find((other) => other.kind === block.kind);
		const next = following ? following.startSec : Number.POSITIVE_INFINITY;
		block.endSec = Math.max(Math.min(block.endSec, next), block.startSec + BLOCK_MIN_S);
	}
	return blocks;
}

export interface GraphicPiece {
	block: GraphicBlock;
	index: number;
	startMs: number;
	endMs: number;
	entrance: boolean;
	exit: boolean;
	/** Steps list: where each row starts on this stretch (the first row at the piece's start if it is before it); others: []. */
	rowStartsMs: number[];
}

/**
 * Each block on the ruler: one piece for each stretch it lands on. The first piece has the
 * entrance and the last the exit, so a seam cut comes in once and goes out once.
 */
export function graphicPieces(
	blocks: readonly GraphicBlock[],
	placements: readonly TranscriptPlacement[],
): GraphicPiece[] {
	const all: GraphicPiece[] = [];
	for (const block of blocks) {
		const spans = sourceSpanToTimelineSpans(block.assetId, block.startSec, block.endSec, [
			...placements,
		]).sort((a, b) => a.startSec - b.startSec);
		const mine: GraphicPiece[] = [];
		for (const [index, span] of spans.entries()) {
			const startMs = Math.round(span.startSec * 1000);
			const endMs = Math.max(Math.round(span.endSec * 1000), startMs + 1);
			// A row before this stretch starts at its start; one on a later stretch at its end.
			const rowStartsMs = block.rows.map((row) =>
				wordStartOnSpanMs(block.assetId, row, span, [...placements]),
			);
			mine.push({ block, index, startMs, endMs, entrance: false, exit: false, rowStartsMs });
		}
		for (const piece of mine) {
			piece.entrance = piece.index === 0;
			piece.exit = piece.index === mine.length - 1;
		}
		all.push(...mine);
	}
	return all.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}
