import { readEmphasis, withEmphasis } from "../captions/emphasis/model";
import { type GraphicEntry, readGraphics, withGraphics } from "../captions/graphics/model";
import { planScriptMatch, type ScriptEdit, scriptTextOf } from "../captions/scriptMatch";
import type { AxcutDocument, AxcutTranscript, AxcutWord } from "../schema";
import {
	type InsertSide,
	insertGeneratedClip,
	isGeneratedAssetId,
	removeGeneratedClips,
	retextGeneratedClip,
} from "./insertion";
import {
	insertGeneratedTrack,
	isTrackAsset,
	removeGeneratedTracks,
	retextGeneratedTrack,
} from "./insertionTrack";

const CJK_EDGE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const CLOSING_PUNCTUATION = /^[,.;:!?%。，、；：！？…）)\]}>》」』】〕]/u;
const TRAILING_CLOSING_PUNCTUATION = /[,.;:!?%。，、；：！？…）)\]}>》」』】〕]+$/u;
const OPENING_PUNCTUATION = /[([<{《「『【〔（]$/u;

// The CJK-compaction rule is deliberately LANGUAGE-AGNOSTIC: two adjacent Han /
// Hiragana / Katakana characters never carry a space between them in any script
// that uses them. Gating it on the `language` tag would corrupt transcripts whose
// stored tag is "auto" (a real persisted value — see transcribe.ts's language
// fallback) or "yue": the join would inject ASCII spaces between Chinese runs.
function joinSegmentText(texts: string[]): string {
	const tokens = texts.map((text) => text.trim()).filter((text) => text.length > 0);
	return tokens.reduce((joined, token) => {
		if (joined.length === 0) return token;
		if (CLOSING_PUNCTUATION.test(token) || OPENING_PUNCTUATION.test(joined)) {
			return joined + token;
		}
		const leftContentEdge = [...joined.replace(TRAILING_CLOSING_PUNCTUATION, "")].at(-1) ?? "";
		// Spread reads the edges by CODE POINT: `.at(-1)` / `[0]` would return half a
		// surrogate pair, so a non-BMP Han edge (e.g. U+20000) would miss CJK_EDGE
		// and receive an ASCII space.
		if (CJK_EDGE.test(leftContentEdge) && CJK_EDGE.test([...token][0] ?? "")) {
			return joined + token;
		}
		return `${joined} ${token}`;
	}, "");
}

/**
 * Apply the new text to ONE word, keeping its provenance straight.
 *
 * `originalText` is the transcriber's own text, captured the first time the user
 * rewrites the word and never overwritten afterwards — a second edit still reverts
 * to what Whisper said, not to the first correction. Typing the original back
 * clears the pair, so a round trip leaves no word flagged as corrected whose
 * correction is a no-op.
 *
 * Rewriting a word also clears its `fix`: a word the script spelled is no longer the
 * script's once somebody types over it.
 */
function rewriteWord(word: AxcutWord, text: string): AxcutWord {
	// A rewrite is somebody's own text, so what the script said about the word no longer
	// stands (`fix`). `applyScriptEdits` puts it back when the script is the one rewriting.
	const { fix: _script, ...own } = word;
	// A synthesized word has no transcribed text behind it, so there is nothing to
	// revert to and nothing to record: rewriting one leaves it synthesized.
	if (own.source === "synth") return { ...own, text };
	const original = own.originalText ?? own.text;
	if (text === original) {
		const { originalText: _reverted, source: _wasUser, ...rest } = own;
		return { ...rest, text };
	}
	return { ...own, text, originalText: original, source: "user" };
}

export function setWordText(
	transcript: AxcutTranscript,
	wordId: string,
	text: string,
): AxcutTranscript {
	const targetWord = transcript.words.find((word) => word.id === wordId);
	if (!targetWord) {
		throw new Error(`Cannot set text for missing transcript word "${wordId}"`);
	}

	const owningSegment = transcript.segments.find((segment) => segment.id === targetWord.segmentId);
	if (!owningSegment) {
		throw new Error(
			`Transcript word "${wordId}" references missing segment "${targetWord.segmentId}"`,
		);
	}
	if (!owningSegment.wordIds.includes(wordId)) {
		throw new Error(`Segment "${owningSegment.id}" does not reference target word "${wordId}"`);
	}

	const wordsById = new Map(transcript.words.map((word) => [word.id, word]));
	for (const referencedWordId of owningSegment.wordIds) {
		const referencedWord = wordsById.get(referencedWordId);
		if (!referencedWord) {
			throw new Error(
				`Segment "${owningSegment.id}" references missing word "${referencedWordId}"`,
			);
		}
		if (referencedWord.segmentId !== owningSegment.id) {
			throw new Error(
				`Segment "${owningSegment.id}" references word "${referencedWordId}" which belongs to segment "${referencedWord.segmentId}"`,
			);
		}
	}

	const words = transcript.words.map((word) =>
		word.id === wordId ? rewriteWord(word, text) : word,
	);
	const updatedWordsById = new Map(words.map((word) => [word.id, word]));
	const segmentText = joinSegmentText(
		owningSegment.wordIds.map(
			(referencedWordId) => updatedWordsById.get(referencedWordId)?.text ?? "",
		),
	);
	const segments = transcript.segments.map((segment) =>
		segment.id === owningSegment.id ? { ...segment, text: segmentText } : segment,
	);

	return { ...transcript, words, segments };
}

/**
 * Write a transcript into the document — the ONLY safe way to do it.
 *
 * The document carries the same transcript twice: the per-asset `transcripts[]`
 * entry, and the legacy `transcript` mirror that a couple of readers still fall
 * back to. Writing one without the other leaves two divergent copies on disk,
 * where the mirror keeps serving the pre-edit text forever. Nothing outside this
 * function may assemble that pair.
 *
 * Lives here rather than in `transcribe.ts` (which re-exports it for its existing
 * importers): it is a pure document operation, and the Whisper adapter is not the
 * place a caller should have to look for it.
 */
export function withTranscript(
	document: AxcutDocument,
	transcript: AxcutTranscript,
): AxcutDocument {
	const transcripts = [
		...document.transcripts.filter((t) => t.assetId !== transcript.assetId),
		transcript,
	];
	return {
		...document,
		transcript:
			document.project.primaryAssetId === transcript.assetId ? transcript : document.transcript,
		transcripts,
	};
}

/**
 * {@link setWordText}, addressed the way the UI has it: an asset and a word, not a
 * transcript object. Goes through `withTranscript`, so a caller cannot forget the
 * legacy mirror.
 */
export function setDocumentWordText(
	document: AxcutDocument,
	assetId: string,
	wordId: string,
	text: string,
): AxcutDocument {
	// An inserted word's length IS its text, so rewriting it resizes the clip — or the take
	// fragment — it plays on, and renames the file. Nothing a plain transcript write can say.
	if (isGeneratedAssetId(assetId)) {
		return isTrackAsset(document, assetId)
			? retextGeneratedTrack(document, wordId, text)
			: retextGeneratedClip(document, wordId, text);
	}
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) {
		throw new Error(`Cannot edit a word of asset "${assetId}": it has no transcript`);
	}
	return withTranscript(document, setWordText(transcript, wordId, text));
}

/**
 * Write what the script match planned (`planScriptMatch`).
 *
 * An edit with text sets that text through {@link setWordText}, so `originalText` and `source`
 * follow the usual rule, and marks the word `fix: "script"`: the script spelled it, he did not
 * type it. An edit with `""` HIDES the word instead (`caption.hidden`): its text stays what was
 * heard and it gets no fix, since nothing was spelled. A text that is the word's own already is
 * nothing to write, and a word that is hidden already is not hidden twice.
 *
 * The one case that is no fix: the script says what the transcriber heard in the first place, which
 * `setWordText` reads as putting the original back, and the word is then simply as heard.
 *
 * The very same transcript comes back when no edit changes anything, so a second match over a
 * transcript the first one fixed writes nothing. It never adds, removes or retimes a word.
 */
export function applyScriptEdits(
	transcript: AxcutTranscript,
	edits: readonly ScriptEdit[],
): AxcutTranscript {
	let next = transcript;
	for (const { wordId, text } of edits) {
		const word = next.words.find((candidate) => candidate.id === wordId);
		if (!word) throw new Error(`Cannot apply a script edit to missing transcript word "${wordId}"`);
		if (text === "") {
			if (word.caption?.hidden === true) continue;
			next = replaceWord(next, { ...word, caption: { ...word.caption, hidden: true } });
		} else if (word.text !== text) {
			const written = setWordText(next, wordId, text);
			const rewritten = written.words.find((candidate) => candidate.id === wordId);
			next =
				rewritten?.source === "user"
					? replaceWord(written, { ...rewritten, fix: "script" })
					: written;
		}
	}
	return next;
}

/** The transcript with this word swapped for its edited self, by id. */
function replaceWord(transcript: AxcutTranscript, word: AxcutWord): AxcutTranscript {
	return {
		...transcript,
		words: transcript.words.map((candidate) => (candidate.id === word.id ? word : candidate)),
	};
}

export type { InsertSide } from "./insertion";

/** Add a word nobody said. It becomes a CLIP — see `insertion.ts`, which is the whole of
 *  what an insertion is. */
export function insertDocumentWord(
	document: AxcutDocument,
	assetId: string,
	anchorWordId: string,
	side: InsertSide,
	text: string,
): AxcutDocument {
	// Which lane the caret was in decides which shape the insertion takes — a clip in the
	// film, a fragment in the take. It is the only thing that differs between them.
	return isTrackAsset(document, assetId)
		? insertGeneratedTrack(document, assetId, anchorWordId, side, text)
		: insertGeneratedClip(document, assetId, anchorWordId, side, text);
}

/** Delete inserted words, taking the whole set at once: a Backspace over several of them
 *  has to be ONE write, or undoing it takes as many presses as there were words.
 *
 *  `assetId` is not read. Each inserted word names its own clip and its own asset, so the
 *  set can span several of them and the caller does not have to group by section. */
export function removeDocumentWords(
	document: AxcutDocument,
	_assetId: string,
	wordIds: readonly string[],
): AxcutDocument {
	// Each is a no-op for a word the other lane owns, so the set can span both.
	return removeGeneratedTracks(removeGeneratedClips(document, wordIds), wordIds);
}

/** What {@link carryOverWordEdits} managed to save from the previous transcript. */
export interface WordEditCarryOver {
	transcript: AxcutTranscript;
	/** Word corrections re-applied to the new transcript. */
	carried: number;
	/** Word corrections the new transcript left no place for. These are lost. */
	dropped: number;
	/** Words that carried caption flags or a script fix and found a word to move onto. */
	flagsCarried: number;
	/** Words that carried caption flags or a script fix and found none. These are lost. */
	flagsDropped: number;
	/** Emphasis entries that moved onto the new words. */
	emphasisCarried: number;
	/** Emphasis entries with an end that found no new word. These are lost. */
	emphasisDropped: number;
	/** Graphic entries (and Steps rows) that moved onto the new words. */
	graphicsCarried: number;
	/** Graphic entries and Steps rows that found no new word, or landed on one another. Lost. */
	graphicsDropped: number;
}

type CaptionFlags = NonNullable<AxcutWord["caption"]>;

const CAPTION_FLAG_KEYS = ["breakAfter", "noBreak", "hidden", "up"] as const;

/** Two spans that merely touch do not overlap; this also swallows float dust. */
const OVERLAP_EPSILON = 1e-9;

/**
 * How much of the SHORTER of two words (the previous one and the new one) they must overlap for
 * the new word to be where the previous one went. A word the new run heard 50 ms later still
 * qualifies; a neighbour that only grazes it does not, however little else is there.
 */
const MIN_OVERLAP_OF_SHORTER = 0.4;

const isTextEdit = (word: AxcutWord): boolean =>
	word.source === "user" && word.originalText !== undefined;

/** The caption flags a word really sets. A key that is not `true` is not a flag. */
function setCaptionFlags(word: AxcutWord): CaptionFlags | undefined {
	const flags: CaptionFlags = {};
	for (const key of CAPTION_FLAG_KEYS) {
		if (word.caption?.[key] === true) flags[key] = true;
	}
	return Object.keys(flags).length > 0 ? flags : undefined;
}

const overlapSec = (a: AxcutWord, b: AxcutWord): number =>
	Math.min(a.endSec, b.endSec) - Math.max(a.startSec, b.startSec);

/**
 * Whether two runs are in the same language. The engine stores "auto" when it did not
 * report one, so an unknown language counts as the same rather than as a mismatch.
 */
function sameLanguage(previous: string, next: string): boolean {
	return previous === next || previous === "auto" || next === "auto";
}

/**
 * The new word a previous word moves onto: the not-yet-claimed one it overlaps the most,
 * the earlier one on a tie. `candidates` come in time order, so "first best" IS the earlier.
 *
 * A word qualifies only when the two overlap by at least 40 % of the shorter of them
 * (`MIN_OVERLAP_OF_SHORTER`), asked of each candidate: a short word wholly inside the previous
 * one is taken over a long neighbour that overlaps more but only grazes it.
 *
 * With `sameWordOnly` a word also qualifies only when the new run heard the very same text there
 * (the previous word's own transcribed text: its `originalText` if it was corrected).
 */
function pickTarget(
	source: AxcutWord,
	candidates: readonly AxcutWord[],
	claimed: ReadonlySet<string>,
	sameWordOnly: boolean,
): AxcutWord | undefined {
	const heard = source.originalText ?? source.text;
	let best: AxcutWord | undefined;
	let bestOverlap = 0;
	for (const word of candidates) {
		if (claimed.has(word.id)) continue;
		if (sameWordOnly && word.text !== heard) continue;
		const overlap = overlapSec(source, word);
		if (overlap <= bestOverlap + OVERLAP_EPSILON) continue;
		const shorter = Math.min(source.endSec - source.startSec, word.endSec - word.startSec);
		if (overlap + OVERLAP_EPSILON < MIN_OVERLAP_OF_SHORTER * shorter) continue;
		best = word;
		bestOverlap = overlap;
	}
	return best;
}

/**
 * Ranges of words (`fromWordId`..`toWordId`, ids of `previous`) moved onto the words of `next`
 * by time. Each end goes to the new word it overlaps the most, among those that overlap it by at
 * least 40 % of the shorter of the two (`pickTarget`); another language only to a word with the
 * very same text. A range whose ends are not both found, or land out of order, is dropped and
 * counted. Nothing is claimed: two ends, of one range or of two, may share a new word.
 */
export function carryRangesByTime<T extends { fromWordId: string; toWordId: string }>(
	previous: AxcutTranscript | null | undefined,
	next: AxcutTranscript,
	ranges: readonly T[],
): { carried: T[]; dropped: number } {
	const before = new Map((previous?.words ?? []).map((word) => [word.id, word]));
	const candidates = [...next.words].sort((a, b) => a.startSec - b.startSec);
	const place = new Map(candidates.map((word, index) => [word.id, index]));
	const sameWordOnly = !sameLanguage(previous?.language ?? "auto", next.language);
	const none: ReadonlySet<string> = new Set();
	const carried: T[] = [];
	let dropped = 0;
	for (const range of ranges) {
		const from = before.get(range.fromWordId);
		const to = before.get(range.toWordId);
		const start = from && pickTarget(from, candidates, none, sameWordOnly);
		const end = to && pickTarget(to, candidates, none, sameWordOnly);
		if (!start || !end || (place.get(start.id) ?? 0) > (place.get(end.id) ?? 0)) {
			dropped += 1;
			continue;
		}
		carried.push({ ...range, fromWordId: start.id, toWordId: end.id });
	}
	return { carried, dropped };
}

interface GraphicRowRange {
	fromWordId: string;
	toWordId: string;
	entryIndex: number;
	text: string;
}

/**
 * The graphic entries of `previous` moved onto the words of `next` by time, as emphasis is. A
 * Steps row is carried as a degenerate range (its word to itself); a row that finds no word is
 * lost, and an entry left with no row goes with it. The reader then has the last word
 * (`readGraphics`): rows or entries it drops, for sharing a word or running out of order, are
 * lost too. Counts are in rows for a Steps list and in entries for any other kind.
 */
function carryGraphics(
	previous: AxcutTranscript | null | undefined,
	next: AxcutTranscript,
): { entries: GraphicEntry[]; carried: number; dropped: number } {
	const entries = previous ? readGraphics(previous) : [];
	if (entries.length === 0) return { entries: [], carried: 0, dropped: 0 };
	let dropped = 0;
	const plain: { entry: GraphicEntry; index: number }[] = [];
	const rowRanges: GraphicRowRange[] = [];
	entries.forEach((entry, index) => {
		if (entry.kind === "steps" && entry.rows) {
			for (const row of entry.rows) {
				rowRanges.push({
					fromWordId: row.wordId,
					toWordId: row.wordId,
					entryIndex: index,
					text: row.text,
				});
			}
		} else {
			plain.push({ entry, index });
		}
	});
	const movedPlain = carryRangesByTime(
		previous,
		next,
		plain.map(({ entry, index }) => ({ ...entry, entryIndex: index })),
	);
	const movedRows = carryRangesByTime(previous, next, rowRanges);
	dropped += movedPlain.dropped + movedRows.dropped;

	const moved: { index: number; entry: GraphicEntry }[] = [];
	for (const { entryIndex, ...entry } of movedPlain.carried) {
		moved.push({ index: entryIndex, entry });
	}
	entries.forEach((entry, index) => {
		if (entry.kind !== "steps" || !entry.rows) return;
		const rows = movedRows.carried
			.filter((row) => row.entryIndex === index)
			.map((row) => ({ wordId: row.fromWordId, text: row.text }));
		if (rows.length === 0) return;
		moved.push({
			index,
			entry: {
				...entry,
				fromWordId: rows[0].wordId,
				toWordId: rows[rows.length - 1].wordId,
				rows,
			},
		});
	});
	moved.sort((a, b) => a.index - b.index);
	const units = (list: readonly GraphicEntry[]) =>
		list.reduce(
			(sum, entry) => sum + (entry.kind === "steps" && entry.rows ? entry.rows.length : 1),
			0,
		);
	const carriedEntries = moved.map(({ entry }) => entry);
	const survivors = readGraphics(withGraphics(next, carriedEntries));
	const carried = units(survivors);
	dropped += units(carriedEntries) - carried;
	return { entries: survivors, carried, dropped };
}

/**
 * Re-apply the user's work on the words onto a freshly transcribed transcript: their
 * corrections, the caption flags they set (`caption`) and the words a script fixed (`fix`).
 *
 * A transcription run REPLACES the asset's transcript wholesale, and word ids are
 * positional (`word_17` is another word in the next run), so carrying by id is impossible:
 * the work is carried by TIME. Each previous word that has any, in time order, moves onto
 * the new word it overlaps the most that no earlier one has taken, among those that overlap it
 * by at least 40 % of the shorter of the two (`pickTarget`). The target gets the
 * corrected text (through `setWordText`, so the new word's own text becomes its
 * `originalText`), the flags and the fix, all on that one word. A previous word no new word
 * overlaps that much is lost, and counted so the caller can say so.
 *
 * - Same language (or an unknown one, "auto"): the largest overlap wins even when the new
 *   run heard something else there, which is the point: a better model rarely repeats the
 *   old mistake, and the user's fix is about the moment, not the misspelling.
 * - Another language: the strict rule. Only a new word with the very same text counts, so
 *   French corrections are never stamped onto Spanish words, and a flag follows the same
 *   rule rather than landing on whatever word was said there.
 *
 * The emphasis entries of the previous transcript are carried too, by time as well
 * (`carryRangesByTime`), and put on the returned transcript.
 *
 * `confidence` is never carried: it describes the new run's own reading of the word.
 */
export function carryOverWordEdits(
	previous: AxcutTranscript | null | undefined,
	next: AxcutTranscript,
): WordEditCarryOver {
	const sources = (previous?.words ?? [])
		.map((word) => ({
			word,
			corrected: isTextEdit(word),
			flags: setCaptionFlags(word),
			fixed: word.fix === "script",
		}))
		.filter((source) => source.corrected || source.flags !== undefined || source.fixed)
		// Stable: words that start together keep the order they were listed in.
		.sort((a, b) => a.word.startSec - b.word.startSec);
	// Insertions are not carried, and no longer need to be: each one is a CLIP of its own,
	// on its own asset, so re-transcribing this recording does not touch it. It stays exactly
	// where it sits on the ruler — which is more than the time-matching this replaces ever
	// managed.
	const previousEmphasis = previous ? readEmphasis(previous) : [];
	const moved =
		previousEmphasis.length > 0
			? carryRangesByTime(previous, next, previousEmphasis)
			: { carried: [], dropped: 0 };
	// What lands on the same words as another entry is not kept (`readEmphasis`): count it lost.
	const surviving = moved.carried.length > 0 ? readEmphasis(withEmphasis(next, moved.carried)) : [];
	const emphasis = {
		carried: surviving,
		dropped: moved.dropped + (moved.carried.length - surviving.length),
	};
	// With no emphasis to carry the very same `next` comes back, untouched.
	const withCarriedEmphasis = (transcript: AxcutTranscript): AxcutTranscript =>
		previousEmphasis.length > 0 ? withEmphasis(transcript, emphasis.carried) : transcript;
	// Graphics are carried by word ids of `next`, which no correction or flag changes. With none to
	// carry `withGraphics` hands the same transcript back.
	const graphics = carryGraphics(previous, next);
	const graphicsCounts = { graphicsCarried: graphics.carried, graphicsDropped: graphics.dropped };
	const withAllCarried = (transcript: AxcutTranscript): AxcutTranscript =>
		withGraphics(withCarriedEmphasis(transcript), graphics.entries);
	const emphasisCounts = {
		emphasisCarried: emphasis.carried.length,
		emphasisDropped: emphasis.dropped,
	};
	if (sources.length === 0) {
		return {
			transcript: withAllCarried(next),
			carried: 0,
			dropped: 0,
			flagsCarried: 0,
			flagsDropped: 0,
			...emphasisCounts,
			...graphicsCounts,
		};
	}

	// Candidates are read from `next` throughout, never from the transcript being built up:
	// a word already rewritten by an earlier correction no longer carries the text the next
	// one matches on, and `claimed` is what stops two words from landing on the same one.
	const candidates = [...next.words].sort((a, b) => a.startSec - b.startSec);
	const claimed = new Set<string>();
	// ONE rule for what a word may land on, text edits and flags alike.
	const sameWordOnly = !sameLanguage(previous?.language ?? "auto", next.language);

	const texts = new Map<string, string>();
	const extras = new Map<string, { caption?: CaptionFlags; fix?: "script" }>();
	let carried = 0;
	let dropped = 0;
	let flagsCarried = 0;
	let flagsDropped = 0;
	for (const { word, corrected, flags, fixed } of sources) {
		const hasFlags = flags !== undefined || fixed;
		const target = pickTarget(word, candidates, claimed, sameWordOnly);
		if (!target) {
			if (corrected) dropped += 1;
			if (hasFlags) flagsDropped += 1;
			continue;
		}
		claimed.add(target.id);
		if (corrected) {
			texts.set(target.id, word.text);
			carried += 1;
		}
		if (hasFlags) {
			extras.set(target.id, {
				...(flags ? { caption: flags } : {}),
				...(fixed ? { fix: "script" } : {}),
			});
			flagsCarried += 1;
		}
	}

	let transcript = next;
	for (const [id, text] of texts) transcript = setWordText(transcript, id, text);
	if (extras.size > 0) {
		transcript = {
			...transcript,
			words: transcript.words.map((word) => {
				const extra = extras.get(word.id);
				if (!extra) return word;
				return {
					...word,
					...(extra.caption ? { caption: { ...word.caption, ...extra.caption } } : {}),
					...(extra.fix ? { fix: extra.fix } : {}),
				};
			}),
		};
	}

	return {
		transcript: withAllCarried(transcript),
		carried,
		dropped,
		flagsCarried,
		flagsDropped,
		...emphasisCounts,
		...graphicsCounts,
	};
}

/**
 * A finished transcription landing on the document: it replaces the asset's transcript,
 * carrying that asset's word corrections and caption edits over (`carryOverWordEdits`), and
 * clears the failure the asset remembered from an earlier run. What could not be carried is
 * counted: `dropped` for corrections, `flagsDropped` for caption flags and script fixes. The
 * editor's queue and the MCP `transcribe` tool both land a run through here.
 *
 * When the project has a script (the teleprompter's scenes and the script part of the caption
 * box), it spells the new words after the carry-over (`planScriptMatch`, `applyScriptEdits`),
 * so every way a transcription lands gets the match.
 */
export function applyTranscriptionResult(
	document: AxcutDocument,
	transcript: AxcutTranscript,
): {
	document: AxcutDocument;
	dropped: number;
	flagsDropped: number;
	emphasisDropped: number;
	graphicsDropped: number;
} {
	const merged = carryOverWordEdits(
		document.transcripts.find((t) => t.assetId === transcript.assetId),
		transcript,
	);
	// The script spells the words last, so that what the user fixed and flagged is already in
	// place for it to leave alone (`planScriptMatch`: his own words win).
	const script = scriptTextOf(document);
	const matched = script
		? applyScriptEdits(merged.transcript, planScriptMatch(merged.transcript.words, script).edits)
		: merged.transcript;
	return {
		document: withTranscript(
			{
				...document,
				assets: document.assets.map((a) =>
					a.id === transcript.assetId && a.transcriptionFailure
						? { ...a, transcriptionFailure: null }
						: a,
				),
			},
			matched,
		),
		dropped: merged.dropped,
		flagsDropped: merged.flagsDropped,
		emphasisDropped: merged.emphasisDropped,
		graphicsDropped: merged.graphicsDropped,
	};
}

/** What a landed transcription could not keep, in the one number the toast counts. */
export function notKeptCount(landed: {
	dropped: number;
	flagsDropped: number;
	emphasisDropped: number;
	graphicsDropped: number;
}): number {
	return landed.dropped + landed.flagsDropped + landed.emphasisDropped + landed.graphicsDropped;
}

/**
 * Whisper reads at most the last 223 tokens of its prompt; 600 characters of
 * names and terms stays under that for Latin scripts (issue #1023).
 */
export const VOCABULARY_MAX_CHARS = 600;

/** The document with its names and terms set, or null when nothing changed. */
export function withVocabulary(document: AxcutDocument, text: string): AxcutDocument | null {
	const vocabulary = text.trim().slice(0, VOCABULARY_MAX_CHARS) || undefined;
	if (vocabulary === document.project.vocabulary) return null;
	return { ...document, project: { ...document.project, vocabulary } };
}
