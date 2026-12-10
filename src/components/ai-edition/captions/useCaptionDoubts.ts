// The words the caption line list marks as doubts, as `${assetId}:${wordId}`.
//
// `captionDoubts` (pure) decides from three sources; this hook gathers them:
//   - the spell check: the macOS Greek dictionary, asked through the native bridge. Slow and
//     outside the page, so it is debounced, sent in chunks, and never asked twice for a spelling;
//   - the script's near misses: `planScriptMatch` over each transcript and the COMMITTED script,
//     the very match "Match the script" runs, only to read what it nearly matched;
//   - the words he owns: the script's words and the key words, which are never a doubt.

import { useEffect, useMemo, useRef, useState } from "react";
import { captionDoubts } from "@/lib/ai-edition/captions/doubts";
import { bareWord } from "@/lib/ai-edition/captions/greekText";
import { ownWordsOf, planScriptMatch, scriptTextOf } from "@/lib/ai-edition/captions/scriptMatch";
import type { AxcutDocument, AxcutTranscript } from "@/lib/ai-edition/schema";
import { nativeBridgeClient } from "@/native";

/** The wait after the last change of a transcript before the dictionary is asked. */
export const SPELL_DEBOUNCE_MS = 500;
/** The most spellings one question to the dictionary holds: a rejected word costs it a few ms. */
export const SPELL_CHUNK = 300;

/** Only a word with a Greek letter is asked about: the dictionary is the Greek one. */
const GREEK_LETTER = /\p{Script=Greek}/u;

