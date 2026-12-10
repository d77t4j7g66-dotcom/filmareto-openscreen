import { describe, expect, it } from "vitest";
import { bareGreek, isContentWord, POWER, plainOf, wordScore } from "./words";

const none = { greek: true, endsSentence: false, repeated: false };

describe("bareGreek and plainOf", () => {
	it("drop case, tonos, dialytika and the final sigma", () => {
		expect(bareGreek("Πρώτο")).toBe("πρωτο");
		expect(bareGreek("ΝΑΪ")).toBe("ναι");
		expect(bareGreek("τέλος")).toBe("τελοσ");
	});
	it("keep letters, digits and %'- only", () => {
		expect(plainOf("πρώτο,")).toBe("πρωτο");
		expect(plainOf("«40%»")).toBe("40%");
		expect(plainOf("μ'")).toBe("μ'");
	});
	it("lists the power words in bareGreek form", () => {
		expect(POWER.has("ποτε")).toBe(true);
		expect(POWER.has("πρωτο")).toBe(true);
		expect(POWER.has("Ποτέ")).toBe(false);
	});
});

describe("wordScore", () => {
	it("scores a power word 5, a number 9 and a Latin word in Greek speech 6", () => {
		expect(wordScore(["πρωτο"], 0, none)).toBe(5);
		expect(wordScore(["10"], 0, none)).toBe(9);
		expect(wordScore(["instagram"], 0, none)).toBe(6);
		expect(wordScore(["instagram"], 0, { ...none, greek: false })).toBe(4);
	});
	it("adds the sentence end to a long noun", () => {
		expect(wordScore(["αλγοριθμοσ"], 0, { ...none, endsSentence: true })).toBe(6);
	});
	it("adds 3 after an intensifier", () => {
		expect(wordScore(["πιο", "γρηγορο"], 1, none)).toBe(3);
	});
	it("does not score a long verb for its length", () => {
		expect(wordScore(["καταλαβαινουμε"], 0, none)).toBe(0);
	});
	it("adds 1 for a repeated word of six letters", () => {
		expect(wordScore(["φταιει"], 0, { ...none, repeated: true })).toBe(1);
	});
});

describe("isContentWord", () => {
	it("refuses a leaning word, a number and nothing", () => {
		expect(isContentWord("το")).toBe(false);
		expect(isContentWord("10")).toBe(false);
		expect(isContentWord("…")).toBe(false);
	});
	it("takes a noun", () => {
		expect(isContentWord("πελάτες")).toBe(true);
	});
});
