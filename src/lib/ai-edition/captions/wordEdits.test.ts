import { describe, expect, it } from "vitest";
import type { AxcutDocument, AxcutTranscript, AxcutWord } from "../schema";
import { createEmptyDocument, ensureDocument } from "../schema";
import { displayWords } from "./lines";
import { scriptTextOf } from "./scriptMatch";
import { getCaptionSettings } from "./settings";
import {
	cutCaptionLineAfter,
	fixCaptionWords,
	joinCaptionGap,
	keepCaptionWordsOnOneLine,
	setCaptionWordsHidden,
	withCaptionScript,
	withScriptMatched,
} from "./wordEdits";

// Asset "a" is the project's primary asset. Its words w1..w6 sit in two segments
// (w1-w3, w4-w6), 0.5 s apart. Asset "b" is a second recording whose words an edit on
// "a" must never touch.
const TEXTS = ["Καλημέρα", "σας", "στην", "Θεσαλονίκη", "και", "τέλος."];

function transcriptA(texts: readonly string[] = TEXTS): AxcutTranscript {
	const words: AxcutWord[] = texts.map((text, i) => ({
		id: `w${i + 1}`,
		segmentId: i < 3 ? "s1" : "s2",
		startSec: i * 0.5,
		endSec: i * 0.5 + 0.4,
		text,
	}));
	return {
		assetId: "a",
		language: "el",
		segments: [
			{
				id: "s1",
				kind: "speech",
				startSec: 0,
				endSec: 1.4,
				text: texts.slice(0, 3).join(" "),
				wordIds: ["w1", "w2", "w3"],
			},
			{
				id: "s2",
				kind: "speech",
				startSec: 1.5,
				endSec: 2.9,
				text: texts.slice(3).join(" "),
				wordIds: ["w4", "w5", "w6"],
			},
		],
		words,
	};
}

function transcriptB(): AxcutTranscript {
	return {
		assetId: "b",
		language: "el",
		segments: [
			{
				id: "bs1",
				kind: "speech",
				startSec: 0,
				endSec: 1,
				text: "άλλο κείμενο",
				wordIds: ["b1", "b2"],
			},
		],
		words: [
			{ id: "b1", segmentId: "bs1", startSec: 0, endSec: 0.4, text: "άλλο" },
			{ id: "b2", segmentId: "bs1", startSec: 0.5, endSec: 0.9, text: "κείμενο" },
		],
	};
}

function makeDoc(
	options: { texts?: readonly string[]; captions?: Record<string, unknown> | null } = {},
): AxcutDocument {
	const a = transcriptA(options.texts);
	return {
		...createEmptyDocument({ projectId: "p1", title: "Words" }),
		project: {
			...createEmptyDocument({ projectId: "p1", title: "Words" }).project,
			primaryAssetId: "a",
		},
		assets: ["a", "b"].map((id) => ({
			id,
			kind: "video",
			label: id,
			originalPath: `/rec/${id}.mp4`,
			cameraTrack: null,
		})),
		// The legacy mirror of the primary asset's transcript, as a saved project carries it.
		transcript: a,
		transcripts: [a, transcriptB()],
		legacyEditor:
			options.captions === null ? null : { captions: options.captions ?? { enabled: true } },
	} as AxcutDocument;
}

/** A project with stored captions and no `lineRules`: the legacy rules. */
const legacyDoc = () => makeDoc({ captions: { enabled: true, fontSize: 60 } });
/** A project that has never stored captions: it already reads the plugin rules. */
const freshDoc = () => makeDoc({ captions: null });

const transcriptOf = (doc: AxcutDocument, assetId: string): AxcutTranscript => {
	const found = doc.transcripts.find((t) => t.assetId === assetId);
	if (!found) throw new Error(`no transcript for ${assetId}`);
	return found;
};

const wordOf = (doc: AxcutDocument, wordId: string, assetId = "a"): AxcutWord => {
	const found = transcriptOf(doc, assetId).words.find((w) => w.id === wordId);
	if (!found) throw new Error(`no word ${wordId}`);
	return found;
};

/** Every flag set on a word, as one object (a word with none has no `caption` key). */
const flagsOf = (doc: AxcutDocument, wordId: string) => wordOf(doc, wordId).caption;

const OPERATIONS: Record<string, (doc: AxcutDocument) => AxcutDocument> = {
	cutCaptionLineAfter: (doc) => cutCaptionLineAfter(doc, "a", "w2"),
	joinCaptionGap: (doc) => joinCaptionGap(doc, "a", "w2"),
	keepCaptionWordsOnOneLine: (doc) => keepCaptionWordsOnOneLine(doc, "a", ["w2", "w3", "w4"]),
	setCaptionWordsHidden: (doc) => setCaptionWordsHidden(doc, "a", ["w3"], true),
	fixCaptionWords: (doc) => fixCaptionWords(doc, "a", ["w3", "w4"], "στη Θεσσαλονίκη"),
};

