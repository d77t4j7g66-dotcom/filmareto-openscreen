import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { builtInLook } from "../../looks/catalog";
import type { Look } from "../../looks/model";
import { BOX_INSET_EM, bigLines, fontOf, kindFit, limitUnits, showBig, sizeForRoom } from "./fit";
import { PX_PER_UNIT } from "./kinds";
import { lineWidthUnits } from "./metrics";

const look = (id: string): Look => {
	const found = builtInLook(id);
	if (!found) throw new Error(id);
	return found;
};
const filmareto = look("filmareto");
const LIMIT = 438.75;

describe("limitUnits", () => {
	it("is 780 px in portrait and the column in landscape", () => {
		expect(limitUnits(filmareto, 9 / 16)).toBe(438.75);
		expect(limitUnits(filmareto, 1)).toBe(438.75);
		expect(limitUnits(filmareto, 16 / 9)).toBeCloseTo(1305.6, 1);
	});
});

describe("showBig, bigLines and fontOf", () => {
	it("shows the words as the kind draws them", () => {
		expect(showBig("capitals", "αλγόριθμος.")).toBe("ΑΛΓΟΡΙΘΜΟΣ");
		expect(showBig("serif-word", "αλγόριθμος.")).toBe("αλγόριθμος");
	});
	it("breaks three words after the second, for the kinds that break (SHOWN words)", () => {
		expect(bigLines("wide", ["ΝΑ", "ΜΕ", "ΚΑΝΕΙΣ"])).toEqual(["ΝΑ ΜΕ", "ΚΑΝΕΙΣ"]);
		expect(bigLines("wide", ["ΝΑ", "ΜΕ"])).toEqual(["ΝΑ ΜΕ"]);
		expect(bigLines("box", ["Α", "Β", "Γ"])).toEqual(["Α Β Γ"]);
		expect(bigLines("counter", ["10", "ΠΕΛΑΤΕΣ"])).toEqual(["10 ΠΕΛΑΤΕΣ"]);
	});
	it("reads the fonts of the look", () => {
		expect(fontOf(look("editorial"), "serif-word")).toEqual({
			family: "Baskerville Bold Italic",
			fallback: "LT Remark Black Italic",
		});
		expect(fontOf(filmareto, "wide")).toEqual({ family: "Syne ExtraBold", fallback: null });
	});
});

describe("kindFit (takes the RAW words)", () => {
	it("fits short words whole", () => {
		// The measure counts the compositor's 0.4 em inset and the 2 % slack (`sizeForRoom`), so a
		// two-word capitals line near the limit keeps about 94 % of its size.
		expect(kindFit("capitals", ["πρώτο", "καρέ"], filmareto, LIMIT)).toBeCloseTo(0.9365, 3);
		expect(kindFit("wide", ["ποτέ"], filmareto, LIMIT)).toBe(1);
		expect(kindFit("box", ["πρώτο", "καρέ"], filmareto, LIMIT)).toBe(1);
		expect(kindFit("counter", ["10", "πελάτες"], filmareto, LIMIT)).toBe(1);
	});
	it("shrinks a long word", () => {
		expect(kindFit("wide", ["αλγόριθμος."], filmareto, LIMIT)).toBeCloseTo(0.4667, 3);
		const long = Array.from({ length: 6 }, () => "δεκαγράμματη");
		expect(kindFit("box", long, filmareto, LIMIT)).toBeLessThan(0.8);
	});
	it("is 0 for a wrong word count or a counter without a number", () => {
		expect(kindFit("wide", ["α", "β", "γ", "δ"], filmareto, LIMIT)).toBe(0);
		expect(kindFit("counter", ["πελάτες"], filmareto, LIMIT)).toBe(0);
		expect(kindFit("box", ["μόνο"], filmareto, LIMIT)).toBe(0);
	});
	it("measures a serif with the wider of Baskerville and its fallback", () => {
		const editorial = look("editorial");
		const size = 101;
		const widths = ["Baskerville Bold Italic", "LT Remark Black Italic"].map((family) =>
			lineWidthUnits("αλγόριθμος", family, size, { trackingEm: -0.03 }),
		);
		expect(widths[1]).toBeGreaterThan(widths[0]);
		expect(kindFit("serif-word", ["αλγόριθμος."], editorial, LIMIT)).toBeCloseTo(
			sizeForRoom(LIMIT, Math.max(...widths) / size) / size,
			6,
		);
	});
	it("clamps a Box's padding so the room stays positive", () => {
		const hand: Look = structuredClone(filmareto);
		hand.emphasis.box.padPx = [200, 20];
		const limit = 150;
		expect(2 * 200 * PX_PER_UNIT).toBeGreaterThan(limit);
		const fit = kindFit("box", ["πρώτο", "καρέ"], hand, limit);
		expect(fit).toBeGreaterThan(0);
		expect(fit).toBeLessThan(1);
	});
});

describe("one measure for greying, picking and drawing", () => {
	it("greys Wide on a Greek word exactly when it would be drawn under 80 % of its design", async () => {
		const { kindAvailability } = await import("./pick");
		const { layOutLockup } = await import("./lockup");
		const { getCaptionSettings } = await import("../settings");
		const { emphasisDocument } = await import("./emphasisDocument.testutil");
		const settings = getCaptionSettings(emphasisDocument({ look: filmareto.id }), 9 / 16);
		for (const word of [
			"ποτέ",
			"είμαστε",
			"Ευχαριστώ",
			"ακολούθησε",
			"αλγόριθμος",
			"υπερβολικότατα",
		]) {
			const lockup = layOutLockup(
				{ kind: "wide", before: "", core: [word], after: "" },
				{ look: filmareto, limit: LIMIT, settings },
			);
			const drawn = lockup.elements[0].fontSize / 79;
			const greyed =
				kindAvailability([{ wordId: "w", text: word }], "wide", {
					look: filmareto,
					limit: LIMIT,
				}).ok === false;
			// the drawn size is the design size times the fit (the floor yields to the width)
			expect(greyed).toBe(drawn < 0.8);
			expect(kindFit("wide", [word], filmareto, LIMIT)).toBeCloseTo(Math.min(1, drawn), 6);
		}
	});
});

describe("BOX_INSET_EM", () => {
	it("is the compositor's plate margin (PAD_X_EM in text_plate.rs)", () => {
		const rust = readFileSync("crates/compositor/src/text_plate.rs", "utf8");
		const found = /const PAD_X_EM: f32 = ([0-9.]+);/.exec(rust);
		expect(found).not.toBeNull();
		expect(Number(found?.[1])).toBe(BOX_INSET_EM);
	});
});
