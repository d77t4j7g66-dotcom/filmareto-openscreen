// The rows of the caption line list in the pane: one per caption line that plays, in ruler order.
//
// A row is a view, like a cue. It reads the very lines and the very placements `deriveCaptionCues`
// reads (`captionLanePlacements`, `captionLinesByAsset`), so the list shows exactly the lines the
// video shows, cut where the video cuts them. Nothing here is stored and nothing here writes: an
// edit goes through the operations in `wordEdits.ts`, addressed by `assetId` and `wordId`.
//
// Three things make a line a row, or not:
//   - it has a span on the ruler that the film still contains. A line wholly inside a cut never
//     plays and has no row; a line that straddles a cut has one;
//   - it is the line's FIRST such span. A duplicated clip plays the same line twice, and the list
//     shows it once, at its first place: an edit by word id changes both;
//   - it has a word to stand on, because the row is named after its first word.
//
// Differences from the cues that were looked at and accepted:
//   - the cue closes a breath shorter than 500 ms by holding on to the next line; the row ends where
//     its line's span ends. "The current row" is the pane's to define (the last row that has
//     started, while `currentMs < row.endMs + 500`);
//   - a line that straddles a cut is one row on both lanes, but its span differs: on the recording
//     lane the span runs across the trim, on the voiceover lane the placements are already split at
//     it, so the row ends where the take stops playing;
//   - a legacy line none of whose words is in the transcript (a transcript of segments and no
//     words) has no row: a row is named after its first word.

import { isGeneratedAssetId } from "../document/insertion";
import type { EmphasisKind } from "../looks/model";
import { readProjectLook } from "../looks/read";
import type { AxcutDocument, AxcutTranscript, AxcutWord } from "../schema";
import type { TranscriptPlacement } from "../timeline/aggregated-transcript";
import { type Interval, subtractInterval } from "../timeline/intervals";
import type { RemovedRawSpan } from "../timeline/programme-time";
import {
	captionLanePlacements,
	captionLinesByAsset,
	captionPhrases,
	shownOptionsOf,
	sourceSpanToTimelineSpans,
} from "./cues";
import { planEmphasis } from "./emphasis/blocks";
import { drawnKindsOf } from "./emphasis/kinds";
import { readEmphasis } from "./emphasis/model";
import { drawnEmphasis, drawnKindOf } from "./emphasis/resolve";
import { coveredByAside, stepAside } from "./graphics/aside";
import { deriveSpeechGraphics } from "./graphics/derive";
import { type DrawnGraphic, drawnGraphics } from "./graphics/resolve";
import { type CaptionLine, shownWordText } from "./lines";
import { type CaptionSettings, captionUsesLineEngine } from "./settings";

/** One word of a row, as the list shows it. */
export interface CaptionRowWord {
	/** The transcript word. The pieces of a multi-word fix share it, one row word each. */
	wordId: string;
	/** As the transcript stores it (a piece of it, for a multi-word fix), not as the look shows it. */
	text: string;
	/** On the ruler, in the place the row sits (see {@link CaptionRow}). */
	startMs: number;
	endMs: number;
	/** True for the words in `hiddenWords`: left out of the captions, kept in the transcript. */
	hidden: boolean;
	/** The transcript word carries his cut: the line ends after it (after its last piece). */
	endsLineByHisCut: boolean;
	/** `${assetId}:${wordId}` is in the doubts the caller passed. */
	doubt: boolean;
	/** The emphasis entry this word belongs to; the key is absent for a word with none. */
	emphasis?: RowWordEmphasis;
	/** The first speech graphic that marks this word (a Steps list marks its anchor words only). */
	graphic?: { entryId: string; kind: string };
}

/** Why an entry is not drawn: no look or a kind the look does not draw, or (Task 9) covered. */
export type EmphasisOff = false | "look" | "covered";

export interface RowWordEmphasis {
	entryId: string;
	kind: string;
	suggested: boolean;
	off: EmphasisOff;
	/** The word opens the entry's words within this row; the pieces of one fixed word all carry it. */
	first: boolean;
	/** The word closes the entry's words within this row. */
	last: boolean;
}