describe("every caption edit", () => {
	for (const [name, operation] of Object.entries(OPERATIONS)) {
		describe(name, () => {
			it("moves a legacy project to the plugin rules and keeps its other settings", () => {
				const next = operation(legacyDoc());
				const settings = getCaptionSettings(next);
				expect(settings.lineRules).toBe("plugin");
				expect(settings.enabled).toBe(true);
				expect(settings.fontSize).toBe(60);
			});

			it("leaves a project with no stored captions without any, since it already reads plugin", () => {
				// Writing a blob there would freeze the landscape inset into a portrait project:
				// the caller of an edit has no aspect to give `patchCaptionSettings`.
				const next = operation(freshDoc());
				expect(getCaptionSettings(next).lineRules).toBe("plugin");
				expect(next.legacyEditor).toBeNull();
			});

			it("writes through withTranscript, so the legacy mirror matches", () => {
				const next = operation(legacyDoc());
				expect(next.transcript).toEqual(transcriptOf(next, "a"));
				expect(next.transcript).not.toEqual(legacyDoc().transcript);
			});

			it("never adds, removes or retimes a word", () => {
				const before = legacyDoc();
				const next = operation(before);
				const timing = (doc: AxcutDocument) =>
					transcriptOf(doc, "a").words.map((w) => [w.id, w.segmentId, w.startSec, w.endSec]);
				expect(transcriptOf(next, "a").words.length).toBe(6);
				expect(timing(next)).toEqual(timing(before));
				expect(transcriptOf(next, "a").segments.map((s) => s.wordIds)).toEqual(
					transcriptOf(before, "a").segments.map((s) => s.wordIds),
				);
			});

			it("leaves the other asset's transcript and the input document as they were", () => {
				const before = legacyDoc();
				const snapshot = structuredClone(before);
				const next = operation(before);
				expect(transcriptOf(next, "b")).toEqual(transcriptOf(before, "b"));
				expect(before).toEqual(snapshot);
			});
		});
	}

	it("keeps the legacy mirror when the edited asset is not the primary one", () => {
		const before = legacyDoc();
		const next = cutCaptionLineAfter(before, "b", "b1");
		expect(next.transcript).toEqual(before.transcript);
		expect(wordOf(next, "b1", "b").caption).toEqual({ breakAfter: true });
	});

	it("refuses an asset with no transcript and a word the transcript does not have", () => {
		expect(() => cutCaptionLineAfter(legacyDoc(), "nope", "w1")).toThrow(/nope/);
		expect(() => cutCaptionLineAfter(legacyDoc(), "a", "w99")).toThrow(/w99/);
		expect(() => joinCaptionGap(legacyDoc(), "a", "w99")).toThrow(/w99/);
		expect(() => setCaptionWordsHidden(legacyDoc(), "a", ["w1", "w99"], true)).toThrow(/w99/);
		expect(() => keepCaptionWordsOnOneLine(legacyDoc(), "a", ["w99"])).toThrow(/w99/);
		expect(() => fixCaptionWords(legacyDoc(), "a", ["w99"], "x")).toThrow(/w99/);
	});

	it("returns the same document for an empty selection", () => {
		const doc = legacyDoc();
		expect(keepCaptionWordsOnOneLine(doc, "a", [])).toBe(doc);
		expect(setCaptionWordsHidden(doc, "a", [], true)).toBe(doc);
		expect(fixCaptionWords(doc, "a", [], "x")).toBe(doc);
	});
});

describe("an edit that changes nothing", () => {
	// Returns the very same document, so a legacy project is not moved to the plugin rules by an
	// edit that did nothing, and the caller has no new document to save or push to the undo stack.

	/** A legacy project whose word already carries these flags. */
	const legacyWith = (wordId: string, caption: NonNullable<AxcutWord["caption"]>) => {
		const doc = legacyDoc();
		const a = transcriptOf(doc, "a");
		return withTranscriptWords(doc, {
			...a,
			words: a.words.map((w) => (w.id === wordId ? { ...w, caption } : w)),
		});
	};

	it("fixCaptionWords, when every token is exactly the text of its word", () => {
		const doc = legacyDoc();
		const next = fixCaptionWords(doc, "a", ["w3", "w4"], "στην Θεσαλονίκη");
		expect(next).toBe(doc);
		expect(getCaptionSettings(next).lineRules).toBe("legacy");
	});

	it("fixCaptionWords, when a token differs only by white space around it or by how it is composed", () => {
		const doc = legacyDoc();
		expect(fixCaptionWords(doc, "a", ["w3", "w4"], "  στην \n Θεσαλονίκη  ")).toBe(doc);
		// «Θεσαλονίκη» with the tonos as a combining mark (NFD) is the same text as the one stored.
		expect(fixCaptionWords(doc, "a", ["w3", "w4"], "στην Θεσαλονίκη".normalize("NFD"))).toBe(doc);
	});

	it("fixCaptionWords, when the line is retyped exactly as it is", () => {
		const doc = legacyDoc();
		expect(fixCaptionWords(doc, "a", ["w1", "w2", "w3"], "Καλημέρα σας στην")).toBe(doc);
	});

	it("fixCaptionWords, for a word that is already hidden and has no token", () => {
		const doc = legacyWith("w3", { hidden: true });
		expect(fixCaptionWords(doc, "a", ["w3"], "")).toBe(doc);
	});

	it("setCaptionWordsHidden, when it shows a word that is visible", () => {
		const doc = legacyDoc();
		expect(setCaptionWordsHidden(doc, "a", ["w3"], false)).toBe(doc);
		expect(setCaptionWordsHidden(doc, "a", ["w3", "w4"], false)).toBe(doc);
	});

	it("setCaptionWordsHidden, when it hides a word that is hidden", () => {
		const doc = legacyWith("w3", { hidden: true });
		expect(setCaptionWordsHidden(doc, "a", ["w3"], true)).toBe(doc);
	});

	it("cutCaptionLineAfter, on a word that already ends its line", () => {
		const doc = legacyWith("w2", { breakAfter: true });
		expect(cutCaptionLineAfter(doc, "a", "w2")).toBe(doc);
	});

	it("joinCaptionGap, on a word that is already joined to the next", () => {
		const doc = legacyWith("w2", { noBreak: true });
		expect(joinCaptionGap(doc, "a", "w2")).toBe(doc);
	});

	it("keepCaptionWordsOnOneLine, on a run that is already kept", () => {
		const doc = legacyWith("w2", { noBreak: true });
		const kept = keepCaptionWordsOnOneLine(doc, "a", ["w2", "w3", "w4"]);
		expect(kept).not.toBe(doc);
		expect(keepCaptionWordsOnOneLine(kept, "a", ["w2", "w3", "w4"])).toBe(kept);
	});

	it("is the same on a project that already reads the plugin rules", () => {
		const cut = cutCaptionLineAfter(legacyDoc(), "a", "w2");
		expect(cutCaptionLineAfter(cut, "a", "w2")).toBe(cut);
		expect(setCaptionWordsHidden(cut, "a", ["w3"], false)).toBe(cut);
		expect(fixCaptionWords(cut, "a", ["w3", "w4"], "στην Θεσαλονίκη")).toBe(cut);
	});

	it("still moves a legacy project when a flag really changes", () => {
		const doc = legacyWith("w2", { noBreak: true });
		const next = cutCaptionLineAfter(doc, "a", "w2");
		expect(next).not.toBe(doc);
		expect(flagsOf(next, "w2")).toEqual({ breakAfter: true });
		expect(getCaptionSettings(next).lineRules).toBe("plugin");
	});
});

