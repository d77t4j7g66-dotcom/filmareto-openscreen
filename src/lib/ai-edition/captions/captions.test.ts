import { describe, expect, it } from "vitest";
import { insertGeneratedClip } from "../document/insertion";
import type { AxcutDocument, AxcutTranscript } from "../schema";
import { contrastRatio, MIN_TEXT_CONTRAST } from "../textContrast";
import { captionCuesToTextRegions, deriveCaptionCues, layOutCaptionWords } from "./cues";
import * as captions from "./index";
import type { CaptionSettings, CaptionStyleId } from "./settings";
import {
	CAPTION_PLATE_OPACITY_MAX,
	CAPTION_PLATE_OPACITY_MIN,
	CAPTION_STYLES,
	captionBackgroundCss,
	captionBoxRect,
	captionPlateOf,
	captionPlatePatch,
	captionSafeColumn,
	captionShown,
	captionStyleOf,
	captionStylePatch,
	DEFAULT_CAPTION_SETTINGS,
	defaultCaptionInsetX,
	defaultCaptionInsetY,
	getCaptionSettings,
	patchCaptionSettings,
} from "./settings";
import { captionTranslationUnits, getCaptionTranslations } from "./translations";

function transcript(): AxcutTranscript {
	return {
		assetId: "asset-1",
		language: "en",
		segments: [
			{
				id: "seg_1",
				kind: "speech",
				startSec: 0,
				endSec: 2,
				text: "hello there friend",
				wordIds: ["w1", "w2", "w3"],
			},
			{
				id: "seg_2",
				kind: "speech",
				startSec: 4,
				endSec: 6,
				text: "goodbye now",
				wordIds: ["w4", "w5"],
			},
		],
		words: [
			{ id: "w1", segmentId: "seg_1", startSec: 0, endSec: 0.6, text: "hello" },
			{ id: "w2", segmentId: "seg_1", startSec: 0.6, endSec: 1.2, text: "there" },
			{ id: "w3", segmentId: "seg_1", startSec: 1.2, endSec: 2, text: "friend" },
			{ id: "w4", segmentId: "seg_2", startSec: 4, endSec: 5, text: "goodbye" },
			{ id: "w5", segmentId: "seg_2", startSec: 5, endSec: 6, text: "now" },
		],
	};
}

function doc(overrides: Partial<AxcutDocument> = {}): AxcutDocument {
	return {
		schemaVersion: 5,
		project: {
			id: "p1",
			title: "Test",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
			primaryAssetId: "asset-1",
		},
		assets: [
			{
				id: "asset-1",
				kind: "video",
				label: "take",
				originalPath: "C:/rec/take.mp4",
				video: { width: 1920, height: 1080, fps: 30 },
				cameraTrack: null,
			},
		],
		transcript: null,
		transcripts: [transcript()],
		timeline: {
			clips: [
				{
					id: "clip-1",
					assetId: "asset-1",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
					wordRefs: [],
					origin: "user",
					reason: "",
				},
			],
			gaps: [],
			trimRanges: [],
			muteRanges: [],
			speedRanges: [],
			captionRanges: [],
		},
		annotations: [],
		zoomRanges: [],
		legacyEditor: null,
		...overrides,
	} as AxcutDocument;
}

const ON = { ...DEFAULT_CAPTION_SETTINGS, enabled: true };
const LANDSCAPE = 16 / 9;
const PORTRAIT = 9 / 16;

/** Where the DRAWN block's edges land, given the box and the edge it is pinned to.
 *  The renderers put the block flush against the anchored edge of the box, so this
 *  is the same arithmetic the rasterizers do — expressed once, here, so the tests
 *  assert the thing the viewer sees rather than the box it lives in. */
function drawnEdges(settings: typeof ON, aspect: number, blockHeightPct: number) {
	const box = captionBoxRect(settings, aspect);
	const top = box.verticalAlign === "bottom" ? box.y + box.height - blockHeightPct : box.y;
	return { top, bottom: top + blockHeightPct };
}

describe("caption settings", () => {
	it("defaults to hidden so an existing project doesn't sprout captions on upgrade", () => {
		expect(getCaptionSettings(doc()).enabled).toBe(false);
	});

	it("round-trips a patch through the legacyEditor envelope", () => {
		const next = patchCaptionSettings(doc(), { enabled: true, fontSize: 44, insetY: 12 });
		expect(getCaptionSettings(next)).toMatchObject({ enabled: true, fontSize: 44, insetY: 12 });
	});

	it("keeps an explicit null language instead of falling back to the default", () => {
		const translated = patchCaptionSettings(doc(), { language: "fr" });
		expect(getCaptionSettings(translated).language).toBe("fr");
		expect(getCaptionSettings(patchCaptionSettings(translated, { language: null })).language).toBe(
			null,
		);
	});

	it("swaps min/max words when they are set the wrong way round", () => {
		const next = patchCaptionSettings(doc(), {
			lineRules: "legacy",
			minWordsPerLine: 9,
			maxWordsPerLine: 3,
		});
		expect(getCaptionSettings(next)).toMatchObject({ minWordsPerLine: 3, maxWordsPerLine: 9 });
	});

	it("reads a stored font that no longer ships as the default, and keeps one that does", () => {
		// Saved while the picker offered 17 Google families the compositor never had: the
		// project must still render, and the picker must still show a real entry.
		const stored = (fontFamily: string) =>
			getCaptionSettings(
				doc({ legacyEditor: { captions: { fontFamily } } } as Partial<AxcutDocument>),
			).fontFamily;
		expect(stored("Bebas Neue")).toBe("Inter");
		expect(stored("Caveat")).toBe("Caveat");
	});

	it("folds the opacity into the background colour, and reports 'transparent' when off", () => {
		expect(
			captionBackgroundCss({ ...ON, backgroundColor: "#10b981", backgroundOpacity: 0.5 }),
		).toBe("rgba(16, 185, 129, 0.5)");
		expect(captionBackgroundCss({ ...ON, backgroundEnabled: false })).toBe("transparent");
	});
});

