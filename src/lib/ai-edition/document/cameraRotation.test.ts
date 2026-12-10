import { describe, expect, it } from "vitest";
import {
	type AxcutAsset,
	type AxcutClip,
	type AxcutDocument,
	type AxcutZoomRegion,
	axcutSchemaVersion,
	documentSchema,
} from "@/lib/ai-edition/schema";
import { getClipEditorSettings, getEditorSettings } from "../store/editorSettings";
import {
	clipRotations,
	type QuarterTurns,
	rotationOfPicture,
	turnedSize,
	withCameraRotation,
} from "./cameraRotation";

const CAMERA = {
	sourcePath: "/cam.mov",
	startMs: 0,
	offsetMs: 0,
	visible: true,
	width: 1920,
	height: 1080,
};

/** A screen take with its camera file beside it. */
const screenTake = (id = "s1", camera: Partial<typeof CAMERA> = {}): AxcutAsset => ({
	kind: "video",
	id,
	label: id,
	originalPath: `/${id}.mp4`,
	cameraTrack: { ...CAMERA, sourcePath: `/${id}-cam.mov`, ...camera },
	video: { codec: "unknown", width: 2560, height: 1440, fps: 0 },
});

/** A talking head: its own picture is the camera (`mainTakeIsCamera`). */
const head = (id = "h1"): AxcutAsset => ({
	kind: "video",
	id,
	label: id,
	originalPath: `/${id}.mov`,
	cameraTrack: null,
	face: { x: 0.4, y: 0.3 },
	faceTrack: [{ t: 0, x: 0.4, y: 0.3 }],
	video: { codec: "unknown", width: 1920, height: 1080, fps: 0 },
});

function clip(id: string, assetId: string, look?: Record<string, unknown>): AxcutClip {
	return {
		id,
		assetId,
		sourceStartSec: 0,
		sourceEndSec: 5,
		timelineStartSec: 0,
		timelineEndSec: 5,
		wordRefs: [],
		origin: "user",
		reason: "",
		...(look ? { look } : {}),
	};
}

function zoom(id: string, startMs: number, extra: Partial<AxcutZoomRegion> = {}): AxcutZoomRegion {
	return {
		id,
		startMs,
		endMs: startMs + 1000,
		depth: 3,
		focus: { cx: 0.5, cy: 0.4 },
		...extra,
	} as AxcutZoomRegion;
}

function doc(
	assets: AxcutAsset[],
	clips: AxcutClip[],
	options: { editor?: Record<string, unknown>; cameraZooms?: AxcutZoomRegion[] } = {},
): AxcutDocument {
	return {
		schemaVersion: axcutSchemaVersion,
		project: {
			id: "p",
			title: "T",
			createdAt: "2026-11-23T10:00:00Z",
			updatedAt: "2026-11-23T10:00:00Z",
			primaryAssetId: assets[0]?.id ?? "s1",
		},
		assets,
		transcript: null,
		transcripts: [],
		timeline: {
			clips,
			gaps: [],
			trimRanges: [],
			muteRanges: [],
			speedRanges: [],
			captionRanges: [],
		},
		annotations: [],
		zoomRanges: [],
		cameraZoomRanges: options.cameraZooms ?? [],
		audioTracks: [],
		legacyEditor: options.editor ?? null,
	};
}

const CROP = { x: 0.2, y: 0.1, width: 0.6, height: 0.6 };
const IDENTITY_CROP = { x: 0, y: 0, width: 1, height: 1 };

const assetOf = (document: AxcutDocument, id: string) => {
	const found = document.assets.find((asset) => asset.id === id);
	if (!found) throw new Error(`no asset ${id}`);
	return found;
};

describe("turnedSize", () => {
	it("swaps the sides for a quarter turn either way and leaves a half turn alone", () => {
		const size = { width: 1920, height: 1080 };
		expect(turnedSize(size, 0)).toEqual({ width: 1920, height: 1080 });
		expect(turnedSize(size, 90)).toEqual({ width: 1080, height: 1920 });
		expect(turnedSize(size, 180)).toEqual({ width: 1920, height: 1080 });
		expect(turnedSize(size, 270)).toEqual({ width: 1080, height: 1920 });
		expect(size).toEqual({ width: 1920, height: 1080 });
	});
});