describe("cutCaptionLineAfter", () => {
	it("flags the word as the end of its line and moves the project to the plugin rules", () => {
		const next = cutCaptionLineAfter(legacyDoc(), "a", "w2");
		expect(flagsOf(next, "w2")).toEqual({ breakAfter: true });
		expect(getCaptionSettings(next).lineRules).toBe("plugin");
	});

	it("clears a join on the same word", () => {
		const joined = joinCaptionGap(legacyDoc(), "a", "w2");
		const next = cutCaptionLineAfter(joined, "a", "w2");
		expect(flagsOf(next, "w2")).toEqual({ breakAfter: true });
	});

	it("leaves the other flags of the word, and every other word, alone", () => {
		const hidden = setCaptionWordsHidden(legacyDoc(), "a", ["w2"], true);
		const next = cutCaptionLineAfter(hidden, "a", "w2");
		expect(flagsOf(next, "w2")).toEqual({ breakAfter: true, hidden: true });
		for (const id of ["w1", "w3", "w4", "w5", "w6"]) {
			expect(wordOf(next, id)).not.toHaveProperty("caption");
		}
	});

	it("does not touch the text of the word", () => {
		const next = cutCaptionLineAfter(legacyDoc(), "a", "w2");
		expect(wordOf(next, "w2").text).toBe("σας");
		expect(wordOf(next, "w2")).not.toHaveProperty("source");
	});
});

describe("joinCaptionGap", () => {
	it("flags the word as joined to the next one, and clears a cut on it", () => {
		const cut = cutCaptionLineAfter(legacyDoc(), "a", "w2");
		const next = joinCaptionGap(cut, "a", "w2");
		expect(flagsOf(next, "w2")).toEqual({ noBreak: true });
		expect(getCaptionSettings(next).lineRules).toBe("plugin");
	});

	it("works on a word that had no flags", () => {
		const next = joinCaptionGap(legacyDoc(), "a", "w2");
		expect(flagsOf(next, "w2")).toEqual({ noBreak: true });
	});

	describe("when words are hidden right after it", () => {
		/** w2 shown, then w3 (and w4) hidden with a cut each: the cut of a hidden word ends w2's line. */
		const cutAndHidden = (ids: string[]) =>
			ids.reduce(
				(doc, id) => setCaptionWordsHidden(cutCaptionLineAfter(doc, "a", id), "a", [id], true),
				legacyDoc(),
			);
		const displayed = (doc: AxcutDocument) => displayWords(transcriptOf(doc, "a").words);
		const cutAfter = (doc: AxcutDocument, wordId: string) =>
			displayed(doc).find((word) => word.wordId === wordId)?.breakAfter === true;

		it("clears the cut a hidden word carries, which the captions read as the cut of the word before it", () => {
			const doc = cutAndHidden(["w3"]);
			// The cut of the hidden w3 shows on w2: the line ends there.
			expect(cutAfter(doc, "w2")).toBe(true);
			const next = joinCaptionGap(doc, "a", "w2");
			expect(flagsOf(next, "w2")).toEqual({ noBreak: true });
			expect(flagsOf(next, "w3")).toEqual({ hidden: true });
			expect(cutAfter(next, "w2")).toBe(false);
		});

		it("clears the cut of every hidden word in the run right after it", () => {
			const next = joinCaptionGap(cutAndHidden(["w3", "w4"]), "a", "w2");
			expect(flagsOf(next, "w3")).toEqual({ hidden: true });
			expect(flagsOf(next, "w4")).toEqual({ hidden: true });
		});

		it("leaves a cut on a word that shows, and on a hidden word beyond one that shows", () => {
			let doc = cutAndHidden(["w4"]);
			doc = cutCaptionLineAfter(doc, "a", "w3");
			const next = joinCaptionGap(doc, "a", "w2");
			// w3 shows: the run of hidden words right after w2 is empty.
			expect(flagsOf(next, "w3")).toEqual({ breakAfter: true });
			expect(flagsOf(next, "w4")).toEqual({ breakAfter: true, hidden: true });
		});

		it("leaves their other flags alone, and every word before it", () => {
			let doc = cutAndHidden(["w3"]);
			doc = cutCaptionLineAfter(doc, "a", "w1");
			const next = joinCaptionGap(doc, "a", "w2");
			expect(flagsOf(next, "w1")).toEqual({ breakAfter: true });
			expect(flagsOf(next, "w3")).toEqual({ hidden: true });
		});

		it("is a change, not a no-op, when the word is joined already and only the hidden word held the cut", () => {
			const joined = joinCaptionGap(legacyDoc(), "a", "w2");
			const held = setCaptionWordsHidden(cutCaptionLineAfter(joined, "a", "w3"), "a", ["w3"], true);
			expect(flagsOf(held, "w2")).toEqual({ noBreak: true });
			expect(flagsOf(held, "w3")).toEqual({ breakAfter: true, hidden: true });
			const next = joinCaptionGap(held, "a", "w2");
			expect(next).not.toBe(held);
			expect(flagsOf(next, "w3")).toEqual({ hidden: true });
		});

		it("treats a word with no text as hidden, as the captions do", () => {
			const empty = makeDoc({
				captions: { enabled: true },
				texts: ["Καλημέρα", "σας", "", "Θεσαλονίκη", "και", "τέλος."],
			});
			const doc = cutCaptionLineAfter(empty, "a", "w3");
			expect(flagsOf(doc, "w3")).toEqual({ breakAfter: true });
			expect(cutAfter(doc, "w2")).toBe(true);
			const next = joinCaptionGap(doc, "a", "w2");
			expect(wordOf(next, "w3")).not.toHaveProperty("caption");
			expect(cutAfter(next, "w2")).toBe(false);
		});
	});
});