describe("caption styles and plates", () => {
	const stored = (captions: Record<string, unknown>) =>
		getCaptionSettings(doc({ legacyEditor: { captions } } as Partial<AxcutDocument>));

	it("opens a fresh project on the Classic style", () => {
		expect(captionStyleOf(getCaptionSettings(doc()))).toBe("classic");
	});

	it("names a style only while every look field still matches it", () => {
		expect(captionStyleOf({ ...ON, ...CAPTION_STYLES.bold })).toBe("bold");
		expect(captionStyleOf({ ...ON, ...CAPTION_STYLES.bold, fontSize: 61 })).toBeNull();
	});

	it("every named style is a readable pair within the opacity bounds", () => {
		for (const look of Object.values(CAPTION_STYLES)) {
			expect(contrastRatio(look.color, look.backgroundColor)).toBeGreaterThanOrEqual(
				MIN_TEXT_CONTRAST,
			);
			expect(look.backgroundOpacity).toBeGreaterThanOrEqual(CAPTION_PLATE_OPACITY_MIN);
			expect(look.backgroundOpacity).toBeLessThanOrEqual(CAPTION_PLATE_OPACITY_MAX);
		}
	});

	it("choosing a plate turns it on and moves text that would vanish on it", () => {
		const off = { ...ON, backgroundEnabled: false, color: "#ffffff" };
		expect(captionPlatePatch(off, "light")).toEqual({
			backgroundEnabled: true,
			backgroundColor: "#ffffff",
			color: "#111111",
		});
		expect(captionPlatePatch(ON, "none")).toEqual({ backgroundEnabled: false });
		expect(captionPlateOf({ ...ON, backgroundColor: "#16171d" })).toBe("custom");
	});

	it("reads a stored opacity into the bounded range, a near-zero one as no plate", () => {
		expect(stored({ backgroundEnabled: true, backgroundOpacity: 0 })).toMatchObject({
			backgroundEnabled: false,
		});
		expect(stored({ backgroundEnabled: true, backgroundOpacity: 0.25 }).backgroundOpacity).toBe(
			0.4,
		);
		expect(stored({ backgroundEnabled: true, backgroundOpacity: 1 }).backgroundOpacity).toBe(0.9);
		expect(stored({ backgroundEnabled: true, backgroundOpacity: 0.7 }).backgroundOpacity).toBe(0.7);
	});

	it("keeps a patched opacity inside the bounds", () => {
		const next = patchCaptionSettings(doc(), { backgroundOpacity: 0.1 });
		expect(getCaptionSettings(next).backgroundOpacity).toBe(CAPTION_PLATE_OPACITY_MIN);
	});
});

describe("caption anchoring", () => {
	// THE invariant of the redesign, asserted as a property rather than as numbers.
	// The old model placed a fixed 22% band and let each renderer centre the ink in it,
	// so the drawn block's edges moved with the font size, the background, the wrap —
	// which is why widening the band shifted the caption vertically and why the offset
	// had to be a signed number clamped against an estimate.
	it("pins the anchored edge for every font size, background state and inset", () => {
		for (const anchorV of ["bottom", "top"] as const) {
			for (const insetY of [0, 0.5, 5, 12.5, 33.3, 50]) {
				for (const fontSize of [12, 48, 120, 200]) {
					for (const backgroundEnabled of [true, false]) {
						const settings = { ...ON, anchorV, insetY, fontSize, backgroundEnabled };
						const box = captionBoxRect(settings, LANDSCAPE);
						const pinned = anchorV === "bottom" ? box.y + box.height : box.y;
						expect(pinned).toBeCloseTo(anchorV === "bottom" ? 100 - insetY : insetY, 6);
						// And the box itself never leaves the frame, so there is no overhang to
						// compensate for and no negative `y` for the schema to reject.
						expect(box.y).toBeGreaterThanOrEqual(-1e-9);
						expect(box.y + box.height).toBeLessThanOrEqual(100 + 1e-9);
					}
				}
			}
		}
	});

	it("holds the anchored edge still while the block grows — the complaint this fixes", () => {
		// One line vs three, same settings: the anchored edge must not move. Under the
		// old geometry the block was centred, so BOTH edges moved and the subtitle
		// visibly drifted whenever its text wrapped.
		const bottom = { ...ON, anchorV: "bottom" as const, insetY: 5 };
		expect(drawnEdges(bottom, LANDSCAPE, 6).bottom).toBeCloseTo(
			drawnEdges(bottom, LANDSCAPE, 18).bottom,
			6,
		);
		const top = { ...ON, anchorV: "top" as const, insetY: 5 };
		expect(drawnEdges(top, LANDSCAPE, 6).top).toBeCloseTo(drawnEdges(top, LANDSCAPE, 18).top, 6);
	});

	it("tells the compositor which edge to pin", () => {
		expect(captionBoxRect({ ...ON, anchorV: "bottom" }, LANDSCAPE).verticalAlign).toBe("bottom");
		expect(captionBoxRect({ ...ON, anchorV: "top" }, LANDSCAPE).verticalAlign).toBe("top");
	});

	it("keeps the vertical placement independent of everything on the other axis", () => {
		// The old `width` slider moved the caption vertically, because a narrower band
		// wrapped more, and more lines grew a centred block in both directions.
		const base = { ...ON, anchorV: "bottom" as const, insetY: 8 };
		const pinned = (s: typeof base) => {
			const b = captionBoxRect(s, LANDSCAPE);
			return b.y + b.height;
		};
		expect(pinned({ ...base, anchorH: "left", insetX: 0 })).toBeCloseTo(pinned(base), 6);
		expect(pinned({ ...base, anchorH: "right", insetX: 25 })).toBeCloseTo(pinned(base), 6);
	});
});