describe("rotationOfPicture", () => {
	it("is 0 where nothing is stored, and reads each picture from its own field", () => {
		const bare = screenTake();
		expect(rotationOfPicture(bare, "camera")).toBe(0);
		expect(rotationOfPicture(bare, "main")).toBe(0);
		const turned: AxcutAsset = {
			...bare,
			cameraTrack: bare.cameraTrack && { ...bare.cameraTrack, rotation: 90 },
			video: bare.video && { ...bare.video, rotation: 270 },
		};
		expect(rotationOfPicture(turned, "camera")).toBe(90);
		expect(rotationOfPicture(turned, "main")).toBe(270);
		expect(rotationOfPicture({ ...bare, cameraTrack: null, video: undefined }, "camera")).toBe(0);
	});
});

describe("clipRotations", () => {
	it("names a turn only where there is one: the camera file's and the take's own picture", () => {
		const plain = screenTake();
		expect(clipRotations(plain)).toEqual({});
		const turned: AxcutAsset = {
			...plain,
			cameraTrack: plain.cameraTrack && { ...plain.cameraTrack, rotation: 90 },
			video: plain.video && { ...plain.video, rotation: 180 },
		};
		expect(clipRotations(turned)).toEqual({ webcamRotation: 90, screenRotation: 180 });
		expect(clipRotations(undefined)).toEqual({});
	});
});

describe("withCameraRotation: the camera file of a screen take", () => {
	const base = () => doc([screenTake()], [clip("c1", "s1")]);

	it("0 to 90 turns the stored size with the picture and records the turn", () => {
		const next = withCameraRotation(base(), "s1", "camera", 90);
		expect(assetOf(next, "s1").cameraTrack).toMatchObject({
			rotation: 90,
			width: 1080,
			height: 1920,
		});
		// The screen is not the camera: its size and turn stay.
		expect(assetOf(next, "s1").video).toEqual({
			codec: "unknown",
			width: 2560,
			height: 1440,
			fps: 0,
		});
	});

	it("90 to 180 turns the size back, since a half turn keeps the shape", () => {
		const quarter = withCameraRotation(base(), "s1", "camera", 90);
		const half = withCameraRotation(quarter, "s1", "camera", 180);
		expect(assetOf(half, "s1").cameraTrack).toMatchObject({
			rotation: 180,
			width: 1920,
			height: 1080,
		});
	});

	it("goes by the change, so every route back to 0 restores the file's own size", () => {
		for (const via of [90, 180, 270] as QuarterTurns[]) {
			const there = withCameraRotation(base(), "s1", "camera", via);
			const back = withCameraRotation(there, "s1", "camera", 0);
			const track = assetOf(back, "s1").cameraTrack;
			expect(track).toMatchObject({ width: 1920, height: 1080 });
			expect(rotationOfPicture(assetOf(back, "s1"), "camera")).toBe(0);
			// Nothing stored for a camera that is not turned: the same document as before.
			expect(track && "rotation" in track).toBe(false);
		}
	});

	it("keeps a size that is not stored yet as it is, and still records the turn", () => {
		const unprobed = doc(
			[screenTake("s1", { width: undefined, height: undefined })],
			[clip("c1", "s1")],
		);
		const next = withCameraRotation(unprobed, "s1", "camera", 90);
		const track = assetOf(next, "s1").cameraTrack;
		expect(track?.rotation).toBe(90);
		expect(track?.width).toBeUndefined();
		expect(track?.height).toBeUndefined();
	});

	it("does nothing for a camera that is not there, an unknown asset or the turn it already has", () => {
		const noCamera = doc([{ ...screenTake(), cameraTrack: null }], [clip("c1", "s1")]);
		expect(withCameraRotation(noCamera, "s1", "camera", 90)).toBe(noCamera);
		const document = base();
		expect(withCameraRotation(document, "missing", "camera", 90)).toBe(document);
		expect(withCameraRotation(document, "s1", "camera", 0)).toBe(document);
		expect(withCameraRotation(document, "s1", "camera", 45 as QuarterTurns)).toBe(document);
	});

	it("applying the same value twice changes nothing the second time", () => {
		const once = withCameraRotation(base(), "s1", "camera", 90);
		const twice = withCameraRotation(once, "s1", "camera", 90);
		expect(twice).toBe(once);
	});

	it("two assets keep their own rotations", () => {
		const two = doc(
			[screenTake("s1"), screenTake("s2")],
			[clip("c1", "s1"), { ...clip("c2", "s2"), timelineStartSec: 5, timelineEndSec: 10 }],
		);
		const next = withCameraRotation(
			withCameraRotation(two, "s1", "camera", 90),
			"s2",
			"camera",
			270,
		);
		expect(rotationOfPicture(assetOf(next, "s1"), "camera")).toBe(90);
		expect(rotationOfPicture(assetOf(next, "s2"), "camera")).toBe(270);
		const again = withCameraRotation(next, "s1", "camera", 0);
		expect(rotationOfPicture(assetOf(again, "s1"), "camera")).toBe(0);
		expect(rotationOfPicture(assetOf(again, "s2"), "camera")).toBe(270);
		expect(assetOf(again, "s2").cameraTrack).toMatchObject({ width: 1080, height: 1920 });
	});

	it("does not change the document it was given", () => {
		const document = base();
		const before = structuredClone(document);
		withCameraRotation(document, "s1", "camera", 90);
		expect(document).toEqual(before);
	});

	it("gives a document the schema still accepts, and an old one loads with no turn", () => {
		const next = withCameraRotation(base(), "s1", "camera", 90);
		const reread = documentSchema.parse(JSON.parse(JSON.stringify(next)));
		expect(rotationOfPicture(assetOf(reread, "s1"), "camera")).toBe(90);
		expect(assetOf(reread, "s1").cameraTrack).toMatchObject({ width: 1080, height: 1920 });
		const old = documentSchema.parse(JSON.parse(JSON.stringify(base())));
		expect(rotationOfPicture(assetOf(old, "s1"), "camera")).toBe(0);
		expect(() =>
			documentSchema.parse({
				...JSON.parse(JSON.stringify(base())),
				assets: [{ ...assetOf(base(), "s1"), cameraTrack: { ...CAMERA, rotation: 45 } }],
			}),
		).toThrow();
	});
});