describe("keepCaptionWordsOnOneLine", () => {
	it("joins the run, ends it, and starts it on a new line", () => {
		const next = keepCaptionWordsOnOneLine(legacyDoc(), "a", ["w2", "w3", "w4"]);
		expect(flagsOf(next, "w1")).toEqual({ breakAfter: true });
		expect(flagsOf(next, "w2")).toEqual({ noBreak: true });
		expect(flagsOf(next, "w3")).toEqual({ noBreak: true });
		expect(flagsOf(next, "w4")).toEqual({ breakAfter: true });
		expect(wordOf(next, "w5")).not.toHaveProperty("caption");
		expect(wordOf(next, "w6")).not.toHaveProperty("caption");
		expect(getCaptionSettings(next).lineRules).toBe("plugin");
	});

	it("replaces the old cuts and joins on the words it sets", () => {
		let doc = legacyDoc();
		doc = cutCaptionLineAfter(doc, "a", "w2"); // a cut inside the run
		doc = joinCaptionGap(doc, "a", "w4"); // a join on the run's last word
		doc = joinCaptionGap(doc, "a", "w1"); // a join on the word before the run
		const next = keepCaptionWordsOnOneLine(doc, "a", ["w2", "w3", "w4"]);
		expect(flagsOf(next, "w1")).toEqual({ breakAfter: true });
		expect(flagsOf(next, "w2")).toEqual({ noBreak: true });
		expect(flagsOf(next, "w4")).toEqual({ breakAfter: true });
	});

	it("reads the run in the order of the transcript, whatever order it is given in", () => {
		const next = keepCaptionWordsOnOneLine(legacyDoc(), "a", ["w4", "w2", "w3"]);
		expect(flagsOf(next, "w1")).toEqual({ breakAfter: true });
		expect(flagsOf(next, "w2")).toEqual({ noBreak: true });
		expect(flagsOf(next, "w3")).toEqual({ noBreak: true });
		expect(flagsOf(next, "w4")).toEqual({ breakAfter: true });
	});

	it("keeps the words between the first and the last of a gappy selection on the line too", () => {
		const next = keepCaptionWordsOnOneLine(legacyDoc(), "a", ["w2", "w4"]);
		expect(flagsOf(next, "w2")).toEqual({ noBreak: true });
		expect(flagsOf(next, "w3")).toEqual({ noBreak: true });
		expect(flagsOf(next, "w4")).toEqual({ breakAfter: true });
	});

	it("needs no cut before a run that opens the transcript", () => {
		const next = keepCaptionWordsOnOneLine(legacyDoc(), "a", ["w1", "w2"]);
		expect(flagsOf(next, "w1")).toEqual({ noBreak: true });
		expect(flagsOf(next, "w2")).toEqual({ breakAfter: true });
	});

	it("handles one word: it gets a line of its own", () => {
		const next = keepCaptionWordsOnOneLine(legacyDoc(), "a", ["w3"]);
		expect(flagsOf(next, "w2")).toEqual({ breakAfter: true });
		expect(flagsOf(next, "w3")).toEqual({ breakAfter: true });
	});
});

