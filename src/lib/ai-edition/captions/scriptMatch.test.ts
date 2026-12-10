// The script and key words box, the prompt it feeds, and the match that corrects the spelling of
// a transcript from the script. `scriptMatch.ts` is pure: it plans edits, and `applyScriptEdits`
// (in `document/transcript.ts`) writes them, so the tests that want to see the words change run
// the plan through it.

import { describe, expect, it } from "vitest";
import { applyScriptEdits } from "../document/transcript";
import {
	type AxcutDocument,
	type AxcutTranscript,
	type AxcutWord,
	createEmptyDocument,
} from "../schema";
import {
	ownWordsOf,
	planScriptMatch,
	scriptTextOf,
	similarity,
	splitScriptBox,
	transcriptionPrompt,
} from "./scriptMatch";

// ─── the box ───────────────────────────────────────────────────────────────

describe("splitScriptBox", () => {
	it("reads short pieces as key words and a sentence as the script", () => {
		const box = "Filmareto, Effect Controls\nΚάνε κλικ στο Effect Controls και μετά πάτα save.";
		expect(splitScriptBox(box)).toEqual({
			keywords: ["Filmareto", "Effect Controls"],
			script: "Κάνε κλικ στο Effect Controls και μετά πάτα save.",
		});
	});

	it("keeps a whole line as script when any comma-piece of it is longer than 5 words", () => {
		// The comma inside the sentence must not cut it into «Κάνε κλικ» and the rest.
		const line = "Κάνε κλικ, και μετά πάτα το κουμπί save στην κορυφή";
		expect(splitScriptBox(line)).toEqual({ keywords: [], script: line });
	});

	it("reads five words as a name and six as a sentence", () => {
		expect(splitScriptBox("ένα δύο τρία τέσσερα πέντε").keywords).toEqual([
			"ένα δύο τρία τέσσερα πέντε",
		]);
		expect(splitScriptBox("ένα δύο τρία τέσσερα πέντε έξι")).toEqual({
			keywords: [],
			script: "ένα δύο τρία τέσσερα πέντε έξι",
		});
	});

	it("decides line by line, so a name list and a script can share the box", () => {
		const box = "Cosmodata, Premiere Pro\nΣήμερα θα δούμε πώς γίνεται η δουλειά.\nResolve\n";
		expect(splitScriptBox(box)).toEqual({
			keywords: ["Cosmodata", "Premiere Pro", "Resolve"],
			script: "Σήμερα θα δούμε πώς γίνεται η δουλειά.",
		});
	});

	it("joins several script lines with a newline, and trims and skips what is empty", () => {
		const box =
			"  Πρώτη πρόταση που είναι αρκετά μεγάλη.  \n\n \nΔεύτερη πρόταση που είναι κι αυτή μεγάλη.";
		expect(splitScriptBox(box).script).toBe(
			"Πρώτη πρόταση που είναι αρκετά μεγάλη.\nΔεύτερη πρόταση που είναι κι αυτή μεγάλη.",
		);
	});

	it("drops empty pieces and pieces with no letter in them", () => {
		expect(splitScriptBox("a,, b , — ,").keywords).toEqual(["a", "b"]);
	});

	it("has nothing in an empty box", () => {
		expect(splitScriptBox("")).toEqual({ keywords: [], script: "" });
		expect(splitScriptBox("  \n \n")).toEqual({ keywords: [], script: "" });
	});
});

function documentWith(options: {
	vocabulary?: string;
	captionScript?: string;
	scenes?: Array<{ id: string; name: string; text: string }>;
}): AxcutDocument {
	const base = createEmptyDocument({ title: "Script", projectId: "p1" });
	return {
		...base,
		project: {
			...base.project,
			...(options.vocabulary !== undefined ? { vocabulary: options.vocabulary } : {}),
			...(options.captionScript !== undefined ? { captionScript: options.captionScript } : {}),
		},
		...(options.scenes ? { script: { scenes: options.scenes } } : {}),
	};
}

describe("scriptTextOf", () => {
	it("is the teleprompter scenes, then the script part of the box, one per line", () => {
		const document = documentWith({
			scenes: [
				{ id: "s1", name: "Intro", text: "Καλημέρα σας." },
				{ id: "s2", name: "Main", text: "  Πάτα το κουμπί.  " },
			],
			captionScript:
				"Cosmodata, Resolve\nΚαι τέλος για σήμερα, ευχαριστώ πολύ για την παρακολούθηση φίλοι μου.",
		});
		expect(scriptTextOf(document)).toBe(
			"Καλημέρα σας.\nΠάτα το κουμπί.\nΚαι τέλος για σήμερα, ευχαριστώ πολύ για την παρακολούθηση φίλοι μου.",
		);
	});

	it("leaves the key words out of it", () => {
		expect(scriptTextOf(documentWith({ captionScript: "Cosmodata, Resolve" }))).toBe("");
	});

	it("is empty when nothing is written, even with scenes that have no text yet", () => {
		expect(scriptTextOf(documentWith({}))).toBe("");
		const empty = documentWith({
			scenes: [
				{ id: "s1", name: "Intro", text: "" },
				{ id: "s2", name: "Main", text: "   " },
			],
		});
		// A scene's name is not something he says, and two empty pieces are not a script.
		expect(scriptTextOf(empty)).toBe("");
	});
});

describe("ownWordsOf", () => {
	it("holds every word of the script, as flat forms: case, tonos, marks and a final ς do not count", () => {
		const own = ownWordsOf("Κάνε κλικ στο Premiere, και ΜΕΤΑ τέλος.", "");
		expect([...own].sort()).toEqual(
			["και", "κανε", "κλικ", "μετα", "premiere", "στο", "τελοσ"].sort(),
		);
	});

	it("holds each key word, and each key word whole, since one transcript word can say «Κοσμο ντάτα»", () => {
		const own = ownWordsOf("", "Κοσμο ντάτα, Φίλιππος\nDaVinci Resolve");
		expect(own).toEqual(
			new Set([
				"κοσμο ντατα",
				"κοσμο",
				"ντατα",
				"φιλιπποσ",
				"davinci resolve",
				"davinci",
				"resolve",
			]),
		);
	});

	it("keeps the script's words out of the key words' own, and joins both", () => {
		const own = ownWordsOf("Πάτα το κουμπί αποθήκευση τώρα και τελείωσες.", "Cosmodata");
		expect(own.has("cosmodata")).toBe(true);
		expect(own.has("κουμπι")).toBe(true);
		expect(own.has("τελειωσεσ")).toBe(true);
	});

	it("is empty with nothing written, and skips what is only a mark", () => {
		expect(ownWordsOf("", "").size).toBe(0);
		expect(ownWordsOf("— …", "").size).toBe(0);
	});
});