export interface CaptionRow {
	/**
	 * `${assetId}:${firstWordId}`, and UNIQUE among the rows, so it can be a React key as it is. A
	 * word fixed into several words can start two rows (a piece at the end of one line, the next
	 * piece at the start of the next): the first of them in ruler order keeps the plain id, the
	 * later ones get `#2`, `#3`, ... (`rec:w1`, `rec:w1#2`). The same document gives the same ids;
	 * they do not change while the lines are the same lines. To edit, use `assetId` and the
	 * `wordId`s, never this id.
	 */
	id: string;
	/** The asset whose transcript the words belong to. Edits address this asset's transcript. */
	assetId: string;
	/** The line's first span on the ruler that the film still contains. */
	startMs: number;
	endMs: number;
	/** The words the line shows, in order. */
	words: CaptionRowWord[];
	/** The words he hid that fall in this row, in time order, so the list can offer them back. */
	hiddenWords: CaptionRowWord[];
	/**
	 * The list shows it as plain text, with no way in. True for the words of an insertion, which
	 * belong to a generated asset, and when some word of the row is not in the transcript (the
	 * made-up ids of a transcript that has segments and no words).
	 */
	readOnly: boolean;
	/** The emphasis entries that touch the row, in order, once each. Absent when none does. */
	emphasis?: Array<{ entryId: string; kind: string; suggested: boolean; off: EmphasisOff }>;
	/** The speech graphics that touch the row, in order, once each. Absent when none does. */
	graphics?: Array<{ entryId: string; kind: string }>;
	/** "Captions up here": the line's first shown word carries the flag. Absent when it does not. */
	up?: true;
}

/** A stretch of ruler shorter than this is float noise at a cut's edge, not film. */
const NOISE_SEC = 5e-4;
/** The legacy lines take the words that start this long before them (see `timedWordsOfLine`). */
const LEGACY_REACH_SEC = 0.02;

interface Span {
	startSec: number;
	endSec: number;
}

/** Whether any part of the span is still in the film. */
function playsAtAll(span: Span, removed: readonly RemovedRawSpan[]): boolean {
	let left: Interval[] = [span];
	for (const cut of removed) left = subtractInterval(left, cut);
	return left.some((piece) => piece.endSec - piece.startSec > NOISE_SEC);
}

/**
 * The places on the ruler that a source stretch plays, wholly or in part. Both lanes through the
 * same test: on the recording lane a clip's span runs across a trim (the cue is simply invisible
 * there), on the voiceover lane the placements are already split at it.
 */
function spansThatPlay(
	assetId: string,
	startSec: number,
	endSec: number,
	placements: TranscriptPlacement[],
	removed: readonly RemovedRawSpan[],
): Span[] {
	return sourceSpanToTimelineSpans(assetId, startSec, endSec, placements).filter((span) =>
		playsAtAll(span, removed),
	);
}

/**
 * The line's first place on the ruler that still plays, or null when it never does.
 *
 * Not `spans[0]`: the clips are not kept in ruler order.
 */
function firstSpanThatPlays(
	assetId: string,
	line: CaptionLine,
	placements: TranscriptPlacement[],
	removed: readonly RemovedRawSpan[],
): Span | null {
	let first: Span | null = null;
	for (const span of spansThatPlay(assetId, line.startSec, line.endSec, placements, removed)) {
		if (first === null || span.startSec < first.startSec) first = span;
	}
	return first;
}

const ms = (sec: number): number => Math.round(sec * 1000);
const clamp = (value: number, low: number, high: number): number =>
	Math.min(Math.max(value, low), high);

/**
 * A source stretch on the ruler, in the row's place: the piece that plays inside the row's span
 * (a duplicated clip has one in each place) or, for a word that does not play there, the nearest.
 * A word no clip carries (a hidden word in a gap, one with no length) sits at its offset from the
 * line, held inside the row's span.
 */
function onRuler(
	assetId: string,
	word: Span,
	line: CaptionLine,
	span: Span,
	placements: TranscriptPlacement[],
): { startMs: number; endMs: number } {
	let best: Span | null = null;
	let bestGap = Number.POSITIVE_INFINITY;
	for (const piece of sourceSpanToTimelineSpans(assetId, word.startSec, word.endSec, placements)) {
		const gap = Math.max(span.startSec - piece.endSec, piece.startSec - span.endSec, 0);
		if (gap < bestGap) {
			best = piece;
			bestGap = gap;
		}
	}
	if (best) return { startMs: ms(best.startSec), endMs: ms(best.endSec) };
	const at = ms(clamp(span.startSec + (word.startSec - line.startSec), span.startSec, span.endSec));
	return { startMs: at, endMs: at };
}

