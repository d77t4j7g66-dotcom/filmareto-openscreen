import { describe, expect, it } from "vitest";
import { builtInLook } from "./catalog";
import { checkMyLook, cleanLookName, LOOK_NAME_MAX, MY_LOOKS_MAX, myLookFrom } from "./mine";
import { LOOK_TEXT_LIMITS, type Look } from "./model";

function filmareto(): Look {
	const look = builtInLook("filmareto");
	if (!look) throw new Error("no built-in look filmareto");
	return look;
}

describe("the limits", () => {
	it("allows 40 characters of name and 200 own looks", () => {
		expect(LOOK_NAME_MAX).toBe(40);
		expect(MY_LOOKS_MAX).toBe(200);
	});

	it("is the cap `readLook` cuts a name to: one number, in one place", () => {
		expect(LOOK_NAME_MAX).toBe(LOOK_TEXT_LIMITS.name);
	});
});

describe("checkMyLook judges the id and the name as they were given", () => {
	// `readLook` cuts both to their caps, so a check on what it returns would let an id of 65
	// characters pass as one of 64, and would cut a padded name before its whitespace is cleaned.
	const own = (patch: Partial<Look>): Look => ({ ...filmareto(), id: "mine_00000001", ...patch });

	it("refuses an id over its cap, though the look read from it has a shorter one", () => {
		const checked = checkMyLook(own({ id: "x".repeat(65) }));
		expect(checked).toEqual({ ok: false, reason: "The id of the look is not valid." });
	});

	it("cleans the whole name before it is cut to 40", () => {
		const checked = checkMyLook(own({ name: `  A\n${"b".repeat(200)} ` }));
		expect(checked.ok && checked.look.name).toBe(cleanLookName(`  A\n${"b".repeat(200)} `));
		expect(checked.ok && Array.from(checked.look.name).length).toBe(40);
	});

	it("takes a good own look as it is", () => {
		expect(checkMyLook(own({ name: "Mine" }))).toEqual({
			ok: true,
			look: { ...own({ name: "Mine" }), source: "mine" },
		});
	});
});

describe("cleanLookName", () => {
	it("trims and collapses whitespace", () => {
		expect(cleanLookName("  Mon  look \n")).toBe("Mon look");
	});

	it("reads a line break or a tab inside the name as a space, not as nothing", () => {
		expect(cleanLookName("Mon\nlook")).toBe("Mon look");
		expect(cleanLookName("Mon\t\tlook")).toBe("Mon look");
		expect(cleanLookName("Mon look")).toBe("Mon look");
	});

	it("takes the other control characters out", () => {
		expect(cleanLookName("Mo\u0000n\u0007 look\u007f")).toBe("Mon look");
	});

	it("takes a lone surrogate out, so the name is always well-formed text", () => {
		expect(cleanLookName("Mon\ud83d look")).toBe("Mon look");
		expect(cleanLookName("Mon \ude00look")).toBe("Mon look");
	});

	it("cuts a long name to 40 code points", () => {
		const cut = cleanLookName("x".repeat(200));
		expect(cut).toBe("x".repeat(40));
	});

	it("never cuts through a surrogate pair", () => {
		const clapper = "\u{1F3AC}";
		const kept = cleanLookName(`${"a".repeat(39)}${clapper}`);
		expect(kept).toBe(`${"a".repeat(39)}${clapper}`);
		expect(Array.from(kept)).toHaveLength(40);

		const longer = cleanLookName(`${"a".repeat(39)}${clapper}${clapper}`);
		expect(longer).toBe(`${"a".repeat(39)}${clapper}`);
		const past = cleanLookName(`${"a".repeat(40)}${clapper}`);
		expect(past).toBe("a".repeat(40));
	});

	it("does not leave a space at the end where it cut", () => {
		expect(cleanLookName(`${"a".repeat(39)} b`)).toBe("a".repeat(39));
	});

	it("keeps Greek, an emoji, a slash and a colon as text", () => {
		expect(cleanLookName("Το δικό μου")).toBe("Το δικό μου");
		expect(cleanLookName("\u{1F3AC} Take 2")).toBe("\u{1F3AC} Take 2");
		expect(cleanLookName("A/B: C")).toBe("A/B: C");
	});

	it("writes the name in one normal form (NFC)", () => {
		const decomposed = "Café";
		expect(cleanLookName(decomposed)).toBe("Café");
	});

	it("gives an empty string when nothing is left", () => {
		expect(cleanLookName("")).toBe("");
		expect(cleanLookName("  ")).toBe("");
		expect(cleanLookName("\n\t\u0000")).toBe("");
	});
});

