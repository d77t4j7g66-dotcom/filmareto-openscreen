// A Key word in line is one styled run on the region of its cue, after every other run.

import { describe, expect, it } from "vitest";
import { captionCuesToTextRegions, deriveCaptionCues } from "./cues";
import { emphasisDocument, entry } from "./emphasis/emphasisDocument.testutil";
import { getCaptionSettings } from "./settings";

type Doc = ReturnType<typeof emphasisDocument>;

function regionsOf(doc: Doc) {
	const settings = getCaptionSettings(doc, 9 / 16);
	return captionCuesToTextRegions(deriveCaptionCues(doc, settings, {}), settings, 9 / 16);
}

const KEY = [entry("emph_1", "w8", "w8", "key-word")];
const ALGORITHM = (content: string) => content.toLowerCase().includes("αλγόριθμος");

describe("a Key word in line, as a run", () => {
	it("gives the cue's region the serif run (Editorial) and no other region a run", () => {
		const regions = regionsOf(emphasisDocument({ look: "editorial", entries: KEY }));
		const marked = regions.find((r) => ALGORITHM(r.content));
		expect(marked?.runs).toEqual([
			{
				start: 2,
				len: 10,
				color: "#FF7A1A",
				fontFamily: "Baskerville Bold Italic",
				sizeMul: 1.18,
				fontFallback: "LT Remark Black Italic",
			},
		]);
		for (const region of regions) {
			if (region !== marked) expect(region, region.content).not.toHaveProperty("runs");
		}
	});

	it("is the subtitle's own face for a look that does not list the kind (Filmareto)", () => {
		const regions = regionsOf(emphasisDocument({ entries: KEY }));
		const marked = regions.find((r) => r.content === "Ο ΑΛΓΟΡΙΘΜΟΣ");
		expect(marked?.runs).toEqual([
			{
				start: 2,
				len: 10,
				color: "#FF7A1A",
				fontFamily: "Geologica Black",
				sizeMul: 1,
				fontFallback: "Geologica Black",
			},
		]);
	});

	it("is the last run in each region of a look that follows words (Tutorial)", () => {
		const regions = regionsOf(emphasisDocument({ look: "tutorial", entries: KEY })).filter((r) =>
			ALGORITHM(r.content),
		);
		expect(regions.length).toBeGreaterThan(1);
		for (const region of regions) {
			const runs = region.runs ?? [];
			expect(runs.length).toBeGreaterThan(1);
			expect(runs[runs.length - 1]).toMatchObject({
				start: 2,
				len: 10,
				color: "#FF7A1A",
				sizeMul: 1.18,
			});
		}
	});

	it("draws nothing for the Plain look, and the regions of today with no look", () => {
		for (const region of regionsOf(emphasisDocument({ look: "plain", entries: KEY }))) {
			expect(region).not.toHaveProperty("runs");
		}
		expect(regionsOf(emphasisDocument({ look: null, entries: KEY }))).toEqual(
			regionsOf(emphasisDocument({ look: null })),
		);
	});

	it("shrinks the line by the marked word's letters times its size", () => {
		const doc = emphasisDocument({ look: "editorial", entries: KEY });
		const settings = getCaptionSettings(doc, 9 / 16);
		const word = "α".repeat(40);
		const cue = { id: "c1", startMs: 0, endMs: 1000, text: `ο ${word}`, inlineAt: [1] };
		const [region] = captionCuesToTextRegions([cue], settings, 9 / 16);
		// Editorial draws in Inter (0.58 em a letter); its column is 405 units wide.
		const expected = 405 / (40 * 1.18 * 0.58);
		expect(Math.round(region.style.fontSize * 10) / 10).toBeCloseTo(
			Math.round(expected * 10) / 10,
			1,
		);
		expect(region.runs?.[0]).toMatchObject({ start: 2, len: 40, sizeMul: 1.18 });
	});
});