describe("transcriptionPrompt", () => {
	it("joins the vocabulary, the key words and the Latin words of the script, each once", () => {
		const document = documentWith({
			vocabulary: "OpenScreen, Kubernetes",
			captionScript:
				"Filmareto, Effect Controls\nΚάνε κλικ στο Effect Controls και μετά πάτα save.",
		});
		expect(transcriptionPrompt(document)).toBe(
			"OpenScreen, Kubernetes, Filmareto, Effect Controls, Effect, Controls, save",
		);
	});

	it("keeps a vocabulary that is only a vocabulary exactly as it was", () => {
		expect(transcriptionPrompt(documentWith({ vocabulary: "OpenScreen, Kubernetes" }))).toBe(
			"OpenScreen, Kubernetes",
		);
	});

	it("does not list a word twice when two of the sources say it, whatever its case", () => {
		const document = documentWith({
			vocabulary: "Cosmodata",
			captionScript: "cosmodata, Resolve\nΕίμαι στο κατάστημα της Cosmodata στη Θεσσαλονίκη.",
		});
		expect(transcriptionPrompt(document)).toBe("Cosmodata, Resolve");
	});

	it("reads the Latin words of the teleprompter scenes too, and not a one-letter one", () => {
		const document = documentWith({
			scenes: [{ id: "s1", name: "Intro", text: "Ανοίγω το Premiere και ένα A-roll, 4K." }],
		});
		expect(transcriptionPrompt(document)).toBe("Premiere, A-roll");
	});

	it("is cut to the room Whisper has, the vocabulary first", () => {
		const document = documentWith({ vocabulary: "Alpha", captionScript: "x".repeat(40) });
		expect(transcriptionPrompt(document, 12)).toBe("Alpha, xxxxx");
		const long = documentWith({
			vocabulary: Array.from({ length: 200 }, (_, i) => `Term${i}`).join(", "),
		});
		expect(transcriptionPrompt(long)).toHaveLength(600);
		expect(transcriptionPrompt(long)?.startsWith("Term0, Term1")).toBe(true);
	});

	it("is undefined when everything is empty", () => {
		expect(transcriptionPrompt(documentWith({}))).toBeUndefined();
		expect(
			transcriptionPrompt(documentWith({ vocabulary: " ", captionScript: " \n" })),
		).toBeUndefined();
		// A script with no Latin letter in it adds nothing either.
		expect(
			transcriptionPrompt(
				documentWith({ captionScript: "Καλημέρα σας και ευχαριστώ πολύ για σήμερα φίλοι μου." }),
			),
		).toBeUndefined();
	});
});

// ─── similarity ────────────────────────────────────────────────────────────

describe("similarity", () => {
	it("is 1 for the same text under flat(): case, tonos and punctuation do not count", () => {
		expect(similarity("Θεσσαλονίκη.", "ΘΕΣΣΑΛΟΝΙΚΗ")).toBe(1);
		expect(similarity("", "...")).toBe(1);
	});

	it("is 1 minus the edit distance over the longer text", () => {
		expect(similarity("abcd", "abce")).toBe(0.75);
		expect(similarity("abc", "")).toBe(0);
		expect(similarity("abc", "xyz")).toBe(0);
		expect(similarity("kitten", "sitting")).toBeCloseTo(1 - 3 / 7, 10);
	});

	it("reads the whole joined text, not word by word", () => {
		expect(
			similarity(
				"Είμαι στο κατάστημα της Cosmodata στη Θεσσαλονίκη.",
				"είμαι στο κατάστημα της κοσμοντάτα της αλλονίκη",
			),
		).toBeGreaterThanOrEqual(0.6);
	});
});

// ─── the match ─────────────────────────────────────────────────────────────

function wordsOf(
	texts: readonly string[],
	patch: Record<number, Partial<AxcutWord>> = {},
): AxcutWord[] {
	return texts.map((text, i) => ({
		id: `w${i + 1}`,
		segmentId: "s1",
		text,
		startSec: i,
		endSec: i + 0.9,
		...patch[i],
	}));
}

function transcriptOf(words: AxcutWord[]): AxcutTranscript {
	return {
		assetId: "a",
		language: "el",
		segments: [
			{
				id: "s1",
				kind: "speech",
				startSec: words[0]?.startSec ?? 0,
				endSec: words[words.length - 1]?.endSec ?? 0,
				text: words.map((w) => w.text).join(" "),
				wordIds: words.map((w) => w.id),
			},
		],
		words,
	};
}

/** What the match makes of these words, as the transcript the editor would hold. */
function matched(words: AxcutWord[], script: string): AxcutTranscript {
	return applyScriptEdits(transcriptOf(words), planScriptMatch(words, script).edits);
}

const textsOf = (transcript: AxcutTranscript) => transcript.words.map((w) => w.text);

const SCRIPT = "Είμαι στο κατάστημα της Cosmodata στη Θεσσαλονίκη.";
const HEARD = ["είμαι", "στο", "κατάστημα", "της", "κοσμοντάτα", "της", "αλλονίκη"];