/** What a row needs to know about the asset it is read from. */
interface AssetContext {
	assetId: string;
	transcript: AxcutTranscript;
	wordsById: ReadonlyMap<string, AxcutWord>;
	placements: TranscriptPlacement[];
	removed: readonly RemovedRawSpan[];
	doubts: ReadonlySet<string>;
	/** The new rules: the lines carry their own words, and he can hide one. */
	engine: boolean;
	/** What the project's look draws; empty with no look. */
	drawnKinds: readonly EmphasisKind[];
	/** The entries another entry took the line of: not drawn. */
	covered: ReadonlySet<string>;
	/** The speech graphics of this asset; empty with no look. */
	graphics: readonly DrawnGraphic[];
	/** The text of a word as the look shows it; "" for a word that is not on the screen. */
	shown: (word: { text: string }) => string;
}

/** A row, the line it is made of and where it plays, until the hidden words are handed out. */
interface BuiltRow {
	row: CaptionRow;
	line: CaptionLine;
	span: Span;
}

function rowWord(
	context: AssetContext,
	line: CaptionLine,
	span: Span,
	word: { wordId: string; text: string; startSec: number; endSec: number },
	flags: { hidden: boolean; endsLineByHisCut: boolean },
): CaptionRowWord {
	return {
		wordId: word.wordId,
		text: word.text.trim(),
		...onRuler(context.assetId, word, line, span, context.placements),
		hidden: flags.hidden,
		endsLineByHisCut: flags.endsLineByHisCut,
		doubt: context.doubts.has(`${context.assetId}:${word.wordId}`),
	};
}

/**
 * The words of a line on the new rules: its own LineWords. A LineWord that is one piece of a
 * multi-word fix keeps the transcript word's id, and stays a row word of its own.
 *
 * His cut is read off the transcript word, not off `LineWord.breakAfter`: `displayWords` moves the
 * cut of a hidden word back onto the word before it so that only that line changes, and that word
 * has no cut of its own. Both must say so, which leaves the last piece of a word that has one.
 */
function engineRowWords(context: AssetContext, line: CaptionLine, span: Span): CaptionRowWord[] {
	return line.words.map((word) =>
		rowWord(context, line, span, word, {
			hidden: false,
			endsLineByHisCut:
				context.wordsById.get(word.wordId)?.caption?.breakAfter === true &&
				word.breakAfter === true,
		}),
	);
}

/** The words a legacy line is made of: the transcript's own, by time (see `legacyClaimer`). */
function legacyRowWords(
	context: AssetContext,
	line: CaptionLine,
	span: Span,
	words: AxcutWord[],
): CaptionRowWord[] {
	return words.map((word) =>
		rowWord(
			context,
			line,
			span,
			{ ...word, wordId: word.id },
			{
				hidden: false,
				endsLineByHisCut: word.caption?.breakAfter === true,
			},
		),
	);
}

/**
 * Gives each legacy line the transcript's words that start in `[line.startSec - 0.02, line.endSec)`
 * (the window `timedWordsOfLine` uses), and each word to one line only: the window reaches back
 * past a line's start, so a short word just before it would be read by two lines.
 */
function legacyClaimer(transcript: AxcutTranscript): (line: CaptionLine) => AxcutWord[] {
	// The legacy lines are made of every word that has text, in time order.
	const spoken = transcript.words
		.filter((word) => word.text.trim().length > 0)
		.sort((a, b) => a.startSec - b.startSec);
	const claimed = new Set<string>();
	let from = 0;
	return (line) => {
		// Lines come in time order, so a word that starts before this line's reach starts before every
		// later line's too.
		while (from < spoken.length && spoken[from].startSec < line.startSec - LEGACY_REACH_SEC) from++;
		const mine: AxcutWord[] = [];
		for (let i = from; i < spoken.length && spoken[i].startSec < line.endSec; i++) {
			if (claimed.has(spoken[i].id)) continue;
			claimed.add(spoken[i].id);
			mine.push(spoken[i]);
		}
		return mine;
	};
}