describe("setCaptionWordsHidden", () => {
	it("hides and shows a word, and leaves no empty caption object behind", () => {
		const hidden = setCaptionWordsHidden(legacyDoc(), "a", ["w3"], true);
		expect(flagsOf(hidden, "w3")).toEqual({ hidden: true });
		expect(getCaptionSettings(hidden).lineRules).toBe("plugin");

		const shown = setCaptionWordsHidden(hidden, "a", ["w3"], false);
		expect(wordOf(shown, "w3")).not.toHaveProperty("caption");
		expect(wordOf(shown, "w3")).toEqual(wordOf(legacyDoc(), "w3"));
	});

	it("takes a whole set at once", () => {
		const next = setCaptionWordsHidden(legacyDoc(), "a", ["w3", "w4", "w5"], true);
		expect(flagsOf(next, "w3")).toEqual({ hidden: true });
		expect(flagsOf(next, "w4")).toEqual({ hidden: true });
		expect(flagsOf(next, "w5")).toEqual({ hidden: true });
		expect(wordOf(next, "w2")).not.toHaveProperty("caption");
		expect(wordOf(next, "w6")).not.toHaveProperty("caption");
	});

	it("keeps a cut or a join when it hides and shows the word", () => {
		const cut = cutCaptionLineAfter(legacyDoc(), "a", "w3");
		const hidden = setCaptionWordsHidden(cut, "a", ["w3"], true);
		expect(flagsOf(hidden, "w3")).toEqual({ breakAfter: true, hidden: true });
		const shown = setCaptionWordsHidden(hidden, "a", ["w3"], false);
		expect(flagsOf(shown, "w3")).toEqual({ breakAfter: true });
	});

	it("never changes the text of a word", () => {
		const next = setCaptionWordsHidden(legacyDoc(), "a", ["w3"], true);
		expect(wordOf(next, "w3").text).toBe("στην");
		expect(wordOf(next, "w3")).not.toHaveProperty("source");
	});
});

