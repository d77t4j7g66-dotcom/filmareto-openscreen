import { describe, expect, it } from "vitest";
import { BUILT_IN_LOOKS, builtInLook } from "./catalog";
import { fixtureDocument } from "./lookDocument.testutil";
import { type Look, readLook, subtitleEntranceOf } from "./model";
import { withLook, withLookMotion } from "./project";
import { readProjectLook } from "./read";

const filmareto = (): Look => {
	const look = builtInLook("filmareto");
	if (!look) throw new Error("no filmareto look");
	return look;
};

describe("subtitleEntranceOf", () => {
	it("keeps the five looks as they were: fade when they ease, none when they cut", () => {
		for (const look of BUILT_IN_LOOKS) {
			expect(subtitleEntranceOf(look)).toBe(look.motion.subtitle === "ease" ? "fade" : "none");
		}
	});

	it("reads an entrance this build does not know as the look's own motion", () => {
		const look = readLook({ ...filmareto(), motion: { ...filmareto().motion, entrance: "spin" } });
		expect(look).not.toBeNull();
		expect(subtitleEntranceOf(look as Look)).toBe("fade");
	});
});

describe("withLookMotion", () => {
	it("writes the entrance and keeps subtitle in step for older builds", () => {
		const doc = withLookMotion(withLook(fixtureDocument(), filmareto()), { entrance: "none" });
		const look = readProjectLook(doc) as Look;
		expect(look.motion.entrance).toBe("none");
		expect(look.motion.subtitle).toBe("cut");
		const back = withLookMotion(doc, { entrance: "rise" });
		expect((readProjectLook(back) as Look).motion.subtitle).toBe("ease");
	});

	it("turns word by word on and off", () => {
		const doc = withLookMotion(withLook(fixtureDocument(), filmareto()), { build: true });
		expect((readProjectLook(doc) as Look).subtitle.build).toBe(true);
	});

	it("survives a stored round trip", () => {
		const doc = withLookMotion(withLook(fixtureDocument(), filmareto()), { entrance: "pop" });
		const stored = JSON.parse(JSON.stringify(doc.project.look));
		expect(subtitleEntranceOf(readLook(stored) as Look)).toBe("pop");
	});

	it("gives back the same document when there is no look or nothing changes", () => {
		const bare = fixtureDocument();
		expect(withLookMotion(bare, { entrance: "pop" })).toBe(bare);
		const doc = withLook(fixtureDocument(), filmareto());
		expect(withLookMotion(doc, { build: filmareto().subtitle.build })).toBe(doc);
	});
});
