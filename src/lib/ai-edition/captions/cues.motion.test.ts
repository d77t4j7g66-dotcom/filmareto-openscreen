// The subtitle's own entrance and exit come from the look (`look.motion.subtitle`): "cut" changes
// the line at once, "ease" brings it in soft and, where the caption leaves into silence, takes it
// out soft. A look never overshoots, and an old project keeps the animation it had.

import { describe, expect, it } from "vitest";
import { BUILT_IN_LOOKS, builtInLook } from "../looks/catalog";
import { fixtureDocument } from "../looks/lookDocument.testutil";
import type { Look } from "../looks/model";
import { withLook } from "../looks/project";
import {
	type CaptionCue,
	type CaptionTextRegion,
	captionCuesToTextRegions,
	deriveCaptionCues,
} from "./cues";
import {
	type CaptionSettings,
	type CaptionSettingsPatch,
	getCaptionSettings,
	patchCaptionSettings,
} from "./settings";
import { getCaptionTranslations } from "./translations";

const PORTRAIT = 9 / 16;

const lookOf = (id: string): Look => {
	const look = builtInLook(id);
	if (!look) throw new Error(`no built-in look ${id}`);
	return look;
};

/** The project with this look and its captions shown, the settings the renderer reads. */
function lookedProject(look: Look, patch: CaptionSettingsPatch = {}) {
	const doc = patchCaptionSettings(
		withLook(fixtureDocument(), look),
		{ enabled: true, ...patch },
		PORTRAIT,
	);
	return { doc, settings: getCaptionSettings(doc, PORTRAIT) };
}

/** The regions of the fixture's own six words, through the cues the renderer derives. */
function fixtureRegions(look: Look, patch: CaptionSettingsPatch = {}) {
	const { doc, settings } = lookedProject(look, patch);
	const cues = deriveCaptionCues(doc, settings, getCaptionTranslations(doc));
	return { cues, regions: captionCuesToTextRegions(cues, settings, PORTRAIT, null) };
}

/** A cue of one phrase, with its words timed evenly across it when `words` is given. */
function cueOf(
	id: string,
	startMs: number,
	endMs: number,
	extra: { words?: string[]; emoji?: string } = {},
): CaptionCue {
	const spoken = extra.words ?? [id];
	const each = (endMs - startMs) / spoken.length;
	return {
		id,
		startMs,
		endMs,
		text: spoken.join(" "),
		...(extra.emoji ? { emoji: extra.emoji } : {}),
		...(extra.words
			? {
					words: spoken.map((text, i) => ({
						text,
						startMs: startMs + i * each,
						endMs: startMs + (i + 1) * each,
					})),
				}
			: {}),
	};
}

/** What a region does as it arrives and as it leaves. */
function motionOf(region: CaptionTextRegion) {
	return {
		textAnimation: region.style.textAnimation,
		...(typeof region.animationMs === "number" ? { animationMs: region.animationMs } : {}),
		...(typeof region.animationOutMs === "number" ? { animationOutMs: region.animationOutMs } : {}),
	};
}

const NONE = { textAnimation: "none" } as const;

describe("a look never overshoots", () => {
	describe.each(BUILT_IN_LOOKS.map((look) => [look.id, look] as const))("%s", (_id, look) => {
		it("draws no region with word-pop, the emoji region included", () => {
			const { settings } = lookedProject(look, { emoji: true });
			const cues = [
				cueOf("c1", 0, 1000, { words: ["So", "today", "we"], emoji: "🎉" }),
				cueOf("c2", 1000, 2000, { emoji: "🎬" }),
			];
			const regions = captionCuesToTextRegions(cues, settings, PORTRAIT, null);
			// The emoji regions are there: a test that lost them would prove nothing.
			expect(regions.filter((region) => region.id.endsWith("-emoji"))).toHaveLength(2);
			for (const region of regions) expect(region.style.textAnimation).not.toBe("word-pop");
		});

		it("draws no word-pop through the cues of a document either", () => {
			const { regions } = fixtureRegions(look);
			expect(regions.length).toBeGreaterThan(0);
			for (const region of regions) expect(region.style.textAnimation).not.toBe("word-pop");
		});

		it("draws none even when the project's stored settings still ask for it", () => {
			const doc = withLook(fixtureDocument({ captions: { enabled: true, pop: true } }), look);
			const settings = getCaptionSettings(doc, PORTRAIT);
			const cues = deriveCaptionCues(doc, settings, getCaptionTranslations(doc));
			const regions = captionCuesToTextRegions(cues, settings, PORTRAIT, null);
			expect(regions.length).toBeGreaterThan(0);
			for (const region of regions) expect(region.style.textAnimation).not.toBe("word-pop");
		});
	});
});

