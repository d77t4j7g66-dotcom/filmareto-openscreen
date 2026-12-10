import { describe, expect, it } from "vitest";
import { builtInLook } from "../../looks/catalog";
import type { Look } from "../../looks/model";
import { getCaptionSettings } from "../settings";
import { emphasisDocument } from "./emphasisDocument.testutil";
import { kindFit, limitUnits } from "./fit";
import { type BigKind, EMPHASIS_DESIGN, GAP_UNITS } from "./kinds";
import { type LockupContext, type LockupElement, type LockupInput, layOutLockup } from "./lockup";
import { lineWidthUnits } from "./metrics";

// D6a: a non-null look.
const look = (id: string): Look => {
	const found = builtInLook(id);
	if (!found) throw new Error(id);
	return found;
};
const filmareto = look("filmareto");
const LIMIT = 438.75;

const context = (l: Look = filmareto, scale?: number): LockupContext => ({
	look: l,
	limit: LIMIT,
	settings: getCaptionSettings(emphasisDocument({ look: l.id }), 9 / 16),
	...(scale === undefined ? {} : { scale }),
});
const input = (
	kind: BigKind,
	core: string[],
	before = "",
	after = "",
	text?: string,
): LockupInput => ({ kind, before, core, after, ...(text === undefined ? {} : { text }) });
const role = (elements: LockupElement[], r: LockupElement["role"]): LockupElement => {
	const found = elements.find((element) => element.role === r);
	if (!found) throw new Error(`no ${r}`);
	return found;
};

