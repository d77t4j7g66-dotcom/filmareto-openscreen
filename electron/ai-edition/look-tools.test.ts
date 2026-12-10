import { describe, expect, it } from "vitest";
import { BUILT_IN_LOOKS, builtInLook } from "../../src/lib/ai-edition/looks/catalog";
import { fixtureDocument } from "../../src/lib/ai-edition/looks/lookDocument.testutil";
import { myLookFrom } from "../../src/lib/ai-edition/looks/mine";
import type { Look } from "../../src/lib/ai-edition/looks/model";
import { withLook } from "../../src/lib/ai-edition/looks/project";
import { findLook, lookChoices, looksFailureMessage, lookToSave } from "./look-tools";

function built(id: string): Look {
	const look = builtInLook(id);
	if (!look) throw new Error(`no built-in look ${id}`);
	return look;
}

const mine = (name: string, existing: readonly Look[] = [], id = "mine_ab12cd34"): Look =>
	myLookFrom(built("neon"), name, existing, () => id);

describe("lookChoices", () => {
	it("lists the five that ship, then the owner's, as id, name and source", () => {
		const own = mine("My neon");
		const choices = lookChoices([own]);
		expect(choices.map((choice) => choice.id)).toEqual([
			...BUILT_IN_LOOKS.map((look) => look.id),
			"mine_ab12cd34",
		]);
		expect(choices[0]).toEqual({ id: "filmareto", name: "Filmareto", source: "app" });
		expect(choices.at(-1)).toEqual({ id: "mine_ab12cd34", name: "My neon", source: "mine" });
		expect(Object.keys(choices[0]).sort()).toEqual(["id", "name", "source"]);
	});

	it("is the five alone when there are no own looks", () => {
		expect(lookChoices([])).toHaveLength(5);
	});
});

describe("findLook", () => {
	it("finds a look that ships by its id", () => {
		expect(findLook("neon", [])?.name).toBe("Neon");
	});

	it("finds an own look by its id", () => {
		const own = mine("My neon");
		expect(findLook("mine_ab12cd34", [own])).toEqual(own);
	});

	it("answers a look that ships before an own look that took its id", () => {
		const imposter: Look = { ...mine("Imposter"), id: "neon" };
		expect(findLook("neon", [imposter])?.source).toBe("app");
	});

	it("answers null for an id nobody has", () => {
		expect(findLook("nope", [mine("My neon")])).toBeNull();
	});
});

describe("lookToSave", () => {
	const withNeon = () => withLook(fixtureDocument(), built("neon"));

	it("is the project's look as an own look under the name, a fresh id, nothing replaced", () => {
		const planned = lookToSave(withNeon(), "  Launch  ", []);
		if ("refusal" in planned) throw new Error(planned.refusal);
		expect(planned.replaced).toBe(false);
		expect(planned.look).toMatchObject({ source: "mine", name: "Launch" });
		expect(planned.look.id).toMatch(/^mine_[0-9a-f]{8}$/);
		expect(planned.look.subtitle).toEqual(built("neon").subtitle);
	});

	it("saves the project's customised copy, not the look it started from", () => {
		const doc = withNeon();
		const custom = {
			...doc,
			project: {
				...doc.project,
				look: {
					...(doc.project.look as Look),
					subtitle: { ...built("neon").subtitle, fontSize: 40 },
				},
			},
		};
		const planned = lookToSave(custom, "Custom", []);
		if ("refusal" in planned) throw new Error(planned.refusal);
		expect(planned.look.subtitle.fontSize).toBe(40);
	});

	it("reuses the id of the own look that has the name, in any case, and says it replaced", () => {
		const own = mine("Launch");
		const planned = lookToSave(withNeon(), "launch", [own]);
		if ("refusal" in planned) throw new Error(planned.refusal);
		expect(planned.replaced).toBe(true);
		expect(planned.look.id).toBe("mine_ab12cd34");
		expect(planned.look.name).toBe("launch");
	});

	it("numbers a name a look that ships already has", () => {
		const planned = lookToSave(withNeon(), "filmareto", []);
		if ("refusal" in planned) throw new Error(planned.refusal);
		expect(planned.look.name).toBe("filmareto 2");
	});

	it("is refused, saying to choose a look, when the project has none", () => {
		const planned = lookToSave(fixtureDocument(), "Launch", []);
		expect(planned).toEqual({ refusal: expect.stringContaining("Choose a look first") });
	});

	it("is refused when the name is nothing once cleaned", () => {
		const planned = lookToSave(withNeon(), " \n\t ", []);
		expect(planned).toEqual({ refusal: expect.stringMatching(/name/i) });
	});
});

describe("looksFailureMessage", () => {
	it("keeps the words of a refusal of the store, which carry no path", () => {
		const refusal = Object.assign(new Error("There is room for 200 own looks."), {
			name: "LooksStoreError",
		});
		expect(looksFailureMessage(refusal)).toBe("There is room for 200 own looks.");
	});

	it("gives a disk failure by its code only, never the path the message holds", () => {
		const failure = Object.assign(
			new Error("EACCES: permission denied, open '/Users/someone/Library/looks.json'"),
			{ code: "EACCES" },
		);
		const text = looksFailureMessage(failure);
		expect(text).toContain("EACCES");
		expect(text).not.toContain("/Users");
	});

	it("says it could not tell for anything else", () => {
		expect(looksFailureMessage(new Error("/Users/someone/x"))).not.toContain("/Users");
		expect(looksFailureMessage("nope")).not.toContain("nope");
	});
});