describe("caption horizontal anchoring", () => {
	it("pins the named edge, and centres between the column when asked to", () => {
		const column = captionSafeColumn(LANDSCAPE);

		const left = captionBoxRect({ ...ON, anchorH: "left", insetX: 4 }, LANDSCAPE);
		expect(left.x).toBeCloseTo(4, 6);

		const right = captionBoxRect({ ...ON, anchorH: "right", insetX: 4 }, LANDSCAPE);
		expect(right.x + right.width).toBeCloseTo(96, 6);

		const centre = captionBoxRect({ ...ON, anchorH: "center" }, LANDSCAPE);
		expect(centre.x).toBeCloseTo((100 - column.width) / 2, 6);
		expect(centre.width).toBeCloseTo(column.width, 6);
	});

	it("ignores insetX entirely when centred — there is no edge to measure from", () => {
		const a = captionBoxRect({ ...ON, anchorH: "center", insetX: 0 }, LANDSCAPE);
		const b = captionBoxRect({ ...ON, anchorH: "center", insetX: 25 }, LANDSCAPE);
		expect(a).toEqual(b);
	});

	it("narrows the box rather than pushing it off-frame", () => {
		// A 90%-wide portrait column pushed 25% in would otherwise end at 115%.
		const box = captionBoxRect({ ...ON, anchorH: "left", insetX: 25 }, PORTRAIT);
		expect(box.x + box.width).toBeLessThanOrEqual(100 + 1e-9);
		expect(box.width).toBeCloseTo(75, 6);
	});
});

describe("caption safe column", () => {
	it("follows the BBC line-length table, and stays inside title-safe", () => {
		expect(captionSafeColumn(LANDSCAPE)).toEqual({ x: 16, width: 68 });
		expect(captionSafeColumn(PORTRAIT)).toEqual({ x: 5, width: 90 });
		for (const aspect of [LANDSCAPE, 1, PORTRAIT]) {
			const c = captionSafeColumn(aspect);
			expect(c.x + c.width).toBeCloseTo(100 - c.x, 6);
		}
	});

	it("defaults a vertical export well clear of the platform chrome", () => {
		// The landscape values are eyeballed against the editor's default padding; the
		// portrait one answers a different question — TikTok/Reels/Shorts draw their own
		// chrome over the bottom eighth of a 9:16 export, so the same 1.5% would put the
		// caption behind a UI.
		expect(defaultCaptionInsetY(LANDSCAPE)).toBe(1.5);
		expect(defaultCaptionInsetX(LANDSCAPE)).toBe(10);
		expect(defaultCaptionInsetY(PORTRAIT)).toBeGreaterThan(10);
	});
});

