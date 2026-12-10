import { describe, expect, it } from "vitest";
import type { AxcutWord } from "../schema";
import { flat } from "./greekText";
import {
	buildCaptionLines,
	displayWords,
	type LineOptions,
	type LineWord,
	shownWordText,
	showWord,
} from "./lines";

const OPTIONS: LineOptions = {
	maxWords: 3,
	maxChars: 22,
	breakAtPunctuation: true,
	keepPunctuation: "?!;",
	upperCase: false,
	phrases: [],
};

interface Timing {
	/** Seconds from one word's start to the next one's. Default 0.3. */
	step?: number;
	/** How long a word lasts. Default 0.25. */
	dur?: number;
	/** Extra seconds of silence after the word at that index (0-based). */
	breath?: Record<number, number>;
}

/** Words timed 0.3 s apart and 0.25 s long, unless the test says otherwise. */
function wordsOf(text: string, timing: Timing = {}): LineWord[] {
	const step = timing.step ?? 0.3;
	const dur = timing.dur ?? 0.25;
	let late = 0;
	return text.split(" ").map((word, i) => {
		const startSec = i * step + late;
		late += timing.breath?.[i] ?? 0;
		return { wordId: `w${i + 1}`, text: word, startSec, endSec: startSec + dur };
	});
}

/** A copy of the words with the flags set on the words at those indices. */
function flagged(
	words: readonly LineWord[],
	flags: Record<number, Partial<Pick<LineWord, "breakAfter" | "noBreak">>>,
): LineWord[] {
	return words.map((word, i) => ({ ...word, ...flags[i] }));
}

function lineTexts(words: readonly LineWord[], options: Partial<LineOptions> = {}): string[] {
	return buildCaptionLines(words, { ...OPTIONS, ...options }).map((line) => line.text);
}

