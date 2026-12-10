import { describe, expect, it } from "vitest";
import { graphicChoices, graphicIcon } from "./choices";
import { GRAPHIC_KINDS } from "./model";

const words = (n: number, over: { hidden?: boolean } = {}) =>
	Array.from({ length: n }, (_, i) => ({ text: `w${i}`, ...over }));

const byKind = (choices: ReturnType<typeof graphicChoices>) =>
	Object.fromEntries(choices.map((c) => [c.kind, c.disabled]));

describe("graphicChoices", () => {
	it("lists the five kinds in order", () => {
		expect(graphicChoices(words(2), 0).map((c) => c.kind)).toEqual([
			"pill",
			"steps",
			"title",
			"lower-third",
			"follow",
		]);
	});

	it("enables all five on two words", () => {
		expect(graphicChoices(words(2), 0).every((c) => c.disabled === null)).toBe(true);
	});

	it("disables what 9 words are too many for, with the kind's own count", () => {
		expect(byKind(graphicChoices(words(9), 0))).toEqual({
			pill: { reason: "words", min: 1, max: 8 },
			steps: null,
			title: { reason: "words", min: 1, max: 8 },
			"lower-third": { reason: "words", min: 1, max: 6 },
			follow: { reason: "words", min: 1, max: 4 },
		});
	});

	it("disables steps too on 13 words", () => {
		expect(byKind(graphicChoices(words(13), 0)).steps).toEqual({
			reason: "words",
			min: 1,
			max: 12,
		});
	});

	it("disables steps with the rows reason when the list is full", () => {
		expect(byKind(graphicChoices(words(2), 4)).steps).toEqual({
			reason: "rows",
			min: 1,
			max: 4,
		});
		expect(byKind(graphicChoices(words(2), 3)).steps).toBeNull();
	});

	it("does not count hidden or empty words", () => {
		const mixed = [...words(2), ...words(20, { hidden: true }), { text: "  " }];
		expect(graphicChoices(mixed, 0).every((c) => c.disabled === null)).toBe(true);
	});

	it("disables all five with no drawn word", () => {
		for (const choice of graphicChoices(words(3, { hidden: true }), 0)) {
			expect(choice.disabled?.reason).toBe("words");
		}
		expect(graphicChoices([], 0).every((c) => c.disabled?.reason === "words")).toBe(true);
	});
});

describe("graphicIcon", () => {
	it("has an icon for every kind", () => {
		for (const kind of GRAPHIC_KINDS) expect(graphicIcon(kind)).toBeTruthy();
	});

	it("has none for a kind it does not know", () => {
		expect(graphicIcon("sparkle")).toBeNull();
	});
});