/** An elision («σ'αγαπώ», «απ’»): the dictionary rejects the elided form, so it is no doubt. */
const APOSTROPHE = /['’]/;

const NO_TRANSCRIPTS: readonly AxcutTranscript[] = [];
const NO_WORDS: ReadonlySet<string> = new Set();
/** Cannot occur in a spelling, so it can join them into one comparable string. */
const SEPARATOR = "\u0000";

/**
 * The spellings worth asking about, each once, in the order they are met: the words of every
 * transcript that have a Greek letter, that he did not hide and that were not fixed by hand or by
 * the script, and that have no apostrophe (an elision is not asked: the dictionary rejects it). A
 * spelling is what the dictionary is asked (`bareWord`: tonos and case kept), so «πρώτο» and
 * «πρωτο» are two.
 */
function spellingsOf(transcripts: readonly AxcutTranscript[]): string[] {
	const seen = new Set<string>();
	const spellings: string[] = [];
	for (const transcript of transcripts) {
		for (const word of transcript.words) {
			if (word.caption?.hidden || word.source === "user") continue;
			const spelling = bareWord(word.text);
			if (
				spelling === "" ||
				!GREEK_LETTER.test(spelling) ||
				APOSTROPHE.test(spelling) ||
				seen.has(spelling)
			) {
				continue;
			}
			seen.add(spelling);
			spellings.push(spelling);
		}
	}
	return spellings;
}

/** What a transcript says, as far as the match is concerned: its words, ids and texts, in order. */
const contentOf = (transcript: AxcutTranscript): string =>
	transcript.words.map((word) => `${word.id}${SEPARATOR}${word.text}`).join("\n");

interface NearEntry {
	transcript: AxcutTranscript;
	content: string;
	script: string;
	/** `${assetId}:${wordId}` of the words that nearly matched. */
	keys: string[];
}

/**
 * `planScriptMatch(...).nearMisses` for each transcript, keyed `${assetId}:${wordId}`. A transcript
 * is matched again only when the script, or what it says, changed: an edit to one asset does not
 * rerun the match on the others, and a document parsed anew by a save (new objects, same words)
 * does not rerun it at all.
 */
function nearMissesOf(
	transcripts: readonly AxcutTranscript[],
	script: string,
	cache: Map<string, NearEntry>,
): Set<string> {
	const keys = new Set<string>();
	const live = new Set<string>();
	for (const transcript of transcripts) {
		live.add(transcript.assetId);
		let entry = cache.get(transcript.assetId);
		if (entry && entry.script !== script) entry = undefined;
		if (entry && entry.transcript !== transcript) {
			// A new object: it is the same transcript if it says the same.
			entry = contentOf(transcript) === entry.content ? { ...entry, transcript } : undefined;
			if (entry) cache.set(transcript.assetId, entry);
		}
		if (!entry) {
			entry = {
				transcript,
				content: contentOf(transcript),
				script,
				keys: planScriptMatch(transcript.words, script).nearMisses.map(
					(wordId) => `${transcript.assetId}:${wordId}`,
				),
			};
			cache.set(transcript.assetId, entry);
		}
		for (const key of entry.keys) keys.add(key);
	}
	for (const assetId of [...cache.keys()]) if (!live.has(assetId)) cache.delete(assetId);
	return keys;
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean =>
	a.size === b.size && [...a].every((item) => b.has(item));

/**
 * The words of the document that are in doubt, as `${assetId}:${wordId}`. The same set comes back
 * while nothing changed, so a caller can memoize on it.
 */
export function useCaptionDoubts(
	document: AxcutDocument | null,
	options: { debounceMs?: number } = {},
): ReadonlySet<string> {
	const debounceMs = options.debounceMs ?? SPELL_DEBOUNCE_MS;
	// Keyed on the transcripts and the script, never on the whole document: a slider dragged in the
	// pane replaces the document many times a second.
	const transcripts = document?.transcripts ?? NO_TRANSCRIPTS;
	const scriptText = document ? scriptTextOf(document) : "";
	const captionScript = document?.project.captionScript ?? "";

	// ── the spell check
	// The content, not the array: a save parses the document anew and the array is a new one. Joined
	// inside the memo: a pane that re-renders on every tick of the playhead must not redo it.
	const spellingsKey = useMemo(() => spellingsOf(transcripts).join(SEPARATOR), [transcripts]);
	/** Every spelling sent, answered or still out: never sent twice. Cleared for a failed question. */
	const asked = useRef(new Set<string>());
	const misspelledRef = useRef(new Set<string>());
	const [misspelled, setMisspelled] = useState<ReadonlySet<string>>(NO_WORDS);
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	useEffect(() => {
		const toAsk = spellingsKey === "" ? [] : spellingsKey.split(SEPARATOR);
		const ask = async () => {
			const needed = toAsk.filter((spelling) => !asked.current.has(spelling));
			if (needed.length === 0) return;
			// Marked as asked at once, so a change of the transcript while the answer is out does not
			// send the same words again. The answer is NOT dropped when that change comes: only
			// when the hook is gone.
			for (const spelling of needed) asked.current.add(spelling);
			for (let from = 0; from < needed.length; from += SPELL_CHUNK) {
				const chunk = needed.slice(from, from + SPELL_CHUNK);
				let answer: Record<string, string[]> | null | undefined;
				try {
					answer = await nativeBridgeClient.aiEdition.checkSpelling(chunk);
				} catch {
					// Not answered: it goes out again after the next change of the transcript, not before.
					for (const spelling of chunk) asked.current.delete(spelling);
					continue;
				}
				if (!mounted.current) return;
				let added = false;
				// The KEYS, as the dictionary was asked: the spelling is what it rejected.
				for (const key of Object.keys(answer ?? {})) {
					if (misspelledRef.current.has(key)) continue;
					misspelledRef.current.add(key);
					added = true;
				}
				if (added) setMisspelled(new Set(misspelledRef.current));
			}
		};
		const timer = setTimeout(() => void ask(), debounceMs);
		return () => clearTimeout(timer);
	}, [spellingsKey, debounceMs]);

	// ── the script
	const nearCache = useRef(new Map<string, NearEntry>());
	const nearMisses = useMemo(
		() => (scriptText === "" ? NO_WORDS : nearMissesOf(transcripts, scriptText, nearCache.current)),
		[transcripts, scriptText],
	);
	const ownWords = useMemo(
		() => ownWordsOf(scriptText, captionScript),
		[scriptText, captionScript],
	);

	const doubts = useMemo(
		() => captionDoubts({ transcripts, misspelled, nearMisses, ownWords }),
		[transcripts, misspelled, nearMisses, ownWords],
	);
	// The same set while its members are the same (the memo above runs again when a save replaces
	// the transcripts by equal ones).
	const stable = useRef<ReadonlySet<string>>(doubts);
	if (stable.current !== doubts && !sameSet(stable.current, doubts)) stable.current = doubts;
	return stable.current;
}