/** Marks the words of each row with the emphasis entry they belong to, and the row with its entries. */
function markEmphasis(context: AssetContext, built: BuiltRow[]): void {
	const entries = readEmphasis(context.transcript);
	if (entries.length === 0) return;
	const byWord = new Map<string, number>();
	const ids = context.transcript.words.map((word) => word.id);
	for (const [index, entry] of entries.entries()) {
		const from = ids.indexOf(entry.fromWordId);
		const to = ids.indexOf(entry.toWordId);
		for (let i = from; i <= to; i++) if (!byWord.has(ids[i])) byWord.set(ids[i], index);
	}
	for (const { row } of built) {
		const inRow = new Map<number, { first: string; last: string }>();
		for (const word of row.words) {
			const index = byWord.get(word.wordId);
			if (index === undefined) continue;
			const span = inRow.get(index);
			if (span) span.last = word.wordId;
			else inRow.set(index, { first: word.wordId, last: word.wordId });
		}
		if (inRow.size === 0) continue;
		const touched = [...inRow.keys()].sort((a, b) => a - b);
		row.emphasis = touched.map((index) => {
			const entry = entries[index];
			const off: EmphasisOff =
				drawnKindOf(entry, context.drawnKinds) === null
					? "look"
					: context.covered.has(entry.id)
						? "covered"
						: false;
			return { entryId: entry.id, kind: entry.kind, suggested: entry.suggested, off };
		});
		for (const word of row.words) {
			const index = byWord.get(word.wordId);
			const span = index === undefined ? undefined : inRow.get(index);
			if (index === undefined || !span) continue;
			const entry = entries[index];
			word.emphasis = {
				entryId: entry.id,
				kind: entry.kind,
				suggested: entry.suggested,
				off: row.emphasis.find((e) => e.entryId === entry.id)?.off ?? false,
				first: word.wordId === span.first,
				last: word.wordId === span.last,
			};
		}
	}
}

/** Marks the words of each row with the speech graphic they belong to, and the row with its graphics. */
function markGraphics(context: AssetContext, built: BuiltRow[]): void {
	if (context.graphics.length === 0) return;
	const byWord = new Map<string, { entryId: string; kind: string }>();
	for (const graphic of context.graphics) {
		const ids = graphic.kind === "steps" ? graphic.rows.map((row) => row.wordId) : graphic.wordIds;
		for (const id of ids) {
			if (!byWord.has(id)) byWord.set(id, { entryId: graphic.entryId, kind: graphic.kind });
		}
	}
	for (const { row } of built) {
		const touched: Array<{ entryId: string; kind: string }> = [];
		for (const word of row.words) {
			const mark = byWord.get(word.wordId);
			if (!mark) continue;
			word.graphic = { ...mark };
			if (!touched.some((g) => g.entryId === mark.entryId)) touched.push({ ...mark });
		}
		if (touched.length > 0) row.graphics = touched;
	}
}

function rowsOfAsset(context: AssetContext, lines: readonly CaptionLine[]): BuiltRow[] {
	const claim = context.engine ? null : legacyClaimer(context.transcript);
	const built: BuiltRow[] = [];
	for (const line of lines) {
		// As the cues: a line with nothing to show is not on the screen.
		if (!line.text.trim()) continue;
		const span = firstSpanThatPlays(context.assetId, line, context.placements, context.removed);
		if (!span) continue;
		const words = claim
			? legacyRowWords(context, line, span, claim(line))
			: engineRowWords(context, line, span);
		// A row is named after its first word: a line with no word to stand on is no row.
		if (words.length === 0) continue;
		const startMs = ms(span.startSec);
		built.push({
			line,
			span,
			row: {
				id: `${context.assetId}:${words[0].wordId}`,
				assetId: context.assetId,
				startMs,
				endMs: Math.max(ms(span.endSec), startMs + 1),
				words,
				hiddenWords: [],
				...(context.engine && line.words.find((word) => context.shown(word) !== "")?.up
					? { up: true as const }
					: {}),
				readOnly:
					isGeneratedAssetId(context.assetId) ||
					words.some((word) => !context.wordsById.has(word.wordId)),
			},
		});
	}
	return built;
}

/**
 * Hands each hidden word of the asset to the row whose start, in source seconds, is the last one
 * at or before the word's own: a word before the first row goes with the first, one after the last
 * row's start with the last. Over the rows in SOURCE order (that is the order `built` is in), never
 * the ruler's, which a moved clip changes.
 *
 * A hidden word that never plays (no clip carries it, or it is inside a cut) is dropped: there is
 * nothing on the ruler to restore it into, and it must not turn up under a line it was not part of.
 */
