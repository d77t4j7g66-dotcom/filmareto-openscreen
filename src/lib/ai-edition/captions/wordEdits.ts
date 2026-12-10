// The edits a user makes to how the captions cut a transcript into lines: where a line ends,
// which words stay together, which words are left out, and what a line says.
//
// Every one is a pure `(document, ...) => document`, and every one writes the transcript
// through `withTranscript` (so the legacy `document.transcript` mirror cannot drift from the
// per-asset entry) and moves the project to the plugin line rules, because a line edit means
// nothing to the legacy grouping.
//
// A caption edit is NOT a transcript edit. It never adds, removes or retimes a word and never
// cuts video: it sets a flag in `word.caption`, or it rewrites a word's TEXT through
// `setWordText`, which keeps `originalText` / `source` straight. Words are addressed in the
// order of `transcript.words`, the order the caption engine reads them in.
//
// An edit that changes nothing (a cut on a word that already ends its line, a line retyped as
// it is shown) returns the very same document, so it moves no project to the plugin rules and
// gives the caller nothing to save.

import { applyScriptEdits, setWordText, withTranscript } from "../document/transcript";
import type { AxcutDocument, AxcutTranscript, AxcutWord } from "../schema";
import { planScriptMatch, scriptTextOf } from "./scriptMatch";
import { getCaptionSettings, patchCaptionSettings } from "./settings";

type CaptionFlags = NonNullable<AxcutWord["caption"]>;
type FlagChange = { [K in keyof CaptionFlags]?: boolean };

const FLAG_KEYS = ["breakAfter", "noBreak", "hidden", "up"] as const;

/**
 * The word with those flags set (`true`) or cleared (`false`); a flag not named stays as it was.
 * A flag is stored as `true` or not at all, and a word left with none loses its `caption`
 * key altogether, so a hide that is undone leaves the word exactly as it was.
 *
 * The very same word comes back when no flag ends up different, which is what lets an edit
 * that changes nothing be recognised as one (`changeFlags`, `commit`).
 */
export function withFlags(word: AxcutWord, change: FlagChange): AxcutWord {
	const on = (key: keyof CaptionFlags): boolean => change[key] ?? word.caption?.[key] === true;
	if (FLAG_KEYS.every((key) => on(key) === (word.caption?.[key] === true))) return word;
	const caption: CaptionFlags = {
		...(on("breakAfter") ? { breakAfter: true as const } : {}),
		...(on("noBreak") ? { noBreak: true as const } : {}),
		...(on("hidden") ? { hidden: true as const } : {}),
		...(on("up") ? { up: true as const } : {}),
	};
	const { caption: _previous, ...rest } = word;
	return Object.keys(caption).length > 0 ? { ...rest, caption } : rest;
}

// A cut and a join on the same word say opposite things, so setting one clears the other.
const CUT: FlagChange = { breakAfter: true, noBreak: false };
const JOIN: FlagChange = { noBreak: true, breakAfter: false };

function transcriptOf(document: AxcutDocument, assetId: string): AxcutTranscript {
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) {
		throw new Error(`Cannot edit the captions of asset "${assetId}": it has no transcript`);
	}
	return transcript;
}

/** Where the word sits in `transcript.words`. */
function positionOf(transcript: AxcutTranscript, wordId: string): number {
	const position = transcript.words.findIndex((word) => word.id === wordId);
	if (position < 0) {
		throw new Error(`Cannot edit the captions of missing transcript word "${wordId}"`);
	}
	return position;
}

/** The positions of the words, in the order of the transcript, each once. */
function positionsOf(transcript: AxcutTranscript, wordIds: readonly string[]): number[] {
	return [...new Set(wordIds.map((id) => positionOf(transcript, id)))].sort((a, b) => a - b);
}

/** The transcript with those flag changes, or the very same transcript when none of them
 *  changes a flag. */
function changeFlags(
	transcript: AxcutTranscript,
	changes: ReadonlyMap<number, FlagChange>,
): AxcutTranscript {
	const words = transcript.words.map((word, position) => {
		const change = changes.get(position);
		return change ? withFlags(word, change) : word;
	});
	return words.every((word, position) => word === transcript.words[position])
		? transcript
		: { ...transcript, words };
}

