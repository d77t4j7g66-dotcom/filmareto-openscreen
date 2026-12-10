import { beforeEach, describe, expect, it, vi } from "vitest";

const counter = vi.hoisted(() => ({ lanes: 0 }));
vi.mock("../timeline/aggregated-transcript", async (original) => {
	const real = await original<typeof import("../timeline/aggregated-transcript")>();
	return {
		...real,
		lanePlacements: (...args: Parameters<typeof real.lanePlacements>) => {
			counter.lanes++;
			return real.lanePlacements(...args);
		},
	};
});

import { deriveCaptionAndGraphicLayers } from "./cues";
import { graphic, graphicsDocument } from "./graphics/graphicsDocument.testutil";
import { getCaptionSettings } from "./settings";

const off = (d: ReturnType<typeof graphicsDocument>) => ({
	...d,
	legacyEditor: { ...d.legacyEditor, captions: { enabled: false, lineRules: "plugin" as const } },
});

describe("a project with the captions off", () => {
	beforeEach(() => {
		counter.lanes = 0;
	});

	it("does no work when it has no graphic either", () => {
		const doc = graphicsDocument({ extra: off });
		const out = deriveCaptionAndGraphicLayers(doc, getCaptionSettings(doc, 9 / 16), {});
		expect(out).toEqual({
			cues: [],
			pieces: [],
			graphics: { blocks: [], pieces: [], aside: new Map() },
		});
		expect(counter.lanes).toBe(0);
	});

	it("still derives its graphics when it has one", () => {
		const doc = graphicsDocument({
			graphics: [graphic("sg_1", "w4", "w5", "title", { text: "T" })],
			extra: off,
		});
		const out = deriveCaptionAndGraphicLayers(doc, getCaptionSettings(doc, 9 / 16), {});
		expect(out.cues).toEqual([]);
		expect(out.graphics.pieces).toHaveLength(1);
		expect(counter.lanes).toBeGreaterThan(0);
	});
});