describe("fixCaptionWords", () => {
	it("gives each word its token, as a user edit that remembers the transcriber's text", () => {
		const next = fixCaptionWords(legacyDoc(), "a", ["w3", "w4"], "στη Θεσσαλονίκη");
		expect(wordOf(next, "w3")).toMatchObject({
			text: "στη",
			source: "user",
			originalText: "στην",
		});
		expect(wordOf(next, "w4")).toMatchObject({
			text: "Θεσσαλονίκη",
			source: "user",
			originalText: "Θεσαλονίκη",
		});
		expect(getCaptionSettings(next).lineRules).toBe("plugin");
	});

	it("never adds, removes or retimes a word", () => {
		const before = legacyDoc();
		const next = fixCaptionWords(before, "a", ["w3", "w4"], "στη Θεσσαλονίκη");
		expect(transcriptOf(next, "a").words.length).toBe(transcriptOf(before, "a").words.length);
		for (const id of ["w3", "w4"]) {
			expect(wordOf(next, id).startSec).toBe(wordOf(before, id).startSec);
			expect(wordOf(next, id).endSec).toBe(wordOf(before, id).endSec);
		}
	});

	it("rewrites the text of the segments the words are in", () => {
		const next = fixCaptionWords(legacyDoc(), "a", ["w3", "w4"], "στη Θεσσαλονίκη");
		const segments = transcriptOf(next, "a").segments;
		expect(segments[0]?.text).toBe("Καλημέρα σας στη");
		expect(segments[1]?.text).toBe("Θεσσαλονίκη και τέλος.");
	});

	it("reads the words in the order of the transcript, whatever order it is given in", () => {
		const next = fixCaptionWords(legacyDoc(), "a", ["w4", "w3"], "στη Θεσσαλονίκη");
		expect(wordOf(next, "w3").text).toBe("στη");
		expect(wordOf(next, "w4").text).toBe("Θεσσαλονίκη");
	});

	it("puts a phrase in one word when it is typed over one word", () => {
		const next = fixCaptionWords(legacyDoc(), "a", ["w3"], "Κοσμο ντάτα");
		expect(wordOf(next, "w3").text).toBe("Κοσμο ντάτα");
		expect(transcriptOf(next, "a").words.length).toBe(6);
	});

	it("gives the last word every token that is left", () => {
		const next = fixCaptionWords(legacyDoc(), "a", ["w3", "w4"], "α β γ");
		expect(wordOf(next, "w3").text).toBe("α");
		expect(wordOf(next, "w4").text).toBe("β γ");
	});

	it("hides the words past the tokens, and leaves their text alone", () => {
		const next = fixCaptionWords(legacyDoc(), "a", ["w3", "w4", "w5"], "Cosmodata");
		expect(wordOf(next, "w3").text).toBe("Cosmodata");
		expect(wordOf(next, "w3")).not.toHaveProperty("caption");
		for (const id of ["w4", "w5"]) {
			expect(flagsOf(next, id)).toEqual({ hidden: true });
			expect(wordOf(next, id).text).toBe(wordOf(legacyDoc(), id).text);
			expect(wordOf(next, id)).not.toHaveProperty("source");
		}
	});

	it("hides the last of two words when one token is typed", () => {
		const next = fixCaptionWords(legacyDoc(), "a", ["w3", "w4"], "μόνο");
		expect(wordOf(next, "w3").text).toBe("μόνο");
		expect(flagsOf(next, "w4")).toEqual({ hidden: true });
	});

	it("hides a word when nothing is typed, and leaves its text alone", () => {
		for (const typed of ["", "   "]) {
			const next = fixCaptionWords(legacyDoc(), "a", ["w3"], typed);
			expect(flagsOf(next, "w3")).toEqual({ hidden: true });
			expect(wordOf(next, "w3").text).toBe("στην");
			expect(wordOf(next, "w3")).not.toHaveProperty("source");
		}
	});

	it("leaves a word untouched when its token is exactly its text", () => {
		const doc = makeDoc({ texts: ["Καλημέρα", "σας", "στην", "Θεσσαλονίκη", "και", "τέλος."] });
		const next = fixCaptionWords(doc, "a", ["w3", "w4"], "στη Θεσσαλονίκη");
		// w3 changed; w4 is typed as it is.
		expect(wordOf(next, "w3").text).toBe("στη");
		expect(wordOf(next, "w4")).toEqual(wordOf(doc, "w4"));
		expect(wordOf(next, "w4")).not.toHaveProperty("source");
		expect(wordOf(next, "w4")).not.toHaveProperty("originalText");
	});

	describe("a token that is the same word to flat() but not the same text", () => {
		// What the spell check marks (a missing tonos, a wrong case) can only be fixed if such a
		// token is an edit.
		it("changes the text for a tonos-only fix: «πρώτο» over «πρωτο»", () => {
			const doc = makeDoc({ texts: ["Καλημέρα", "σας", "πρωτο", "Θεσαλονίκη", "και", "τέλος."] });
			const next = fixCaptionWords(doc, "a", ["w3"], "πρώτο");
			expect(next).not.toBe(doc);
			expect(wordOf(next, "w3")).toMatchObject({
				text: "πρώτο",
				source: "user",
				originalText: "πρωτο",
			});
			expect(getCaptionSettings(next).lineRules).toBe("plugin");
		});

		it("changes the text for a case-only fix", () => {
			const next = fixCaptionWords(legacyDoc(), "a", ["w4"], "θεσαλονίκη");
			expect(wordOf(next, "w4")).toMatchObject({
				text: "θεσαλονίκη",
				source: "user",
				originalText: "Θεσαλονίκη",
			});
			const capitals = fixCaptionWords(legacyDoc(), "a", ["w3", "w4"], "ΣΤΗΝ ΘΕΣΑΛΟΝΙΚΗ");
			expect(wordOf(capitals, "w3").text).toBe("ΣΤΗΝ");
			expect(wordOf(capitals, "w4").text).toBe("ΘΕΣΑΛΟΝΙΚΗ");
		});

		it("changes the text for a punctuation-only fix, and for a tonos taken away", () => {
			const stop = fixCaptionWords(legacyDoc(), "a", ["w6"], "τέλος");
			expect(wordOf(stop, "w6")).toMatchObject({
				text: "τέλος",
				source: "user",
				originalText: "τέλος.",
			});
			const comma = fixCaptionWords(legacyDoc(), "a", ["w5"], "και,");
			expect(wordOf(comma, "w5").text).toBe("και,");
			const bare = fixCaptionWords(legacyDoc(), "a", ["w1"], "Καλημερα");
			expect(wordOf(bare, "w1")).toMatchObject({ text: "Καλημερα", originalText: "Καλημέρα" });
		});

		it("leaves the same text alone, full stop and all", () => {
			const doc = legacyDoc();
			expect(fixCaptionWords(doc, "a", ["w6"], "τέλος.")).toBe(doc);
		});

		it("still shows a hidden word again, and leaves its text, when it is typed as it is", () => {
			const hidden = setCaptionWordsHidden(legacyDoc(), "a", ["w3"], true);
			const next = fixCaptionWords(hidden, "a", ["w3"], "στην");
			expect(wordOf(next, "w3").text).toBe("στην");
			expect(wordOf(next, "w3")).not.toHaveProperty("caption");
			expect(wordOf(next, "w3")).not.toHaveProperty("source");
		});
	});

	it("keeps a cut or a join on a word it rewrites", () => {
		const cut = cutCaptionLineAfter(legacyDoc(), "a", "w3");
		const next = fixCaptionWords(cut, "a", ["w3"], "στη");
		expect(wordOf(next, "w3").text).toBe("στη");
		expect(flagsOf(next, "w3")).toEqual({ breakAfter: true });
	});

	it("shows a hidden word again when it is fixed", () => {
		const hidden = setCaptionWordsHidden(legacyDoc(), "a", ["w3"], true);
		const next = fixCaptionWords(hidden, "a", ["w3"], "στη");
		expect(wordOf(next, "w3").text).toBe("στη");
		expect(wordOf(next, "w3")).not.toHaveProperty("caption");
	});

	it("shows a hidden word again, with the text it is typed in, when it is fixed in case only", () => {
		const hidden = setCaptionWordsHidden(legacyDoc(), "a", ["w3"], true);
		const next = fixCaptionWords(hidden, "a", ["w3"], "ΣΤΗΝ");
		expect(wordOf(next, "w3")).toMatchObject({
			text: "ΣΤΗΝ",
			source: "user",
			originalText: "στην",
		});
		expect(wordOf(next, "w3")).not.toHaveProperty("caption");
	});

	it("reverts to the transcriber's text when it is typed back", () => {
		const fixed = fixCaptionWords(legacyDoc(), "a", ["w3"], "στη");
		// «στην» is not the text «στη» that is there, so this is a real edit that lands on the original.
		const back = fixCaptionWords(fixed, "a", ["w3"], "στην");
		expect(wordOf(back, "w3").text).toBe("στην");
		expect(wordOf(back, "w3")).not.toHaveProperty("originalText");
		expect(wordOf(back, "w3")).not.toHaveProperty("source");
	});
});