describe("layOutLockup", () => {
	it("stacks an above line over a capitals line", () => {
		const { elements } = layOutLockup(input("capitals", ["πρώτο", "καρέ"], "ΦΤΑΙΕΙ ΤΟ"), context());
		expect(elements.map((e) => e.role)).toEqual(["above", "big"]);
		const big = role(elements, "big");
		const above = role(elements, "above");
		// 67 would wrap in the compositor's inset box (0.4 em less than the limit): a touch smaller.
		expect(big.fontSize).toBeLessThan(67);
		expect(big.fontSize).toBeGreaterThan(60);
		expect(big.color).toBe("#FF7A1A");
		expect(big.text).toBe("ΠΡΩΤΟ ΚΑΡΕ");
		expect(big.inkBottom).toBe(0);
		expect(big.boxHeight).toBeCloseTo(1.4 * big.fontSize, 6);
		expect(above.inkBottom - big.inkTop).toBeCloseTo(5.625, 5);
		expect(above.fontSize).toBe(39);
	});

	it("stacks above, big and below with the gap between ink boxes", () => {
		const lockup = layOutLockup(input("wide", ["ποτέ"], "ΦΤΑΙΕΙ ΤΟ", "ΜΗΝ ΤΟ"), context());
		const { elements } = lockup;
		expect(elements.map((e) => e.role)).toEqual(["above", "big", "below"]);
		const [above, big, below] = elements;
		expect(below.inkBottom).toBe(0);
		expect(big.inkBottom - below.inkTop).toBeCloseTo(5.625, 5);
		expect(above.inkBottom - big.inkTop).toBeCloseTo(5.625, 5);
		expect(lockup.heightUnits).toBe(above.inkTop);
	});

	it("centres the box on the ink by the font box", () => {
		const { elements } = layOutLockup(input("capitals", ["πρώτο"]), context());
		const [big] = elements;
		// Geologica: ascent 0.975, descent 0.275, cap 0.7: the box centre is 0.0 em off the ink's.
		const ink = (big.inkBottom + big.inkTop) / 2;
		expect(big.centre).toBeCloseTo(ink + ((1950 - 550 - 1400) / 2 / 2000) * big.fontSize, 6);
	});

	it("breaks three wide words after the second, in one size", () => {
		const { elements } = layOutLockup(input("wide", ["να", "με", "κάνεις"]), context());
		const big = role(elements, "big");
		const big2 = role(elements, "big2");
		expect(big.text).toBe("ΝΑ ΜΕ");
		expect(big2.text).toBe("ΚΑΝΕΙΣ");
		expect(big.fontSize).toBe(big2.fontSize);
		expect(big.inkBottom - big2.inkTop).toBeCloseTo(GAP_UNITS, 5);
	});

	it("shrinks a long wide word to the limit, below the subtitle size (the floor yields)", () => {
		const lockup = layOutLockup(input("wide", ["αλγόριθμος."]), context());
		const big = role(lockup.elements, "big");
		// kindFit is the design's pick measure; the drawn size also leaves the compositor's inset.
		const fit = kindFit("wide", ["αλγόριθμος."], filmareto, LIMIT);
		expect(big.fontSize).toBeCloseTo(79 * fit, 6);
		expect(lockup.widthUnits).toBeLessThanOrEqual(LIMIT + 1e-6);
	});

	it("raises a Box to a bigger subtitle size, and the floor yields to the width (D4)", () => {
		const base = context();
		const big = { ...base, settings: { ...base.settings, fontSize: 60 } };
		const raised = layOutLockup(input("box", ["πρώτο", "καρέ"]), big);
		// The floor (60) yields a little to the compositor's inset.
		expect(role(raised.elements, "big").fontSize).toBeGreaterThan(55);
		expect(role(raised.elements, "big").fontSize).toBeLessThanOrEqual(60);
		expect(raised.widthUnits).toBeLessThanOrEqual(LIMIT + 1e-6);
		const words = Array.from({ length: 6 }, () => "δεκαγράμματη");
		const long = layOutLockup(input("box", words), big);
		expect(role(long.elements, "big").fontSize).toBeLessThan(60);
		expect(long.widthUnits).toBeLessThanOrEqual(LIMIT + 1e-6);
	});

	it("never goes under the subtitle size for a forced kind, while the width holds", () => {
		// a six word box of short words: fit < subtitle floor would apply
		const words = ["α", "β", "γ", "δ", "ε", "ζ"];
		const lockup = layOutLockup(input("box", words), context());
		expect(role(lockup.elements, "big").fontSize).toBeGreaterThanOrEqual(39 - 1e-9);
		expect(lockup.widthUnits).toBeLessThanOrEqual(LIMIT + 1e-6);
		// a wrong word count still draws, at a size above 0
		const wrong = layOutLockup(input("capitals", ["α", "β", "γ", "δ"]), context());
		expect(role(wrong.elements, "big").fontSize).toBeGreaterThan(0);
	});

	it("draws a Box on its plate", () => {
		const lockup = layOutLockup(input("box", ["πρώτο", "καρέ"]), context());
		const big = role(lockup.elements, "big");
		expect(big.fontSize).toBe(43);
		expect(big.color).toBe("#FFFFFF");
		const plate = big.plate;
		if (!plate) throw new Error("no plate");
		expect(plate.color).toBe("#FF7A1A");
		expect(plate.radiusEm * big.fontSize).toBeCloseTo(7.875, 6);
		expect(plate.padXEm * big.fontSize).toBeCloseTo(19.125, 6);
		expect((1.12 + 2 * plate.padYEm) * big.fontSize).toBeCloseTo(0.7 * 43 + 2 * 20 * 0.5625, 1);
		expect(big.inkTop - big.inkBottom).toBeCloseTo((1.12 + 2 * plate.padYEm) * 43, 6);
		expect(big.effects).toBe("none");
		expect(lockup.widthUnits).toBeLessThanOrEqual(LIMIT);
	});

	it("clamps a Box's padding so the text keeps a quarter of the limit", () => {
		const hand: Look = structuredClone(filmareto);
		hand.emphasis.box.padPx = [200, 20];
		const lockup = layOutLockup(input("box", ["πρώτο", "καρέ"]), context(hand));
		const big = role(lockup.elements, "big");
		expect(big.fontSize).toBeGreaterThan(0);
		expect(big.plate?.padXEm).toBeGreaterThan(0);
		expect(lockup.widthUnits).toBeLessThanOrEqual(LIMIT + 1e-6);
	});

	it("draws a counter as its parts, in capitals", () => {
		const { elements } = layOutLockup(input("counter", ["10", "πελάτες"]), context());
		const big = role(elements, "big");
		expect(big.text).toBe("10 ΠΕΛΑΤΕΣ");
		expect(big.fontSize).toBe(67);
		expect(big.counter).toEqual({ prefix: "", value: 10, suffix: " ΠΕΛΑΤΕΣ" });
	});

	it("draws an invert white, blended by difference and with no stroke or shadow", () => {
		const big = role(layOutLockup(input("invert", ["ποτέ"]), context()).elements, "big");
		expect(big.color).toBe("#FFFFFF");
		expect(big.blend).toBe("difference");
		expect(big.effects).toBe("none");
		expect(big.fontSize).toBe(102);
	});

	it("draws a serif word in the serif font, in lower case and with no mark", () => {
		const editorial = look("editorial");
		const big = role(
			layOutLockup(input("serif-word", ["αλγόριθμος."]), context(editorial)).elements,
			"big",
		);
		expect(big.fontFamily).toBe("Baskerville Bold Italic");
		expect(big.fontFallback).toBe("LT Remark Black Italic");
		expect(big.text).toBe("αλγόριθμος");
	});

	it("keeps a serif word inside the limit even with the wider fallback font (D5)", () => {
		for (const id of ["neon", "editorial"]) {
			const l = look(id);
			const lockup = layOutLockup(input("serif-word", ["αλγόριθμος."]), context(l));
			expect(lockup.widthUnits).toBeLessThanOrEqual(LIMIT + 1e-6);
		}
	});

	it("lets input.text replace the core text", () => {
		const { elements } = layOutLockup(
			input("capitals", ["πρώτο", "καρέ"], "", "", "άλλο"),
			context(),
		);
		expect(role(elements, "big").text).toBe("ΑΛΛΟ");
	});

	it("is not shrunk in landscape", () => {
		const landscape = {
			...context(),
			limit: limitUnits(filmareto, 16 / 9),
		};
		const big = role(layOutLockup(input("wide", ["αλγόριθμος."]), landscape).elements, "big");
		expect(big.fontSize).toBe(79);
	});

	it("fits the small lines for a font the app does not ship", () => {
		const hand: Look = structuredClone(filmareto);
		hand.subtitle.fontFamily = "CF Asty Std Black";
		hand.subtitle.letterEm = 0.7;
		const base = context(hand);
		const settings = { ...base.settings, fontFamily: "CF Asty Std Black", letterEm: 0.7 };
		const lockup = layOutLockup(
			input("capitals", ["πρώτο"], "ΕΝΑ ΔΥΟ ΤΡΙΑ ΤΕΣΣΕΡΑ ΠΕΝΤΕ", "ΕΝΑ ΔΥΟ ΤΡΙΑ ΤΕΣΣΕΡΑ ΠΕΝΤΕ"),
			{ ...base, settings },
		);
		const above = role(lockup.elements, "above");
		expect(above.fontSize).toBeLessThan(39);
		expect(lockup.widthUnits).toBeLessThanOrEqual(LIMIT + 1e-6);
	});
});

