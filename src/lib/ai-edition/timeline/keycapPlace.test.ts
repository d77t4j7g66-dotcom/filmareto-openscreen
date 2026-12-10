import { describe, expect, it } from "vitest";
import { builtInLook } from "../looks/catalog";
import type { Look } from "../looks/model";
import { keycapCentreY, keycapHeightPct, pillBusy } from "./keycapPlace";

const filmareto = builtInLook("filmareto") as Look;
const PORTRAIT = 9 / 16;
const LANDSCAPE = 16 / 9;

describe("keycapCentreY", () => {
	it("is today's place with no look", () => {
		expect(
			keycapCentreY({ aspectValue: PORTRAIT, look: null, cutoutStack: false, busy: false }),
		).toBe(86);
		expect(
			keycapCentreY({ aspectValue: PORTRAIT, look: null, cutoutStack: true, busy: false }),
		).toBe(62);
		expect(
			keycapCentreY({ aspectValue: PORTRAIT, look: null, cutoutStack: false, busy: true }),
		).toBe(86);
	});

	it("is the pill's row in a looked portrait frame, above the subtitle when busy", () => {
		const free = keycapCentreY({
			aspectValue: PORTRAIT,
			look: filmareto,
			cutoutStack: false,
			busy: false,
		});
		const busy = keycapCentreY({
			aspectValue: PORTRAIT,
			look: filmareto,
			cutoutStack: false,
			busy: true,
		});
		expect(free).toBeCloseTo(71.09, 2);
		expect(busy).toBeCloseTo(52.6, 1);
	});

	it("keeps 62 in the cutout layout under a look", () => {
		expect(
			keycapCentreY({ aspectValue: PORTRAIT, look: filmareto, cutoutStack: true, busy: false }),
		).toBe(62);
	});

	it("keeps 86 in a looked landscape frame, busy or not", () => {
		expect(
			keycapCentreY({ aspectValue: LANDSCAPE, look: filmareto, cutoutStack: false, busy: false }),
		).toBe(86);
		expect(
			keycapCentreY({ aspectValue: LANDSCAPE, look: filmareto, cutoutStack: false, busy: true }),
		).toBe(86);
	});
});

describe("keycapHeightPct", () => {
	it("is 6.5 today and in landscape, 5.7 for a looked portrait frame", () => {
		expect(keycapHeightPct({ aspectValue: PORTRAIT, look: null })).toBe(6.5);
		expect(keycapHeightPct({ aspectValue: PORTRAIT, look: filmareto })).toBe(5.7);
		expect(keycapHeightPct({ aspectValue: LANDSCAPE, look: filmareto })).toBe(6.5);
	});
});

describe("pillBusy", () => {
	const piece = (kind: string, startMs: number, endMs: number) =>
		({ block: { kind }, startMs, endMs }) as never;

	it("is busy for a pill that overlaps, half-open", () => {
		expect(pillBusy([piece("pill", 0, 1200)], 1000, 1400)).toBe(true);
		expect(pillBusy([piece("pill", 0, 1200)], 1200, 1400)).toBe(false);
		expect(pillBusy([piece("pill", 1400, 2000)], 1000, 1400)).toBe(false);
	});

	it("is never busy for a title, always for a steps list and a follow", () => {
		expect(pillBusy([piece("title", 0, 5000)], 1000, 1400)).toBe(false);
		expect(pillBusy([piece("steps", 0, 5000)], 1000, 1400)).toBe(true);
		expect(pillBusy([piece("follow", 0, 5000)], 1000, 1400)).toBe(true);
	});
});