describe("withCaptionScript", () => {
	const withBox = (doc: AxcutDocument, captionScript: string | undefined): AxcutDocument => {
		const { captionScript: _dropped, ...project } = doc.project;
		return {
			...doc,
			project: captionScript === undefined ? project : { ...project, captionScript },
		};
	};

	it("stores the text of the box in the project, as it was typed", () => {
		const next = withCaptionScript(legacyDoc(), "Καλημέρα σας,\nΘεσσαλονίκη\n");
		expect(next?.project.captionScript).toBe("Καλημέρα σας,\nΘεσσαλονίκη\n");
	});

	it("replaces the text that is stored", () => {
		const next = withCaptionScript(withBox(legacyDoc(), "παλιό"), "νέο");
		expect(next?.project.captionScript).toBe("νέο");
	});

	it("returns null when the text is the one stored", () => {
		expect(withCaptionScript(withBox(legacyDoc(), "ίδιο"), "ίδιο")).toBeNull();
	});

	it("returns null for empty text when nothing is stored, and for a stored empty text", () => {
		expect(withCaptionScript(legacyDoc(), "")).toBeNull();
		expect(withCaptionScript(legacyDoc(), "  \n ")).toBeNull();
		expect(withCaptionScript(withBox(legacyDoc(), ""), "")).toBeNull();
	});

	it("removes the key on empty text: it is not stored as an empty string or undefined", () => {
		const next = withCaptionScript(withBox(legacyDoc(), "κάτι"), "");
		expect(next).not.toBeNull();
		expect("captionScript" in (next as AxcutDocument).project).toBe(false);
		const blank = withCaptionScript(withBox(legacyDoc(), "κάτι"), " \n");
		expect("captionScript" in (blank as AxcutDocument).project).toBe(false);
	});

	it("changes nothing else: not the line rules, the transcripts or the other project fields", () => {
		const before = withBox(legacyDoc(), undefined);
		const next = withCaptionScript(before, "script") as AxcutDocument;
		expect(getCaptionSettings(next).lineRules).toBe("legacy");
		expect(next.legacyEditor).toBe(before.legacyEditor);
		expect(next.transcripts).toBe(before.transcripts);
		expect(next.transcript).toBe(before.transcript);
		expect({ ...next.project, captionScript: undefined }).toEqual({
			...before.project,
			captionScript: undefined,
		});
	});

	it("does not change the document it was given", () => {
		const before = legacyDoc();
		const snapshot = structuredClone(before);
		withCaptionScript(before, "script");
		expect(before).toEqual(snapshot);
	});

	it("is what scriptTextOf reads: the script part of the box, not its key words", () => {
		const next = withCaptionScript(
			legacyDoc(),
			"Filmareto\nΚαλημέρα σας και καλώς ήρθατε στην Θεσσαλονίκη",
		) as AxcutDocument;
		expect(scriptTextOf(next)).toBe("Καλημέρα σας και καλώς ήρθατε στην Θεσσαλονίκη");
	});
});

describe("withScriptMatched", () => {
	// The heard words are «Καλημέρα σας στην Θεσαλονίκη και τέλος.»: «Θεσαλονίκη» is the one the
	// script spells another way.
	const SCRIPT = "Καλημέρα σας στην Θεσσαλονίκη και τέλος.";
	const withBox = (doc: AxcutDocument, captionScript: string | undefined): AxcutDocument => ({
		...doc,
		project: { ...doc.project, captionScript },
	});

	it("corrects the words of the asset from the script in the box, and marks them as a fix", () => {
		const next = withScriptMatched(withBox(legacyDoc(), SCRIPT), "a");
		expect(wordOf(next, "w4")).toMatchObject({
			text: "Θεσσαλονίκη",
			originalText: "Θεσαλονίκη",
			source: "user",
			fix: "script",
		});
		// What the script spells as it was heard is not touched.
		expect(wordOf(next, "w1")).toEqual(wordOf(legacyDoc(), "w1"));
		expect(transcriptOf(next, "a").words.map((w) => [w.id, w.startSec, w.endSec])).toEqual(
			transcriptOf(legacyDoc(), "a").words.map((w) => [w.id, w.startSec, w.endSec]),
		);
	});

	it("reads the teleprompter's scenes as script too", () => {
		const doc = { ...legacyDoc(), script: { scenes: [{ id: "s1", name: "Intro", text: SCRIPT }] } };
		expect(wordOf(withScriptMatched(doc, "a"), "w4").text).toBe("Θεσσαλονίκη");
	});

	it("writes through withTranscript, so the legacy mirror matches", () => {
		const next = withScriptMatched(withBox(legacyDoc(), SCRIPT), "a");
		expect(next.transcript).toBe(transcriptOf(next, "a"));
	});

	it("leaves the other asset's transcript alone", () => {
		const before = withBox(legacyDoc(), SCRIPT);
		const next = withScriptMatched(before, "a");
		expect(transcriptOf(next, "b")).toBe(transcriptOf(before, "b"));
	});

	it("does not move the project to the plugin line rules: it is a correction of the text", () => {
		const legacy = withScriptMatched(withBox(legacyDoc(), SCRIPT), "a");
		expect(getCaptionSettings(legacy).lineRules).toBe("legacy");
		expect(legacy.legacyEditor).toEqual(legacyDoc().legacyEditor);
		// And a project that never stored captions is not given a blob of settings.
		const fresh = withScriptMatched(withBox(freshDoc(), SCRIPT), "a");
		expect(fresh.legacyEditor).toBeNull();
		expect(wordOf(fresh, "w4").text).toBe("Θεσσαλονίκη");
	});

	it("hides a word the script does not have, and leaves its text", () => {
		const heard = ["Καλημέρα", "σας", "εεε", "στην", "Θεσσαλονίκη", "και", "τέλος."];
		const next = withScriptMatched(withBox(makeDoc({ texts: heard }), SCRIPT), "a");
		expect(wordOf(next, "w3")).toMatchObject({ text: "εεε", caption: { hidden: true } });
		expect(wordOf(next, "w3")).not.toHaveProperty("fix");
		expect(transcriptOf(next, "a").words).toHaveLength(7);
	});

	it("never changes a word he corrected by hand, and still fixes the ones around it", () => {
		const base = makeDoc({
			texts: ["Καλημερα", "σας", "στην", "Θεσαλονίκη", "και", "τέλος."],
			captions: { enabled: true, fontSize: 60 },
		});
		const a = transcriptOf(base, "a");
		const typed = withBox(
			withTranscriptWords(base, {
				...a,
				words: a.words.map((w) =>
					w.id === "w4"
						? { ...w, text: "Θεσ/νίκη", originalText: "Θεσαλονίκη", source: "user" as const }
						: w,
				),
			}),
			SCRIPT,
		);
		const next = withScriptMatched(typed, "a");
		expect(wordOf(next, "w1")).toMatchObject({ text: "Καλημέρα", fix: "script" });
		expect(wordOf(next, "w4")).toMatchObject({ text: "Θεσ/νίκη", source: "user" });
		expect(wordOf(next, "w4")).not.toHaveProperty("fix");
	});

	describe("and a line retyped afterwards", () => {
		const fixed = () => withScriptMatched(withBox(legacyDoc(), SCRIPT), "a");

		it("is his own text, so the word is no longer the script's fix", () => {
			const retyped = fixCaptionWords(fixed(), "a", ["w4"], "Θεσσαλονίκης");
			expect(wordOf(retyped, "w4")).toMatchObject({
				text: "Θεσσαλονίκης",
				originalText: "Θεσαλονίκη",
				source: "user",
			});
			expect(wordOf(retyped, "w4")).not.toHaveProperty("fix");
		});

		it("keeps the fix when the line is retyped as it is shown", () => {
			const before = fixed();
			expect(fixCaptionWords(before, "a", ["w4"], "Θεσσαλονίκη")).toBe(before);
			expect(wordOf(before, "w4").fix).toBe("script");
		});
	});

	describe("when there is nothing to do it returns the very same document", () => {
		it("with no script and no key words", () => {
			const doc = legacyDoc();
			expect(withScriptMatched(doc, "a")).toBe(doc);
			const blank = withBox(doc, "  \n ");
			expect(withScriptMatched(blank, "a")).toBe(blank);
		});

		it("with key words only", () => {
			const doc = withBox(legacyDoc(), "Θεσσαλονίκη, Filmareto");
			expect(withScriptMatched(doc, "a")).toBe(doc);
		});

		it("for an asset that has no transcript", () => {
			const doc = withBox(legacyDoc(), SCRIPT);
			expect(withScriptMatched(doc, "nope")).toBe(doc);
		});

		it("when the transcript already says the script", () => {
			const doc = withBox(
				makeDoc({ texts: ["Καλημέρα", "σας", "στην", "Θεσσαλονίκη", "και", "τέλος."] }),
				SCRIPT,
			);
			expect(withScriptMatched(doc, "a")).toBe(doc);
		});

		it("when it has already matched it", () => {
			const once = withScriptMatched(withBox(legacyDoc(), SCRIPT), "a");
			expect(withScriptMatched(once, "a")).toBe(once);
			// A hidden word too: it is not hidden a second time.
			const heard = ["Καλημέρα", "σας", "εεε", "στην", "Θεσσαλονίκη", "και", "τέλος."];
			const hidden = withScriptMatched(withBox(makeDoc({ texts: heard }), SCRIPT), "a");
			expect(withScriptMatched(hidden, "a")).toBe(hidden);
		});
	});
});

