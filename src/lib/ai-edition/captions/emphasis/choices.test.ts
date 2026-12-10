import { describe, expect, it } from "vitest";
import { builtInLook } from "../../looks/catalog";
import type { EmphasisKind } from "../../looks/model";
import { rangeEmphasisChoices, rowEmphasisChoices } from "./choices";
import { limitUnits } from "./fit";
import type { PickWord } from "./pick";

const KINDS: EmphasisKind[] = ["wide", "box", "counter"];

const line = (...texts: string[]): PickWord[] =>
	texts.map((text, i) => ({ wordId: `w${i + 1}`, text }));
const at = (from: string, to: string) => ({ fromWordId: from, toWordId: to });

describe("rowEmphasisChoices", () => {
	it("offers auto and then the kinds in the look's order", () => {
		const choices = rowEmphasisChoices(line("Φταίει", "το", "πρώτο"), KINDS);
		expect(choices.map((c) => c.kind)).toEqual(["auto", "wide", "box", "counter"]);
		expect(choices[0].range).toEqual(at("w3", "w3"));
		expect(choices[1].range).toEqual(at("w3", "w3"));
		expect(choices[2].range).toEqual(at("w1", "w3"));
		expect(choices[3].range).toBeNull();
		expect(choices[3].disabled).toEqual({ reason: "number", min: 1, max: 2 });
	});

	it("takes the number and its label for auto and Counter", () => {
		const choices = rowEmphasisChoices(line("Έχω", "10", "πελάτες"), KINDS);
		expect(choices[0].range).toEqual(at("w2", "w3"));
		expect(choices[3].range).toEqual(at("w2", "w3"));
		expect(choices[3].disabled).toBeNull();
	});

	it("disables Box on a one-word line with the count it needs", () => {
		const box = rowEmphasisChoices(line("Ποτέ"), KINDS)[2];
		expect(box.range).toBeNull();
		expect(box.disabled).toEqual({ reason: "words", min: 2, max: 6 });
	});

	it("disables Box on a line of seven words", () => {
		const box = rowEmphasisChoices(line("a", "b", "c", "d", "e", "f", "g"), KINDS)[2];
		expect(box.disabled).toEqual({ reason: "words", min: 2, max: 6 });
	});

	it("greys Wide for a word that would keep under 0.8 of its size", () => {
		const look = builtInLook("filmareto");
		if (!look) throw new Error("no look");
		const fit = { look, limit: limitUnits(look, 9 / 16) };
		const long = rowEmphasisChoices(line("ο", "αλγόριθμος"), ["wide"], fit);
		expect(long[1].range).toBeNull();
		expect(long[1].disabled?.reason).toBe("fit");
		const short = rowEmphasisChoices(line("Φταίει", "το", "πρώτο"), ["wide"], fit);
		expect(short[1].disabled).toBeNull();
	});

	it("has no choices for a line with no words", () => {
		expect(rowEmphasisChoices([], KINDS)).toEqual([]);
	});
});

describe("rangeEmphasisChoices", () => {
	it("enables what the words can take, and auto always", () => {
		const choices = rangeEmphasisChoices(line("πρώτο", "καρέ"), KINDS);
		expect(choices.map((c) => [c.kind, c.disabled?.reason ?? null])).toEqual([
			["auto", null],
			["wide", null],
			["box", null],
			["counter", "number"],
		]);
		expect(choices[1].range).toEqual(at("w1", "w2"));
	});

	it("disables Wide on four words", () => {
		const choices = rangeEmphasisChoices(line("a", "b", "c", "d"), KINDS);
		expect(choices[1].disabled).toEqual({ reason: "words", min: 1, max: 3 });
		expect(choices[0].disabled).toBeNull();
	});
});
