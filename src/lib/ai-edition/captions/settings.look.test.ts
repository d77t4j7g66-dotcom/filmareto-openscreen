// The caption settings of a project that carries a look: the stored blob with the look laid over
// it, through the one seam (`getCaptionSettings`), and a project with no look read exactly as it
// always was.

import { describe, expect, it } from "vitest";
import { BUILT_IN_LOOKS, builtInLook } from "../looks/catalog";
import { FIXTURE_WORDS, fixtureDocument } from "../looks/lookDocument.testutil";
import type { Look } from "../looks/model";
import { withLook } from "../looks/project";
import { resolveLookSettings } from "../looks/resolve";
import type { AxcutDocument } from "../schema";
import { deriveCaptionCues } from "./cues";
import { getCaptionSettings, getStoredCaptionSettings } from "./settings";
import { getCaptionTranslations } from "./translations";

const lookOf = (id: string): Look => {
	const look = builtInLook(id);
	if (!look) throw new Error(`no built-in look ${id}`);
	return look;
};

const PORTRAIT = 9 / 16;
const LANDSCAPE = 16 / 9;

/** A project that shows its captions, with the look laid on it. */
function lookedDoc(look: Look, blob: Record<string, unknown> = { enabled: true }): AxcutDocument {
	return withLook(fixtureDocument({ captions: blob }), look);
}

describe("getCaptionSettings on a project with a look, at 9:16", () => {
	it.each(
		BUILT_IN_LOOKS.map((look) => [look.id, look] as const),
	)("lays %s over the stored settings", (_id, look) => {
		const settings = getCaptionSettings(lookedDoc(look), PORTRAIT);

		expect(settings).toMatchObject({
			fontFamily: look.subtitle.fontFamily,
			fontSize: look.subtitle.fontSize,
			color: look.subtitle.color,
			textCase: look.subtitle.textCase,
			activeWordColor: look.subtitle.activeWordColor,
			backgroundEnabled: false,
			maxWordsPerLine: 3,
			maxCharsPerLine: 22,
			emphasis: "none",
			lineRules: "plugin",
			language: null,
			anchorV: "bottom",
			insetY: 37.5,
			fontFallback: "Geologica Black",
			letterEm: null,
			pop: false,
		});
		expect(settings.fx).toEqual(look.subtitle.fx);
		expect(settings.safe?.columnPct).toBe(66.67);
		if (look.id === "plain") {
			// Its pill pads 0.38 em of 30 px below the letters: 25 and 1.06.
			expect(settings.safe?.floorInsetY).toBeCloseTo(26.06, 2);
		} else {
			expect(settings.safe).toEqual({ columnPct: 66.67, floorInsetY: 25 });
		}
		expect(settings.motion).toEqual(
			look.id === "tutorial"
				? { kind: "cut", enterMs: 0, exitMs: 0 }
				: { kind: "ease", enterMs: 266.7, exitMs: 200 },
		);
	});

	it("takes every face of the subtitle from the look, the word colours of Tutorial included", () => {
		const tutorial = lookOf("tutorial");
		const settings = getCaptionSettings(lookedDoc(tutorial), PORTRAIT);
		const { fontFallback, letterEm, ...face } = tutorial.subtitle;
		expect(settings).toMatchObject(face);
		expect(fontFallback).toBe("Geologica Black");
		expect(letterEm).toBeUndefined();
		expect(settings).toMatchObject({
			fontWeight: "bold",
			activeWordColor: "#FFFFFF",
			pastWordColor: "rgba(255, 255, 255, 0.75)",
			futureWordColor: "rgba(255, 255, 255, 0.4)",
		});
	});

	it("takes the lines and the placement from the look, and switches the old emphasis off", () => {
		const settings = getCaptionSettings(
			lookedDoc(lookOf("filmareto"), {
				enabled: true,
				// What an old project stored: none of it reaches a looked project.
				emphasis: "big-word",
				pop: true,
				dropPunctuation: true,
				minWordsPerLine: 5,
				maxWordsPerLine: 9,
				keepPunctuation: ".,",
				breakAtPunctuation: false,
				maxCharsPerLine: 40,
				insetY: 20,
				anchorH: "left",
				insetX: 3,
			}),
			PORTRAIT,
		);
		expect(settings).toMatchObject({
			emphasis: "none",
			pop: false,
			dropPunctuation: false,
			minWordsPerLine: 1,
			maxWordsPerLine: 3,
			maxCharsPerLine: 22,
			keepPunctuation: "?!;",
			breakAtPunctuation: true,
			anchorV: "bottom",
			insetY: 37.5,
			anchorH: "center",
			insetX: 6.1,
		});
	});

	it("leaves what is not a look setting to the stored blob", () => {
		const settings = getCaptionSettings(
			lookedDoc(lookOf("filmareto"), {
				enabled: true,
				captionLane: "voiceover",
				avoidFace: false,
				emoji: true,
			}),
			PORTRAIT,
		);
		expect(settings).toMatchObject({
			enabled: true,
			captionLane: "voiceover",
			avoidFace: false,
			emoji: true,
		});
	});

	it("hands out settings that share nothing with the project", () => {
		const doc = lookedDoc(lookOf("plain"));
		const first = getCaptionSettings(doc, PORTRAIT);
		expect(first.fx?.linePlate).toBeDefined();
		if (first.fx?.linePlate) first.fx.linePlate.color = "#123456";
		expect(getCaptionSettings(doc, PORTRAIT).fx?.linePlate?.color).toBe("#FFFFFF");
	});
});