describe("migrating a pre-anchor document", () => {
	// The rule is reproduce the PIXELS, not the fields: the old band was a fixed 22%
	// box with the ink centred in it, so where the caption was drawn is recoverable,
	// and the nearer edge becomes the anchor. A migrated project must not visibly move.
	const legacy = (captions: Record<string, unknown>) =>
		getCaptionSettings(
			doc({ legacyEditor: { captions: { enabled: true, ...captions } } } as Partial<AxcutDocument>),
			LANDSCAPE,
		);

	it("keeps a default bottom caption at the bottom", () => {
		const s = legacy({ verticalPosition: "bottom", offsetY: 0 });
		expect(s.anchorV).toBe("bottom");
		// The old band sat at y=75 and its ink — 48px × (2 lines × 1.4em + 0.2em of
		// plate) = 13.33% of frame height — was centred in the 22% box, so the drawn
		// block ended at 92.67%. The migrated inset must reproduce exactly that edge.
		expect(s.insetY).toBeCloseTo(7.333, 2);
	});

	it("flips the anchor for a caption that had been dragged to the top", () => {
		const s = legacy({ verticalPosition: "bottom", offsetY: -79.333 });
		expect(s.anchorV).toBe("top");
		expect(s.insetY).toBeCloseTo(0, 1);
	});

	it("keeps a top caption at the top", () => {
		const s = legacy({ verticalPosition: "top", offsetY: 0 });
		expect(s.anchorV).toBe("top");
	});

	it("maps the old band+textAlign pair onto the single horizontal anchor", () => {
		expect(legacy({ width: 80, offsetX: 0, textAlign: "center" }).anchorH).toBe("center");
		expect(legacy({ width: 40, offsetX: -30, textAlign: "left" }).anchorH).toBe("left");
		expect(legacy({ width: 40, offsetX: 30, textAlign: "right" }).anchorH).toBe("right");
	});

	it("reproduces the horizontal distance too, instead of snapping to the frame edge", () => {
		// The old band's own left edge, not 0: `width: 40` centres its anchor at 30, so
		// an offset of −25 put the band at 5% — and that is where the caption must stay.
		const left = legacy({ width: 40, offsetX: -25, textAlign: "left" });
		expect(left.anchorH).toBe("left");
		expect(left.insetX).toBeCloseTo(5, 6);

		// Mirrored: the band ends at 95%, so the distance from the right edge is 5%.
		const right = legacy({ width: 40, offsetX: 25, textAlign: "right" });
		expect(right.anchorH).toBe("right");
		expect(right.insetX).toBeCloseTo(5, 6);
	});

	it("lets a stored anchor win, so the migration runs once and then stays out of the way", () => {
		const s = legacy({ verticalPosition: "top", offsetY: 0, anchorV: "bottom", insetY: 9 });
		expect(s.anchorV).toBe("bottom");
		expect(s.insetY).toBe(9);
	});

	it("gives a document with no caption settings the aspect-appropriate default", () => {
		expect(getCaptionSettings(doc(), LANDSCAPE).insetY).toBe(1.5);
		expect(getCaptionSettings(doc(), LANDSCAPE).insetX).toBe(10);
		expect(getCaptionSettings(doc(), PORTRAIT).insetY).toBe(12.5);
	});

	it("freezes the PORTRAIT defaults on the first write to a vertical project", () => {
		// The first patch is what materialises the defaults into the document, so it
		// has to know the aspect too. Patching without it stored the landscape inset
		// into a 9:16 project and the stored value then won for good — putting the
		// caption under the platform's own chrome, the exact failure the
		// aspect-derived default exists to prevent.
		const first = patchCaptionSettings(doc(), { enabled: true }, PORTRAIT);
		const stored = (first.legacyEditor as { captions: CaptionSettings }).captions;
		expect(stored.insetY).toBe(12.5);
		expect(stored.insetX).toBe(defaultCaptionInsetX(PORTRAIT));

		// And it stays: a later patch reads what is stored rather than re-deriving.
		const later = patchCaptionSettings(first, { fontSize: 60 }, PORTRAIT);
		expect(getCaptionSettings(later, PORTRAIT).insetY).toBe(12.5);
	});
});

describe("deriveCaptionCues", () => {
	it("returns nothing while the layer is hidden", () => {
		expect(deriveCaptionCues(doc(), DEFAULT_CAPTION_SETTINGS, {})).toEqual([]);
	});

	it("derives cues from the transcript with no stored caption data", () => {
		const cues = deriveCaptionCues(doc(), { ...ON, minWordsPerLine: 2, maxWordsPerLine: 3 }, {});
		expect(cues.length).toBeGreaterThan(0);
		expect(cues.map((c) => c.text).join(" ")).toContain("hello there");
		// Timings come from the words, in ms on the ruler.
		expect(cues[0].startMs).toBe(0);
	});

	it("maps source time onto the ruler through the clip's in-point", () => {
		const shifted = doc({
			timeline: {
				...doc().timeline,
				clips: [
					{
						id: "clip-1",
						assetId: "asset-1",
						sourceStartSec: 4,
						sourceEndSec: 10,
						timelineStartSec: 0,
						timelineEndSec: 6,
						wordRefs: [],
						origin: "user",
						reason: "",
					},
				],
			},
		} as Partial<AxcutDocument>);

		const cues = deriveCaptionCues(shifted, ON, {});
		// The first two seconds of speech are cut away by the clip in-point; what
		// survives starts at 4s in the source, i.e. 0s on the ruler.
		expect(cues).toHaveLength(1);
		expect(cues[0]).toMatchObject({ startMs: 0, text: "goodbye now" });
	});

	it("drops cues whose source range no clip plays", () => {
		const cut = doc({
			timeline: {
				...doc().timeline,
				clips: [
					{
						id: "clip-1",
						assetId: "asset-1",
						sourceStartSec: 7,
						sourceEndSec: 10,
						timelineStartSec: 0,
						timelineEndSec: 3,
						wordRefs: [],
						origin: "user",
						reason: "",
					},
				],
			},
		} as Partial<AxcutDocument>);
		expect(deriveCaptionCues(cut, ON, {})).toEqual([]);
	});

	it("shows the translation for a translated unit and the original for the rest", () => {
		const translations = {
			fr: {
				language: "fr",
				label: "Français",
				updatedAt: "2026-01-01T00:00:00.000Z",
				byAsset: { "asset-1": { "u:seg_1": "bonjour mon ami" } },
			},
		};
		const cues = deriveCaptionCues(doc(), { ...ON, language: "fr" }, translations);
		const text = cues.map((c) => c.text).join(" | ");
		expect(text).toContain("bonjour");
		// seg_2 has no translation, so its original words still play.
		expect(text).toContain("goodbye");
	});

	it("keeps the translated line inside its own unit's span", () => {
		const translations = {
			fr: {
				language: "fr",
				label: "Français",
				updatedAt: "",
				byAsset: { "asset-1": { "u:seg_1": "bonjour", "u:seg_2": "au revoir" } },
			},
		};
		const cues = deriveCaptionCues(doc(), { ...ON, language: "fr" }, translations);
		const second = cues.find((c) => c.text.includes("revoir"));
		expect(second).toBeDefined();
		expect(second?.startMs).toBeGreaterThanOrEqual(4000);
		expect(second?.endMs).toBeLessThanOrEqual(6000);
	});

	it("never leaves two cues on screen at the same instant", () => {
		const cues = deriveCaptionCues(doc(), ON, {});
		for (let i = 1; i < cues.length; i++) {
			expect(cues[i - 1].endMs).toBeLessThanOrEqual(cues[i].startMs);
		}
	});
});