describe("buildCaptionLines", () => {
	describe("leaning words", () => {
		it("never ends a line on a leaning word", () => {
			const lines = lineTexts(wordsOf("για να κερδίσετε δώρα"));
			expect(lines).toEqual(["για να κερδίσετε", "δώρα"]);
			expect(lines).not.toContain("για να");
		});

		it("never ends a line on a leaning word, even where the limit falls right after it", () => {
			// With 2 words a line, a plain chunker gives «για να | κερδίσετε δώρα».
			expect(lineTexts(wordsOf("για να κερδίσετε δώρα"), { maxWords: 2 })).toEqual([
				"για να κερδίσετε",
				"δώρα",
			]);
			// With 3, the run «τώρα για να» is full: the two leaning words go down to the next line.
			expect(lineTexts(wordsOf("τώρα για να κερδίσετε δώρα"))).toEqual([
				"τώρα",
				"για να κερδίσετε",
				"δώρα",
			]);
		});

		it("carries a leaning word down even across a breath", () => {
			// The breath after «για» ends the line, but «για» still goes down to the word it leans on.
			const words = wordsOf("κάνω για να δούμε", { breath: { 1: 0.4 } });
			expect(lineTexts(words)).toEqual(["κάνω", "για να δούμε"]);
		});

		it("does not count a leaning word that ends in punctuation as leaning", () => {
			// «και,» closes the thought, so the line may end on it.
			expect(lineTexts(wordsOf("αλφα και, βήτα γάμμα δέλτα"))).toEqual([
				"αλφα και",
				"βήτα γάμμα δέλτα",
			]);
		});

		it("counts a word ending in an apostrophe as leaning", () => {
			// «μ'» is an elision: «μ' αρέσει».
			expect(lineTexts(wordsOf("δεν μ' αρέσει καθόλου"), { maxWords: 2 })).toEqual([
				"δεν μ' αρέσει",
				"καθόλου",
			]);
		});

		it.each([
			["capitals with no tonos", "ΓΙΑ ΝΑ κερδίσετε δώρα"],
			["a capital first letter", "Για Να κερδίσετε δώρα"],
			["tonos on the leaning words", "γιά νά κερδίσετε δώρα"],
		])("matches leaning words with %s", (_name, text) => {
			const lines = lineTexts(wordsOf(text), { maxWords: 2 }).map(flat);
			expect(lines).toEqual(["για να κερδίσετε", "δώρα"].map(flat));
		});

		it("leaning words match any case or tonos", () => {
			expect(lineTexts(wordsOf("ΓΙΑ ΝΑ κερδίσετε"))).toEqual(["ΓΙΑ ΝΑ κερδίσετε"]);
			// The same as the first row, in capitals.
			expect(lineTexts(wordsOf("ΓΙΑ ΝΑ κερδίσετε δώρα"))).toEqual(["ΓΙΑ ΝΑ κερδίσετε", "δώρα"]);
			// With 2 words a line, a plain chunker would end the line on «ΝΑ».
			expect(lineTexts(wordsOf("ΓΙΑ ΝΑ κερδίσετε"), { maxWords: 2 })).toEqual(["ΓΙΑ ΝΑ κερδίσετε"]);
		});

		it("stranded leaning words run on", () => {
			const lines = lineTexts(wordsOf("για να μην το κάνεις"), { maxWords: 2 });
			expect(lines).toEqual(["για να μην το κάνεις"]);
			for (const text of lines) {
				expect(text.split(" ").every((word) => ["για", "να", "μην", "το"].includes(word))).toBe(
					false,
				);
			}
		});
	});

	describe("μου σου μας σας", () => {
		it("enclitic stays with the word before", () => {
			const lines = lineTexts(wordsOf("την άποψή σου είναι"));
			expect(lines).toContain("την άποψή σου");
		});

		it("keeps an enclitic with the word before it when the limit falls just before it", () => {
			// 2 words a line would end the line on «άποψή», leaving «σου» at the head of the next.
			expect(lineTexts(wordsOf("την άποψή σου είναι"), { maxWords: 2 })).toEqual([
				"την άποψή σου",
				"είναι",
			]);
		});

		it("forward clitic goes with the verb", () => {
			const lines = buildCaptionLines(wordsOf("θα ήθελα να σου δείξω"), OPTIONS);
			expect(lines.map((line) => line.text)).toEqual(["θα ήθελα", "να σου δείξω"]);
			const withVerb = lines.find((line) => line.words.some((w) => w.text === "δείξω"));
			expect(withVerb?.words.map((w) => w.text)).toContain("σου");
		});
	});

	describe("his cuts and joins", () => {
		it("his cut beats the limits", () => {
			const words = flagged(wordsOf("a b c"), { 0: { breakAfter: true } });
			expect(lineTexts(words)).toEqual(["a", "b c"]);
		});

		it("his cut stands on a leaning word: it is not carried down to the next line", () => {
			const words = flagged(wordsOf("θέλω για σένα"), { 1: { breakAfter: true } });
			expect(lineTexts(words)).toEqual(["θέλω για", "σένα"]);
		});

		it("his join beats the limits", () => {
			const words = flagged(wordsOf("alpha beta gamma delta epsilon"), {
				0: { noBreak: true },
				1: { noBreak: true },
				2: { noBreak: true },
				3: { noBreak: true },
			});
			// 5 words and 30 letters, against a limit of 3 and 22.
			expect(lineTexts(words)).toEqual(["alpha beta gamma delta epsilon"]);
		});

		it("his join stops a leaning word being carried down from before it", () => {
			// «το» is joined to «για», so the run «κάνε το για» stays whole.
			const free = wordsOf("κάνε το για αύριο");
			expect(lineTexts(free)).toEqual(["κάνε", "το για αύριο"]);
			expect(lineTexts(flagged(free, { 1: { noBreak: true } }))).toEqual(["κάνε το για", "αύριο"]);
		});
	});

	describe("where a line ends", () => {
		it("a breath breaks the line", () => {
			const words = wordsOf("alpha beta gamma delta epsilon", { breath: { 1: 0.35 } });
			// The gap after the second word is 0.05 + 0.35 = 0.40 s.
			expect(lineTexts(words)).toEqual(["alpha beta", "gamma delta epsilon"]);
		});

		it("a sentence end breaks the line", () => {
			// Half a second a word: a one-word line is long enough to stand.
			const words = wordsOf("τέλος. αρχή", { step: 0.6, dur: 0.5 });
			expect(lineTexts(words)).toEqual(["τέλος", "αρχή"]);
		});

		it("a sentence end does not break the line when breaking at punctuation is off", () => {
			const words = wordsOf("τέλος. αρχή", { step: 0.6, dur: 0.5 });
			expect(lineTexts(words, { breakAtPunctuation: false })).toEqual(["τέλος αρχή"]);
		});

		it("a line is full when the next word would go over the letter limit", () => {
			// «ενδιαφέρον πρόγραμμα» is 20 letters, and «σήμερα» would take it to 27.
			expect(lineTexts(wordsOf("ενδιαφέρον πρόγραμμα σήμερα"))).toEqual([
				"ενδιαφέρον πρόγραμμα",
				"σήμερα",
			]);
		});

		it("leaves out a line that shows nothing", () => {
			const words = wordsOf("alpha . beta", { step: 0.6, dur: 0.5 });
			expect(lineTexts(words, { maxWords: 1 })).toEqual(["alpha", "beta"]);
		});
	});

	describe("names and phrases", () => {
		it("a fixed phrase does not split", () => {
			const words = wordsOf("use screen record now");
			expect(lineTexts(words, { maxWords: 1, phrases: ["screen record"] })).toEqual([
				"use",
				"screen record",
				"now",
			]);
		});

		it("matches a phrase whatever its case", () => {
			const words = wordsOf("use screen record now");
			expect(lineTexts(words, { maxWords: 1, phrases: ["Screen  RECORD"] })).toEqual([
				"use",
				"screen record",
				"now",
			]);
		});

		it("splits the same words when the phrase is not given", () => {
			expect(lineTexts(wordsOf("use screen record now"), { maxWords: 1 })).toEqual([
				"use",
				"screen",
				"record",
				"now",
			]);
		});

		it("keeps a capitalised word with the capitalised word after it", () => {
			expect(lineTexts(wordsOf("open Effect Controls panel"), { maxWords: 1 })).toEqual([
				"open",
				"Effect Controls",
				"panel",
			]);
		});

		it("does not glue a capital that only opens a sentence", () => {
			expect(lineTexts(wordsOf("stop. Effect Controls"), { maxWords: 1 })).toEqual([
				"stop",
				"Effect",
				"Controls",
			]);
		});

		it("never glues a word that ends a sentence to the capital after it", () => {
			// «Θεσσαλονίκη.» and «Ο» are two capitals in a row, but the full stop between them
			// ends the sentence: the line breaks there instead of running on for four words.
			const words = wordsOf("Σήμερα είμαστε στη Θεσσαλονίκη. Ο Κώστας ήρθε");
			expect(lineTexts(words)).toEqual(["Σήμερα είμαστε", "στη Θεσσαλονίκη", "Ο Κώστας ήρθε"]);
		});

		it("does not take a run of capitals for one long name", () => {
			// A text in capitals has no names to tell apart: it breaks on the limits like any other.
			const lines = lineTexts(wordsOf("ΕΙΜΑΣΤΕ ΕΔΩ ΣΗΜΕΡΑ ΚΑΙ ΘΑ ΔΕΙΤΕ ΠΩΣ ΛΕΙΤΟΥΡΓΕΙ ΑΥΤΟ"));
			expect(lines).toEqual(["ΕΙΜΑΣΤΕ ΕΔΩ ΣΗΜΕΡΑ", "ΚΑΙ ΘΑ ΔΕΙΤΕ", "ΠΩΣ ΛΕΙΤΟΥΡΓΕΙ ΑΥΤΟ"]);
			for (const text of lines) {
				expect(text.split(" ").length).toBeLessThanOrEqual(OPTIONS.maxWords);
				expect(text.length).toBeLessThanOrEqual(OPTIONS.maxChars);
			}
		});

		it("still holds a real name inside a sentence together", () => {
			const name = (lines: string[]) => lines.filter((l) => l.includes("Κώστας"));
			expect(name(lineTexts(wordsOf("ο Κώστας Παπαδόπουλος ήρθε")))).toEqual([
				"ο Κώστας Παπαδόπουλος",
			]);
			// With 2 words a line, a plain chunker would end the line on «Κώστας».
			expect(lineTexts(wordsOf("ο Κώστας Παπαδόπουλος ήρθε"), { maxWords: 2 })).toEqual([
				"ο Κώστας Παπαδόπουλος",
				"ήρθε",
			]);
		});
	});

	describe("short lines", () => {
		it("a short line folds into its neighbour", () => {
			// «gamma» lasts 0.3 s, so it joins the line before it: 3 words still fit.
			const words = wordsOf("alpha beta. gamma");
			words[2].endSec = words[2].startSec + 0.3;
			expect(lineTexts(words)).toEqual(["alpha beta gamma"]);
		});

		it("the first line folds into the second when it is too short", () => {
			expect(lineTexts(wordsOf("alpha. beta gamma"))).toEqual(["alpha beta gamma"]);
		});

		it("a short line he cut stays", () => {
			const words = flagged(wordsOf("alpha beta. gamma"), { 2: { breakAfter: true } });
			words[2].endSec = words[2].startSec + 0.3;
			expect(lineTexts(words)).toEqual(["alpha beta", "gamma"]);
		});

		it("a short line after a line he cut stays", () => {
			const words = flagged(wordsOf("alpha beta gamma"), { 1: { breakAfter: true } });
			expect(lineTexts(words)).toEqual(["alpha beta", "gamma"]);
		});

		it("a short line stays when the line it would join could not hold it", () => {
			// «δώρα» is short, but «για να κερδίσετε δώρα» is 4 words against a limit of 3.
			expect(lineTexts(wordsOf("για να κερδίσετε δώρα"))).toEqual(["για να κερδίσετε", "δώρα"]);
		});

		it("a short line stays after a breath", () => {
			const words = wordsOf("alpha beta gamma", { breath: { 0: 0.35 } });
			expect(lineTexts(words)).toEqual(["alpha", "beta gamma"]);
		});
	});

	describe("timing", () => {
		it("a line starts at its first word and carries its words", () => {
			const words = wordsOf("alpha beta gamma delta", { step: 0.6, dur: 0.5 });
			const lines = buildCaptionLines(words, OPTIONS);
			expect(lines).toHaveLength(2);
			expect(lines[0].startSec).toBe(words[0].startSec);
			expect(lines[0].words).toEqual(words.slice(0, 3));
			expect(lines[1].words).toEqual(words.slice(3));
		});

		it("a line holds at most 1 s after its last word", () => {
			const words: LineWord[] = [
				{ wordId: "w1", text: "alpha", startSec: 1.5, endSec: 2.0 },
				{ wordId: "w2", text: "beta", startSec: 5.0, endSec: 5.5 },
			];
			const lines = buildCaptionLines(words, OPTIONS);
			expect(lines).toHaveLength(2);
			expect(lines[0].endSec).toBe(3.0);
		});

		it("a line holds until the next one", () => {
			const words: LineWord[] = [
				{ wordId: "w1", text: "alpha", startSec: 1.5, endSec: 2.0 },
				{ wordId: "w2", text: "beta", startSec: 2.5, endSec: 3.0 },
			];
			const lines = buildCaptionLines(words, OPTIONS);
			expect(lines).toHaveLength(2);
			expect(lines[0].endSec).toBe(lines[1].startSec);
		});

		it("the last line holds 1 s after its last word", () => {
			const words: LineWord[] = [{ wordId: "w1", text: "alpha", startSec: 1.5, endSec: 2.0 }];
			expect(buildCaptionLines(words, OPTIONS)[0].endSec).toBe(3.0);
		});

		it("a line that would start under 0.1 s after the one before folds into it", () => {
			const words: LineWord[] = [
				{ wordId: "w1", text: "alpha", startSec: 0, endSec: 0.5 },
				{ wordId: "w2", text: "beta", startSec: 0.05, endSec: 0.6 },
			];
			const lines = buildCaptionLines(words, { ...OPTIONS, maxWords: 1 });
			expect(lines.map((line) => line.text)).toEqual(["alpha beta"]);
			expect(lines[0].startSec).toBe(0);
		});

		it("a line moves to 0.1 s after the one before when he cut that one", () => {
			const words = flagged(
				[
					{ wordId: "w1", text: "alpha", startSec: 0, endSec: 0.5 },
					{ wordId: "w2", text: "beta", startSec: 0.05, endSec: 0.6 },
				],
				{ 0: { breakAfter: true } },
			);
			const lines = buildCaptionLines(words, OPTIONS);
			expect(lines.map((line) => line.text)).toEqual(["alpha", "beta"]);
			expect(lines[0].endSec).toBeCloseTo(0.1, 9);
			expect(lines[1].startSec).toBeCloseTo(0.1, 9);
			for (const line of lines) expect(line.endSec).toBeGreaterThan(line.startSec);
		});
	});

	describe("text", () => {
		it("kept punctuation stays", () => {
			expect(lineTexts(wordsOf("γιατί;"))).toEqual(["γιατί;"]);
		});

		it("drops the punctuation the look does not keep", () => {
			const words = wordsOf("ναι, αλλά τι! πώς;", { step: 0.6, dur: 0.5 });
			expect(lineTexts(words, { breakAtPunctuation: false })).toEqual(["ναι αλλά τι!", "πώς;"]);
		});

		it("caps strip the tonos", () => {
			expect(lineTexts(wordsOf("πρώτο καρέ"), { upperCase: true })).toEqual(["ΠΡΩΤΟ ΚΑΡΕ"]);
		});

		it("caps keep the dialytika and turn a final ς into Σ", () => {
			expect(lineTexts(wordsOf("ναΐ τέλος"), { upperCase: true })).toEqual(["ΝΑΪ ΤΕΛΟΣ"]);
		});
	});

	it("builds no lines from no words", () => {
		expect(buildCaptionLines([], OPTIONS)).toEqual([]);
	});

	it("does not change the words it is given", () => {
		const words = flagged(wordsOf("για να κερδίσετε δώρα. θα δούμε"), { 1: { noBreak: true } });
		const before = JSON.parse(JSON.stringify(words));
		buildCaptionLines(words, OPTIONS);
		expect(words).toEqual(before);
	});
});

