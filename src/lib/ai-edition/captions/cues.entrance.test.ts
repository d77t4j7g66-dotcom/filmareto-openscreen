// The entrance the owner picks under Motion (`look.motion.entrance`): the compositor animation a
// look's caption regions play, over the look's own lengths. Typing leaves on a cut.

import { describe, expect, it } from "vitest";
import { builtInLook } from "../looks/catalog";
import { fixtureDocument } from "../looks/lookDocument.testutil";
import { type Look, SUBTITLE_ENTRANCES, type SubtitleEntrance } from "../looks/model";
import { withLook, withLookMotion } from "../looks/project";
import { type CaptionCue, captionCuesToTextRegions } from "./cues";
import { getCaptionSettings, patchCaptionSettings } from "./settings";

const PORTRAIT = 9 / 16;

const filmareto = (): Look => {
	const look = builtInLook("filmareto");
	if (!look) throw new Error("no filmareto look");
	return look;
};

function regionsWith(entrance: SubtitleEntrance) {
	const doc = withLookMotion(
		patchCaptionSettings(withLook(fixtureDocument(), filmareto()), { enabled: true }, PORTRAIT),
		{ entrance },
	);
	const settings = getCaptionSettings(doc, PORTRAIT);
	const cues: CaptionCue[] = [
		{ id: "c1", startMs: 0, endMs: 1000, text: "one" },
		{ id: "c2", startMs: 1600, endMs: 2600, text: "two" },
	];
	return captionCuesToTextRegions(cues, settings, PORTRAIT, null).map((region) => ({
		textAnimation: region.style.textAnimation,
		animationMs: region.animationMs,
		animationOutMs: region.animationOutMs,
	}));
}

describe("the picked entrance", () => {
	it.each([
		"rise",
		"slide-left",
		"pop",
	] as const)("%s comes in and goes out over the look's lengths", (entrance) => {
		expect(regionsWith(entrance)).toEqual([
			{ textAnimation: entrance, animationMs: 266.7, animationOutMs: 200 },
			{ textAnimation: entrance, animationMs: 266.7, animationOutMs: 200 },
		]);
	});

	it("fade is the look's own ease", () => {
		expect(regionsWith("fade")[0]).toEqual({
			textAnimation: "fade",
			animationMs: 266.7,
			animationOutMs: 200,
		});
	});

	it("typing comes in and leaves on a cut", () => {
		expect(regionsWith("typewriter")[0]).toEqual({
			textAnimation: "typewriter",
			animationMs: 266.7,
			animationOutMs: 0,
		});
	});

	it("none is a hard cut", () => {
		for (const region of regionsWith("none")) expect(region.textAnimation).toBe("none");
	});

	it("offers only what the compositor plays", () => {
		expect([...SUBTITLE_ENTRANCES]).toEqual([
			"none",
			"fade",
			"rise",
			"slide-left",
			"pop",
			"typewriter",
		]);
	});
});
