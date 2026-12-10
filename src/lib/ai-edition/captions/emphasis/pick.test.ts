import { describe, expect, it } from "vitest";
import { builtInLook } from "../../looks/catalog";
import type { Look } from "../../looks/model";
import { WIDTH_PORTRAIT_UNITS } from "./kinds";
import {
	bestWordIndex,
	counterParts,
	kindAvailability,
	type PickContext,
	type PickWord,
	parseCounter,
	pickKind,
	rangeForKind,
} from "./pick";

const look = (id: string): Look => {
	const found = builtInLook(id);
	if (!found) throw new Error(id);
	return found;
};
const words = (...texts: string[]): PickWord[] =>
	texts.map((text, i) => ({ wordId: `w${i + 1}`, text }));
const context = (id: string, extra: Partial<PickContext> = {}): PickContext => ({
	look: look(id),
	limit: WIDTH_PORTRAIT_UNITS,
	used: {},
	previous: null,
	...extra,
});

describe("parseCounter", () => {
	it("reads numbers with a prefix, a rest and thousands", () => {
		expect(parseCounter("10")?.value).toBe(10);
		expect(parseCounter("€500")).toEqual({ prefix: "€", value: 500, rest: "" });
		expect(parseCounter("40%")).toEqual({ prefix: "", value: 40, rest: "%" });
		expect(parseCounter("1.000")?.value).toBe(1000);
		expect(parseCounter("1,000")?.value).toBe(1000);
		expect(parseCounter("12.345.678")?.value).toBe(12345678);
		expect(parseCounter("10.")?.value).toBe(10);
	});
	it("refuses what is not a whole number of at most 9 digits", () => {
		for (const text of ["2,5", "2.5", "1.0000", "abc", "1234567890", "3:30", ""]) {
			expect(parseCounter(text)).toBeNull();
		}
		expect(parseCounter("123456789")?.value).toBe(123456789);
	});
});

describe("counterParts", () => {
	it("takes the rest or the label as the suffix", () => {
		expect(counterParts(["10", "πελάτες"])).toEqual({ prefix: "", value: 10, suffix: " πελάτες" });
		expect(counterParts(["40%", "πελάτες"])).toEqual({ prefix: "", value: 40, suffix: "%" });
		expect(counterParts(["€500"])).toEqual({ prefix: "€", value: 500, suffix: "" });
		expect(counterParts(["πελάτες"])).toBeNull();
	});
});

describe("kindAvailability", () => {
	it("checks the count and the number", () => {
		expect(kindAvailability(words("10", "πελάτες"), "counter")).toEqual({ ok: true });
		expect(kindAvailability(words("πελάτες"), "counter")).toEqual({ ok: false, reason: "number" });
		expect(kindAvailability(words("α"), "box")).toEqual({ ok: false, reason: "words" });
		expect(kindAvailability(words("α", "β", "γ"), "wide")).toEqual({ ok: true });
		expect(kindAvailability(words("α", "β", "γ", "δ"), "wide")).toEqual({
			ok: false,
			reason: "words",
		});
	});
	it("greys a kind that is too long when given the look (the row menu)", () => {
		const fit = { look: look("filmareto"), limit: WIDTH_PORTRAIT_UNITS };
		expect(kindAvailability(words("αλγόριθμος."), "wide", fit)).toEqual({
			ok: false,
			reason: "fit",
		});
		expect(kindAvailability(words("ποτέ"), "wide", fit)).toEqual({ ok: true });
		expect(kindAvailability(words("αλγόριθμος."), "wide")).toEqual({ ok: true });
	});
});

describe("bestWordIndex and rangeForKind", () => {
	it("takes the best scored word", () => {
		expect(bestWordIndex(words("Φταίει", "το", "πρώτο"))).toBe(2);
		expect(bestWordIndex(words("Ο", "αλγόριθμος."))).toBe(1);
	});
	it("gives each kind its range", () => {
		const line = words("Φταίει", "το", "πρώτο");
		expect(rangeForKind(line, "box")).toEqual({ from: 0, to: 2 });
		expect(rangeForKind(line, "wide")).toEqual({ from: 2, to: 2 });
		expect(rangeForKind(line, "counter")).toBeNull();
		expect(rangeForKind(words("α"), "box")).toBeNull();
		const count = words("Έχω", "10", "πελάτες");
		expect(rangeForKind(count, "counter")).toEqual({ from: 1, to: 2 });
		expect(rangeForKind(count, "box")).toEqual({ from: 0, to: 2 });
	});
	it("leaves the label out when the number ends the sentence or the label is a verb", () => {
		expect(rangeForKind(words("Είμαστε", "10.", "Πελάτες"), "counter")).toEqual({ from: 1, to: 1 });
		expect(rangeForKind(words("10", "πάμε"), "counter")).toEqual({ from: 0, to: 0 });
		expect(rangeForKind(words("10", "το"), "counter")).toEqual({ from: 0, to: 0 });
	});
});

describe("pickKind", () => {
	it("picks for Filmareto (wide, box, counter)", () => {
		expect(pickKind(words("πρώτο", "καρέ"), context("filmareto"))).toEqual({
			kind: "box",
			from: 0,
			to: 1,
		});
		expect(pickKind(words("αλγόριθμος."), context("filmareto"))).toEqual({
			kind: "key-word",
			from: 0,
			to: 0,
		});
		expect(pickKind(words("10", "πελάτες"), context("filmareto")).kind).toBe("counter");
		expect(pickKind(words("Ποτέ"), context("filmareto")).kind).toBe("wide");
		expect(pickKind(words("Ποτέ"), context("filmareto", { previous: "wide" })).kind).toBe("wide");
	});
	it("picks for Neon (serif-word, wide, counter)", () => {
		// 11 letters of Baskerville no longer keep 80 % of the serif size (one measure, the drawn one).
		expect(pickKind(words("αλγόριθμος."), context("neon")).kind).toBe("key-word");
		expect(pickKind(words("λάθος"), context("neon")).kind).toBe("serif-word");
		expect(pickKind(words("Ποτέ"), context("neon", { used: { "serif-word": 1 } })).kind).toBe(
			"wide",
		);
		expect(pickKind(words("Ποτέ"), context("neon", { previous: "wide" })).kind).toBe("serif-word");
	});
	it("falls back to Key word in line for a look with no kinds", () => {
		expect(pickKind(words("Ποτέ"), context("plain"))).toEqual({ kind: "key-word", from: 0, to: 0 });
	});
	it("narrows the range to the best word for Key word in line", () => {
		expect(pickKind(words("Ο", "αλγόριθμος."), context("plain"))).toEqual({
			kind: "key-word",
			from: 1,
			to: 1,
		});
	});
});
