// The subtitle stepping aside for a graphic: the words a span of source seconds covers leave their
// lines, and the words that stay form lines of their own. Pure; nothing here draws.

import type { CaptionLine, LineWord } from "../lines";

/** A stretch of source seconds the subtitle leaves to a graphic. */
export interface AsideSpan {
	startSec: number;
	endSec: number;
}

/** Whisper words overlap their neighbours by a few ms; less than this is not "inside" a span. */
export const ASIDE_TOLERANCE_S = 0.03;

/**
 * Whether the word is in a span: it overlaps it by more than 30 ms, or its midpoint is inside it
 * (a very short word). A neighbour that only touches the span's edge stays in the subtitle.
 */
export function wordInAside(word: LineWord, spans: readonly AsideSpan[]): boolean {
	const middle = (word.startSec + word.endSec) / 2;
	return spans.some((span) => {
		const overlap = Math.min(word.endSec, span.endSec) - Math.max(word.startSec, span.startSec);
		// Strictly inside: a zero-duration word has no overlap, but one inside the span is covered.
		const inside = middle > span.startSec && middle < span.endSec;
		return overlap > ASIDE_TOLERANCE_S || inside;
	});
}

/**
 * The lines with the words a span overlaps dropped. A run of kept words is a line of its own: it
 * starts at the line's start when it holds the line's first word (else at its first word) and ends
 * at the line's end when it holds the line's last word (else at the end of its last kept word). A
 * line no span touches comes back as the same object; a line with no words is left alone.
 */
export function stepAside(
	lines: readonly CaptionLine[],
	spans: readonly AsideSpan[],
	shown: (word: LineWord) => string,
): CaptionLine[] {
	if (spans.length === 0) return [...lines];
	const out: CaptionLine[] = [];
	for (const line of lines) {
		if (line.words.length === 0 || !line.words.some((word) => wordInAside(word, spans))) {
			out.push(line);
			continue;
		}
		let run: LineWord[] = [];
		const close = (isLast: boolean) => {
			if (run.length === 0) return;
			const startsLine = run[0] === line.words[0];
			out.push({
				startSec: startsLine ? line.startSec : run[0].startSec,
				endSec: isLast ? line.endSec : run[run.length - 1].endSec,
				text: run
					.map(shown)
					.filter((text) => text !== "")
					.join(" "),
				words: run,
			});
			run = [];
		};
		for (const word of line.words) {
			if (wordInAside(word, spans)) close(false);
			else run.push(word);
		}
		close(true);
	}
	return out;
}

/**
 * The emphasis entries whose words are ALL inside a span: they are covered by the graphic, and the
 * planner must say so, because on the stepped lines they would have no words left and be skipped
 * without a trace. Only words the lines carry count; an entry none of whose words is in the lines
 * is not this function's to judge. Asset -> entry ids.
 */
export function coveredByAside(
	lines: ReadonlyMap<string, readonly CaptionLine[]>,
	drawn: ReadonlyMap<string, ReadonlyArray<{ entryId: string; wordIds: readonly string[] }>>,
	aside: ReadonlyMap<string, readonly AsideSpan[]>,
): Map<string, Set<string>> {
	const covered = new Map<string, Set<string>>();
	for (const [assetId, entries] of drawn) {
		const spans = aside.get(assetId);
		if (!spans || spans.length === 0) continue;
		const inLines = new Map<string, LineWord[]>();
		for (const line of lines.get(assetId) ?? []) {
			for (const word of line.words) {
				const list = inLines.get(word.wordId);
				if (list) list.push(word);
				else inLines.set(word.wordId, [word]);
			}
		}
		const ids = new Set<string>();
		for (const entry of entries) {
			const words = entry.wordIds.flatMap((id) => inLines.get(id) ?? []);
			if (words.length > 0 && words.every((word) => wordInAside(word, spans))) {
				ids.add(entry.entryId);
			}
		}
		if (ids.size > 0) covered.set(assetId, ids);
	}
	return covered;
}
