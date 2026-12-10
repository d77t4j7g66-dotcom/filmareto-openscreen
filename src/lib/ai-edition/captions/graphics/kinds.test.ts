import { describe, expect, it } from "vitest";
import {
	GRAPHIC_FIELDS,
	GRAPHIC_WORDS,
	graphicLabelKey,
	REQUIRED_GRAPHIC_FIELD,
	STEP_ASIDE_KINDS,
} from "./kinds";
import { GRAPHIC_FIELD_KEYS, GRAPHIC_KINDS } from "./model";

describe("graphic kinds", () => {
	it("has a fields entry for every kind, with keys the model knows", () => {
		for (const kind of GRAPHIC_KINDS) {
			expect(GRAPHIC_FIELDS[kind]).toBeDefined();
			for (const field of GRAPHIC_FIELDS[kind])
				expect(GRAPHIC_FIELD_KEYS as readonly string[]).toContain(field.key);
		}
		expect(GRAPHIC_FIELDS.steps).toEqual([]);
		expect(GRAPHIC_FIELDS.pill).toEqual([{ key: "text", max: 120 }]);
		expect(GRAPHIC_FIELDS["lower-third"].map((f) => f.key)).toEqual(["name", "role", "image"]);
	});
	it("names the field each kind cannot be without, one that the kind has (a Steps row: text)", () => {
		for (const kind of GRAPHIC_KINDS) {
			const required = REQUIRED_GRAPHIC_FIELD[kind];
			if (kind === "steps") expect(required).toBe("text");
			else expect(GRAPHIC_FIELDS[kind].map((f) => f.key)).toContain(required);
		}
	});
	it("takes the drawn-word counts of the spec", () => {
		expect(GRAPHIC_WORDS).toEqual({
			pill: [1, 8],
			steps: [1, 12],
			title: [1, 8],
			"lower-third": [1, 6],
			follow: [1, 4],
		});
	});
	it("lists the kinds the subtitle steps aside for", () => {
		expect([...STEP_ASIDE_KINDS]).toEqual(["title", "lower-third", "follow"]);
	});
	it("maps a kind to its label key", () => {
		expect(graphicLabelKey("lower-third")).toBe("lowerThird");
		expect(graphicLabelKey("pill")).toBe("pill");
		expect(graphicLabelKey("sparkle")).toBeNull();
	});
});
