import { describe, expect, it } from "vitest";
import { bareWord, flat } from "./greekText";

describe("flat", () => {
	it("reads Για, ΓΙΑ and για as the same word", () => {
		expect(flat("Για")).toBe("για");
		expect(flat("ΓΙΑ")).toBe(flat("για"));
		expect(flat("Για")).toBe(flat("ΓΙΑ"));
	});

	it("ignores case and tonos: Θεσσαλονίκη and ΘΕΣΣΑΛΟΝΙΚΗ are the same word", () => {
		expect(flat("Θεσσαλονίκη")).toBe(flat("ΘΕΣΣΑΛΟΝΙΚΗ"));
		expect(flat("Θεσσαλονίκη")).toBe("θεσσαλονικη");
	});

	it("strips the full stop of «τέλος.»", () => {
		expect(flat("τέλος.")).toBe(flat("τέλος"));
		expect(flat("τέλος.")).toBe("τελοσ");
	});

	it("turns every final ς into σ, so a capital and a small word agree", () => {
		// JS lower-cases a capital Σ at the end of a word to ς itself, so ΤΕΛΟΣ would
		// otherwise differ from τελοσ on that letter alone.
		expect(flat("ΤΕΛΟΣ")).toBe(flat("τέλος"));
		expect(flat("τέλος")).not.toContain("ς");
		expect(flat("ΣΑΣ ΕΥΧΑΡΙΣΤΩ")).toBe(flat("σας ευχαριστώ"));
	});

	it("drops the dialytika along with the tonos", () => {
		expect(flat("ΝΑΪ")).toBe(flat("ναΐ"));
		expect(flat("ναΐ")).toBe("ναι");
	});

	it("strips quotes, the Greek question mark and the ano teleia", () => {
		expect(flat("«Γιατί;»")).toBe("γιατι");
		expect(flat("Γιατί;")).toBe("γιατι");
		expect(flat("πρώτον·")).toBe("πρωτον");
	});

	it("keeps the space between the words of a phrase, collapsed to one", () => {
		expect(flat("Κοσμο ντάτα")).toBe("κοσμο ντατα");
		expect(flat("  στη   Θεσσαλονίκη ")).toBe("στη θεσσαλονικη");
		expect(flat("Κοσμο ντάτα")).not.toBe(flat("Κοσμοντάτα"));
	});

	it("leaves a Latin word alone apart from its case", () => {
		expect(flat("Cosmodata")).toBe("cosmodata");
	});

	it("is empty for text that is only punctuation", () => {
		expect(flat("...")).toBe("");
	});
});

describe("bareWord", () => {
	it("strips the punctuation around a word and keeps the word as it was written", () => {
		expect(bareWord("Θεσαλονίκι,")).toBe("Θεσαλονίκι");
		expect(bareWord("«Πρώτο»;")).toBe("Πρώτο");
		expect(bareWord("(τέλος.)")).toBe("τέλος");
	});

	it("keeps the case and the tonos, which is what the spell check is asked about", () => {
		expect(bareWord("ΠΡΏΤΟ")).toBe("ΠΡΏΤΟ");
		expect(bareWord("πρωτο")).toBe("πρωτο");
		expect(bareWord("πρωτο")).not.toBe(bareWord("πρώτο"));
	});

	it("keeps a final ς and the dialytika, which flat() would change", () => {
		expect(bareWord("τέλος.")).toBe("τέλος");
		expect(bareWord("ναΐ!")).toBe("ναΐ");
	});

	it("keeps combining marks, so a decomposed word is not cut to its bare letters", () => {
		const decomposed = "πρω\u0301το";
		expect(bareWord(`${decomposed},`)).toBe(decomposed);
	});

	it("keeps digits and both apostrophes, for the elision of «σ'αγαπώ» and «απ’»", () => {
		expect(bareWord("2024,")).toBe("2024");
		expect(bareWord("σ'αγαπώ")).toBe("σ'αγαπώ");
		expect(bareWord("απ’")).toBe("απ’");
	});

	it("keeps a hyphen inside a word but not one at its edge", () => {
		expect(bareWord("κακό-μοιρος,")).toBe("κακό-μοιρος");
		expect(bareWord("-μου")).toBe("μου");
		expect(bareWord("εδώ-")).toBe("εδώ");
	});

	it("trims the white space around it", () => {
		expect(bareWord("  λέξη\n")).toBe("λέξη");
	});

	it("is empty for text that is only punctuation or dashes", () => {
		expect(bareWord("...")).toBe("");
		expect(bareWord("—")).toBe("");
		expect(bareWord("-")).toBe("");
		expect(bareWord("")).toBe("");
	});

	it("leaves a Latin word alone", () => {
		expect(bareWord("Filmareto.")).toBe("Filmareto");
	});
});