describe("captionCuesToTextRegions", () => {
	it("emits plain text regions with no annotationSource marker", () => {
		const regions = captionCuesToTextRegions(deriveCaptionCues(doc(), ON, {}), ON, LANDSCAPE);
		expect(regions.length).toBeGreaterThan(0);
		for (const region of regions) {
			expect(region.type).toBe("text");
			expect("annotationSource" in region).toBe(false);
			expect(region.zIndex).toBeGreaterThan(1000);
		}
	});

	it("carries the settings' style onto every region", () => {
		const settings = {
			...ON,
			color: "#fde047",
			fontSize: 40,
			anchorH: "left" as const,
			backgroundEnabled: false,
		};
		const [region] = captionCuesToTextRegions(
			deriveCaptionCues(doc(), settings, {}),
			settings,
			LANDSCAPE,
		);
		expect(region.style).toMatchObject({
			color: "#fde047",
			fontSize: 40,
			// One horizontal control: the anchor IS the text alignment the rasterizer gets.
			textAlign: "left",
			backgroundColor: "transparent",
		});
	});

	it("tells the compositor which edge to pin, on every region", () => {
		// Without this the rasterizers centre the block in the box, which is the whole
		// bug: the caption would drift vertically every time its text wrapped.
		const settings = { ...ON, anchorV: "top" as const };
		const regions = captionCuesToTextRegions(
			deriveCaptionCues(doc(), settings, {}),
			settings,
			LANDSCAPE,
		);
		expect(regions.length).toBeGreaterThan(0);
		for (const region of regions) expect(region.verticalAlign).toBe("top");
	});
});

describe("caption translations, read only", () => {
	// A project made before the looks keeps its translation in the file and keeps drawing it until a
	// look is chosen: written straight into the blob, as such a file has it. Nothing in the app writes
	// one any more.
	const withTranslation = (
		base: AxcutDocument,
		language: string,
		assetId: string,
		segments: Record<string, string>,
	): AxcutDocument => {
		const blob = (base.legacyEditor ?? {}) as Record<string, unknown>;
		const layers = (blob.captionTranslations ?? {}) as Record<
			string,
			{ byAsset?: Record<string, Record<string, string>> }
		>;
		return {
			...base,
			legacyEditor: {
				...blob,
				captionTranslations: {
					...layers,
					[language]: {
						label: language === "fr" ? "Français" : language,
						byAsset: { ...(layers[language]?.byAsset ?? {}), [assetId]: segments },
					},
				},
			},
		} as AxcutDocument;
	};

	it("has no writer left: the app only shows a translation an old project already has", () => {
		for (const name of [
			"putCaptionTranslation",
			"removeCaptionTranslation",
			"untranslatedUnits",
			"translationCoverage",
		]) {
			expect(name in captions).toBe(false);
		}
		expect(typeof captions.getCaptionTranslations).toBe("function");
		expect(typeof captions.captionTranslationUnits).toBe("function");
	});

	it("reads a stored translation without touching the transcript", () => {
		const before = doc();
		const after = withTranslation(before, "fr", "asset-1", { seg_1: "bonjour" });
		expect(after.transcripts).toEqual(before.transcripts);
		expect(getCaptionTranslations(after).fr).toMatchObject({
			language: "fr",
			label: "Français",
			byAsset: { "asset-1": { seg_1: "bonjour" } },
		});
	});

	it("reads each language layer a project holds", () => {
		const d = withTranslation(
			withTranslation(doc(), "fr", "asset-1", { seg_1: "bonjour" }),
			"es",
			"asset-1",
			{ seg_1: "hola" },
		);
		expect(Object.keys(getCaptionTranslations(d)).sort()).toEqual(["es", "fr"]);
	});

	it("reads nothing from a project that has none, or whose layer is not an object", () => {
		expect(getCaptionTranslations(doc())).toEqual({});
		const broken = { ...doc(), legacyEditor: { captionTranslations: { fr: "bonjour" } } };
		expect(getCaptionTranslations(broken as unknown as AxcutDocument)).toEqual({});
	});
});