describe("the caption fields of a saved document", () => {
	const reload = (doc: AxcutDocument) => ensureDocument(JSON.parse(JSON.stringify(doc)));

	it("survive a save and a load", () => {
		let doc = keepCaptionWordsOnOneLine(legacyDoc(), "a", ["w2", "w3", "w4"]);
		doc = setCaptionWordsHidden(doc, "a", ["w5"], true);
		const reloaded = reload(doc);
		expect(transcriptOf(reloaded, "a").words).toEqual(transcriptOf(doc, "a").words);
		expect(flagsOf(reloaded, "w2")).toEqual({ noBreak: true });
		expect(flagsOf(reloaded, "w5")).toEqual({ hidden: true });
	});

	it("also keep a confidence, a script fix and the caption script", () => {
		const doc = legacyDoc();
		const a = transcriptOf(doc, "a");
		const words = a.words.map((w) =>
			w.id === "w3" ? { ...w, confidence: 0.42, fix: "script" as const } : w,
		);
		const withFields = {
			...withTranscriptWords(doc, { ...a, words }),
			project: { ...doc.project, captionScript: "Καλημέρα σας" },
		};
		const reloaded = reload(withFields);
		expect(wordOf(reloaded, "w3")).toMatchObject({ confidence: 0.42, fix: "script" });
		expect(reloaded.project.captionScript).toBe("Καλημέρα σας");
	});

	it("refuse a flag that is not true, a fix the schema does not know, and a confidence off 0..1", () => {
		const doc = legacyDoc();
		const a = transcriptOf(doc, "a");
		const bad = (change: Record<string, unknown>) =>
			reload(
				withTranscriptWords(doc, {
					...a,
					words: a.words.map((w) => (w.id === "w1" ? { ...w, ...change } : w)),
				}),
			);
		expect(() => bad({ caption: { hidden: false } })).toThrow();
		expect(() => bad({ fix: "spell" })).toThrow();
		expect(() => bad({ confidence: 1.5 })).toThrow();
		expect(() => bad({ confidence: -0.1 })).toThrow();
	});
});

/** The document with this asset's transcript swapped, the way `withTranscript` does it. */
function withTranscriptWords(doc: AxcutDocument, transcript: AxcutTranscript): AxcutDocument {
	return {
		...doc,
		transcript: transcript.assetId === doc.project.primaryAssetId ? transcript : doc.transcript,
		transcripts: doc.transcripts.map((t) => (t.assetId === transcript.assetId ? transcript : t)),
	};
}