describe("the safe frame", () => {
	const FOUR = "ΕΝΑ ΔΥΟ ΤΡΙΑ ΤΕΣΣΕΡΑ";
	const LONG = "δεκαγράμματηξηξηξηξηξη".slice(0, 22);
	const cases: Array<[string, LockupInput]> = [
		["wide", input("wide", ["α", "με", LONG], FOUR, FOUR)],
		["capitals", input("capitals", ["πρώτο", "καρέ"], FOUR, FOUR)],
		["serif-word", input("serif-word", [LONG], FOUR, FOUR)],
		["invert", input("invert", ["ποτέ"], FOUR, FOUR)],
		["box", input("box", ["α", "β", "γ", "δ", "ε", "ζ"], FOUR, FOUR)],
		["counter", input("counter", ["10", "ΕΚΑΤΟΜΜΥΡΙΑΧΙΛΙΑΔΕΣ"], FOUR, FOUR)],
	];
	const PX = 1920 / 1080;

	for (const [name, i] of cases) {
		it(`keeps ${name} inside the frame, with ink and region boxes`, () => {
			const lockup = layOutLockup(i, context());
			expect(lockup.widthUnits).toBeLessThanOrEqual(LIMIT + 1e-6);
			// Bottom edge at y 1200 (675 units): the top stays 270 px under the frame's top.
			expect((675 - lockup.heightUnits) * PX).toBeGreaterThanOrEqual(270);
			// Bottom edge at the floor y 1440 (810 units): the ink ends there; the lowest region
			// box is at most 40 px under it.
			const lowestInk = Math.min(...lockup.elements.map((e) => e.inkBottom));
			const lowestBox = Math.min(...lockup.elements.map((e) => e.centre - e.boxHeight / 2));
			expect(lowestInk).toBeGreaterThanOrEqual(0);
			expect(1440 - (810 - lowestInk) * PX).toBeGreaterThanOrEqual(0);
			expect(-lowestBox * PX).toBeLessThanOrEqual(40);
			// The guard's smallest scale: everything 0.72 times, still inside.
			const guarded = layOutLockup(i, context(filmareto, 0.72));
			expect(guarded.heightUnits).toBeCloseTo(lockup.heightUnits * 0.72, 6);
			expect(guarded.widthUnits).toBeCloseTo(lockup.widthUnits * 0.72, 6);
			expect(guarded.widthUnits).toBeLessThanOrEqual(LIMIT + 1e-6);
			lockup.elements.forEach((e, index) => {
				const g = guarded.elements[index];
				expect(g.fontSize).toBeCloseTo(e.fontSize * 0.72, 6);
				expect(g.inkBottom).toBeCloseTo(e.inkBottom * 0.72, 6);
				expect(g.centre).toBeCloseTo(e.centre * 0.72, 6);
				expect(g.boxHeight).toBeCloseTo(e.boxHeight * 0.72, 6);
				expect(g.plate).toEqual(e.plate);
			});
			const gapOf = (l: typeof lockup) => {
				const [a, b] = [l.elements[0], l.elements[1]];
				return a.inkBottom - b.inkTop;
			};
			expect(gapOf(guarded)).toBeCloseTo(GAP_UNITS * 0.72, 6);
		});
	}

	it("has a design size for every kind it tests", () => {
		for (const [name] of cases) expect(EMPHASIS_DESIGN[name as BigKind]).toBeDefined();
	});
});