describe("Review Focus 1: a project that showed a translation", () => {
	const translated = {
		captions: { enabled: true, lineRules: "legacy", language: "fr" },
		captionTranslations: {
			fr: { label: "Français", byAsset: { asset_1: { "u:seg_1": "bonjour à tous" } } },
		},
	};

	it("draws the translation before a look is chosen", () => {
		const doc = fixtureDocument(translated);
		const settings = getCaptionSettings(doc, PORTRAIT);
		expect(settings.language).toBe("fr");
		const cues = deriveCaptionCues(doc, settings, getCaptionTranslations(doc));
		expect(cues.map((cue) => cue.text).join(" ")).toContain("bonjour");
	});

	it("draws the transcript's own words once a look is chosen", () => {
		const doc = withLook(fixtureDocument(translated), lookOf("filmareto"));
		const settings = getCaptionSettings(doc, PORTRAIT);
		expect(settings.language).toBeNull();
		expect(settings.lineRules).toBe("plugin");

		const cues = deriveCaptionCues(doc, settings, getCaptionTranslations(doc));
		const shown = cues.map((cue) => cue.text).join(" ");
		expect(shown).not.toContain("bonjour");
		// The look is in capitals: the transcript's words, in its case.
		expect(shown.toLocaleLowerCase()).toBe(FIXTURE_WORDS.join(" ").replace(".", "").toLowerCase());
		// And the translation is still in the file, unread.
		expect(doc.legacyEditor).toMatchObject({ captionTranslations: translated.captionTranslations });
	});
});

