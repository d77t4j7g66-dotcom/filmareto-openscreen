import { describe, expect, it } from "vitest";
import { emphasisDocument } from "../captions/emphasis/emphasisDocument.testutil";
import { builtInLook } from "./catalog";
import { applyLookEmphasisPatch } from "./patch";
import { withLookEmphasis } from "./project";
import { readProjectLook } from "./read";

const filmareto = () => {
	const look = builtInLook("filmareto");
	if (!look) throw new Error("no look");
	return look;
};

describe("applyLookEmphasisPatch", () => {
	it("keeps known kinds once, in the order given", () => {
		const look = applyLookEmphasisPatch(filmareto(), { kinds: ["box", "sparkle", "box", "wide"] });
		expect(look.emphasis.kinds).toEqual(["box", "wide"]);
	});

	it("moves the box fill with the color only when it followed it", () => {
		const base = filmareto();
		const next = applyLookEmphasisPatch(base, { color: "#00ff00" });
		expect(next.emphasis.color).toBe("#00ff00");
		expect(next.emphasis.box.fill).toBe("#00ff00");
		expect(applyLookEmphasisPatch(base, { color: "red" }).emphasis).toEqual(base.emphasis);
		const edited = {
			...base,
			emphasis: { ...base.emphasis, box: { ...base.emphasis.box, fill: "#123456" } },
		};
		expect(applyLookEmphasisPatch(edited, { color: "#00ff00" }).emphasis.box.fill).toBe("#123456");
	});

	it("does not change the look it is given", () => {
		const base = filmareto();
		const before = JSON.stringify(base);
		applyLookEmphasisPatch(base, { kinds: ["box"], color: "#00ff00" });
		expect(JSON.stringify(base)).toBe(before);
	});
});

describe("withLookEmphasis", () => {
	it("returns the same document with no look or no change", () => {
		const none = emphasisDocument({ look: null });
		expect(withLookEmphasis(none, { kinds: ["box"] })).toBe(none);
		const doc = emphasisDocument();
		expect(withLookEmphasis(doc, { color: "red" })).toBe(doc);
	});

	it("writes the look once", () => {
		const doc = emphasisDocument();
		const next = withLookEmphasis(doc, { kinds: ["box", "wide"], color: "#00ff00" });
		expect(next).not.toBe(doc);
		expect(readProjectLook(next)?.emphasis.kinds).toEqual(["box", "wide"]);
		expect(readProjectLook(next)?.emphasis.color).toBe("#00ff00");
		expect(readProjectLook(doc)?.emphasis.kinds).toEqual(["wide", "box", "counter"]);
	});
});
