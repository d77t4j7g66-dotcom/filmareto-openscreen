// The words the captions pane marks as doubtful: the Greek spell checker rejected them, the
// transcriber was not sure of them, or the script nearly matched them.

import { describe, expect, it } from "vitest";
import type { AxcutTranscript, AxcutWord } from "../schema";
import { captionDoubts, LOW_CONFIDENCE } from "./doubts";

/** One asset's words, ids `w1..wN`. `patch` adjusts a word by its id. */
function transcriptOf(
	texts: string[],
	patch: Record<string, Partial<AxcutWord>> = {},
	assetId = "rec",
): AxcutTranscript {
	const words: AxcutWord[] = texts.map((text, i) => ({
		id: `w${i + 1}`,
		segmentId: "seg_1",
		text,
		startSec: i,
		endSec: i + 1,
		...patch[`w${i + 1}`],
	}));
	return {
		assetId,
		language: "el",
		segments: [
			{
				id: "seg_1",
				kind: "speech",
				startSec: 0,
				endSec: texts.length,
				text: texts.join(" "),
				wordIds: words.map((w) => w.id),
			},
		],
		words,
	};
}

function doubts(
	transcripts: AxcutTranscript[],
	sets: { misspelled?: string[]; nearMisses?: string[]; ownWords?: string[] } = {},
): string[] {
	return [
		...captionDoubts({
			transcripts,
			misspelled: new Set(sets.misspelled ?? []),
			nearMisses: new Set(sets.nearMisses ?? []),
			ownWords: new Set(sets.ownWords ?? []),
		}),
	].sort();
}

describe("captionDoubts: what makes a word doubtful", () => {
	it("marks a word the spell checker rejected, matched on the spelling it was sent in", () => {
		// «Θεσαλονίκι,» in the transcript was sent as «Θεσαλονίκι»: the comma does not count.
		const t = transcriptOf(["Καλημέρα", "Θεσαλονίκι,", "σου"]);
		expect(doubts([t], { misspelled: ["Θεσαλονίκι"] })).toEqual(["rec:w2"]);
	});

	it("tells a right spelling from a wrong one of the same word: «πρωτο» is rejected, «πρώτο» is not", () => {
		// The dictionary rejects «πρωτο» without its tonos and accepts «πρώτο»; both are one flat
		// form, so a set of flat forms would mark both words, or neither.
		const t = transcriptOf(["πρωτο", "πρώτο", "πρωτο,"]);
		expect(doubts([t], { misspelled: ["πρωτο"] })).toEqual(["rec:w1", "rec:w3"]);
	});

	it("matches the spelling exactly: another case or tonos is another word", () => {
		const t = transcriptOf(["Πρωτο", "ΠΡΩΤΟ", "πρωτο"]);
		expect(doubts([t], { misspelled: ["πρωτο"] })).toEqual(["rec:w3"]);
	});

	it("matches a word of a transcript on its bare spelling, as bareWord reads it", () => {
		const t = transcriptOf(["«λάθοσ»;", "(λάθοσ)"]);
		expect(doubts([t], { misspelled: ["λάθοσ"] })).toEqual(["rec:w1", "rec:w2"]);
	});

	it("marks a word the transcriber was unsure of, below 0.5", () => {
		const t = transcriptOf(["ένα", "δύο", "τρία"], {
			w1: { confidence: 0.49 },
			w2: { confidence: 0.5 },
			w3: { confidence: 0.9 },
		});
		expect(LOW_CONFIDENCE).toBe(0.5);
		expect(doubts([t])).toEqual(["rec:w1"]);
	});

	it("marks a word with the lowest confidence, 0", () => {
		const t = transcriptOf(["ένα"], { w1: { confidence: 0 } });
		expect(doubts([t])).toEqual(["rec:w1"]);
	});

	it("does not mark a word that has no confidence", () => {
		expect(doubts([transcriptOf(["ένα", "δύο"])])).toEqual([]);
	});

	it("marks a word the script nearly matched, by its asset and word id", () => {
		const t = transcriptOf(["ένα", "δύο", "τρία"]);
		expect(doubts([t], { nearMisses: ["rec:w3"] })).toEqual(["rec:w3"]);
	});

	it("keeps assets apart: the same word id in another asset is not the near miss", () => {
		const a = transcriptOf(["ένα", "δύο"], {}, "a");
		const b = transcriptOf(["ένα", "δύο"], {}, "b");
		expect(doubts([a, b], { nearMisses: ["b:w2"] })).toEqual(["b:w2"]);
	});

	it("collects the doubts of every transcript, once each", () => {
		const a = transcriptOf(["ένα", "λάθοσ"], { w1: { confidence: 0.1 } }, "a");
		const b = transcriptOf(["λάθοσ"], {}, "b");
		expect(doubts([a, b], { misspelled: ["λάθοσ"], nearMisses: ["a:w1"] })).toEqual([
			"a:w1",
			"a:w2",
			"b:w1",
		]);
	});
});