// The bug this suite exists for: a Whisper transcript stores ONE SEGMENT PER
// WORD (see document/transcribe.ts). Translating and laying out per segment
// therefore translated word by word and put one word on screen at a time.
function wordPerSegmentTranscript(): AxcutTranscript {
	const tokens = ["Bienvenue", "dans", "OpenScreen", "le", "logiciel", "de", "capture"];
	const segments: AxcutTranscript["segments"] = [];
	const words: AxcutTranscript["words"] = [];
	let t = 0;
	tokens.forEach((text, i) => {
		const id = `seg_${i + 1}`;
		const wordId = `w_${i + 1}`;
		words.push({ id: wordId, segmentId: id, startSec: t, endSec: t + 0.4, text });
		segments.push({
			id,
			kind: "speech",
			startSec: t,
			endSec: t + 0.4,
			text,
			wordIds: [wordId],
		});
		t += 0.45;
	});
	return { assetId: "asset-1", language: "fr", segments, words };
}

function wordPerSegmentDoc(): AxcutDocument {
	return doc({ transcripts: [wordPerSegmentTranscript()] } as Partial<AxcutDocument>);
}

describe("captionTranslationUnits", () => {
	it("joins a word-per-segment transcript into phrase-sized units", () => {
		const units = captionTranslationUnits(wordPerSegmentTranscript());
		expect(units).toHaveLength(1);
		expect(units[0].text).toBe("Bienvenue dans OpenScreen le logiciel de capture");
		expect(units[0].segmentIds).toHaveLength(7);
	});

	it("starts a new unit after a real pause", () => {
		const t = wordPerSegmentTranscript();
		// Push the last two words out past the pause threshold.
		t.segments[5].startSec += 2;
		t.segments[5].endSec += 2;
		t.segments[6].startSec += 2;
		t.segments[6].endSec += 2;
		expect(captionTranslationUnits(t)).toHaveLength(2);
	});

	it("keys units so they cannot be confused with a bare segment id", () => {
		const units = captionTranslationUnits(wordPerSegmentTranscript());
		expect(units[0].id).toBe("u:seg_1");
		expect(units[0].id).not.toBe(units[0].segmentIds[0]);
	});
});

describe("translated caption layout", () => {
	const withTranslation = (text: string) => ({
		fr2: {
			language: "fr2",
			label: "Test",
			updatedAt: "",
			byAsset: { "asset-1": { "u:seg_1": text } },
		},
	});

	it("groups translated words into lines instead of one word per line", () => {
		const translations = withTranslation("Welcome to OpenScreen the screen capture app");
		const cues = deriveCaptionCues(
			wordPerSegmentDoc(),
			{ ...ON, language: "fr2", minWordsPerLine: 2, maxWordsPerLine: 4 },
			translations,
		);

		expect(cues.length).toBeGreaterThan(0);
		for (const cue of cues) {
			expect(cue.text.split(" ").length).toBeGreaterThan(1);
			expect(cue.text.split(" ").length).toBeLessThanOrEqual(4);
		}
		expect(cues.map((c) => c.text).join(" ")).toBe("Welcome to OpenScreen the screen capture app");
	});

	it("lays the original out the same way, so switching language only swaps text", () => {
		// A parity test of the legacy grouping between languages: a translation never uses the engine.
		const settings = {
			...ON,
			lineRules: "legacy" as const,
			minWordsPerLine: 2,
			maxWordsPerLine: 4,
		};
		const original = deriveCaptionCues(wordPerSegmentDoc(), settings, {});
		for (const cue of original) {
			expect(cue.text.split(" ").length).toBeGreaterThan(1);
		}
		const translated = deriveCaptionCues(
			wordPerSegmentDoc(),
			{ ...settings, language: "fr2" },
			withTranslation("Welcome to OpenScreen the screen capture app"),
		);
		// Same word count in, same number of lines out.
		expect(translated).toHaveLength(original.length);
	});

	it("keeps translated cues inside the unit's own span", () => {
		const cues = deriveCaptionCues(
			wordPerSegmentDoc(),
			{ ...ON, language: "fr2" },
			withTranslation("Welcome to OpenScreen the screen capture app"),
		);
		const unit = captionTranslationUnits(wordPerSegmentTranscript())[0];
		expect(cues[0].startMs).toBeGreaterThanOrEqual(Math.round(unit.startSec * 1000));
		expect(cues.at(-1)?.endMs).toBeLessThanOrEqual(Math.round(unit.endSec * 1000) + 1);
	});

	it("falls back to the original words for a unit with no translation", () => {
		const cues = deriveCaptionCues(wordPerSegmentDoc(), { ...ON, language: "nope" }, {});
		expect(cues.map((c) => c.text).join(" ")).toBe(
			"Bienvenue dans OpenScreen le logiciel de capture",
		);
	});
});