describe("Review Focus 2: the output shape", () => {
	it("moves the caption to the look's place for the shape of the frame", () => {
		const doc = lookedDoc(lookOf("filmareto"));
		const portrait = getCaptionSettings(doc, PORTRAIT);
		expect(portrait.insetY).toBe(37.5);
		expect(portrait.safe).toEqual({ columnPct: 66.67, floorInsetY: 25 });

		const landscape = getCaptionSettings(doc, LANDSCAPE);
		expect(landscape.insetY).toBe(1.5);
		expect(landscape.insetX).toBe(10);
		expect(landscape.safe).toEqual({ columnPct: 68, floorInsetY: 11 });

		// And back: the stored blob never froze either.
		expect(getCaptionSettings(doc, PORTRAIT).insetY).toBe(37.5);
	});

	it("reads a square or a 4:3 frame with the portrait numbers", () => {
		const doc = lookedDoc(lookOf("filmareto"));
		expect(getCaptionSettings(doc, 1).insetY).toBe(37.5);
		expect(getCaptionSettings(doc, 4 / 3).insetY).toBe(37.5);
		expect(getCaptionSettings(doc, 1.5).insetY).toBe(1.5);
	});

	it("adds the pill's own bottom padding to the face floor in every shape", () => {
		const doc = lookedDoc(lookOf("plain"));
		expect(getCaptionSettings(doc, PORTRAIT).safe?.floorInsetY).toBeCloseTo(26.06, 2);
		expect(getCaptionSettings(doc, LANDSCAPE).safe?.floorInsetY).toBeCloseTo(12.06, 2);
	});

	it("keeps a portrait Position choice above the safe frame's bottom edge, and the floor where it is", () => {
		// A portrait `insetY` of 10 would put the bottom edge at y 1728, under y 1440: it is read as
		// 25. The landscape shape has no such frame, so 10 stays 10 there.
		const low = lookOf("filmareto");
		low.positions.portrait.insetY = 10;
		low.positions.landscape.insetY = 10;
		const doc = lookedDoc(low);

		const portrait = getCaptionSettings(doc, PORTRAIT);
		expect(portrait.insetY).toBe(25);
		expect(portrait.safe).toEqual({ columnPct: 66.67, floorInsetY: 25 });
		expect(getCaptionSettings(doc, LANDSCAPE).insetY).toBe(10);
	});
});

describe("Review Focus 3: a look that is garbage or out of range", () => {
	it("reads a project whose look is not a look exactly as it reads one with none", () => {
		const base = fixtureDocument({
			captions: { enabled: true, lineRules: "legacy", language: "fr" },
		});
		for (const look of [{ version: 1 }, "garbage", null, { ...lookOf("neon"), version: 2 }]) {
			const doc: AxcutDocument = { ...base, project: { ...base.project, look } };
			expect(getCaptionSettings(doc, PORTRAIT)).toEqual(getStoredCaptionSettings(doc, PORTRAIT));
			expect(getCaptionSettings(doc, PORTRAIT)).toMatchObject({
				language: "fr",
				lineRules: "legacy",
				safe: null,
			});
		}
	});

	it("pulls a column wider than the frame down to the spec's limit", () => {
		const wide = lookOf("filmareto");
		wide.positions.portrait.columnPct = 500;
		expect(getCaptionSettings(lookedDoc(wide), PORTRAIT).safe?.columnPct).toBe(72.22);
	});

	it("pulls a portrait face floor above the safe frame's bottom edge back to it", () => {
		const low = lookOf("filmareto");
		low.positions.portrait.floorInsetY = 3;
		expect(getCaptionSettings(lookedDoc(low), PORTRAIT).safe?.floorInsetY).toBe(25);
	});

	it("keeps the line limits whole numbers inside their bounds", () => {
		const loose = lookOf("filmareto");
		loose.lines.maxWordsPerLine = 99.4;
		loose.lines.maxCharsPerLine = 2.6;
		expect(getCaptionSettings(lookedDoc(loose), PORTRAIT)).toMatchObject({
			maxWordsPerLine: 12,
			maxCharsPerLine: 8,
		});
	});
});

describe("the fx a project with a look draws", () => {
	// The stored blob's `fx` is read as it was written (an old project draws as it always did), so a
	// look must never let it through: the look's own fx, bounded on read, is the only one drawn.
	it("is the look's fx and never the stored blob's", () => {
		const blobFx = { trackingEm: 1e6, hardShadow: { color: "#000000", xEm: 1e9, yEm: 1e9 } };
		for (const id of ["filmareto", "plain"]) {
			const settings = getCaptionSettings(
				lookedDoc(lookOf(id), { enabled: true, fx: blobFx }),
				PORTRAIT,
			);
			expect(settings.fx, id).toEqual(lookOf(id).subtitle.fx);
		}
	});

	it("is bounded when the look the project carries has an absurd number in its fx", () => {
		const look = lookOf("filmareto");
		look.subtitle.fx = {
			trackingEm: 1e6,
			hardShadow: { color: "#000000", xEm: 1e9, yEm: -1e9 },
			glow: { colors: ["#40D9FF"], em: 1e9, strength: 1 },
		};
		expect(getCaptionSettings(lookedDoc(look), PORTRAIT).fx).toEqual({
			trackingEm: 0.5,
			hardShadow: { color: "#000000", xEm: 1, yEm: -1 },
			glow: { colors: ["#40D9FF"], em: 2, strength: 1 },
		});
	});
});