describe("withCameraRotation: what the old turn made meaningless", () => {
	const lookWith = { webcamCropRegion: CROP, webcamCropPan: { x: 0.3, y: 0.9 } };

	it("puts a camera crop, its pan and a manual zoom focus back, and keeps the face", () => {
		const asset: AxcutAsset = {
			...screenTake(),
			face: { x: 0.4, y: 0.3 },
			faceTrack: [{ t: 0, x: 0.4, y: 0.3 }],
		};
		const document = doc(
			[asset],
			[clip("c1", "s1", { ...lookWith, webcamCoverPan: { x: 1, y: 0 } })],
			{
				cameraZooms: [zoom("z1", 1000, { focus: { cx: 0.9, cy: 0.9 }, focusMode: "manual" })],
			},
		);
		const own = getClipEditorSettings(document, document.timeline.clips[0]);
		expect(own.webcamCropRegion.width).toBeCloseTo(0.6);
		expect(own.webcamCoverPan).toEqual({ x: 1, y: 0 });

		const next = withCameraRotation(document, "s1", "camera", 90);
		const after = getClipEditorSettings(next, next.timeline.clips[0]);
		expect(after.webcamCropRegion).toEqual(IDENTITY_CROP);
		expect(after.webcamCropPan).toEqual({ x: 0.5, y: 0.5 });
		expect(after.webcamCoverPan).toBeNull();
		expect(next.cameraZoomRanges[0]).toMatchObject({
			focus: { cx: 0.5, cy: 0.4 },
			focusMode: "auto",
		});
		const next1 = assetOf(next, "s1");
		expect(next1.face).toEqual({ x: 0.4, y: 0.3 });
		expect(next1.faceTrack).toBeUndefined();
	});

	it("resets a project-wide crop for this asset's clips only, not for another camera's", () => {
		// One clip, one asset: the controls wrote to the project, not to a look.
		const projectWide = { webcamCropRegion: CROP, webcamCropPan: { x: 0.3, y: 0.9 } };
		const two = doc(
			[screenTake("s1"), screenTake("s2")],
			[clip("c1", "s1"), { ...clip("c2", "s2"), timelineStartSec: 5, timelineEndSec: 10 }],
			{ editor: projectWide },
		);
		const next = withCameraRotation(two, "s1", "camera", 90);
		const [first, second] = next.timeline.clips;
		const mine = getClipEditorSettings(next, first);
		expect(mine.webcamCropRegion).toEqual(IDENTITY_CROP);
		expect(mine.webcamCropPan).toEqual({ x: 0.5, y: 0.5 });
		const theirs = getClipEditorSettings(next, second);
		expect(theirs.webcamCropRegion.width).toBeCloseTo(0.6);
		expect(theirs.webcamCropPan).toEqual({ x: 0.3, y: 0.9 });
		// The project's own values are for the project: untouched.
		expect(getEditorSettings(next).webcamCropRegion.width).toBeCloseTo(0.6);
	});

	it("resets every clip of the asset, split halves included, and leaves another asset's clips", () => {
		const second = { ...clip("c2", "s1"), timelineStartSec: 5, timelineEndSec: 10 };
		const other = { ...clip("c3", "s2", lookWith), timelineStartSec: 10, timelineEndSec: 15 };
		const document = doc(
			[screenTake("s1"), screenTake("s2")],
			[clip("c1", "s1", lookWith), second, other],
		);
		const next = withCameraRotation(document, "s1", "camera", 180);
		for (const id of ["c1", "c2"]) {
			const found = next.timeline.clips.find((c) => c.id === id);
			expect(getClipEditorSettings(next, found).webcamCropRegion).toEqual(IDENTITY_CROP);
		}
		const kept = next.timeline.clips.find((c) => c.id === "c3");
		expect(kept).toBe(document.timeline.clips[2]);
	});

	it("gives a clip a look that says default where the project's own crop is not, and none where it is", () => {
		const own = { webcamCropRegion: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 } };
		// The project crops, and another camera's clip is on the timeline, so the project's crop is
		// not this camera's alone. This asset's clips: one crops differently, one inherits.
		const document = doc(
			[screenTake("s1"), screenTake("s2")],
			[
				clip("c1", "s1", own),
				{ ...clip("c2", "s1"), timelineStartSec: 5, timelineEndSec: 10 },
				{ ...clip("c3", "s2"), timelineStartSec: 10, timelineEndSec: 15 },
			],
			{ editor: { webcamCropRegion: CROP } },
		);
		const next = withCameraRotation(document, "s1", "camera", 90);
		for (const found of next.timeline.clips.slice(0, 2)) {
			expect(getClipEditorSettings(next, found).webcamCropRegion).toEqual(IDENTITY_CROP);
		}
		// The pan the project's crop implies is off centre too, so that is said as well.
		expect(next.timeline.clips[0].look).toEqual({
			webcamCropRegion: IDENTITY_CROP,
			webcamCropPan: { x: 0.5, y: 0.5 },
		});
		// The project's own value is not this camera's alone, and stays; so does the other's clip.
		expect(next.legacyEditor).toBe(document.legacyEditor);
		expect(next.timeline.clips[2]).toBe(document.timeline.clips[2]);

		// With nothing at project level, the same reset leaves the clip with no look of its own.
		const plain = doc([screenTake("s1")], [clip("c1", "s1", own)]);
		expect(withCameraRotation(plain, "s1", "camera", 90).timeline.clips[0].look).toBeUndefined();
	});

	it("resets the project's own framing when every clip on the timeline is this asset's", () => {
		// A project of one clip keeps what its controls write at project level. Nothing else shares
		// it, so a clip added afterwards (a new insert, a split) must not inherit the old framing.
		const projectWide = {
			webcamCropRegion: CROP,
			webcamCropPan: { x: 0.3, y: 0.9 },
			webcamCoverPan: { x: 1, y: 0 },
			webcamMirrored: true,
		};
		const document = doc([screenTake("s1")], [clip("c1", "s1")], { editor: projectWide });
		const next = withCameraRotation(document, "s1", "camera", 90);
		const settings = getEditorSettings(next);
		expect(settings.webcamCropRegion).toEqual(IDENTITY_CROP);
		expect(settings.webcamCropPan).toEqual({ x: 0.5, y: 0.5 });
		expect(settings.webcamCoverPan).toBeNull();
		// Only the framing: the project's other settings stay.
		expect(settings.webcamMirrored).toBe(true);
		const later = { ...clip("c9", "s1"), timelineStartSec: 5, timelineEndSec: 10 };
		const grown: AxcutDocument = {
			...next,
			timeline: { ...next.timeline, clips: [...next.timeline.clips, later] },
		};
		for (const found of grown.timeline.clips) {
			expect(getClipEditorSettings(grown, found).webcamCropRegion).toEqual(IDENTITY_CROP);
			expect(found.look).toBeUndefined();
		}
	});

	it("resets a project-level cut for a take that is its own camera, when it is the only asset", () => {
		const document = doc([head()], [clip("c1", "h1")], {
			editor: { fillPosition: { x: 0.9, y: 0.2 } },
		});
		const next = withCameraRotation(document, "h1", "main", 90);
		expect(getEditorSettings(next).fillPosition).toBeNull();
		expect(next.timeline.clips[0]).toBe(document.timeline.clips[0]);
	});

	it("keeps a clip's other looks when it takes the framing off", () => {
		const document = doc(
			[screenTake()],
			[clip("c1", "s1", { webcamCropRegion: CROP, webcamMirrored: true })],
		);
		const next = withCameraRotation(document, "s1", "camera", 90);
		expect(next.timeline.clips[0].look).toEqual({ webcamMirrored: true });
	});

	it("does not leave a look behind where there was nothing to reset", () => {
		const document = doc([screenTake()], [clip("c1", "s1")]);
		const next = withCameraRotation(document, "s1", "camera", 90);
		expect(next.timeline.clips[0]).toBe(document.timeline.clips[0]);
		expect(next.legacyEditor).toBe(document.legacyEditor);
	});

	it("resets the focus of this asset's camera zooms only, and only where one was placed", () => {
		const document = doc(
			[screenTake("s1"), screenTake("s2")],
			[clip("c1", "s1"), { ...clip("c2", "s2"), timelineStartSec: 5, timelineEndSec: 10 }],
			{
				cameraZooms: [
					zoom("mine-manual", 1000, { focus: { cx: 0.9, cy: 0.1 }, focusMode: "manual" }),
					zoom("mine-unset", 2000, { focus: { cx: 0.1, cy: 0.1 } }),
					zoom("mine-default", 3000, { focusMode: "auto" }),
					zoom("theirs", 6000, { focus: { cx: 0.9, cy: 0.9 }, focusMode: "manual" }),
				],
			},
		);
		const next = withCameraRotation(document, "s1", "camera", 90);
		const byId = (id: string) => next.cameraZoomRanges.find((z) => z.id === id);
		expect(byId("mine-manual")).toMatchObject({ focus: { cx: 0.5, cy: 0.4 }, focusMode: "auto" });
		expect(byId("mine-unset")).toMatchObject({ focus: { cx: 0.5, cy: 0.4 }, focusMode: "auto" });
		expect(byId("mine-default")).toBe(document.cameraZoomRanges[2]);
		expect(byId("theirs")).toBe(document.cameraZoomRanges[3]);
		// Everything else on the zoom stays.
		expect(byId("mine-manual")).toMatchObject({ depth: 3, startMs: 1000, endMs: 2000 });
	});

	it("goes through the clip an anchored zoom names, not through its time", () => {
		// The zoom's ruler time falls on s2's clip, but its anchor is s1's clip.
		const anchored = zoom("anchored", 6000, {
			focus: { cx: 0.9, cy: 0.9 },
			focusMode: "manual",
			clipId: "c1",
		} as Partial<AxcutZoomRegion>);
		const document = doc(
			[screenTake("s1"), screenTake("s2")],
			[clip("c1", "s1"), { ...clip("c2", "s2"), timelineStartSec: 5, timelineEndSec: 10 }],
			{ cameraZooms: [anchored] },
		);
		const next = withCameraRotation(document, "s1", "camera", 90);
		expect(next.cameraZoomRanges[0]).toMatchObject({ focus: { cx: 0.5, cy: 0.4 } });
	});
});