/**
 * Write the edited transcript, and make sure the project reads the plugin rules. When the
 * edit left the transcript as it was, the document comes back as it is: nothing is written,
 * a legacy project is not moved to the plugin rules by an edit that did nothing, and the
 * caller sees no new document to save or to push on the undo stack.
 *
 * The settings are written only when they have to change. A project that has never stored
 * captions already reads `"plugin"`, and writing a blob there would freeze the landscape
 * default inset into it: that default depends on the output aspect, which an edit like this
 * has no way to know (`patchCaptionSettings` explains why the first write is the one that
 * matters). A legacy project has a blob already, so its insets are not at stake.
 */
function commit(
	document: AxcutDocument,
	before: AxcutTranscript,
	after: AxcutTranscript,
): AxcutDocument {
	if (after === before) return document;
	const written = withTranscript(document, after);
	return getCaptionSettings(written).lineRules === "plugin"
		? written
		: patchCaptionSettings(written, { lineRules: "plugin" });
}

/** End the line after this word. */
export function cutCaptionLineAfter(
	document: AxcutDocument,
	assetId: string,
	wordId: string,
): AxcutDocument {
	const transcript = transcriptOf(document, assetId);
	const changes = new Map([[positionOf(transcript, wordId), CUT]]);
	return commit(document, transcript, changeFlags(transcript, changes));
}

/** Left out of the captions: hidden, or with no text (`displayWords` skips both). */
const isLeftOut = (word: AxcutWord): boolean =>
	word.caption?.hidden === true || word.text.trim() === "";

/**
 * Join the line that ends at this word to the next one.
 *
 * The captions move the cut of a word that is left out back onto the word before it (`displayWords`,
 * so that only that line changes). So a cut on the words left out right after this one ends this
 * word's line too, and the join would not hold: those words lose their cut as well. Their other
 * flags stay.
 */
export function joinCaptionGap(
	document: AxcutDocument,
	assetId: string,
	wordId: string,
): AxcutDocument {
	const transcript = transcriptOf(document, assetId);
	const position = positionOf(transcript, wordId);
	const changes = new Map<number, FlagChange>([[position, JOIN]]);
	for (let next = position + 1; next < transcript.words.length; next += 1) {
		const word = transcript.words[next];
		if (!word || !isLeftOut(word)) break;
		changes.set(next, { breakAfter: false });
	}
	return commit(document, transcript, changeFlags(transcript, changes));
}

/**
 * Keep these words on one line, and on a line of their own: a cut goes before the first of
 * them and after the last, and a join between every two.
 *
 * The run is everything from the first selected word to the last in transcript order, so a
 * selection with a gap in it still keeps the words in the gap on the line. A run that opens
 * the transcript has nothing before it to cut.
 */
export function keepCaptionWordsOnOneLine(
	document: AxcutDocument,
	assetId: string,
	wordIds: readonly string[],
): AxcutDocument {
	if (wordIds.length === 0) return document;
	const transcript = transcriptOf(document, assetId);
	const positions = positionsOf(transcript, wordIds);
	const first = positions[0] ?? 0;
	const last = positions[positions.length - 1] ?? first;
	const changes = new Map<number, FlagChange>();
	if (first > 0) changes.set(first - 1, CUT);
	for (let position = first; position < last; position += 1) changes.set(position, JOIN);
	changes.set(last, CUT);
	return commit(document, transcript, changeFlags(transcript, changes));
}

/** Leave these words out of the captions (or put them back). The transcript keeps them. */
export function setCaptionWordsHidden(
	document: AxcutDocument,
	assetId: string,
	wordIds: readonly string[],
	hidden: boolean,
): AxcutDocument {
	if (wordIds.length === 0) return document;
	const transcript = transcriptOf(document, assetId);
	const changes = new Map<number, FlagChange>(
		positionsOf(transcript, wordIds).map((position) => [position, { hidden }]),
	);
	return commit(document, transcript, changeFlags(transcript, changes));
}

/** The same text: trimmed and NFC-normalised, but case, tonos and punctuation count. */
const sameText = (a: string, b: string): boolean =>
	a.trim().normalize("NFC") === b.trim().normalize("NFC");