describe("a font that is not one the app ships", () => {
	const asty = (): Look => {
		const look = lookOf("filmareto");
		look.subtitle.fontFamily = "CF Asty Std Black";
		return look;
	};

	it("keeps its name, and measures it at 0.7 em a letter", () => {
		const settings = getCaptionSettings(lookedDoc(asty()), PORTRAIT);
		expect(settings.fontFamily).toBe("CF Asty Std Black");
		expect(settings.fontFallback).toBe("Geologica Black");
		expect(settings.letterEm).toBe(0.7);
	});

	it("measures it at the look's own width when the look says one", () => {
		const look = asty();
		look.subtitle.letterEm = 0.9;
		expect(getCaptionSettings(lookedDoc(look), PORTRAIT).letterEm).toBe(0.9);
	});

	it("is read as Inter by a project with no look, as it always was", () => {
		const doc = fixtureDocument({ captions: { enabled: true, fontFamily: "CF Asty Std Black" } });
		const settings = getCaptionSettings(doc, PORTRAIT);
		expect(settings.fontFamily).toBe("Inter");
		expect(settings.letterEm).toBeNull();
		expect(settings.fontFallback).toBeNull();
	});
});

describe("the accent of a look (Key word in line)", () => {
	it("is the emphasis colour and the subtitle's own face when the look does not list Key word in line", () => {
		expect(getCaptionSettings(lookedDoc(lookOf("filmareto")), PORTRAIT).accent).toEqual({
			color: "#FF7A1A",
			inline: { fontFamily: "Geologica Black", fontFallback: "Geologica Black", sizeMul: 1 },
		});
	});

	it("is the serif, a little bigger, when the look lists it", () => {
		expect(getCaptionSettings(lookedDoc(lookOf("editorial")), PORTRAIT).accent).toEqual({
			color: "#FF7A1A",
			inline: {
				fontFamily: "Baskerville Bold Italic",
				fontFallback: "LT Remark Black Italic",
				sizeMul: 1.18,
			},
		});
	});

	it("is null for a project with no look, and never read from the blob", () => {
		expect(getCaptionSettings(fixtureDocument(), PORTRAIT).accent).toBeNull();
		const doc = fixtureDocument({
			captions: { enabled: true, accent: { color: "#123456", inline: {} } },
		});
		expect(getCaptionSettings(doc, PORTRAIT).accent).toBeNull();
	});
});

describe("a project with no look", () => {
	it("reads as the stored settings, with the four resolved fields empty", () => {
		for (const doc of [
			fixtureDocument(),
			fixtureDocument({ captions: { enabled: true } }),
			fixtureDocument({ captions: { enabled: true, lineRules: "legacy", fontSize: 60 } }),
		]) {
			for (const aspect of [PORTRAIT, LANDSCAPE, undefined]) {
				const settings = getCaptionSettings(doc, aspect);
				expect(settings).toEqual(getStoredCaptionSettings(doc, aspect));
				expect(settings.safe).toBeNull();
				expect(settings.fontFallback).toBeNull();
				expect(settings.letterEm).toBeNull();
				expect(settings.motion).toBeNull();
			}
		}
	});

	it("reads the stored settings of a project with a look without the look in them", () => {
		const doc = lookedDoc(lookOf("plain"), { enabled: true, fontSize: 60 });
		const stored = getStoredCaptionSettings(doc, PORTRAIT);
		expect(stored).toMatchObject({
			enabled: true,
			fontSize: 60,
			lineRules: "plugin",
			language: null,
		});
		expect(stored.safe).toBeNull();
		expect(stored.fx).toBeNull();
	});

	it("never reads the four resolved fields from the blob", () => {
		const doc = fixtureDocument({
			captions: {
				enabled: true,
				safe: { columnPct: 1, floorInsetY: 1 },
				fontFallback: "Stored",
				letterEm: 3,
				motion: { kind: "ease", enterMs: 1, exitMs: 1 },
			},
		});
		const settings = getStoredCaptionSettings(doc, PORTRAIT);
		expect(settings.safe).toBeNull();
		expect(settings.fontFallback).toBeNull();
		expect(settings.letterEm).toBeNull();
		expect(settings.motion).toBeNull();
	});
});