describe("showWord", () => {
	it("strips leading quotes and brackets", () => {
		expect(showWord("«γεια", "")).toBe("γεια");
		expect(showWord("(γεια)", "")).toBe("γεια");
		expect(showWord('"γεια"', "")).toBe("γεια");
	});

	it("strips trailing punctuation except what the look keeps", () => {
		expect(showWord("τι;", "?!;")).toBe("τι;");
		expect(showWord("τι!", "?!;")).toBe("τι!");
		expect(showWord("τι,", "?!;")).toBe("τι");
		expect(showWord("τι.", "?!;")).toBe("τι");
		expect(showWord("τι;", "")).toBe("τι");
	});

	it("keeps a kept mark that sits inside a closing quote", () => {
		expect(showWord("«τι;»", "?!;")).toBe("τι;");
	});

	it("counts «...» as «…», in the word and in the list of kept marks", () => {
		expect(showWord("όμως...", "…")).toBe("όμως…");
		expect(showWord("όμως…", "...")).toBe("όμως…");
		expect(showWord("όμως...", "?!")).toBe("όμως");
	});

	it("reads the Greek question mark as a semicolon", () => {
		expect(showWord("γιατί;", ";")).toBe("γιατί;");
	});

	it("leaves marks inside the word alone", () => {
		expect(showWord("3.5", "")).toBe("3.5");
		expect(showWord("μ'", "")).toBe("μ'");
	});

	it("shows nothing for a word that is only punctuation", () => {
		expect(showWord("...", "?!")).toBe("");
		expect(showWord("«»", "?!")).toBe("");
	});
});