describe("an eased look, a cue drawn as one region", () => {
	const filmareto = () => lookedProject(lookOf("filmareto")).settings;

	it("takes the entrance always and the exit only where it leaves into silence", () => {
		// c1 runs straight into c2; c2 is followed by 600 ms of silence; c3 is the last.
		const cues = [cueOf("c1", 0, 1000), cueOf("c2", 1000, 2000), cueOf("c3", 2600, 3600)];
		const regions = captionCuesToTextRegions(cues, filmareto(), PORTRAIT, null);
		expect(regions.map(motionOf)).toEqual([
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 0 },
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 200 },
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 200 },
		]);
	});

	it("cuts into the next cue when it follows at once, as many times as it follows", () => {
		const cues = [cueOf("c1", 0, 1000), cueOf("c2", 1000, 2000), cueOf("c3", 2000, 3000)];
		const regions = captionCuesToTextRegions(cues, filmareto(), PORTRAIT, null);
		expect(regions.map(motionOf)).toEqual([
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 0 },
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 0 },
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 200 },
		]);
	});

	it("keeps a zero as a length, not as a missing one", () => {
		const [region] = captionCuesToTextRegions(
			[cueOf("c1", 0, 1000), cueOf("c2", 1000, 2000)],
			filmareto(),
			PORTRAIT,
			null,
		);
		expect(region).toHaveProperty("animationOutMs", 0);
	});

	it("follows the cues of a real document: the last line leaves, the first cuts into it", () => {
		const { cues, regions } = fixtureRegions(lookOf("filmareto"));
		// "So today we" / "record the screen.", spoken with no pause between them.
		expect(cues).toHaveLength(2);
		expect(cues[1].startMs).toBe(cues[0].endMs);
		expect(regions.map(motionOf)).toEqual([
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 0 },
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 200 },
		]);
	});

	it("gives the emoji the animation of its cue, and never word-pop", () => {
		const cues = [
			cueOf("c1", 0, 1000, { emoji: "🎉" }),
			cueOf("c2", 1000, 2000, { emoji: "🎬" }),
			cueOf("c3", 2600, 3600),
		];
		const regions = captionCuesToTextRegions(cues, filmareto(), PORTRAIT, null);
		const emoji = (id: string) => regions.find((region) => region.id === `${id}-emoji`);
		const of = (id: string) => regions.find((region) => region.id === id);
		for (const id of ["c1", "c2"]) {
			const emojiRegion = emoji(id);
			expect(emojiRegion).toBeDefined();
			if (emojiRegion) expect(motionOf(emojiRegion)).toEqual(motionOf(of(id) as CaptionTextRegion));
		}
		expect(motionOf(emoji("c1") as CaptionTextRegion)).toEqual({
			textAnimation: "fade",
			animationMs: 266.7,
			animationOutMs: 0,
		});
		expect(motionOf(emoji("c2") as CaptionTextRegion)).toEqual({
			textAnimation: "fade",
			animationMs: 266.7,
			animationOutMs: 200,
		});
	});

	it("is a plain cut when the look's lengths are both zero", () => {
		const look = lookOf("filmareto");
		look.motion.frames.label = [0, 0];
		const { settings } = lookedProject(look);
		expect(settings.motion).toEqual({ kind: "ease", enterMs: 0, exitMs: 0 });
		const [region] = captionCuesToTextRegions([cueOf("c1", 0, 1000)], settings, PORTRAIT, null);
		expect(region.style.textAnimation).toBe("none");
		expect(region).not.toHaveProperty("animationMs");
		expect(region).not.toHaveProperty("animationOutMs");
	});
});