describe("resolveLookSettings", () => {
	it("rounds the motion lengths to a tenth of a millisecond", () => {
		const look = lookOf("filmareto");
		look.motion.fps = 24;
		look.motion.frames.label = [8, 10];
		look.motion.exitRatio = 0.75;
		// 8 frames at 24 fps is 333.33 ms, three quarters of it 250.
		expect(resolveLookSettings(look, PORTRAIT).motion).toEqual({
			kind: "ease",
			enterMs: 333.3,
			exitMs: 250,
		});
	});

	it("is a hard cut for a motion it does not know", () => {
		const look = lookOf("filmareto");
		look.motion.subtitle = "elastic";
		expect(resolveLookSettings(look, PORTRAIT).motion).toEqual({
			kind: "cut",
			enterMs: 0,
			exitMs: 0,
		});
	});

	it("adds no plate padding to the face floor of a look with no line plate", () => {
		expect(resolveLookSettings(lookOf("neon"), PORTRAIT).safe).toEqual({
			columnPct: 66.67,
			floorInsetY: 25,
		});
	});

	describe("the portrait floor and the plate's bottom padding", () => {
		it("raises Plain's Position to the floor, so the pill stays above y 1440", () => {
			const plain = lookOf("plain");
			plain.positions.portrait.insetY = 25;
			const settings = resolveLookSettings(plain, PORTRAIT);
			// 25 plus 0.38 em of 30 px: the letters sit on the floor, the pill under them.
			expect(settings.safe?.floorInsetY).toBeCloseTo(26.06, 2);
			expect(settings.insetY).toBe(settings.safe?.floorInsetY);
			const pillBottom = ((100 - (settings.insetY ?? 0)) / 100) * 1920 + 0.38 * 30 * (1920 / 1080);
			expect(pillBottom).toBeLessThanOrEqual(1440.5);
		});

		it("leaves a Position above the floor where it is", () => {
			const plain = lookOf("plain");
			plain.positions.portrait.insetY = 30;
			expect(resolveLookSettings(plain, PORTRAIT).insetY).toBe(30);
		});

		it("never lets the floor pass 50, whatever the plate pads", () => {
			const pathological = lookOf("plain");
			pathological.subtitle.fontSize = 200;
			if (!pathological.subtitle.fx?.linePlate) throw new Error("Plain has a line plate");
			pathological.subtitle.fx.linePlate.padYEm = 2;
			pathological.positions.portrait.floorInsetY = 50;
			pathological.positions.landscape.floorInsetY = 50;
			expect(resolveLookSettings(pathological, PORTRAIT).safe?.floorInsetY).toBe(50);
			expect(resolveLookSettings(pathological, PORTRAIT).insetY).toBe(50);
			expect(resolveLookSettings(pathological, LANDSCAPE).safe?.floorInsetY).toBe(50);
		});

		it("moves no look that ships: their Position and floors are as they were", () => {
			for (const look of BUILT_IN_LOOKS) {
				const portrait = resolveLookSettings(look, PORTRAIT);
				expect(portrait.insetY).toBe(37.5);
				expect(portrait.safe?.floorInsetY).toBeCloseTo(look.id === "plain" ? 26.06 : 25, 2);
				const landscape = resolveLookSettings(look, LANDSCAPE);
				expect(landscape.insetY).toBe(1.5);
				expect(landscape.safe?.columnPct).toBe(68);
				expect(landscape.safe?.floorInsetY).toBeCloseTo(look.id === "plain" ? 12.06 : 11, 2);
			}
		});

		it("does not raise a Position measured from the top: the floor is the bottom's", () => {
			const plain = lookOf("plain");
			plain.positions.portrait.anchorV = "top";
			plain.positions.portrait.insetY = 25;
			expect(resolveLookSettings(plain, PORTRAIT).insetY).toBe(25);
		});

		it("does not raise a landscape Position to the floor", () => {
			const plain = lookOf("plain");
			// A landscape caption sits at its own inset: the floor is only what the face guard may push to.
			expect(plain.positions.landscape.insetY).toBe(1.5);
			expect(resolveLookSettings(plain, LANDSCAPE).insetY).toBe(1.5);
		});
	});

	describe("the portrait frame's sides", () => {
		/** How far Plain's pill reaches past its box at this size, px of a 1080-wide frame. */
		const reachOf = (fontSize: number) => 0.36 * fontSize * (1920 / 1080);

		it("narrows Plain's column by its pill's reach at the pane's largest size", () => {
			const plain = lookOf("plain");
			plain.subtitle.fontSize = 140;
			// 780 px less the pill's reach on both sides, of the 10.8 px that make 1% of the width.
			const column = resolveLookSettings(plain, PORTRAIT).safe?.columnPct ?? 0;
			expect(column).toBeCloseTo((780 - 2 * reachOf(140)) / 10.8, 1);
			expect(column).toBeLessThanOrEqual((780 - 2 * reachOf(140)) / 10.8);
		});

		it("never narrows a column below the least a column may be", () => {
			const pathological = lookOf("plain");
			pathological.subtitle.fontSize = 200;
			if (!pathological.subtitle.fx?.linePlate) throw new Error("Plain has a line plate");
			pathological.subtitle.fx.linePlate.padXEm = 2;
			expect(resolveLookSettings(pathological, PORTRAIT).safe?.columnPct).toBe(20);
		});

		it("narrows nothing for a look with no line plate, however large", () => {
			const big = lookOf("filmareto");
			big.subtitle.fontSize = 140;
			expect(resolveLookSettings(big, PORTRAIT).safe?.columnPct).toBe(66.67);
		});

		it("holds a right-anchored caption's edge to x 930: a margin of 6.1 becomes 13.89", () => {
			const right = lookOf("filmareto");
			right.positions.portrait.anchorH = "right";
			expect(right.positions.portrait.insetX).toBe(6.1);
			expect(resolveLookSettings(right, PORTRAIT).insetX).toBe(13.89);
			right.positions.portrait.insetX = 20;
			expect(resolveLookSettings(right, PORTRAIT).insetX).toBe(20);
		});

		it("holds a left-anchored caption's edge to x 65: a margin of 0 becomes 6.02", () => {
			const left = lookOf("filmareto");
			left.positions.portrait.anchorH = "left";
			left.positions.portrait.insetX = 0;
			expect(resolveLookSettings(left, PORTRAIT).insetX).toBe(6.02);
			left.positions.portrait.insetX = 6.1;
			expect(resolveLookSettings(left, PORTRAIT).insetX).toBe(6.1);
		});

		describe("the whole box inside x 65 to 930", () => {
			const anchored = (anchorH: "left" | "right", insetX: number, fontSize = 30) => {
				const look = lookOf("plain");
				look.subtitle.fontSize = fontSize;
				look.positions.portrait.anchorH = anchorH;
				look.positions.portrait.insetX = insetX;
				return resolveLookSettings(look, PORTRAIT);
			};

			it("narrows a left-anchored column to what is left of x 930: 86.11 less the margin", () => {
				// 25 is the widest margin: a 66.67% column would end at 91.67%, x 990.
				expect(anchored("left", 25).safe?.columnPct).toBeCloseTo(86.11 - 25, 6);
			});

			it("narrows a right-anchored column to what is left of x 65: 100 less the margin and 6.02", () => {
				// A look with no plate, so the margin alone limits the column.
				const look = lookOf("filmareto");
				look.positions.portrait.anchorH = "right";
				look.positions.portrait.insetX = 25;
				look.positions.portrait.columnPct = 72.22;
				expect(resolveLookSettings(look, PORTRAIT).safe?.columnPct).toBeCloseTo(100 - 25 - 6.02, 6);
			});

			it("narrows after the plate has, to whichever is the narrower", () => {
				// At 70 px the pill's reach narrows Plain to 63.9%; at a margin of 25 the box then
				// still ends at 88.9%, so the side limit (61.11) is the narrower one.
				expect(anchored("left", 25, 70).safe?.columnPct).toBeCloseTo(86.11 - 25, 6);
				// At 140 px the plate's 55.63% is already narrower than the side limit.
				expect(anchored("left", 25, 140).safe?.columnPct).toBeCloseTo(
					(780 - 2 * reachOf(140)) / 10.8,
					1,
				);
			});

			it("never needs the column's least of 20: the widest margin still leaves 61%", () => {
				expect(anchored("left", 25).safe?.columnPct).toBeGreaterThan(60);
				expect(anchored("right", 25).safe?.columnPct).toBeGreaterThan(60);
			});

			it("holds the right-anchored box at x 65 on a plate too: the narrower limit wins", () => {
				// Plain's plate limit at 30 px is 68.66, the side limit 68.98: the plate's is narrower.
				const look = lookOf("plain");
				look.positions.portrait.anchorH = "right";
				look.positions.portrait.insetX = 25;
				look.positions.portrait.columnPct = 72.22;
				expect(resolveLookSettings(look, PORTRAIT).safe?.columnPct).toBeCloseTo(68.66, 1);
			});

			it("leaves a column that already fits, and a margin that already fits, as they were", () => {
				expect(anchored("left", 6.1).safe?.columnPct).toBe(66.67);
				expect(anchored("right", 13.89).safe?.columnPct).toBe(66.67);
				expect(anchored("left", 6.1).insetX).toBe(6.1);
			});

			it("does not narrow a landscape column for its margin", () => {
				const look = lookOf("filmareto");
				look.positions.landscape.anchorH = "left";
				look.positions.landscape.insetX = 25;
				expect(resolveLookSettings(look, LANDSCAPE).safe?.columnPct).toBe(68);
			});
		});

		it("leaves a centred caption's margin alone, and every look that ships as it was", () => {
			for (const look of BUILT_IN_LOOKS) {
				const portrait = resolveLookSettings(look, PORTRAIT);
				expect(portrait.insetX).toBe(6.1);
				expect(portrait.safe?.columnPct).toBe(66.67);
				const landscape = resolveLookSettings(look, LANDSCAPE);
				expect(landscape.insetX).toBe(10);
				expect(landscape.safe?.columnPct).toBe(68);
			}
		});

		it("does not move a landscape frame's sides", () => {
			const plain = lookOf("plain");
			plain.subtitle.fontSize = 140;
			plain.positions.landscape.anchorH = "right";
			plain.positions.landscape.insetX = 2;
			const settings = resolveLookSettings(plain, LANDSCAPE);
			expect(settings.insetX).toBe(2);
			expect(settings.safe?.columnPct).toBe(68);
		});
	});

	describe("letterEm", () => {
		it("is null for a shipped font that says nothing", () => {
			expect(resolveLookSettings(lookOf("editorial"), PORTRAIT).letterEm).toBeNull();
		});

		it("is 0.7 for a font that does not ship and says nothing", () => {
			const mac = lookOf("editorial");
			mac.subtitle.fontFamily = "CF Asty Std Black";
			expect(resolveLookSettings(mac, PORTRAIT).letterEm).toBe(0.7);
		});

		it("is the look's own, whether or not the font ships", () => {
			const shipped = lookOf("editorial");
			shipped.subtitle.letterEm = 0.9;
			expect(resolveLookSettings(shipped, PORTRAIT).letterEm).toBe(0.9);
			const mac = lookOf("editorial");
			mac.subtitle.fontFamily = "CF Asty Std Black";
			mac.subtitle.letterEm = 0.62;
			expect(resolveLookSettings(mac, PORTRAIT).letterEm).toBe(0.62);
		});
	});
});