/**
 * Say what these words should say instead, without changing how many there are or when.
 *
 * `typed` is split on white space. Every word but the last takes one token, in order; the
 * last takes all that is left, joined by a space, so a name with a space in it
 * («Κοσμο ντάτα») lands in ONE word. A word that has no token is hidden and keeps its text,
 * so that typing fewer words than the line has shortens the line without losing the
 * transcript. Typing nothing hides them all.
 *
 * A token is compared with the word's CURRENT text exactly, after trimming and NFC normalisation:
 * case, tonos and punctuation all count, so «πρώτο» over «πρωτο», «θεσαλονίκη» over
 * «Θεσαλονίκη» and «τέλος» over «τέλος.» are edits. (They have to be: the spell check marks the
 * spelling it asked about, tonos and case kept, and the list shows the transcript's raw text.) A word
 * whose token is its text keeps it untouched, so retyping a line as it is shown changes nothing. A
 * word that takes a token is shown again if it was hidden.
 *
 * The text goes through `setWordText`, so `originalText` and `source` follow the usual rule,
 * and a synthesized word stays synthesized.
 *
 * A line retyped as it is shown changes nothing, and then the very same document comes back.
 */
export function fixCaptionWords(
	document: AxcutDocument,
	assetId: string,
	wordIds: readonly string[],
	typed: string,
): AxcutDocument {
	if (wordIds.length === 0) return document;
	const transcript = transcriptOf(document, assetId);
	const positions = positionsOf(transcript, wordIds);
	const tokens = typed.split(/\s+/).filter((token) => token.length > 0);
	const lastSlot = positions.length - 1;

	let next = transcript;
	const changes = new Map<number, FlagChange>();
	positions.forEach((position, slot) => {
		const word = transcript.words[position];
		if (!word) return;
		const token = slot < lastSlot ? tokens[slot] : tokens.slice(slot).join(" ");
		if (!token) {
			if (word.caption?.hidden !== true) changes.set(position, { hidden: true });
			return;
		}
		if (!sameText(token, word.text)) next = setWordText(next, word.id, token);
		if (word.caption?.hidden === true) changes.set(position, { hidden: false });
	});
	return commit(document, transcript, changeFlags(next, changes));
}

/**
 * Spell the words of this asset from the project's script: the teleprompter's scenes and the
 * script part of the caption box (`planScriptMatch`), the same match a transcription runs when it
 * lands. The "Match the script" button calls it.
 *
 * Unlike every edit above it is a correction of the TEXT, like one made in the Transcript pane, so
 * it does not touch the line rules (it goes through `withTranscript`, not `commit`): the words it
 * hides matter only on the plugin rules, and a project is on those when its user chose them.
 *
 * The very same document comes back when there is no script, no transcript for the asset, or
 * nothing the match would change, so a second press writes nothing.
 */
export function withScriptMatched(document: AxcutDocument, assetId: string): AxcutDocument {
	const script = scriptTextOf(document);
	if (!script) return document;
	const transcript = document.transcripts.find((t) => t.assetId === assetId);
	if (!transcript) return document;
	const matched = applyScriptEdits(transcript, planScriptMatch(transcript.words, script).edits);
	return matched === transcript ? document : withTranscript(document, matched);
}

/**
 * Write what the script box holds into the project (`project.captionScript`): the pasted script
 * and the key words, as one text, as it was typed. Empty text (nothing, or only white space)
 * removes the key, so a project that never had a script, or lost it, carries none.
 *
 * Unlike the edits above it returns `null`, not the same document, when the text is what is stored
 * already (an empty one counts as nothing), so the box can skip the save on a blur that changed
 * nothing. It touches nothing else: not the line rules, not a transcript. What the script does to
 * the words is `withScriptMatched`'s, on a press of "Match the script".
 */
export function withCaptionScript(document: AxcutDocument, text: string): AxcutDocument | null {
	const next = text.trim() === "" ? "" : text;
	if ((document.project.captionScript ?? "") === next) return null;
	const { captionScript: _previous, ...project } = document.project;
	return { ...document, project: next === "" ? project : { ...project, captionScript: next } };
}