describe("an eased look, a line that a clip seam cut in two cues", () => {
	const filmareto = () => lookedProject(lookOf("filmareto")).settings;
	const second = (patch: Partial<CaptionCue> = {}): CaptionCue => ({
		...cueOf("c2", 1000, 2000),
		continuesFrom: "c1",
		...patch,
	});

	it("has no entrance on the second cue, which starts where the first ends", () => {
		const regions = captionCuesToTextRegions(
			[cueOf("c1", 0, 1000), second()],
			filmareto(),
			PORTRAIT,
			null,
		);
		expect(regions.map(motionOf)).toEqual([
			// The first cue is followed at once: no exit. The second is the same line: no entrance.
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 0 },
			{ textAnimation: "fade", animationMs: 0, animationOutMs: 200 },
		]);
	});

	it("is not animated at all when it is the middle of the line", () => {
		const regions = captionCuesToTextRegions(
			[cueOf("c1", 0, 1000), second(), { ...cueOf("c3", 2000, 3000), continuesFrom: "c2" }],
			filmareto(),
			PORTRAIT,
			null,
		);
		expect(regions.map(motionOf)).toEqual([
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 0 },
			NONE,
			{ textAnimation: "fade", animationMs: 0, animationOutMs: 200 },
		]);
	});

	it("comes in again when the silence between the two is longer than a breath", () => {
		const regions = captionCuesToTextRegions(
			[cueOf("c1", 0, 1000), second({ startMs: 1600, endMs: 2600 })],
			filmareto(),
			PORTRAIT,
			null,
		);
		expect(regions.map(motionOf)).toEqual([
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 200 },
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 200 },
		]);
	});

	it("comes in when it names a cue that is not the one before it", () => {
		const regions = captionCuesToTextRegions(
			[cueOf("c1", 0, 1000), second({ continuesFrom: "elsewhere" })],
			filmareto(),
			PORTRAIT,
			null,
		);
		expect(regions[1].animationMs).toBe(266.7);
	});

	it("gives the emoji of the second cue no entrance either", () => {
		const regions = captionCuesToTextRegions(
			[cueOf("c1", 0, 1000), second({ emoji: "🎉" })],
			filmareto(),
			PORTRAIT,
			null,
		);
		const emoji = regions.find((region) => region.id === "c2-emoji");
		expect(emoji).toBeDefined();
		if (emoji) {
			expect(motionOf(emoji)).toEqual({
				textAnimation: "fade",
				animationMs: 0,
				animationOutMs: 200,
			});
		}
	});

	it("has no entrance on the first word of the second cue of a word-by-word line", () => {
		const look = lookOf("tutorial");
		look.motion.subtitle = "ease";
		const settings = lookedProject(look).settings;
		const regions = captionCuesToTextRegions(
			[
				cueOf("c1", 0, 1000, { words: ["one", "two"] }),
				{ ...cueOf("c2", 1000, 1600, { words: ["three"] }), continuesFrom: "c1" },
			],
			settings,
			PORTRAIT,
			null,
		);
		expect(regions.map(motionOf)).toEqual([
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 0 },
			NONE,
			{ textAnimation: "fade", animationMs: 0, animationOutMs: 200 },
		]);
	});

	it("is how deriveCaptionCues names the pieces of a line a seam cut", () => {
		const base = withLook(fixtureDocument(), lookOf("filmareto"));
		const [clip] = base.timeline.clips;
		const doc = patchCaptionSettings(
			{
				...base,
				timeline: {
					...base.timeline,
					clips: [
						{ ...clip, id: "clip_a", sourceEndSec: 1, timelineEndSec: 1 },
						{ ...clip, id: "clip_b", sourceStartSec: 1, timelineStartSec: 1 },
					],
				},
			},
			{ enabled: true },
			PORTRAIT,
		);
		const settings = getCaptionSettings(doc, PORTRAIT);
		const cues = deriveCaptionCues(doc, settings, getCaptionTranslations(doc));
		// "So today we" cut at 1.0 s in two cues, then "record the screen".
		expect(cues.map((cue) => [cue.startMs, cue.endMs])).toEqual([
			[0, 1000],
			[1000, 1200],
			[1200, 3400],
		]);
		expect(cues.map((cue) => cue.continuesFrom)).toEqual([undefined, cues[0].id, undefined]);
	});
});

