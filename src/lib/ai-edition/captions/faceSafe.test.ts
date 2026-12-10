import { describe, expect, it } from "vitest";
import { builtInLook } from "../looks/catalog";
import { fixtureDocument } from "../looks/lookDocument.testutil";
import { withLook } from "../looks/project";
import type { AxcutDocument, AxcutZoomRegion } from "../schema";
import { CAPTION_FLOOR_INSET, captionFaceGuard, captionFloorFor, placeUnderChin } from "./faceSafe";
import { getCaptionSettings } from "./settings";

describe("placeUnderChin", () => {
	it("leaves a caption that is already under the chin where it is", () => {
		expect(placeUnderChin(24, 12, 50, 42)).toEqual({ insetY: 24, scale: 1 });
	});

	it("brings it down just under the chin when a zoom lowers the face", () => {
		const place = placeUnderChin(24, 12, 72, 62);
		expect(place.scale).toBe(1);
		expect(100 - place.insetY - 12).toBeGreaterThanOrEqual(72);
		expect(place.insetY).toBeGreaterThanOrEqual(CAPTION_FLOOR_INSET);
	});

	it("never goes below the floor, and shrinks rather than cover the mouth", () => {
		const place = placeUnderChin(24, 16, 92, 76);
		expect(place.insetY).toBe(CAPTION_FLOOR_INSET);
		expect(place.scale).toBeLessThan(1);
		expect(100 - place.insetY - 16 * place.scale).toBeGreaterThanOrEqual(76);
	});

	it("never raises a caption the user put low", () => {
		expect(placeUnderChin(8, 10, 60, 50).insetY).toBe(8);
	});
});

describe("captionFaceGuard on a talking head", () => {
	// A portrait talking head in a portrait frame: the frame shows its whole height before a zoom.
	const headDoc = (
		cameraZoomRanges: Partial<AxcutZoomRegion>[],
		asset: Record<string, unknown> = {},
	): AxcutDocument =>
		({
			assets: [
				{
					id: "h",
					kind: "video",
					originalPath: "/tmp/recording-1.mov",
					video: { width: 1080, height: 1920 },
					face: { x: 0.5, y: 0.35, h: 0.3 },
					...asset,
				},
			],
			timeline: {
				clips: [
					{ id: "c", assetId: "h", sourceStartSec: 0, timelineStartSec: 0, timelineEndSec: 10 },
				],
			},
			zoomRanges: [],
			cameraZoomRanges: cameraZoomRanges.map((z, i) => ({
				id: `cz${i}`,
				startMs: 1000,
				endMs: 5000,
				depth: 1,
				customScale: 2.5,
				focus: { cx: 0.5, cy: 0.35 },
				...z,
			})),
		}) as unknown as AxcutDocument;
	const place = (document: AxcutDocument) =>
		captionFaceGuard(document, 9 / 16)?.(2000, 3000, 24, 12);

	it("reads the camera lane: a punch-in there brings the caption down off the mouth", () => {
		expect(place(headDoc([]))).toEqual({ insetY: 24, scale: 1 });
		const punched = place(headDoc([{ focusMode: "manual" }]));
		expect(punched).not.toEqual({ insetY: 24, scale: 1 });
		expect(punched?.insetY).toBe(CAPTION_FLOOR_INSET);
	});

	it("centres an Auto camera zoom on the face, not on its stored point", () => {
		// The stored point is low in the picture (a click, say); Auto looks at the face.
		const auto = place(headDoc([{ focusMode: "auto", focus: { cx: 0.5, cy: 0.8 } }]));
		const onTheFace = place(headDoc([{ focusMode: "manual", focus: { cx: 0.5, cy: 0.35 } }]));
		const onThePoint = place(headDoc([{ focusMode: "manual", focus: { cx: 0.5, cy: 0.8 } }]));
		expect(auto).toEqual(onTheFace);
		expect(auto).not.toEqual(onThePoint);
	});

	it("follows the face track at the phrase's second, under an Auto camera zoom", () => {
		const track = [
			{ t: 0, x: 0.5, y: 0.6, h: 0.2 },
			{ t: 10, x: 0.5, y: 0.6, h: 0.2 },
		];
		const tracked = place(headDoc([{ focusMode: "auto" }], { faceTrack: track }));
		const there = place(
			headDoc([{ focusMode: "manual", focus: { cx: 0.5, cy: 0.6 } }], {
				face: { x: 0.5, y: 0.6, h: 0.2 },
			}),
		);
		expect(tracked).toEqual(there);
		// Not the take's one face (0.35): the track's.
		expect(tracked).not.toEqual(place(headDoc([{ focusMode: "auto" }])));
	});
});