function handOutHiddenWords(context: AssetContext, built: BuiltRow[]): void {
	if (!context.engine || built.length === 0) return;
	const hidden = context.transcript.words
		.filter((word) => word.caption?.hidden && word.text.trim().length > 0)
		.sort((a, b) => a.startSec - b.startSec);
	for (const word of hidden) {
		const plays = spansThatPlay(
			context.assetId,
			word.startSec,
			word.endSec,
			context.placements,
			context.removed,
		);
		if (plays.length === 0) continue;
		let target = built[0];
		for (const candidate of built) {
			if (candidate.line.startSec > word.startSec) break;
			target = candidate;
		}
		target.row.hiddenWords.push(
			rowWord(
				context,
				target.line,
				target.span,
				{ wordId: word.id, text: word.text, startSec: word.startSec, endSec: word.endSec },
				{ hidden: true, endsLineByHisCut: word.caption?.breakAfter === true },
			),
		);
	}
}

/**
 * The rows of the line list: one per caption line that plays, in ruler order.
 *
 * Whether the captions layer is on does not matter (the pane may show the list while the layer
 * is off), but the lane does, and so do the cuts. While a translation is showing there are no
 * rows: its lines are not the transcript's words, so an edit would not show in the video.
 *
 * `doubts` holds `${assetId}:${wordId}`.
 */
export function captionRows(
	document: AxcutDocument,
	settings: CaptionSettings,
	doubts: ReadonlySet<string>,
): CaptionRow[] {
	if ((settings.language ?? null) !== null) return [];
	const { placements, removed } = captionLanePlacements(document, settings);
	if (placements.length === 0) return [];

	const transcripts = new Map(document.transcripts.map((t) => [t.assetId, t]));
	const lines = captionLinesByAsset(document, settings, {}, placements, captionPhrases(document));
	const engine = captionUsesLineEngine(settings);
	const look = readProjectLook(document);
	const drawnKinds = look ? drawnKindsOf(look) : [];
	const drawn = engine ? drawnEmphasis(document) : new Map();
	const shownOptions = shownOptionsOf(settings);
	const shown = (word: { text: string }) => shownWordText(word.text, shownOptions);
	const graphics = deriveSpeechGraphics(document, settings, { placements, lines, asideOnly: true });
	const drawnGraphicsByAsset = drawnGraphics(document);
	// A graphic that steps the subtitle aside beats emphasis: the covered entries are found on the
	// stepped lines, with the ones all inside a span given as covered.
	const covered = coveredByAside(lines, drawn, graphics.aside);

	const rows: CaptionRow[] = [];
	for (const [assetId, assetLines] of lines) {
		const transcript = transcripts.get(assetId);
		if (!transcript) continue;
		const context: AssetContext = {
			assetId,
			transcript,
			wordsById: new Map(transcript.words.map((word) => [word.id, word])),
			placements,
			removed,
			doubts,
			engine,
			drawnKinds,
			// Per asset: entry ids are only unique inside one transcript. The rows keep every line, the
			// lockup's included; this only finds the entries that are not drawn.
			covered: drawn.has(assetId)
				? planEmphasis({
						lines: new Map([
							[assetId, stepAside(assetLines, graphics.aside.get(assetId) ?? [], shown)],
						]),
						drawn: new Map([[assetId, drawn.get(assetId) ?? []]]),
						shown,
						covered,
					}).covered
				: new Set<string>(),
			graphics: drawnGraphicsByAsset.get(assetId) ?? [],
			shown,
		};
		const built = rowsOfAsset(context, assetLines);
		handOutHiddenWords(context, built);
		markEmphasis(context, built);
		markGraphics(context, built);
		rows.push(...built.map((entry) => entry.row));
	}
	// Ruler order. The sort is stable, so two rows at one instant keep their order in the source.
	rows.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
	return withUniqueIds(rows);
}

/**
 * Two rows may start with pieces of one word, and then they would share `${assetId}:${firstWordId}`.
 * The first in ruler order keeps the plain id, the later ones count up from `#2`. A number already
 * taken (a word really called `w1#2`) is skipped, so no two rows ever share an id.
 */
function withUniqueIds(rows: CaptionRow[]): CaptionRow[] {
	const taken = new Set<string>();
	/** The last number tried for a plain id: the next repeat starts after it. */
	const lastTried = new Map<string, number>();
	for (const row of rows) {
		const plain = row.id;
		let n = lastTried.get(plain) ?? 1;
		let id = plain;
		while (taken.has(id)) id = `${plain}#${++n}`;
		lastTried.set(plain, n);
		taken.add(id);
		row.id = id;
	}
	return rows;
}