describe("a cut look", () => {
	it("gives every region, the emoji region included, no animation and no length", () => {
		const { settings } = lookedProject(lookOf("tutorial"), { emoji: true });
		expect(settings.motion?.kind).toBe("cut");
		const cues = [
			cueOf("c1", 0, 1000, { words: ["So", "today", "we"], emoji: "🎉" }),
			cueOf("c2", 1000, 2000, { words: ["record", "the", "screen."] }),
			cueOf("c3", 2600, 3600, { emoji: "🎬" }),
		];
		const regions = captionCuesToTextRegions(cues, settings, PORTRAIT, null);
		// Three words a cue, and a region per word: the test is over many regions, emoji among them.
		expect(regions.filter((region) => region.id === "caption-words")).toHaveLength(6);
		expect(regions.filter((region) => region.id.endsWith("-emoji"))).toHaveLength(2);
		for (const region of regions) {
			expect(region.style.textAnimation).toBe("none");
			expect(region).not.toHaveProperty("animationMs");
			expect(region).not.toHaveProperty("animationOutMs");
		}
	});

	it("draws the cues of a real document with no animation", () => {
		const { regions } = fixtureRegions(lookOf("tutorial"));
		expect(regions.length).toBeGreaterThan(0);
		for (const region of regions) {
			expect(motionOf(region)).toEqual(NONE);
		}
	});
});