describe("shownWordText", () => {
	it("shows a word as the look keeps its marks, and in capitals without the tonos", () => {
		expect(shownWordText("τι;", { keepPunctuation: "?!;", upperCase: false })).toBe("τι;");
		expect(shownWordText("τι,", { keepPunctuation: "?!;", upperCase: false })).toBe("τι");
		expect(shownWordText("πρώτο,", { keepPunctuation: "?!;", upperCase: true })).toBe("ΠΡΩΤΟ");
		expect(shownWordText("ναΐ", { keepPunctuation: "", upperCase: true })).toBe("ΝΑΪ");
		expect(shownWordText("...", { keepPunctuation: "?!;", upperCase: true })).toBe("");
	});

	it("is the form each word of a line has in the line's own text", () => {
		const inputs: Array<[string, Partial<LineOptions>]> = [
			["για να κερδίσετε δώρα. θα δούμε τι;", {}],
			["ναΐ, πρώτο καρέ... τέλος! ναι", { upperCase: true }],
			["ναι, αλλά τι! πώς;", { breakAtPunctuation: false, keepPunctuation: "" }],
		];
		for (const [text, options] of inputs) {
			const merged = { ...OPTIONS, ...options };
			const words = wordsOf(text, { step: 0.6, dur: 0.5 });
			const lines = buildCaptionLines(words, merged);
			expect(lines.length).toBeGreaterThan(0);
			for (const line of lines) {
				const shown = line.words
					.map((w) => shownWordText(w.text, merged))
					.filter((piece) => piece !== "")
					.join(" ");
				expect(shown).toBe(line.text);
			}
		}
	});
});