describe("myLookFrom", () => {
	it("is an own look with a fresh id, named as asked, and does not alias the source", () => {
		const source = filmareto();
		const mine = myLookFrom(source, "Mine", []);
		expect(mine.source).toBe("mine");
		expect(mine.name).toBe("Mine");
		expect(mine.id).toMatch(/^mine_[0-9a-f]{8}$/);
		expect(source.source).toBe("app");
		expect(source.id).toBe("filmareto");
		expect({ ...mine, id: source.id, name: source.name, source: source.source }).toEqual(source);
		expect(mine.subtitle).not.toBe(source.subtitle);
		expect(mine.positions.portrait).not.toBe(source.positions.portrait);
		expect(mine.emphasis.kinds).not.toBe(source.emphasis.kinds);
		expect(mine.motion.frames.card).not.toBe(source.motion.frames.card);
		mine.subtitle.color = "#123456";
		expect(source.subtitle.color).not.toBe("#123456");
	});

	it("cleans the name", () => {
		expect(myLookFrom(filmareto(), "  Mon  look \n", []).name).toBe("Mon look");
	});

	it("keeps the id of the existing look with the same name, whatever its case", () => {
		const first = myLookFrom(filmareto(), "Mine", []);
		const again = myLookFrom(filmareto(), "mine", [first]);
		expect(again.id).toBe(first.id);
		expect(again.name).toBe("mine");
		const spaced = myLookFrom(filmareto(), "  MINE ", [first]);
		expect(spaced.id).toBe(first.id);
	});

	it("gives a new id to a different name", () => {
		const first = myLookFrom(filmareto(), "Mine", []);
		const other = myLookFrom(filmareto(), "Other", [first]);
		expect(other.id).not.toBe(first.id);
	});

	it("never takes an id an existing look has", () => {
		const taken = myLookFrom(filmareto(), "Mine", [], () => "mine_00000000");
		const ids = ["mine_00000000", "mine_00000001"];
		const next = myLookFrom(filmareto(), "Other", [taken], () => ids.shift() ?? "mine_ffffffff");
		expect(next.id).toBe("mine_00000001");
	});

	it("uses the id generator it is given", () => {
		expect(myLookFrom(filmareto(), "Mine", [], () => "mine_abcdef01").id).toBe("mine_abcdef01");
	});

	it("throws when the cleaned name is empty", () => {
		expect(() => myLookFrom(filmareto(), "", [])).toThrow();
		expect(() => myLookFrom(filmareto(), "  \n ", [])).toThrow();
	});

	// Two tiles of one name, one of them a look that ships, cannot be told apart in the pane.
	it("never takes the name of a look that ships with the app: a number goes after it", () => {
		expect(myLookFrom(filmareto(), "Filmareto", []).name).toBe("Filmareto 2");
		expect(myLookFrom(filmareto(), "  neon ", []).name).toBe("neon 2");
		expect(myLookFrom(filmareto(), "Tutorial", []).source).toBe("mine");
	});

	it("takes the first number that no look has, and a new id for it", () => {
		const first = myLookFrom(filmareto(), "Plain", []);
		expect(first.name).toBe("Plain 2");
		const second = myLookFrom(filmareto(), "Plain", [first]);
		expect(second.name).toBe("Plain 3");
		expect(second.id).not.toBe(first.id);
	});

	it("still replaces the own look that has the numbered name when that name is typed", () => {
		const first = myLookFrom(filmareto(), "Plain", []);
		expect(myLookFrom(filmareto(), "Plain 2", [first]).id).toBe(first.id);
	});
});