describe("an eased look, a cue drawn as one region per word", () => {
	/** Tutorial follows each word said; its motion is switched to "ease" before the look is laid. */
	function easedTutorial() {
		const look = lookOf("tutorial");
		look.motion.subtitle = "ease";
		return lookedProject(look).settings;
	}
	const three = ["one", "two", "three"];

	it("has the entrance on the first region, the exit on the last, and nothing between", () => {
		const settings = easedTutorial();
		expect(settings.motion).toEqual({ kind: "ease", enterMs: 266.7, exitMs: 200 });
		const regions = captionCuesToTextRegions(
			[cueOf("c1", 0, 1200, { words: three })],
			settings,
			PORTRAIT,
			null,
		);
		expect(regions).toHaveLength(3);
		expect(regions.map(motionOf)).toEqual([
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 0 },
			NONE,
			{ textAnimation: "fade", animationMs: 0, animationOutMs: 200 },
		]);
		expect(regions[1]).not.toHaveProperty("animationMs");
		expect(regions[1]).not.toHaveProperty("animationOutMs");
	});

	it("leaves no exit on the last region when another cue follows at once", () => {
		const regions = captionCuesToTextRegions(
			[cueOf("c1", 0, 1200, { words: three }), cueOf("c2", 1200, 2400, { words: three })],
			easedTutorial(),
			PORTRAIT,
			null,
		);
		expect(regions).toHaveLength(6);
		expect(regions.slice(0, 3).map(motionOf)).toEqual([
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 0 },
			NONE,
			NONE,
		]);
		expect(regions.slice(3).map(motionOf)).toEqual([
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 0 },
			NONE,
			{ textAnimation: "fade", animationMs: 0, animationOutMs: 200 },
		]);
	});

	it("gives a one-word cue both ends on its one region", () => {
		const settings = easedTutorial();
		const [region] = captionCuesToTextRegions(
			[cueOf("c1", 0, 600, { words: ["Hello"] })],
			settings,
			PORTRAIT,
			null,
		);
		expect(motionOf(region)).toEqual({
			textAnimation: "fade",
			animationMs: 266.7,
			animationOutMs: 200,
		});
		const [followed] = captionCuesToTextRegions(
			[cueOf("c1", 0, 600, { words: ["Hello"] }), cueOf("c2", 600, 1200, { words: ["again"] })],
			settings,
			PORTRAIT,
			null,
		);
		expect(motionOf(followed)).toEqual({
			textAnimation: "fade",
			animationMs: 266.7,
			animationOutMs: 0,
		});
	});

	it("gives the emoji the animation of the whole cue", () => {
		const regions = captionCuesToTextRegions(
			[cueOf("c1", 0, 1200, { words: three, emoji: "🎉" })],
			easedTutorial(),
			PORTRAIT,
			null,
		);
		const emoji = regions.find((region) => region.id === "c1-emoji");
		expect(emoji).toBeDefined();
		if (emoji) {
			expect(motionOf(emoji)).toEqual({
				textAnimation: "fade",
				animationMs: 266.7,
				animationOutMs: 200,
			});
		}
	});

	it("follows the words of a real document", () => {
		const look = lookOf("tutorial");
		look.motion.subtitle = "ease";
		const { cues, regions } = fixtureRegions(look);
		expect(cues).toHaveLength(2);
		expect(regions).toHaveLength(6);
		expect(regions.map(motionOf)).toEqual([
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 0 },
			NONE,
			NONE,
			{ textAnimation: "fade", animationMs: 266.7, animationOutMs: 0 },
			NONE,
			{ textAnimation: "fade", animationMs: 0, animationOutMs: 200 },
		]);
	});
});

describe("a project with no look", () => {
	/** Stored settings of an old project: the pop on, word by word or not. */
	function oldProject(stored: Record<string, unknown>) {
		const doc = fixtureDocument({ captions: { enabled: true, lineRules: "legacy", ...stored } });
		const settings: CaptionSettings = getCaptionSettings(doc, PORTRAIT);
		const cues = deriveCaptionCues(doc, settings, getCaptionTranslations(doc));
		return { settings, cues };
	}

	it("has no motion and keeps the word-pop it was given", () => {
		const { settings, cues } = oldProject({ pop: true });
		expect(settings.motion).toBeNull();
		const regions = captionCuesToTextRegions(cues, settings, PORTRAIT, null);
		expect(regions.length).toBeGreaterThan(0);
		for (const region of regions) {
			expect(region.style.textAnimation).toBe("word-pop");
			expect(region).not.toHaveProperty("animationMs");
			expect(region).not.toHaveProperty("animationOutMs");
		}
	});

	it("pops a word-by-word cue on its first region only", () => {
		const { settings } = oldProject({ pop: true, activeWordColor: "#ffd400" });
		const regions = captionCuesToTextRegions(
			[cueOf("c1", 0, 1200, { words: ["one", "two", "three"] })],
			settings,
			PORTRAIT,
			null,
		);
		expect(regions.map((region) => region.style.textAnimation)).toEqual([
			"word-pop",
			"none",
			"none",
		]);
	});

	it("has no animation when it asked for none, and its emoji still pops as it always did", () => {
		const { settings } = oldProject({ pop: false });
		const regions = captionCuesToTextRegions(
			[cueOf("c1", 0, 1000, { emoji: "🎉" })],
			{ ...settings, emoji: true },
			PORTRAIT,
			null,
		);
		expect(regions.find((region) => region.id === "c1")?.style.textAnimation).toBe("none");
		expect(regions.find((region) => region.id === "c1-emoji")?.style.textAnimation).toBe(
			"word-pop",
		);
		for (const region of regions) expect(region).not.toHaveProperty("animationMs");
	});
});