describe("withCameraRotation: a take that is its own camera", () => {
	const base = () => doc([head()], [clip("c1", "h1")]);

	it("turns the take's own picture, not a camera file it does not have", () => {
		const next = withCameraRotation(base(), "h1", "main", 90);
		expect(assetOf(next, "h1").video).toMatchObject({ rotation: 90, width: 1080, height: 1920 });
		expect(assetOf(next, "h1").cameraTrack).toBeNull();
		expect(rotationOfPicture(assetOf(next, "h1"), "main")).toBe(90);
		expect(rotationOfPicture(assetOf(next, "h1"), "camera")).toBe(0);
		// Asking for the camera of a take that has none is nothing to turn.
		const document = base();
		expect(withCameraRotation(document, "h1", "camera", 90)).toBe(document);
	});

	it("puts the take's own framing back (its cut and its crop), clears the track and turns the face", () => {
		const document = doc(
			[head()],
			[
				{
					...clip("c1", "h1", { fillPosition: { x: 0.9, y: 0.2 } }),
					cropRegion: { x: 0.1, y: 0.1, width: 0.5, height: 0.5 },
				},
			],
			{
				cameraZooms: [zoom("z1", 1000, { focus: { cx: 0.9, cy: 0.9 }, focusMode: "manual" })],
			},
		);
		const next = withCameraRotation(document, "h1", "main", 270);
		const found = next.timeline.clips[0];
		expect(getClipEditorSettings(next, found).fillPosition).toBeNull();
		expect(found.cropRegion).toBeUndefined();
		expect(next.cameraZoomRanges[0]).toMatchObject({ focus: { cx: 0.5, cy: 0.4 } });
		// The eye line turns with the picture (270: (x, y) -> (y, 1 - x)).
		const face = assetOf(next, "h1").face;
		expect(face?.x).toBeCloseTo(0.3, 10);
		expect(face?.y).toBeCloseTo(0.6, 10);
		expect(assetOf(next, "h1").faceTrack).toBeUndefined();
	});

	describe("the eye line turns with the picture", () => {
		const faced = (face: AxcutAsset["face"], video = head().video) =>
			doc([{ ...head(), face, video }], [clip("c1", "h1")]);
		const turn = (document: AxcutDocument, rotation: QuarterTurns) =>
			withCameraRotation(document, "h1", "main", rotation);
		const faceOf = (document: AxcutDocument) => assetOf(document, "h1").face;

		it("moves the point by the turn: 90, 180 and 270 clockwise", () => {
			const start = faced({ x: 0.2, y: 0.3 });
			const at90 = faceOf(turn(start, 90));
			expect(at90?.x).toBeCloseTo(0.7, 10);
			expect(at90?.y).toBeCloseTo(0.2, 10);
			const at180 = faceOf(turn(start, 180));
			expect(at180?.x).toBeCloseTo(0.8, 10);
			expect(at180?.y).toBeCloseTo(0.7, 10);
			const at270 = faceOf(turn(start, 270));
			expect(at270?.x).toBeCloseTo(0.3, 10);
			expect(at270?.y).toBeCloseTo(0.8, 10);
		});

		it("goes by the change: 90 then back to 0 (a 270) gives the face it had, height included", () => {
			const start = faced({ x: 0.2, y: 0.3, h: 0.25 });
			const back = faceOf(turn(turn(start, 90), 0));
			expect(back?.x).toBeCloseTo(0.2, 10);
			expect(back?.y).toBeCloseTo(0.3, 10);
			expect(back?.h).toBeCloseTo(0.25, 10);
		});

		it("is itself after two half turns", () => {
			const start = faced({ x: 0.2, y: 0.3, h: 0.25 });
			const twice = faceOf(turn(turn(start, 180), 0));
			expect(twice?.x).toBeCloseTo(0.2, 10);
			expect(twice?.y).toBeCloseTo(0.3, 10);
			expect(twice?.h).toBe(0.25);
		});

		// `h` is the face's height over the picture's. A quarter turn makes the old picture's width
		// its height: the face keeps its size in pixels (taken as about as wide as it is tall).
		it("keeps the face's size in pixels across a quarter turn, and drops it where the size is unknown", () => {
			const start = faced({ x: 0.5, y: 0.3, h: 0.2 });
			// 1920x1080 turned is 1080x1920: 0.2 of 1080 is 216 px, 0.1125 of 1920.
			expect(faceOf(turn(start, 90))?.h).toBeCloseTo(0.1125, 10);
			expect(faceOf(turn(start, 180))?.h).toBe(0.2);
			const unprobed = faced(
				{ x: 0.5, y: 0.3, h: 0.2 },
				{ codec: "unknown", width: 0, height: 0, fps: 0 },
			);
			expect(faceOf(turn(unprobed, 90))).toEqual({ x: 0.7, y: 0.5 });
		});

		it("never makes the face taller than the picture", () => {
			// 0.5 of a 1920-high portrait picture is 960 px, more than the 1080 px landscape one is
			// high once turned: kept at the whole height.
			const portrait = faced(
				{ x: 0.5, y: 0.3, h: 0.5 },
				{ codec: "unknown", width: 1080, height: 1920, fps: 0 },
			);
			expect(faceOf(turn(portrait, 90))?.h).toBeLessThanOrEqual(1);
			expect(
				faceOf(
					turn(
						faced(
							{ x: 0.5, y: 0.3, h: 0.9 },
							{ codec: "unknown", width: 1080, height: 1920, fps: 0 },
						),
						90,
					),
				)?.h,
			).toBe(1);
		});

		it("leaves null (looked, no face) null and absent absent", () => {
			expect(faceOf(turn(faced(null), 90))).toBeNull();
			const webm = doc(
				[{ ...head(), originalPath: "/h1.webm", face: undefined, faceTrack: undefined }],
				[clip("c1", "h1")],
			);
			const next = withCameraRotation(webm, "h1", "main", 90, { recordedAsCamera: true });
			expect(rotationOfPicture(assetOf(next, "h1"), "main")).toBe(90);
			expect(assetOf(next, "h1").face).toBeUndefined();
		});

		it("is the take's own picture's: turning a camera file beside a screen take leaves it", () => {
			const screen = doc([{ ...screenTake(), face: { x: 0.2, y: 0.3 } }], [clip("c1", "s1")]);
			const next = withCameraRotation(screen, "s1", "camera", 90);
			expect(assetOf(next, "s1").face).toEqual({ x: 0.2, y: 0.3 });
		});
	});

	it("stores the turn when the take's size is not known yet, and its size stays unknown", () => {
		const unprobed = doc([{ ...head(), video: undefined }], [clip("c1", "h1")]);
		const next = withCameraRotation(unprobed, "h1", "main", 90);
		expect(assetOf(next, "h1").video).toMatchObject({ rotation: 90, width: 0, height: 0 });
		const back = withCameraRotation(next, "h1", "main", 0);
		expect(rotationOfPicture(assetOf(back, "h1"), "main")).toBe(0);
	});

	it("turns the picture of a take the recorder says is its camera, though nothing in the document says so yet", () => {
		// A browser-recorded camera take has no face looked for and no recording-N.mov name at the
		// moment it is linked; the recorder knows.
		const webm = { ...head(), originalPath: "/h1.webm", face: undefined, faceTrack: undefined };
		const document = doc([webm], [clip("c1", "h1")]);
		expect(withCameraRotation(document, "h1", "main", 90)).toBe(document);
		const next = withCameraRotation(document, "h1", "main", 90, { recordedAsCamera: true });
		expect(rotationOfPicture(assetOf(next, "h1"), "main")).toBe(90);
		// A screen take with a camera file beside it is still no camera of its own.
		const screen = doc([screenTake()], [clip("c1", "s1")]);
		expect(withCameraRotation(screen, "s1", "main", 90, { recordedAsCamera: true })).toBe(screen);
	});

	it("refuses to turn the picture of a screen take: what is authored on it is in its old orientation", () => {
		// Screen zoom focus, the pointer track and blur annotations are in the screen's own space.
		const document = doc([screenTake()], [clip("c1", "s1", { webcamCropRegion: CROP })], {
			cameraZooms: [zoom("z1", 1000, { focus: { cx: 0.9, cy: 0.9 }, focusMode: "manual" })],
		});
		expect(withCameraRotation(document, "s1", "main", 90)).toBe(document);
		// Its camera file is a separate picture, and still turns.
		expect(
			rotationOfPicture(assetOf(withCameraRotation(document, "s1", "camera", 90), "s1"), "camera"),
		).toBe(90);
	});
});