describe("a long word never wraps (the compositor insets a box by 0.2 em a side)", () => {
	// The measured line plus the inset must fit the region box, which is the limit wide.
	const INSET_EM = 0.2;
	for (const word of ["είμαστε", "Ευχαριστώ", "ακολούθησε", "αλγόριθμος"]) {
		it(`${word}: one line, drawn width + inset inside the box`, () => {
			const lockup = layOutLockup(input("wide", [word]), context());
			const big = role(lockup.elements, "big");
			expect(lockup.elements.some((e) => e.role === "big2")).toBe(false);
			const width = lineWidthUnits(big.text, big.fontFamily, big.fontSize, {
				trackingEm: big.trackingEm,
			});
			expect(width + 2 * INSET_EM * big.fontSize).toBeLessThanOrEqual(LIMIT);
			expect(big.fontSize).toBeLessThan(79);
		});
	}

	it("shrinks below the subtitle size when even that would not fit", () => {
		const lockup = layOutLockup(input("wide", ["αλγόριθμος"]), context());
		const big = role(lockup.elements, "big");
		const subtitle = context().settings.fontSize;
		const atSubtitle =
			lineWidthUnits(big.text, big.fontFamily, subtitle, { trackingEm: big.trackingEm }) +
			2 * INSET_EM * subtitle;
		if (atSubtitle > LIMIT) expect(big.fontSize).toBeLessThan(subtitle);
		else expect(big.fontSize).toBeGreaterThanOrEqual(subtitle);
		// a 14 letter word cannot stay at the subtitle size
		const longer = role(layOutLockup(input("wide", ["υπερβολικότατα"]), context()).elements, "big");
		expect(longer.fontSize).toBeLessThan(subtitle);
	});

	it("never wraps a small line either", () => {
		const long = "ΑΥΤΟ ΕΙΝΑΙ ΜΙΑ ΠΟΛΥ ΜΑΚΡΙΑ ΓΡΑΜΜΗ ΠΟΥ ΔΕΝ ΧΩΡΑΕΙ";
		const above = role(layOutLockup(input("wide", ["ποτέ"], long), context()).elements, "above");
		const width = lineWidthUnits(above.text, above.fontFamily, above.fontSize, {
			trackingEm: above.trackingEm,
			letterEm: context().settings.letterEm,
			upper: true,
		});
		expect(width + 2 * INSET_EM * above.fontSize).toBeLessThanOrEqual(LIMIT);
	});
});