function word(id: string, text: string, startSec: number, endSec: number): AxcutWord {
	return { id, segmentId: "s1", startSec, endSec, text };
}

describe("displayWords", () => {
	it("maps a word to a LineWord with no flags it does not have", () => {
		const [out] = displayWords([word("w1", "καλημέρα", 0.5, 1.0)]);
		expect(out).toEqual({ wordId: "w1", text: "καλημέρα", startSec: 0.5, endSec: 1.0 });
		expect(Object.keys(out).sort()).toEqual(["endSec", "startSec", "text", "wordId"]);
	});

	it("carries his cut, his join and the confidence", () => {
		const [out] = displayWords([
			{
				...word("w1", "καλημέρα", 0, 1),
				caption: { breakAfter: true, noBreak: true },
				confidence: 0.4,
			},
		]);
		expect(out).toMatchObject({ breakAfter: true, noBreak: true, confidence: 0.4 });
	});

	it("displayWords splits a multi-word fix", () => {
		const out = displayWords([word("w1", "στη Θεσσαλονίκη", 1.0, 2.0)]);
		// 3 and 11 letters of 14: the boundary falls 3/14 s in, 1.2142857, rounded to 1.214.
		expect(out).toEqual([
			{ wordId: "w1", text: "στη", startSec: 1.0, endSec: 1.214 },
			{ wordId: "w1", text: "Θεσσαλονίκη", startSec: 1.214, endSec: 2.0 },
		]);
	});

	it("puts his cut on the last piece of a split word, and the confidence on every piece", () => {
		const out = displayWords([
			{ ...word("w1", "στη Θεσσαλονίκη", 1, 2), caption: { breakAfter: true }, confidence: 0.9 },
		]);
		expect(out.map((w) => w.breakAfter)).toEqual([undefined, true]);
		expect(out.map((w) => w.confidence)).toEqual([0.9, 0.9]);
		expect("breakAfter" in out[0]).toBe(false);
	});

	it("keeps a split word whole by joining every piece of it when it is joined", () => {
		const out = displayWords([
			{ ...word("w1", "στη Θεσσαλονίκη", 1, 2), caption: { noBreak: true } },
		]);
		expect(out.map((w) => w.noBreak)).toEqual([true, true]);
	});

	it("splits on every kind of white space and gives every piece a share of the time", () => {
		const out = displayWords([word("w1", "  ένα   δύο τρία ", 0, 6)]);
		expect(out.map((w) => w.text)).toEqual(["ένα", "δύο", "τρία"]);
		expect(out[0].startSec).toBe(0);
		expect(out[2].endSec).toBe(6);
		for (const [i, piece] of out.entries()) {
			if (i > 0) expect(piece.startSec).toBe(out[i - 1].endSec);
			expect(piece.endSec).toBeGreaterThan(piece.startSec);
		}
	});

	it("displayWords drops hidden words and moves their cut back", () => {
		const out = displayWords([
			word("w1", "ένα", 0, 0.4),
			{ ...word("w2", "δύο", 0.5, 0.9), caption: { hidden: true, breakAfter: true } },
			word("w3", "τρία", 1.0, 1.4),
		]);
		expect(out.map((w) => w.wordId)).toEqual(["w1", "w3"]);
		expect(out[0].breakAfter).toBe(true);
		expect("breakAfter" in out[1]).toBe(false);
	});

	it("moves the cut of a hidden word past the hidden words before it", () => {
		const out = displayWords([
			word("w1", "ένα", 0, 0.4),
			{ ...word("w2", "δύο", 0.5, 0.9), caption: { hidden: true } },
			{ ...word("w3", "τρία", 1.0, 1.4), caption: { hidden: true, breakAfter: true } },
			word("w4", "τέσσερα", 1.5, 1.9),
		]);
		expect(out.map((w) => w.wordId)).toEqual(["w1", "w4"]);
		expect(out[0].breakAfter).toBe(true);
	});

	it("drops a hidden first word and its cut with it", () => {
		const out = displayWords([
			{ ...word("w1", "ένα", 0, 0.4), caption: { hidden: true, breakAfter: true } },
			word("w2", "δύο", 0.5, 0.9),
		]);
		expect(out.map((w) => w.wordId)).toEqual(["w2"]);
		expect("breakAfter" in out[0]).toBe(false);
	});

	it("drops a word with no text", () => {
		const out = displayWords([word("w1", "ένα", 0, 0.4), word("w2", "  ", 0.5, 0.9)]);
		expect(out.map((w) => w.wordId)).toEqual(["w1"]);
	});

	it("feeds the engine: a split fix keeps its pieces apart in the line", () => {
		const lines = buildCaptionLines(
			displayWords([word("w1", "στη Θεσσαλονίκη", 1.0, 2.0)]),
			OPTIONS,
		);
		expect(lines).toHaveLength(1);
		expect(lines[0].text).toBe("στη Θεσσαλονίκη");
		expect(lines[0].words.map((w) => w.wordId)).toEqual(["w1", "w1"]);
	});
});
