import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiEditionService, type AiEditionServiceOptions } from "./aiEditionService";

const spell = vi.hoisted(() => ({ checkSpelling: vi.fn() }));
vi.mock("../../spell/spellHelper", () => ({ checkSpelling: spell.checkSpelling }));

/** The service as the bridge builds it; the spell check does not touch any of the options. */
function service(): AiEditionService {
	return new AiEditionService({
		documents: {},
		llmConfig: () => {
			throw new Error("not used");
		},
	} as unknown as AiEditionServiceOptions);
}

beforeEach(() => {
	spell.checkSpelling.mockReset().mockResolvedValue({ λάθος: ["λάθος2"] });
});

describe("AiEditionService.checkSpelling", () => {
	it("hands the words to the spell helper and returns its answer", async () => {
		expect(await service().checkSpelling(["λάθος", "καλά"])).toEqual({ λάθος: ["λάθος2"] });
		expect(spell.checkSpelling).toHaveBeenCalledWith(["λάθος", "καλά"]);
	});

	it("answers {} for an empty list, without asking the helper", async () => {
		expect(await service().checkSpelling([])).toEqual({});
		expect(spell.checkSpelling).not.toHaveBeenCalled();
	});

	it("answers {} for a payload that is not a list of words, rather than throwing", async () => {
		const bad: unknown[] = [undefined, null, "λάθος", { 0: "λάθος" }, 42];
		for (const payload of bad) {
			expect(await service().checkSpelling(payload)).toEqual({});
		}
		expect(spell.checkSpelling).not.toHaveBeenCalled();
	});

	it("drops what is not a string from the list, and asks about the rest", async () => {
		await service().checkSpelling(["λάθος", 7, null, { word: "x" }, "καλά"]);
		expect(spell.checkSpelling).toHaveBeenCalledWith(["λάθος", "καλά"]);
	});

	it("answers {} when nothing but non-strings was sent", async () => {
		expect(await service().checkSpelling([1, 2, null])).toEqual({});
		expect(spell.checkSpelling).not.toHaveBeenCalled();
	});
});