// An insertion is a clip on its own media, so the cues it produces come out of the ordinary
// per-asset path: the recording's own lines shift along the ruler, and the inserted text
// gets a line of its own over the clip that plays it. Both used to be wrong at once.
describe("captions over an inserted word", () => {
	const inserted = () => insertGeneratedClip(doc(), "asset-1", "w3", "after", "wait");
	// "wait" is 4 chars at 15/s.
	const GEN_MS = (4 / 15) * 1000;

	it("moves every cue after the insertion by exactly the clip's length", () => {
		const cues = deriveCaptionCues(inserted(), ON, {});
		// The last line stays up for 1 s after its last word.
		expect(cues[cues.length - 1].endMs).toBeCloseTo(6000 + GEN_MS + 1000, 0);
	});

	it("gives the inserted word a line of its own, over the clip that plays it", () => {
		const wait = deriveCaptionCues(inserted(), ON, {}).find((c) => c.text === "wait");
		expect(wait?.startMs).toBe(2000);
		expect(wait?.endMs).toBeCloseTo(2000 + GEN_MS, 0);
	});

	it("leaves the cues before it exactly where they were", () => {
		expect(deriveCaptionCues(inserted(), ON, {})[0].startMs).toBe(
			deriveCaptionCues(doc(), ON, {})[0].startMs,
		);
	});
});

describe("captions that follow the words", () => {
	const three = {
		id: "c",
		startMs: 1000,
		endMs: 4000,
		text: "πώς να κάνεις",
		words: [
			{ text: "πώς", startMs: 1000, endMs: 2000 },
			{ text: "να", startMs: 2000, endMs: 3000 },
			{ text: "κάνεις", startMs: 3000, endMs: 4000 },
		],
	};
	const withStyle = (id: CaptionStyleId) => ({ ...ON, ...captionStylePatch(id, 9 / 16) });

	it("writes capitals without Greek accents", () => {
		const shown = (text: string, textCase: "upper" | "as-spoken", dropPunctuation = false) =>
			captionShown(text, { textCase, dropPunctuation });
		expect(shown("πώς κάνεις τό ϊ", "upper")).toBe("ΠΩΣ ΚΑΝΕΙΣ ΤΟ Ι");
		expect(shown("πώς", "as-spoken")).toBe("πώς");
		expect(shown("άθλιο. Ναι, 3.5 πώς;", "as-spoken", true)).toBe("άθλιο Ναι 3.5 πώς;");
	});

	it("lights each word in turn on one shared texture, popping only the first", () => {
		// `three` is an as-spoken cue the draw step puts in capitals: the legacy rules do that, the
		// plugin rules expect the engine to have done it already.
		const punch = { ...withStyle("punch"), lineRules: "legacy" as const };
		const regions = captionCuesToTextRegions([three], punch, 9 / 16);
		expect(regions.map((r) => [r.startMs, r.endMs])).toEqual([
			[1000, 2000],
			[2000, 3000],
			[3000, 4000],
		]);
		expect(new Set(regions.map((r) => r.id)).size).toBe(1);
		expect(regions.map((r) => spaced(r.content))).toEqual(Array(3).fill("ΠΩΣ ΝΑ ΚΑΝΕΙΣ"));
		expect(regions.map((r) => r.runs?.[0].start)).toEqual([0, 4, 7]);
		expect(regions.map((r) => r.style.textAnimation)).toEqual(["word-pop", "none", "none"]);
	});

	it("breaks a long caption where its two lines come out even, not after a little word", () => {
		const said = (...texts: string[]) => ({
			...three,
			words: texts.map((text, i) => ({ text, startMs: 1000 + i, endMs: 1001 + i })),
		});
		const look = { ...withStyle("spotlight"), fontSize: 60 };
		const [even] = captionCuesToTextRegions(
			[said("είναι", "καλύτερο", "από", "κάθε", "άλλο")],
			look,
			9 / 16,
		);
		expect(spaced(even.content)).toBe("είναι καλύτερο\nαπό κάθε άλλο");
		const [short] = captionCuesToTextRegions([said("τρία", "κλικ")], look, 9 / 16);
		expect(short.content).toBe("τρία\u2002κλικ");
	});

	it("brings a word too long for the frame down in size instead of breaking it", () => {
		const look = { ...withStyle("oneWord"), fontSize: 80 };
		const size = (text: string) =>
			captionCuesToTextRegions([{ id: "c", startMs: 0, endMs: 1, text }], look, 9 / 16)[0].style
				.fontSize;
		expect(size("κλικ")).toBe(80);
		expect(size("σταθεροποίηση")).toBeLessThan(80);
	});

	it("puts the big word on its own line, with the rest above and below it", () => {
		const [region] = captionCuesToTextRegions([three], withStyle("fitted"), 9 / 16);
		expect(spaced(region.content)).toBe("πώς να\nκάνεις");
		expect(region.runs).toEqual([
			{ start: 7, len: 6, color: "#d07f42", fontFamily: "Georgia", italic: true, sizeMul: 2 },
		]);
		const middle = captionCuesToTextRegions(
			[
				{
					...three,
					words: [
						{ text: "το", startMs: 1000, endMs: 2000 },
						{ text: "Stabilization", startMs: 2000, endMs: 3000 },
						{ text: "του", startMs: 3000, endMs: 3500 },
						{ text: "Premiere", startMs: 3500, endMs: 4000 },
					],
				},
			],
			withStyle("fitted"),
			9 / 16,
		);
		expect(middle[0].content).toBe("το\nStabilization\nτου\u2002Premiere");
		const little = captionCuesToTextRegions(
			[
				{
					...three,
					words: [
						{ text: "με", startMs: 1000, endMs: 2000 },
						{ text: "3", startMs: 2000, endMs: 3000 },
					],
				},
			],
			withStyle("fitted"),
			9 / 16,
		);
		expect(little[0].content).toBe("με\u20023");
		expect(little[0].runs).toBeUndefined();
		const long = captionCuesToTextRegions(
			[{ ...three, words: [{ text: "αντιμετωπίστηκαναπολύ", startMs: 1000, endMs: 4000 }] }],
			withStyle("fitted"),
			9 / 16,
		);
		expect(long[0].runs?.[0].sizeMul).toBeLessThan(2);
	});

	it("makes the longest word glow, and shows one region", () => {
		const regions = captionCuesToTextRegions([three], withStyle("glow"), 9 / 16);
		expect(regions).toHaveLength(1);
		expect(regions[0].runs?.[0]).toMatchObject({ start: 7, len: 6, glow: "#ff8a2a" });
	});

	it("leaves a plate style exactly as it was", () => {
		const [region] = captionCuesToTextRegions(
			[{ id: "c", startMs: 0, endMs: 1, text: "πώς" }],
			withStyle("classic"),
			9 / 16,
		);
		expect(region.content).toBe("πώς");
		expect(region).not.toHaveProperty("runs");
		expect(region).not.toHaveProperty("shadow");
		expect(region.style.textAnimation).toBe("none");
	});

	it("names a style after it is picked and sets how many words it holds", () => {
		for (const id of Object.keys(CAPTION_STYLES) as CaptionStyleId[]) {
			expect(captionStyleOf(withStyle(id))).toBe(id);
		}
		expect(withStyle("oneWord")).toMatchObject({ minWordsPerLine: 1, maxWordsPerLine: 1 });
		const stored = getCaptionSettings(
			doc({ legacyEditor: { captions: withStyle("outline") } } as Partial<AxcutDocument>),
		);
		expect(captionStyleOf(stored)).toBe("outline");
	});
});