describe("placeUnderChin with a floor of its own", () => {
	it("stops at the floor it is given", () => {
		expect(placeUnderChin(37.5, 8, 80, 60, 25)).toEqual({ insetY: 25, scale: 1 });
	});

	it("shrinks to the smallest size when the face leaves no room above the floor", () => {
		expect(placeUnderChin(37.5, 20, 80, 60, 25)).toEqual({ insetY: 25, scale: 0.72 });
	});

	it("goes down to 11 with no floor given, as it always did", () => {
		expect(placeUnderChin(37.5, 20, 80, 60).insetY).toBe(11);
		expect(placeUnderChin(37.5, 20, 80, 60, CAPTION_FLOOR_INSET).insetY).toBe(11);
	});
});

describe("captionFloorFor", () => {
	it("is 11 for a project with no look", () => {
		expect(captionFloorFor({ safe: null })).toBe(11);
	});

	it("is the look's floor when the settings carry one", () => {
		expect(captionFloorFor({ safe: { columnPct: 66.67, floorInsetY: 25 } })).toBe(25);
	});
});

describe("the face guard's floor holds for the pill of Plain", () => {
	const plain = builtInLook("plain");
	if (!plain) throw new Error("no built-in look plain");
	const settings = getCaptionSettings(withLook(fixtureDocument(), plain), 9 / 16);
	/** Where the pill's bottom edge is on a 1920-high frame, for a block at this place. */
	const pillBottom = (place: { insetY: number; scale: number }) =>
		((100 - place.insetY) / 100) * 1920 + 0.38 * settings.fontSize * (1920 / 1080) * place.scale;

	it("keeps the pill at or above y 1440, however low the face is", () => {
		const place = placeUnderChin(37.5, 8, 95, 90, captionFloorFor(settings));
		expect(place.insetY).toBeGreaterThanOrEqual(captionFloorFor(settings));
		expect(pillBottom(place)).toBeLessThanOrEqual(1440.5);
	});

	it("did not, with the old floor of 11: the defect this floor mends", () => {
		const place = placeUnderChin(37.5, 8, 95, 90);
		expect(pillBottom(place)).toBeGreaterThan(1440.5);
	});
});

describe("captionFaceGuard with a floor", () => {
	// A face low in a 9:16 frame: its chin is at 91% of the picture, its mouth at 85.6%.
	const base = fixtureDocument();
	const doc = {
		...base,
		assets: base.assets.map((asset) => ({ ...asset, face: { x: 0.5, y: 0.7, h: 0.3 } })),
	};

	it("is null for a document with no face", () => {
		expect(captionFaceGuard(fixtureDocument(), 9 / 16, 25)).toBeNull();
	});

	it("brings the caption down to the floor it is given", () => {
		const guard = captionFaceGuard(doc, 9 / 16, 25);
		expect(guard?.(0, 1000, 37.5, 8).insetY).toBe(25);
	});

	it("brings it down to 11 when no floor is given", () => {
		const guard = captionFaceGuard(doc, 9 / 16);
		expect(guard?.(0, 1000, 37.5, 8).insetY).toBe(11);
	});
});