describe("planScriptMatch", () => {
	it("gives the words the script's spelling, word for word where the counts match", () => {
		const words = wordsOf(HEARD);
		const { edits, nearMisses } = planScriptMatch(words, SCRIPT);
		// «στο», «κατάστημα» and «της» are spelled as the script spells them: no edit.
		expect(edits).toEqual([
			{ wordId: "w1", text: "Είμαι" },
			{ wordId: "w5", text: "Cosmodata" },
			{ wordId: "w6", text: "στη" },
			{ wordId: "w7", text: "Θεσσαλονίκη." },
		]);
		expect(nearMisses).toEqual([]);
		expect(similarity(SCRIPT, HEARD.join(" "))).toBeGreaterThanOrEqual(0.6);
	});

	it("marks what it changed as a fix, keeps what he heard, and moves nothing in time", () => {
		const before = transcriptOf(wordsOf(HEARD));
		const after = matched(before.words, SCRIPT);
		expect(textsOf(after)).toEqual([
			"Είμαι",
			"στο",
			"κατάστημα",
			"της",
			"Cosmodata",
			"στη",
			"Θεσσαλονίκη.",
		]);
		for (const index of [0, 4, 5, 6]) {
			expect(after.words[index]).toMatchObject({
				fix: "script",
				source: "user",
				originalText: HEARD[index],
			});
		}
		for (const index of [1, 2, 3]) {
			expect(after.words[index]).toEqual(before.words[index]);
		}
		expect(after.words).toHaveLength(before.words.length);
		expect(after.words.map((w) => [w.id, w.startSec, w.endSec])).toEqual(
			before.words.map((w) => [w.id, w.startSec, w.endSec]),
		);
	});

	it("finds nothing more to do on a transcript it has already matched", () => {
		const once = matched(wordsOf(HEARD), SCRIPT);
		expect(planScriptMatch(once.words, SCRIPT)).toEqual({ edits: [], nearMisses: [] });
		// Also when it hid a word of his: the hidden word stays in the window and is not hidden twice.
		const said = wordsOf(["ανοίγω", "το", "εεε", "πρόγραμμα", "τώρα"]);
		const script = "Ανοίγω το πρόγραμμα τώρα";
		const twice = matched(said, script);
		expect(twice.words[2]?.caption).toEqual({ hidden: true });
		expect(planScriptMatch(twice.words, script).edits).toEqual([]);
	});

	it("corrects a difference of case alone, and leaves a difference of punctuation alone", () => {
		const words = wordsOf(["ανοίγω", "το", "premiere", "τώρα,", "πάμε"]);
		const { edits } = planScriptMatch(words, "Ανοίγω το Premiere τώρα. πάμε");
		// «ανοίγω» and «premiere» differ from the script by a capital; «τώρα,» and «τώρα.» differ by
		// the mark only; «πάμε» is the same.
		expect(edits).toEqual([
			{ wordId: "w1", text: "Ανοίγω" },
			{ wordId: "w3", text: "Premiere" },
		]);
	});

	it("tells a tonos from no tonos: they are different spellings", () => {
		const words = wordsOf(["σημερα", "θα", "δουμε", "την", "εγγραφη"]);
		const { edits } = planScriptMatch(words, "Σήμερα θα δούμε την εγγραφή");
		expect(edits.map((e) => e.text)).toEqual(["Σήμερα", "δούμε", "εγγραφή"]);
	});

	it("keeps the punctuation of the script's word when it writes it", () => {
		const { edits } = planScriptMatch(wordsOf(["τέλος", "φιλε"]), "Τέλος, φίλε!");
		expect(edits).toEqual([
			{ wordId: "w1", text: "Τέλος," },
			{ wordId: "w2", text: "φίλε!" },
		]);
	});

	it("keeps the mark that ends a sentence when the script spells the word without one", () => {
		// The last line of a script need not end with a full stop. The heard word ends the sentence
		// («τελος.»): the script fixes its letters, not that.
		const heard = ["Καλημέρα", "σας", "στην", "Θεσαλονίκη", "και", "τελος."];
		const { edits } = planScriptMatch(wordsOf(heard), "Καλημέρα σας στην Θεσσαλονίκη και τέλος");
		expect(edits).toEqual([
			{ wordId: "w4", text: "Θεσσαλονίκη" },
			{ wordId: "w6", text: "τέλος." },
		]);
	});

	it("keeps every end mark, and uses the script's own marks when it writes them", () => {
		const { edits } = planScriptMatch(
			wordsOf(["Πάμε", "λοιπον;", "τωρα", "ξεκιναμε", "σιγα,", "σιγα."]),
			"Πάμε λοιπόν τώρα ξεκινάμε, σίγα σίγα!",
		);
		expect(edits).toEqual([
			// The heard marks stay where the script has none.
			{ wordId: "w2", text: "λοιπόν;" },
			{ wordId: "w3", text: "τώρα" },
			// The script's own mark, as written: the heard word had none.
			{ wordId: "w4", text: "ξεκινάμε," },
			{ wordId: "w5", text: "σίγα," },
			// And the script's mark wins over the heard one.
			{ wordId: "w6", text: "σίγα!" },
		]);
	});

	it("reads a spelling the same however the accents are encoded", () => {
		// The same «Θεσσαλονίκη» as a letter and a combining accent, or as one letter: not a correction.
		const decomposed = "Θεσσαλονίκη".normalize("NFD");
		const composed = "Θεσσαλονίκη".normalize("NFC");
		expect(decomposed).not.toBe(composed);
		const said = ["Καλημέρα", "σας", "στην"];
		const rest = ["και", "τέλος."];
		const sentence = (word: string) => `Καλημέρα σας στην ${word} και τέλος.`;
		expect(
			planScriptMatch(wordsOf([...said, decomposed, ...rest]), sentence(composed)).edits,
		).toEqual([]);
		expect(
			planScriptMatch(wordsOf([...said, composed, ...rest]), sentence(decomposed)).edits,
		).toEqual([]);
	});

	it("leaves a transcript alone that already says the script", () => {
		const { edits, nearMisses } = planScriptMatch(
			wordsOf(HEARD.slice(0, 4)),
			"είμαι στο κατάστημα της",
		);
		expect(edits).toEqual([]);
		expect(nearMisses).toEqual([]);
	});

	it("does not count a dash in the script as a word he should have said", () => {
		const { edits } = planScriptMatch(wordsOf(["κάνε", "κλικ", "εδώ"]), "Κάνε κλικ — εδώ");
		expect(edits).toEqual([{ wordId: "w1", text: "Κάνε" }]);
	});

	describe("his own words win", () => {
		it("never changes a word he corrected by hand", () => {
			const words = wordsOf(HEARD, {
				4: { text: "Κοσμοντάτα", originalText: "κοσμοντάτα", source: "user" },
			});
			const { edits } = planScriptMatch(words, SCRIPT);
			expect(edits.map((e) => e.wordId)).toEqual(["w1", "w6", "w7"]);
		});

		it("never changes a word he typed, whatever the script says", () => {
			const words = wordsOf(HEARD, {
				6: { text: "Θεσ/νίκη", originalText: "αλλονίκη", source: "user" },
			});
			expect(planScriptMatch(words, SCRIPT).edits.map((e) => e.wordId)).not.toContain("w7");
		});

		it("may match a word again that an earlier match fixed", () => {
			const words = wordsOf(HEARD, {
				4: { text: "Cosmodatta", originalText: "κοσμοντάτα", source: "user", fix: "script" },
			});
			const { edits } = planScriptMatch(words, SCRIPT);
			expect(edits).toContainEqual({ wordId: "w5", text: "Cosmodata" });
		});

		it("never touches a word that was synthesized", () => {
			const words = wordsOf(HEARD, { 0: { source: "synth" } });
			expect(planScriptMatch(words, SCRIPT).edits.map((e) => e.wordId)).not.toContain("w1");
		});

		it("keeps the slot of a word of his in the window, so the words after it still line up", () => {
			const words = wordsOf(HEARD, { 1: { text: "ΣΤΟ", originalText: "στο", source: "user" } });
			const { edits } = planScriptMatch(words, SCRIPT);
			expect(edits).toEqual([
				{ wordId: "w1", text: "Είμαι" },
				{ wordId: "w5", text: "Cosmodata" },
				{ wordId: "w6", text: "στη" },
				{ wordId: "w7", text: "Θεσσαλονίκη." },
			]);
		});
	});

	describe("a word he said that the script does not have", () => {
		const SAID = ["ανοίγω", "το", "εεε", "πρόγραμμα", "τώρα"];
		const SAID_SCRIPT = "Ανοίγω το πρόγραμμα τώρα";

		it("is hidden: a window may hold one more word than the script has", () => {
			expect(planScriptMatch(wordsOf(SAID), SAID_SCRIPT).edits).toEqual([
				{ wordId: "w1", text: "Ανοίγω" },
				{ wordId: "w3", text: "" },
			]);
		});

		it("is the one that least resembles any word of the script", () => {
			const { edits } = planScriptMatch(
				wordsOf(["κάνε", "κλικ", "ψψψψ", "στο", "πλήκτρο", "αποθήκευση"]),
				"Κάνε κλικ στο πλήκτρο αποθήκευση",
			);
			expect(edits).toEqual([
				{ wordId: "w1", text: "Κάνε" },
				{ wordId: "w3", text: "" },
			]);
		});

		it("is the last half of a name he was heard to say in two words", () => {
			// «κοσμο ντάτα» for «Κοσμοντάτα»: each half is as close as the other, so the later goes.
			const { edits } = planScriptMatch(wordsOf(["όταν", "κοσμο", "ντάτα"]), "όταν Κοσμοντάτα");
			expect(edits).toEqual([
				{ wordId: "w2", text: "Κοσμοντάτα" },
				{ wordId: "w3", text: "" },
			]);
		});

		it("is the later of two that resemble the script equally little", () => {
			const { edits } = planScriptMatch(
				wordsOf(["είμαι", "στο", "ωω", "ωω", "τώρα"]),
				"Είμαι στο Cosmodata τώρα",
			);
			expect(edits).toEqual([
				{ wordId: "w1", text: "Είμαι" },
				{ wordId: "w3", text: "Cosmodata" },
				{ wordId: "w4", text: "" },
			]);
		});

		it("is not hidden again when it is hidden already", () => {
			const words = wordsOf(SAID, { 2: { caption: { hidden: true } } });
			expect(planScriptMatch(words, SAID_SCRIPT).edits).toEqual([{ wordId: "w1", text: "Ανοίγω" }]);
		});

		it("is not hidden when it is a word of his", () => {
			const words = wordsOf(SAID, { 2: { text: "εεε", originalText: "ε", source: "user" } });
			expect(planScriptMatch(words, SAID_SCRIPT).edits).toEqual([{ wordId: "w1", text: "Ανοίγω" }]);
		});

		it("is never made up for: a script word he did not say gets no word of its own", () => {
			// Three words heard for a script of four: there is no window of three, so nothing changes.
			const { edits, nearMisses } = planScriptMatch(
				wordsOf(["κάνε", "κλικ", "εδώ"]),
				"Κάνε πάντα κλικ εδώ",
			);
			expect(edits).toEqual([]);
			expect(nearMisses).toEqual([]);
		});

		it("is found in the window that fits, not the one that starts where the search does", () => {
			const { edits } = planScriptMatch(wordsOf(["ε", "κάνε", "κλικ", "εδώ"]), "Κάνε κλικ εδώ");
			expect(edits).toEqual([{ wordId: "w2", text: "Κάνε" }]);
		});

		it("is left alone when a window of the script's length fits as well as the longer one", () => {
			// «...» has nothing to say under flat(), so both windows read «κάνε κλικ»: the shorter wins.
			const { edits } = planScriptMatch(wordsOf(["κάνε", "κλικ", "..."]), "Κάνε κλικ");
			expect(edits).toEqual([{ wordId: "w1", text: "Κάνε" }]);
		});

		it("lets the earlier of two equal windows win", () => {
			const { edits } = planScriptMatch(wordsOf(["κανε", "κλικ", "κανε", "κλικ"]), "Κάνε κλιξ");
			expect(edits.map((e) => e.wordId)).toEqual(["w1", "w2"]);
		});
	});

	describe("the two ends of a window", () => {
		// «στο» is a script word he skipped. A window of the script's length then runs one word into
		// the next sentence, and every word after the skip would take the spelling of the one before.
		const SKIPPED_SCRIPT = "Κάνε κλικ στο πλήκτρο αποθήκευση τώρα. και μετά πάτα το κουμπί.";
		const SKIPPED = [
			"κάνε",
			"κλικ",
			"πλήκτρο",
			"αποθήκευση",
			"τώρα",
			"και",
			"μετά",
			"πάτα",
			"το",
			"κουμπί",
		];

		it("leaves a sentence alone when he skipped one of its words, and the next one too", () => {
			// The window of six words reads like the sentence (0.78), which is the trap.
			expect(
				similarity("Κάνε κλικ στο πλήκτρο αποθήκευση τώρα", SKIPPED.slice(0, 6).join(" ")),
			).toBeGreaterThanOrEqual(0.6);
			const { edits, nearMisses } = planScriptMatch(wordsOf(SKIPPED), SKIPPED_SCRIPT);
			expect(edits).toEqual([]);
			// The next sentence is found where it is spoken (the first of its words is in the doubt
			// list no more), and the words before it are what is in doubt.
			expect(nearMisses).toEqual(["w1", "w2", "w3", "w4", "w5"]);
		});

		it("fixes the same sentence when he did say every word", () => {
			const said = ["κάνε", "κλικ", "στο", "πλήκτρο", "αποθήκευση", "τώρα"];
			const { edits } = planScriptMatch(wordsOf(said), "Κάνε κλικ στο πλήκτρο αποθήκευση τώρα.");
			expect(edits).toEqual([{ wordId: "w1", text: "Κάνε" }]);
		});

		it("needs the first heard word to be near the first script word", () => {
			const heard = ["ωχ", "κλικ", "στο", "πλήκτρο", "αποθήκευση", "τώρα"];
			const script = "Κάνε κλικ στο πλήκτρο αποθήκευση τώρα.";
			expect(similarity(script, heard.join(" "))).toBeGreaterThanOrEqual(0.6);
			const { edits, nearMisses } = planScriptMatch(wordsOf(heard), script);
			expect(edits).toEqual([]);
			expect(nearMisses).toEqual(heard.map((_, i) => `w${i + 1}`));
		});

		it("needs the ends to read 0.5 alike, not less", () => {
			// «πάτα» for «Πατήστε» reads 0.43; every other word is the script's.
			const heard = ["πάτα", "το", "κουμπί", "αποθήκευση", "τώρα"];
			const script = "Πατήστε το κουμπί αποθήκευση τώρα.";
			expect(similarity("πάτα", "Πατήστε")).toBeGreaterThanOrEqual(0.3);
			expect(similarity("πάτα", "Πατήστε")).toBeLessThan(0.5);
			expect(similarity(script, heard.join(" "))).toBeGreaterThanOrEqual(0.6);
			expect(planScriptMatch(wordsOf(heard), script).edits).toEqual([]);
		});

		it("needs the last heard word to be near the last script word", () => {
			const heard = ["κάνε", "κλικ", "στο", "πλήκτρο", "αποθήκευση", "ωχ"];
			const script = "Κάνε κλικ στο πλήκτρο αποθήκευση τώρα.";
			expect(similarity(script, heard.join(" "))).toBeGreaterThanOrEqual(0.6);
			expect(planScriptMatch(wordsOf(heard), script).edits).toEqual([]);
		});

		it("lets a word in the middle be as far off as it likes", () => {
			const heard = ["κάνε", "κλικ", "ωχ", "πλήκτρο", "αποθήκευση", "τώρα"];
			const { edits } = planScriptMatch(wordsOf(heard), "κάνε κλικ στο πλήκτρο αποθήκευση τώρα.");
			expect(edits).toEqual([{ wordId: "w3", text: "στο" }]);
		});

		it("does not score a name written in another alphabet than the one heard", () => {
			// «κοσμοντάτα» for «Cosmodata»: flat() can only call them different, so a name at either
			// end of the sentence is let through.
			const middle = planScriptMatch(
				wordsOf(["είμαστε", "στη", "κοσμοντάτα", "τώρα"]),
				"Είμαστε στη Cosmodata τώρα.",
			);
			expect(middle.edits).toEqual([
				{ wordId: "w1", text: "Είμαστε" },
				{ wordId: "w3", text: "Cosmodata" },
			]);
			const last = planScriptMatch(
				wordsOf(["δουλεύουμε", "με", "το", "κοσμοντάτα"]),
				"Δουλεύουμε με το Cosmodata.",
			);
			expect(last.edits).toEqual([
				{ wordId: "w1", text: "Δουλεύουμε" },
				{ wordId: "w4", text: "Cosmodata." },
			]);
			const first = planScriptMatch(
				wordsOf(["κοσμοντάτα", "είναι", "το", "μαγαζί"]),
				"Cosmodata είναι το μαγαζί.",
			);
			expect(first.edits).toEqual([{ wordId: "w1", text: "Cosmodata" }]);
		});

		it("does score two words of the same alphabet, whatever the alphabet", () => {
			const heard = ["κάνε", "κλικ", "στο", "πλήκτρο", "αποθήκευση", "saive"];
			expect(
				planScriptMatch(wordsOf(heard), "Κάνε κλικ στο πλήκτρο αποθήκευση save").edits,
			).toEqual([
				{ wordId: "w1", text: "Κάνε" },
				{ wordId: "w6", text: "save" },
			]);
			// Latin against Latin is held to the same 0.5: «xyz» is not near «save».
			const far = ["κάνε", "κλικ", "στο", "πλήκτρο", "αποθήκευση", "xyz"];
			expect(planScriptMatch(wordsOf(far), "Κάνε κλικ στο πλήκτρο αποθήκευση save").edits).toEqual(
				[],
			);
		});
	});

	describe("a sentence of one or two words", () => {
		const PLAIN = ["πάτα", "το", "κουμπί"];

		it("is only looked for in the first 3 heard words after the last match", () => {
			const at = (gap: number) =>
				planScriptMatch(
					wordsOf([...PLAIN, ...Array.from({ length: gap }, (_, i) => `ψψ${i}`), "ναι", "μετά"]),
					"Πάτα το κουμπί. Ναι. Μετά.",
				).edits.map((e) => e.text);
			// Right after the cursor, and two words later: found.
			expect(at(0)).toEqual(["Πάτα", "Ναι.", "Μετά."]);
			expect(at(2)).toEqual(["Πάτα", "Ναι.", "Μετά."]);
			// Three words later is outside the first 3 starts: left alone, and «Μετά.» (also short)
			// is no nearer to the cursor than it was.
			expect(at(3)).toEqual(["Πάτα"]);
		});

		it("is not looked for further on than that, whatever it scores there", () => {
			const filler = Array.from({ length: 12 }, (_, i) => `λέξη${i}`);
			const { edits, nearMisses } = planScriptMatch(wordsOf([...filler, "ναι"]), "Ναι.");
			expect(edits).toEqual([]);
			expect(nearMisses).toEqual([]);
		});

		it("changes nothing when he did not say it, even where a word scores 0.667", () => {
			expect(similarity("Ναι.", "και")).toBeCloseTo(2 / 3, 5);
			// «και» is the word right after the cursor, which is the worst place for it.
			const near = planScriptMatch(
				wordsOf(["πάτα", "το", "κουμπί", "και", "μετά", "κάνε", "κλικ", "εδώ"]),
				"Πάτα το κουμπί. Ναι. Μετά κάνε κλικ εδώ.",
			);
			expect(near.edits).toEqual([
				{ wordId: "w1", text: "Πάτα" },
				{ wordId: "w5", text: "Μετά" },
			]);
			expect(near.nearMisses).toEqual([]);
			// And one further on, with words he did say in between.
			const far = planScriptMatch(
				wordsOf([
					"πάτα",
					"το",
					"κουμπί",
					"εεε",
					"μμμ",
					"ααα",
					"και",
					"μετά",
					"κάνε",
					"κλικ",
					"εδώ",
				]),
				"Πάτα το κουμπί. Ναι. Μετά κάνε κλικ εδώ.",
			);
			expect(far.edits).toEqual([
				{ wordId: "w1", text: "Πάτα" },
				{ wordId: "w8", text: "Μετά" },
			]);
			// The first sentence of all, over words that sit there: «και» is not «Ναι.».
			expect(
				planScriptMatch(wordsOf(["λοιπόν", "και", "πάμε", "τώρα"]), "Ναι. Πάμε τώρα.").edits,
			).toEqual([{ wordId: "w3", text: "Πάμε" }]);
		});

		it("is applied when it is the heard word right after the cursor, flat-equal: a case fix", () => {
			const { edits } = planScriptMatch(
				wordsOf(["πάτα", "το", "κουμπί", "ναι", "μετά", "κάνε", "κλικ"]),
				"Πάτα το κουμπί. Ναι. Μετά κάνε κλικ.",
			);
			expect(edits).toEqual([
				{ wordId: "w1", text: "Πάτα" },
				{ wordId: "w4", text: "Ναι." },
				{ wordId: "w5", text: "Μετά" },
			]);
		});

		it("needs 0.8, where a longer sentence needs 0.6", () => {
			const script = "Πάμε τώρα.";
			const heard = ["πάνε", "τώρε"];
			const score = similarity(script, heard.join(" "));
			// Both ends read alike (0.75 each): only the 0.8 stands in the way.
			expect(score).toBeGreaterThanOrEqual(0.6);
			expect(score).toBeLessThan(0.8);
			const { edits, nearMisses } = planScriptMatch(wordsOf(heard), script);
			expect(edits).toEqual([]);
			// A phrase this short says too little for a doubt: it is nothing, not a near miss.
			expect(nearMisses).toEqual([]);
			// One letter off in nine is fine.
			expect(planScriptMatch(wordsOf(["πάμε", "τώρε"]), script).edits).toEqual([
				{ wordId: "w1", text: "Πάμε" },
				{ wordId: "w2", text: "τώρα." },
			]);
		});

		it("says nothing about a one-word sentence when nothing like it was said", () => {
			expect(planScriptMatch(wordsOf(["εντάξει", "πάμε"]), "Ναι.")).toEqual({
				edits: [],
				nearMisses: [],
			});
		});
	});

	describe("the threshold", () => {
		const NEAR_SCRIPT = "Πάτα το κουμπί για να ξεκινήσεις την εγγραφή.";
		const NEAR_HEARD = ["πατάμε", "το", "πλήκτρο", "για", "να", "αρχίσουμε", "την", "καταγραφή"];
		const NEAR_IDS = NEAR_HEARD.map((_, i) => `w${i + 1}`);

		it("changes nothing below 0.6, and hands back the words of a phrase that scored 0.45 or more", () => {
			const score = similarity(NEAR_SCRIPT, NEAR_HEARD.join(" "));
			expect(score).toBeGreaterThanOrEqual(0.45);
			expect(score).toBeLessThan(0.6);
			const { edits, nearMisses } = planScriptMatch(wordsOf(NEAR_HEARD), NEAR_SCRIPT);
			expect(edits).toEqual([]);
			expect(nearMisses).toEqual(NEAR_IDS);
		});

		it("says nothing about a phrase that scored below 0.45", () => {
			const heard = ["μετά", "πατάμε", "το", "πλήκτρο", "και", "αρχίζουμε", "την", "καταγραφή"];
			expect(similarity(NEAR_SCRIPT, heard.join(" "))).toBeLessThan(0.45);
			expect(planScriptMatch(wordsOf(heard), NEAR_SCRIPT)).toEqual({ edits: [], nearMisses: [] });
		});

		it("takes the words a later sentence matched out of the list", () => {
			// The first sentence is a near miss over all eight words. The second one matches the last
			// five of them, so those are fixed (or as good as), and only the first three are in doubt.
			const { edits, nearMisses } = planScriptMatch(
				wordsOf(NEAR_HEARD),
				`${NEAR_SCRIPT} Για να αρχίσουμε την καταγραφή.`,
			);
			expect(edits).toEqual([{ wordId: "w4", text: "Για" }]);
			expect(nearMisses).toEqual(["w1", "w2", "w3"]);
		});

		it("does not let a near miss claim words or move the search on", () => {
			// The second sentence is where the first one failed, and is found there.
			const { edits } = planScriptMatch(
				wordsOf([...NEAR_HEARD, "τέλος", "φίλε", "μου"]),
				`${NEAR_SCRIPT}\nΤέλος φίλε μου.`,
			);
			expect(edits).toEqual([{ wordId: "w9", text: "Τέλος" }]);
		});
	});

	describe("a script read in order", () => {
		const SCRIPT_TWICE = "Πάτα το κουμπί. Πάτα το κουμπί.";

		it("never gives a word to two sentences", () => {
			// Said once, written twice: the first sentence takes the words, the second finds none.
			const { edits, nearMisses } = planScriptMatch(
				wordsOf(["πάτα", "το", "κουμπί"]),
				SCRIPT_TWICE,
			);
			expect(edits).toEqual([{ wordId: "w1", text: "Πάτα" }]);
			expect(nearMisses).toEqual([]);
		});

		it("matches the second sentence after the first, not on top of it", () => {
			const words = wordsOf(["πάτα", "το", "κουμπί", "πάτα", "το", "κουμπί"]);
			expect(planScriptMatch(words, SCRIPT_TWICE).edits).toEqual([
				{ wordId: "w1", text: "Πάτα" },
				{ wordId: "w4", text: "Πάτα" },
			]);
		});

		it.each([".", "!", "?", ";", "…", "\n"])("ends a sentence at %j", (mark) => {
			// Three words he made up sit between the two sentences: a script that was not cut there
			// would have to find one stretch of speech for both.
			const words = wordsOf(["ένα", "δύο", "τρία", "εεε", "μμμ", "ααα", "τέσσερα", "πέντε", "έξι"]);
			const script =
				mark === "\n" ? "Ένα δύο τρία\nΤέσσερα πέντε έξι" : `Ένα δύο τρία${mark} Τέσσερα πέντε έξι`;
			expect(planScriptMatch(words, script).edits).toEqual([
				{ wordId: "w1", text: "Ένα" },
				{ wordId: "w7", text: "Τέσσερα" },
			]);
		});

		it("does not end a sentence at a dot with no white space after it", () => {
			const words = wordsOf(["ανοίγω", "το", "whisper.cpp", "2.5", "τώρα"]);
			expect(planScriptMatch(words, "Ανοίγω το Whisper.cpp 2.5 τώρα").edits).toEqual([
				{ wordId: "w1", text: "Ανοίγω" },
				{ wordId: "w3", text: "Whisper.cpp" },
			]);
		});

		it("looks for a sentence in the 60 words after the last one it matched, and no further", () => {
			const filler = Array.from({ length: 80 }, (_, i) => `λέξη${i}`);
			const near = planScriptMatch(
				wordsOf([...filler.slice(0, 50), "πάτα", "το", "κουμπί"]),
				"Πάτα το κουμπί.",
			);
			expect(near.edits).toEqual([{ wordId: "w51", text: "Πάτα" }]);
			const far = planScriptMatch(wordsOf([...filler, "πάτα", "το", "κουμπί"]), "Πάτα το κουμπί.");
			expect(far).toEqual({ edits: [], nearMisses: [] });
		});

		it("counts the 60 words from the end of the last match, not from the start of the take", () => {
			const filler = (count: number, tag: string) =>
				Array.from({ length: count }, (_, i) => `${tag}${i}`);
			const words = wordsOf([
				...filler(40, "α"),
				"πάτα",
				"το",
				"κουμπί",
				...filler(55, "β"),
				"τέλος",
				"φίλε",
				"μου",
			]);
			const { edits } = planScriptMatch(words, "Πάτα το κουμπί.\nΤέλος φίλε μου.");
			// «τέλος» is the 99th word: more than 60 from the start, 55 from the end of the first match.
			expect(edits).toEqual([
				{ wordId: "w41", text: "Πάτα" },
				{ wordId: "w99", text: "Τέλος" },
			]);
		});

		it("leaves an improvised stretch alone and goes on with the next sentence", () => {
			const words = wordsOf([
				"πάτα",
				"το",
				"κουμπί",
				"εδώ",
				"λέω",
				"κάτι",
				"άλλο",
				"τελείως",
				"και",
				"τέλος",
				"φίλε",
				"μου",
			]);
			const { edits } = planScriptMatch(
				words,
				"Πάτα το κουμπί.\nΚάτι που δεν είπε ποτέ.\nΤέλος φίλε μου.",
			);
			expect(edits).toEqual([
				{ wordId: "w1", text: "Πάτα" },
				{ wordId: "w10", text: "Τέλος" },
			]);
		});

		it("does nothing with no script or no words", () => {
			expect(planScriptMatch(wordsOf(HEARD), "")).toEqual({ edits: [], nearMisses: [] });
			expect(planScriptMatch(wordsOf(HEARD), " \n . ! ")).toEqual({ edits: [], nearMisses: [] });
			expect(planScriptMatch([], SCRIPT)).toEqual({ edits: [], nearMisses: [] });
		});
	});

	it("reads the words in the order they are given, whatever their ids or times say", () => {
		const words: AxcutWord[] = [
			{ id: "z", segmentId: "s1", text: "ένα", startSec: 9, endSec: 10 },
			{ id: "y", segmentId: "s1", text: "δύο", startSec: 1, endSec: 2 },
		];
		expect(planScriptMatch(words, "Ένα Δύο").edits).toEqual([
			{ wordId: "z", text: "Ένα" },
			{ wordId: "y", text: "Δύο" },
		]);
	});

	describe("a sentence of more than 40 words", () => {
		// Five clauses of 40 words, each ended with a comma and none with a full stop: ONE sentence of
		// 200 words. Every word has a tonos in the script and none in what was heard.
		const tokenOf = (clause: number, i: number) => `κείμενο${clause}${String(i).padStart(2, "0")}`;
		const clauseOf = (clause: number) => Array.from({ length: 40 }, (_, i) => tokenOf(clause, i));
		const bare = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "");
		const withComma = (tokens: string[]) => [...tokens.slice(0, -1), `${tokens.at(-1)},`];
		const clauses = [0, 1, 2, 3, 4].map((clause) => withComma(clauseOf(clause)).join(" "));
		/** What he said, as Whisper writes it: no tonos. */
		const heardOf = (kept: number[]) =>
			kept.flatMap((clause) => clauseOf(clause).map((token) => bare(token)));

		it("is matched like the same text split by hand into clauses", () => {
			// With the rest of the take after it, as it always is: the match looks 60 words ahead.
			const words = wordsOf([
				...heardOf([0, 1, 2, 3, 4]),
				...Array.from({ length: 100 }, (_, i) => `άλλο${i}`),
			]);
			const whole = planScriptMatch(words, clauses.join(" "));
			expect(whole.edits).toHaveLength(200);
			expect(whole).toEqual(planScriptMatch(words, clauses.join("\n")));
		});

		it("matches the clauses he said when he skipped one, as the same text split by hand does", () => {
			// Clause 2 is not in the take: a 200-word window cannot fit what was said (160 words), so
			// the sentence read whole would match nothing at all.
			const words = wordsOf(heardOf([0, 1, 3, 4]));
			const whole = planScriptMatch(words, clauses.join(" "));
			expect(whole.edits).toHaveLength(160);
			expect(whole).toEqual(planScriptMatch(words, clauses.join("\n")));
		});

		it("cuts a clause of more than 40 words by count, in equal parts", () => {
			// 100 words, no comma: three parts of 34, 34 and 32. Each is matched as a sentence of its
			// own, so a take that skips the middle part still gets its first and its last.
			const tokens = Array.from({ length: 100 }, (_, i) => tokenOf(7, i));
			const said = [...tokens.slice(0, 34), ...tokens.slice(68)];
			const words = wordsOf(said.map(bare));
			const { edits } = planScriptMatch(words, tokens.join(" "));
			expect(edits).toHaveLength(34 + 32);
			expect(edits[0]).toEqual({ wordId: "w1", text: tokens[0] });
			expect(edits[34]).toEqual({ wordId: "w35", text: tokens[68] });
		});

		it("does not cut a sentence of 40 words or fewer", () => {
			const tokens = clauseOf(0);
			// Said whole, so the whole is matched; if it were cut at 20, the same edits come out, but a
			// skipped word in the middle would show the difference: one extra word of his.
			const said = [...tokens.slice(0, 20), "εεε", ...tokens.slice(20)].map(bare);
			const { edits } = planScriptMatch(wordsOf(said), tokens.join(" "));
			// One sentence of 40 with a window of 41: the extra word is hidden and the 40 are spelled.
			expect(edits.filter((edit) => edit.text === "")).toEqual([{ wordId: "w21", text: "" }]);
			expect(edits.filter((edit) => edit.text !== "")).toHaveLength(40);
		});

		it("does not leave a chunk of one or two words, which would be matched as a short sentence", () => {
			// 41 words with a comma after the 39th: the last clause is 2 words. It must not stand alone
			// (a short sentence needs 0.8 and a start among the first 3 heard words): it joins the one
			// before, so the 41 words are matched as one.
			const tokens = Array.from({ length: 41 }, (_, i) => tokenOf(9, i));
			const script = `${tokens.slice(0, 39).join(" ")}, ${tokens.slice(39).join(" ")}`;
			const { edits } = planScriptMatch(wordsOf(tokens.map(bare)), script);
			expect(edits).toHaveLength(41);
		});

		it("takes the commas of a quoted clause, and leaves a mark inside a token alone", () => {
			// «κείμενο,» in a quote, and a 40-word sentence with a decimal inside a token.
			const tokens = Array.from({ length: 60 }, (_, i) => tokenOf(8, i));
			tokens[19] = `${tokens[19]},"`;
			const script = tokens.join(" ");
			const { edits } = planScriptMatch(
				wordsOf(tokens.map((t) => bare(t.replace(/[,"]/g, "")))),
				script,
			);
			expect(edits).toHaveLength(60);
			expect(edits[19]).toEqual({ wordId: "w20", text: tokens[19] });
		});
	});

	describe("a long sentence", () => {
		/** What he said: the tokens as Whisper writes them (no tonos, one letter off), then more speech. */
		const heardWith = (tokens: string[], rest = 100) => [
			...tokens.map((token) => token.normalize("NFD").replace(/\p{M}/gu, "").replace("ξε", "ψε")),
			...Array.from({ length: rest }, (_, i) => `άλλο${i}`),
		];

		it("takes time in proportion to its length, not to its square (800 words)", () => {
			// Read whole, every window is an edit distance of the whole sentence, and each of the 120
			// windows tried costs a good part of 800 words by 800: about fifteen seconds. In chunks of 40
			// it is under half a second, and twice the words take twice the time. The bound is the one of
			// the ten-minute talk below: far above what it takes, for a machine busy with other tests.
			const tokens = Array.from({ length: 800 }, (_, i) => `ξέχωρη${String(i).padStart(3, "0")}`);
			const started = Date.now();
			const { edits } = planScriptMatch(wordsOf(heardWith(tokens)), tokens.join(" "));
			const took = Date.now() - started;
			expect(edits).toHaveLength(800);
			expect(took).toBeLessThan(5000);
		});
	});

	describe("on a ten-minute talk", () => {
		// About 1500 words in 150 sentences. A guard against a search that is not bounded, not a
		// benchmark: the bound is far above what it takes.
		const sentence = (i: number) => [
			"σήμερα",
			"θα",
			"δούμε",
			"πώς",
			"δουλεύει",
			`το${i}`,
			"εργαλείο",
			"βήμα",
			"προς",
			"βήμα",
		];
		const sentences = Array.from({ length: 150 }, (_, i) => sentence(i));

		it("matches every sentence of a take that follows the script", () => {
			const script = sentences.map((s) => `${s.join(" ")}.`).join(" ");
			// What Whisper heard: no tonos anywhere, and one word spelled wrong.
			const bare = (w: string) => w.normalize("NFD").replace(/\p{M}/gu, "");
			const heard = sentences.flatMap((s) =>
				s.map((w) => (w === "εργαλείο" ? "εργαλιο" : bare(w))),
			);
			const started = Date.now();
			const { edits } = planScriptMatch(wordsOf(heard), script);
			const took = Date.now() - started;
			// σήμερα δούμε πώς δουλεύει εργαλείο βήμα βήμα: seven words a sentence.
			expect(edits).toHaveLength(150 * 7);
			expect(took).toBeLessThan(5000);
		});

		it("gives up quickly on a script that is not in the take at all", () => {
			const script = sentences
				.map((s) => `${s.join(" ").toUpperCase()} ΑΛΛΟ ΚΕΙΜΕΝΟ ΕΔΩ.`)
				.join(" ");
			const heard = Array.from({ length: 1500 }, (_, i) => `ψψψ${i % 97}`);
			const started = Date.now();
			const result = planScriptMatch(wordsOf(heard), script);
			const took = Date.now() - started;
			expect(result).toEqual({ edits: [], nearMisses: [] });
			expect(took).toBeLessThan(5000);
		});
	});
});