describe("captionDoubts: what is never doubtful", () => {
	it("never marks a word of his own (script or key words), even when it is misspelled or unsure", () => {
		const t = transcriptOf(["Filmareto", "Κοσμοντάτα"], {
			w1: { confidence: 0.1 },
			w2: { confidence: 0.1 },
		});
		expect(
			doubts([t], {
				misspelled: ["Filmareto", "Κοσμοντάτα"],
				nearMisses: ["rec:w1"],
				ownWords: ["filmareto", "κοσμοντατα"],
			}),
		).toEqual([]);
	});

	it("matches his own words on the flat form, whatever case and tonos they were written in", () => {
		const t = transcriptOf(["Θεσσαλονίκη.", "ΘΕΣΣΑΛΟΝΙΚΗ"], {
			w1: { confidence: 0.2 },
			w2: { confidence: 0.2 },
		});
		expect(
			doubts([t], {
				misspelled: ["Θεσσαλονίκη", "ΘΕΣΣΑΛΟΝΙΚΗ"],
				nearMisses: ["rec:w1", "rec:w2"],
				ownWords: ["θεσσαλονικη"],
			}),
		).toEqual([]);
	});

	it("never marks a word he fixed by hand or the script fixed: its source is the user", () => {
		const t = transcriptOf(["ένα", "δύο", "τρία"], {
			w1: { source: "user", confidence: 0.1 },
			w2: { source: "user", fix: "script" },
			w3: { source: "user" },
		});
		expect(doubts([t], { misspelled: ["ένα", "δύο", "τρία"], nearMisses: ["rec:w2"] })).toEqual([]);
	});

	it("still marks a word the transcriber wrote, whatever else it has", () => {
		const t = transcriptOf(["ένα"], { w1: { source: "asr", confidence: 0.1 } });
		expect(doubts([t])).toEqual(["rec:w1"]);
	});

	it("never marks a word he hid from the captions", () => {
		const t = transcriptOf(["ένα", "δύο"], {
			w1: { caption: { hidden: true }, confidence: 0.1 },
			w2: { caption: { hidden: true } },
		});
		expect(doubts([t], { misspelled: ["δύο"], nearMisses: ["rec:w1"] })).toEqual([]);
	});

	it("never marks a word that is only punctuation: its flat form is empty", () => {
		const t = transcriptOf(["—", "…", "ένα"], {
			w1: { confidence: 0.1 },
			w2: { confidence: 0.1 },
		});
		// The empty string in the set is what a careless spell check could hand over.
		expect(doubts([t], { misspelled: [""], nearMisses: ["rec:w1", "rec:w2"] })).toEqual([]);
	});

	it("never marks a symbol that has no spelling to ask about, even if an empty one was handed over", () => {
		// «€» is not punctuation to flat(), but nothing of it is left once bareWord() has read it.
		const t = transcriptOf(["€", "ένα"]);
		expect(doubts([t], { misspelled: [""] })).toEqual([]);
	});

	it("marks nothing when there is nothing to doubt", () => {
		expect(doubts([])).toEqual([]);
		expect(doubts([transcriptOf([])])).toEqual([]);
	});
});
