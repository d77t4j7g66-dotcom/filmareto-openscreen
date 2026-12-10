import { describe, expect, it } from "vitest";
import { endMarksOf, keepEndMarks } from "./endMarks";

describe("endMarksOf", () => {
	it("is the run of marks a text finishes with, as written", () => {
		expect(endMarksOf("τέλος.")).toBe(".");
		expect(endMarksOf("τέλος?!")).toBe("?!");
		expect(endMarksOf("και…")).toBe("…");
		expect(endMarksOf("ναι,")).toBe(",");
		expect(endMarksOf("ένα:")).toBe(":");
		expect(endMarksOf("ένα;")).toBe(";");
	});

	it("is empty for a text that ends in anything else", () => {
		expect(endMarksOf("τέλος")).toBe("");
		expect(endMarksOf("")).toBe("");
		// A closing quote or bracket is not a mark that ends a sentence.
		expect(endMarksOf("τέλος»")).toBe("");
		expect(endMarksOf("(τέλος)")).toBe("");
		// Only the END counts.
		expect(endMarksOf(".τέλος")).toBe("");
	});
});

describe("keepEndMarks", () => {
	it("gives a retyped word the end marks of the one it replaces", () => {
		expect(keepEndMarks("τέλος", "τελος.")).toBe("τέλος.");
		expect(keepEndMarks("Θεσσαλονίκη", "Θεσαλονίκι;")).toBe("Θεσσαλονίκη;");
		expect(keepEndMarks("ναι", "ναί?!")).toBe("ναι?!");
		expect(keepEndMarks("τέλος", "τελος…")).toBe("τέλος…");
	});

	it("uses a typed mark as typed: it changes the mark, and a mark it replaces is not kept", () => {
		expect(keepEndMarks("τέλος,", "τελος.")).toBe("τέλος,");
		expect(keepEndMarks("τέλος?", "τελος.")).toBe("τέλος?");
		expect(keepEndMarks("...", "τελος.")).toBe("...");
	});

	it("leaves an empty text empty, so that it still hides the word", () => {
		expect(keepEndMarks("", "τελος.")).toBe("");
		expect(keepEndMarks("   ", "τελος.")).toBe("   ");
	});

	it("adds nothing when the original has no end marks", () => {
		expect(keepEndMarks("τέλος", "τελος")).toBe("τέλος");
		expect(keepEndMarks("τέλος", "τελος»")).toBe("τέλος");
	});

	it("reads the original and the typed text trimmed", () => {
		expect(keepEndMarks("  τέλος ", " τελος. ")).toBe("τέλος.");
	});

	it("keeps the marks of the end of a text of several words, and leaves punctuation in front as typed", () => {
		expect(keepEndMarks("Κοσμο ντάτα", "Κοσμοντάτα.")).toBe("Κοσμο ντάτα.");
		expect(keepEndMarks("«τέλος", "τελος.")).toBe("«τέλος.");
	});
});