/** An outlined look spaces its words wider: the words are what these tests are about. */
function spaced(content: string): string {
	return content.replace(/\u2002/g, " ");
}

describe("what a word does while it is said", () => {
	const look = (over: Partial<CaptionSettings>): CaptionSettings => ({
		...DEFAULT_CAPTION_SETTINGS,
		enabled: true,
		...over,
	});
	const cue = {
		id: "c",
		startMs: 0,
		endMs: 3000,
		text: "ένα δύο τρία",
		words: [
			{ text: "ένα", startMs: 0, endMs: 1000 },
			{ text: "δύο", startMs: 1000, endMs: 2000 },
			{ text: "τρία", startMs: 2000, endMs: 3000 },
		],
	};

	it("hides the words not yet said, each keeping its place", () => {
		const regions = captionCuesToTextRegions([cue], look({ build: true }), 9 / 16);
		expect(regions).toHaveLength(3);
		expect(regions[0].runs?.filter((run) => run.hide)).toHaveLength(2);
		expect(regions[2].runs?.filter((run) => run.hide)).toHaveLength(0);
		expect(new Set(regions.map((r) => r.content)).size).toBe(1);
	});

	it("lets the pill glide from the word before, and not on the first word", () => {
		const regions = captionCuesToTextRegions(
			[cue],
			look({ activeWordPill: "#ee6c0e", pillSlides: true }),
			9 / 16,
		);
		expect(regions[0].runs?.[0].pillFrom).toBeUndefined();
		expect(regions[1].runs?.[0].pillFrom).toEqual([0, 3]);
	});

	it("pops the word being said and colours those before and after it", () => {
		const regions = captionCuesToTextRegions(
			[cue],
			look({
				activeWordPop: 1.2,
				activeWordHold: 1.05,
				pastWordColor: "#ffff00",
				futureWordColor: "#888888",
			}),
			9 / 16,
		);
		const runs = regions[1].runs ?? [];
		expect(runs[0].color).toBe("#ffff00");
		expect(runs[1]).toMatchObject({ popPeak: 1.2, popHold: 1.05 });
		expect(runs[2].color).toBe("#888888");
	});

	it("carries a style's light through to the compositor, and an emoji in a box of its own", () => {
		const fx = { glow: { colors: ["#ff0000"], em: 0.5, strength: 1 } };
		const regions = captionCuesToTextRegions(
			[{ ...cue, emoji: "🔥" }],
			look({ fx, twoLines: true }),
			9 / 16,
		);
		const [text, emoji] = regions;
		expect(text.fx).toEqual(fx);
		expect(text.content).toContain("\n");
		expect(emoji.content).toBe("🔥");
		expect(emoji.fx).toBeUndefined();
	});

	it("reads Claude's word instead of the longest", () => {
		const { emphasized } = layOutCaptionWords(
			["ένα", "δύο", "οτιδήποτε"],
			look({ emphasis: "big-word" }),
			Number.POSITIVE_INFINITY,
			1,
		);
		expect(emphasized).toBe(1);
	});

	it("lets a face push a phrase down below the chin", () => {
		const usual = look({ insetY: 24, fontSize: 60 });
		const [region] = captionCuesToTextRegions([cue], usual, 9 / 16, () => ({
			insetY: 12,
			scale: 1,
		}));
		const [plain] = captionCuesToTextRegions([cue], usual, 9 / 16);
		expect(region.position.y).toBeGreaterThan(plain.position.y);
	});
});
