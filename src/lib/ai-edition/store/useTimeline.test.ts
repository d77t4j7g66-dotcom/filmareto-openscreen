// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordingHasCursor } from "@/components/ai-edition/recordedCursorTypes";
import { I18nProvider } from "@/contexts/I18nContext";
import { DEFAULT_TEXT_PLATE } from "../annotations/background";
import { fitTextBox } from "../annotations/placement";
import { graphic, graphicsDocument } from "../captions/graphics/graphicsDocument.testutil";
import { resolveAspectRatioValue } from "../document/outputFormat";
import { type RegionKind, readSpeedRegions } from "../document/timeline";
import { builtInLook } from "../looks/catalog";
import type { Look } from "../looks/model";
import { withLook } from "../looks/project";
import type { AxcutDocument, AxcutTranscript } from "../schema";
import { axcutSchemaVersion, parseDocumentFile } from "../schema";
import { coalesceRegionsForRuler } from "../timeline/timelineMap";
import { getEditorSettings } from "./editorSettings";
import { useProjectStore } from "./projectStore";
import { clearHistory, redo, undo } from "./undo";
import { future, past } from "./undoStack";
import { useTimeline } from "./useTimeline";

/**
 * `useTimeline` reads the locale — `addAnnotation` seeds a new region with the
 * translated default text — so it needs the provider. One helper rather than a
 * wrapper argument on every call site.
 */
const renderTimeline = () => renderHook(() => useTimeline(), { wrapper: I18nProvider });

const probeVideoDurationMock = vi.hoisted(() => vi.fn());
const probeVideoDimensionsMock = vi.hoisted(() =>
	vi.fn().mockResolvedValue({ width: 1920, height: 1080 }),
);
const probeAudioDurationMock = vi.hoisted(() => vi.fn().mockResolvedValue(null));
const toastErrorMock = vi.hoisted(() => vi.fn());
const toastWarningMock = vi.hoisted(() => vi.fn());
// Real implementation unless a test forces an answer (the backfill's timeout branch).
const waitForDocumentSavesMock = vi.hoisted(() => vi.fn());

vi.mock("./projectStore", async (importOriginal) => {
	const actual = await importOriginal<typeof import("./projectStore")>();
	waitForDocumentSavesMock.mockImplementation(actual.waitForDocumentSaves);
	return { ...actual, waitForDocumentSaves: waitForDocumentSavesMock };
});

vi.mock("sonner", () => ({
	toast: { error: toastErrorMock, warning: toastWarningMock, loading: vi.fn(), dismiss: vi.fn() },
}));

vi.mock("../timeline/duration", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../timeline/duration")>();
	return {
		...actual,
		probeVideoDuration: probeVideoDurationMock,
		probeVideoDimensions: probeVideoDimensionsMock,
		probeAudioDuration: probeAudioDurationMock,
	};
});

const bridgeMocks = vi.hoisted(() => ({
	get: vi.fn(),
	create: vi.fn(),
	save: vi.fn(),
	addAsset: vi.fn(),
	removeAsset: vi.fn(),
	listProjects: vi.fn(),
}));

// Rejects unless a test says what the recording's pointer file holds: "not read yet" otherwise.
const cursorDataMock = vi.hoisted(() => vi.fn());

vi.mock("@/native/client", () => ({
	nativeBridgeClient: {
		cursor: { getRecordingData: cursorDataMock },
		aiEdition: {
			get: bridgeMocks.get,
			create: bridgeMocks.create,
			save: bridgeMocks.save,
			addAsset: bridgeMocks.addAsset,
			removeAsset: bridgeMocks.removeAsset,
			listProjects: bridgeMocks.listProjects,
		},
	},
}));

const sampleDoc: AxcutDocument = {
	// ponytail: the bridge contract after the migration hoist is the CURRENT version —
	// every load site (DocumentService, browserShim) runs `migrateRawDocumentToCurrent`
	// before returning, and the renderer's `parseDocument` is a pure current-version
	// validator. Test fixtures model the post-hoist contract, so they read the version
	// off `axcutSchemaVersion` instead of restating it.
	// Annotated `AxcutDocument` rather than left to inference: the document type
	// pins `schemaVersion` to the LITERAL 7 and `kind` to `"video"`, both of which
	// an unannotated object literal widens — and the annotation makes every
	// required field (`cameraTrack`) a compile error when it is missing instead of
	// a fixture that silently drifts from the schema.
	schemaVersion: axcutSchemaVersion,
	project: {
		id: "proj_test",
		title: "Test",
		createdAt: "2026-06-25T10:00:00.000Z",
		updatedAt: "2026-06-25T10:00:00.000Z",
		primaryAssetId: "asset_1",
	},
	assets: [
		{
			id: "asset_1",
			kind: "video",
			label: "screen.webm",
			originalPath: "/tmp/screen.webm",
			durationSec: 30,
			video: { codec: "unknown", width: 1920, height: 1080, fps: 0 },
			// No webcam was recorded alongside this screen capture.
			cameraTrack: null,
		},
	],
	transcript: null,
	transcripts: [],
	timeline: {
		clips: [
			{
				id: "clip_a",
				assetId: "asset_1",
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
	audioTracks: [],
	legacyEditor: null,
};

describe("useTimeline.insertClipAt background duration probe", () => {
	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		probeVideoDurationMock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: {
				...sampleDoc,
				assets: [
					...sampleDoc.assets,
					{
						id: "asset_2",
						kind: "video",
						label: "long.webm",
						originalPath: "/tmp/long.webm",
						durationSec: undefined,
						video: { codec: "unknown", width: 1920, height: 1080, fps: 0 },
						cameraTrack: null,
					},
				],
			},
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it("only resizes the probed clip and leaves earlier clips' positions untouched", async () => {
		// clip_a already sits at 0..10 (a "short clip"). Insert a second clip
		// for asset_2 after it — insertClipAt has no cached duration for
		// asset_2, so it lands at the 60s placeholder, then the background
		// probe (mocked here to resolve to a much shorter real duration)
		// corrects it. Regression test for the bug where the probe used to
		// shift EVERY sibling clip (including ones before it) by the delta
		// between the real and placeholder duration, corrupting their
		// positions and producing visual overlap.
		probeVideoDurationMock.mockResolvedValue(5);
		const { result } = renderTimeline();

		await act(async () => {
			await result.current.insertClipAt("asset_2", 1);
		});

		const clips = useProjectStore.getState().document?.timeline.clips;
		expect(clips).toHaveLength(2);
		const clipA = clips?.find((c) => c.id === "clip_a");
		const inserted = clips?.find((c) => c.assetId === "asset_2");
		expect(clipA).toMatchObject({ timelineStartSec: 0, timelineEndSec: 10 });
		expect(inserted).toMatchObject({
			sourceEndSec: 5,
			timelineStartSec: 10,
			timelineEndSec: 15,
		});
	});
});

describe("useTimeline.moveClip / duplicateClip (delegates to document/timeline.ts)", () => {
	const twoClipDoc: AxcutDocument = {
		...sampleDoc,
		timeline: {
			...sampleDoc.timeline,
			clips: [
				sampleDoc.timeline.clips[0],
				{
					id: "clip_b",
					assetId: "asset_1",
					// Does not continue where clip_a stops, on purpose: two clips of one recording
					// whose media timecodes meet are one clip, so a fixture like that would
					// collapse under any structural edit.
					sourceStartSec: 15,
					sourceEndSec: 25,
					timelineStartSec: 10,
					timelineEndSec: 20,
					wordRefs: [],
					origin: "user" as const,
					reason: "",
				},
			],
		},
	};

	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: twoClipDoc,
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it("moveClip reorders clips and persists the resequenced timeline", async () => {
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.moveClip("clip_a", 1);
		});
		const clips = useProjectStore.getState().document?.timeline.clips;
		expect(clips?.map((c) => c.id)).toEqual(["clip_b", "clip_a"]);
		expect(clips?.[0]).toMatchObject({ timelineStartSec: 0, timelineEndSec: 10 });
		expect(clips?.[1]).toMatchObject({ timelineStartSec: 10, timelineEndSec: 20 });
	});

	it("moveClip no-ops for an unknown clip id", async () => {
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.moveClip("clip_missing", 0);
		});
		expect(bridgeMocks.save).not.toHaveBeenCalled();
	});

	it("duplicateClip inserts a copy right after the original and selects it", async () => {
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.duplicateClip("clip_a");
		});
		const clips = useProjectStore.getState().document?.timeline.clips;
		expect(clips).toHaveLength(3);
		expect(clips?.[0].id).toBe("clip_a");
		expect(clips?.[2].id).toBe("clip_b");
		const copyId = clips?.[1].id;
		expect(copyId).toBeTruthy();
		expect(copyId).not.toBe("clip_a");
		expect(result.current.clipSelection).toBe(copyId);
	});

	it("duplicateClip no-ops for an unknown clip id", async () => {
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.duplicateClip("clip_missing");
		});
		expect(bridgeMocks.save).not.toHaveBeenCalled();
	});
});

describe("useTimeline backfills missing source dimensions on load", () => {
	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		probeVideoDimensionsMock.mockReset();
		probeVideoDimensionsMock.mockResolvedValue({ width: 1920, height: 1080 });
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	// The reported bug: a project saved with a duration but no probed `video` dims (nothing
	// re-probes it on open) drops that clip from everything reading asset.video — the ratio
	// picker's ORIGINAL list, the output resolution, the export badges.
	it("probes a used asset that has a duration but no video dims, and persists them", async () => {
		useProjectStore.setState({
			projectId: "proj_test",
			document: {
				...sampleDoc,
				assets: [{ ...sampleDoc.assets[0], video: undefined }],
			},
			revision: 1,
			status: "ready",
			error: null,
		});
		renderTimeline();
		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(1));
		expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(1);
		const saved = useProjectStore.getState().document?.assets.find((a) => a.id === "asset_1");
		expect(saved?.video).toMatchObject({ width: 1920, height: 1080 });
	});

	// A fresh recording: the document is rewritten (duration, camera link, auto-zoom) while
	// the probe is still out. That re-render used to cancel the probe's write for good.
	it("still persists probed dims when the document changes while the probe is running", async () => {
		let resolveProbe!: (dims: { width: number; height: number }) => void;
		probeVideoDimensionsMock.mockReturnValue(
			new Promise((resolve) => {
				resolveProbe = resolve;
			}),
		);
		const unprobed = { ...sampleDoc, assets: [{ ...sampleDoc.assets[0], video: undefined }] };
		useProjectStore.setState({
			projectId: "proj_test",
			document: unprobed,
			revision: 1,
			status: "ready",
			error: null,
		});
		renderTimeline();
		await waitFor(() => expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(1));
		act(() => {
			useProjectStore.setState({ document: { ...unprobed, zoomRanges: [] }, revision: 2 });
		});
		await act(async () => {
			resolveProbe({ width: 1080, height: 1920 });
		});
		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(1));
		const saved = useProjectStore.getState().document?.assets.find((a) => a.id === "asset_1");
		expect(saved?.video).toMatchObject({ width: 1080, height: 1920 });
	});

	// The fresh-recording auto-zooms are saved while the probe is out. The store only takes
	// them once that save returns, so a backfill built on the store before then erased them.
	it("keeps a save that is still in flight when the probe resolves", async () => {
		let resolveProbe!: (dims: { width: number; height: number }) => void;
		probeVideoDimensionsMock.mockReturnValue(
			new Promise((resolve) => {
				resolveProbe = resolve;
			}),
		);
		const unprobed = { ...sampleDoc, assets: [{ ...sampleDoc.assets[0], video: undefined }] };
		useProjectStore.setState({
			projectId: "proj_test",
			document: unprobed,
			revision: 1,
			status: "ready",
			error: null,
		});
		renderTimeline();
		await waitFor(() => expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(1));

		let releaseZoomSave!: () => void;
		const zoomSaveGate = new Promise<void>((resolve) => {
			releaseZoomSave = resolve;
		});
		bridgeMocks.save.mockImplementationOnce(async (doc: typeof sampleDoc) => {
			await zoomSaveGate;
			return { success: true, document: doc };
		});
		const zoomed = {
			...unprobed,
			zoomRanges: [
				{ id: "zoom_1", startMs: 0, endMs: 1000, depth: 3, focus: { cx: 0.5, cy: 0.5 } },
			],
		} as AxcutDocument;
		let zoomSave!: Promise<boolean>;
		act(() => {
			zoomSave = useProjectStore.getState().saveDocument(zoomed, { history: true });
		});
		await act(async () => {
			resolveProbe({ width: 1080, height: 1920 });
			await new Promise((r) => setTimeout(r, 0));
		});
		await act(async () => {
			releaseZoomSave();
			await zoomSave;
		});

		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(2));
		await waitFor(() => {
			const doc = useProjectStore.getState().document;
			expect(doc?.zoomRanges).toHaveLength(1);
			expect(doc?.assets.find((a) => a.id === "asset_1")?.video).toMatchObject({
				width: 1080,
				height: 1920,
			});
		});
	});

	// A wait that times out says nothing about what landed, so the backfill writes nothing.
	// It must not leave the asset marked attempted either, or no later run ever probes it.
	it("probes again on the next document change after the save wait timed out", async () => {
		waitForDocumentSavesMock.mockResolvedValueOnce("timeout");
		const unprobed = { ...sampleDoc, assets: [{ ...sampleDoc.assets[0], video: undefined }] };
		useProjectStore.setState({
			projectId: "proj_test",
			document: unprobed,
			revision: 1,
			status: "ready",
			error: null,
		});
		renderTimeline();
		await waitFor(() => expect(waitForDocumentSavesMock).toHaveBeenCalledTimes(1));
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		expect(bridgeMocks.save).not.toHaveBeenCalled();

		act(() => {
			useProjectStore.setState({ document: { ...unprobed, zoomRanges: [] }, revision: 2 });
		});
		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(1));
		expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(2);
		const saved = useProjectStore.getState().document?.assets.find((a) => a.id === "asset_1");
		expect(saved?.video).toMatchObject({ width: 1920, height: 1080 });
	});

	// A camera turned before its size was probed: the probe reads the FILE, and the stored size is
	// the picture as shown, so the backfill turns what it read (`withCameraRotation`).
	it("stamps a probed size turned by the rotation the picture already has", async () => {
		probeVideoDimensionsMock.mockResolvedValue({ width: 1920, height: 1080 });
		useProjectStore.setState({
			projectId: "proj_test",
			document: {
				...sampleDoc,
				assets: [
					{
						...sampleDoc.assets[0],
						video: { codec: "unknown", width: 0, height: 0, fps: 0, rotation: 270 },
						cameraTrack: {
							sourcePath: "/tmp/cam.mov",
							startMs: 0,
							offsetMs: 0,
							visible: true,
							rotation: 90,
						},
					},
				],
			},
			revision: 1,
			status: "ready",
			error: null,
		});
		renderTimeline();
		await waitFor(() => expect(bridgeMocks.save).toHaveBeenCalledTimes(1));
		const saved = useProjectStore.getState().document?.assets.find((a) => a.id === "asset_1");
		expect(saved?.video).toMatchObject({ width: 1080, height: 1920, rotation: 270 });
		expect(saved?.cameraTrack).toMatchObject({ width: 1080, height: 1920, rotation: 90 });
	});

	it("leaves an asset that already has video dims untouched", async () => {
		useProjectStore.setState({
			projectId: "proj_test",
			document: sampleDoc, // asset_1 already carries 1920x1080
			revision: 1,
			status: "ready",
			error: null,
		});
		renderTimeline();
		// Give any stray effect a chance to fire before asserting it didn't.
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		expect(probeVideoDimensionsMock).not.toHaveBeenCalled();
		expect(bridgeMocks.save).not.toHaveBeenCalled();
	});

	it("does not re-probe a used asset with no reachable file more than once", async () => {
		probeVideoDimensionsMock.mockResolvedValue(null); // probe fails (unreadable file)
		useProjectStore.setState({
			projectId: "proj_test",
			document: {
				...sampleDoc,
				assets: [{ ...sampleDoc.assets[0], video: undefined }],
			},
			revision: 1,
			status: "ready",
			error: null,
		});
		const { rerender } = renderTimeline();
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		rerender();
		await act(async () => {
			await new Promise((r) => setTimeout(r, 0));
		});
		// Attempted once; the failure is remembered so a document change doesn't spin it again.
		expect(probeVideoDimensionsMock).toHaveBeenCalledTimes(1);
		expect(bridgeMocks.save).not.toHaveBeenCalled();
	});
});

describe("useTimeline.applyClipEdit (Edit-clip modal)", () => {
	const anchoredZoom = (id: string, s: number, e: number) => ({
		id,
		startMs: s * 1000,
		endMs: e * 1000,
		clipId: "clip_a",
		sourceStartSec: s,
		sourceEndSec: e,
		depth: 3 as const,
		focus: { cx: 0.5, cy: 0.5 },
	});

	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: {
				...sampleDoc,
				zoomRanges: [anchoredZoom("z_keep", 2, 3), anchoredZoom("z_drop", 6, 8)],
			},
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it("shrinks the clip's timeline width to match the narrowed source window", async () => {
		const { result } = renderTimeline();
		// Trim the 10s clip down to its first 4s of source.
		await act(async () => {
			await result.current.applyClipEdit("clip_a", 0, 4);
		});
		const clip = useProjectStore.getState().document?.timeline.clips[0];
		expect(clip).toMatchObject({ sourceStartSec: 0, sourceEndSec: 4 });
		// The width followed the edit instead of keeping its stale 10s extent.
		expect(clip?.timelineStartSec).toBe(0);
		expect(clip?.timelineEndSec).toBe(4);
	});

	it("drops a pill sitting over the truncated tail and keeps the one that survives", async () => {
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.applyClipEdit("clip_a", 0, 4);
		});
		const zooms = useProjectStore.getState().document?.zoomRanges ?? [];
		// z_keep (source 2-3) stays; z_drop (source 6-8) is entirely past the new 4s end.
		expect(zooms.map((z) => z.id)).toEqual(["z_keep"]);
		expect(zooms[0]).toMatchObject({
			sourceStartSec: 2,
			sourceEndSec: 3,
			startMs: 2000,
			endMs: 3000,
		});
	});

	it("shortens a pill that straddles the new clip end to the surviving overlap", async () => {
		useProjectStore.setState({
			document: {
				...sampleDoc,
				zoomRanges: [anchoredZoom("z_edge", 3, 7)],
			},
		});
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.applyClipEdit("clip_a", 0, 5);
		});
		const zooms = useProjectStore.getState().document?.zoomRanges ?? [];
		expect(zooms).toHaveLength(1);
		// 3-7 clamped to the [0,5] window → 3-5.
		expect(zooms[0]).toMatchObject({
			sourceStartSec: 3,
			sourceEndSec: 5,
			startMs: 3000,
			endMs: 5000,
		});
	});

	// #355. Apply used to fire `updateClipSourceRange` and `updateClipCrop` as two
	// concurrent saves, each built from the same pre-Apply document — so the second
	// write clobbered the first and one of the two edits vanished with no error and no
	// toast. Which one survived depended on IPC timing, which is why it read as "the app
	// randomly forgets my crop".
	it("keeps BOTH the source range and the crop when Apply changes them together", async () => {
		const { result } = renderTimeline();
		const crop = { x: 0.1, y: 0.2, width: 0.5, height: 0.5 };
		await act(async () => {
			await result.current.applyClipEdit("clip_a", 0, 4, crop);
		});
		const clip = useProjectStore.getState().document?.timeline.clips[0];
		expect(clip).toMatchObject({ sourceStartSec: 0, sourceEndSec: 4, cropRegion: crop });
		// The width still followed the range edit — the crop is applied to the
		// RESEQUENCED clips, not to a stale copy of them.
		expect(clip?.timelineEndSec).toBe(4);
		// One user action, one document, one write: two saves is the race itself.
		expect(bridgeMocks.save).toHaveBeenCalledTimes(1);
	});

	it("clears the crop on an explicit null and leaves it alone on undefined", async () => {
		useProjectStore.setState({
			document: {
				...sampleDoc,
				timeline: {
					...sampleDoc.timeline,
					clips: [
						{ ...sampleDoc.timeline.clips[0], cropRegion: { x: 0, y: 0, width: 0.5, height: 1 } },
					],
				},
			},
		});
		const { result } = renderTimeline();
		// `undefined` is the modal's "crop section untouched" — the stored region stays.
		await act(async () => {
			await result.current.applyClipEdit("clip_a", 0, 6);
		});
		expect(useProjectStore.getState().document?.timeline.clips[0].cropRegion).toEqual({
			x: 0,
			y: 0,
			width: 0.5,
			height: 1,
		});
		// `null` is "reset to no crop", stored as an absent field rather than the
		// identity region.
		await act(async () => {
			await result.current.applyClipEdit("clip_a", 0, 6, null);
		});
		expect(useProjectStore.getState().document?.timeline.clips[0].cropRegion).toBeUndefined();
	});
});

// #353. The toolbar button and the `C` shortcut both used to write a region on a
// project with no webcam: it persists into `legacyEditor.cameraFullscreenRegions`,
// renders nothing in the preview (PreviewCanvas short-circuits on a missing
// `webcamRect`) and nothing in the export, forever, with no feedback. The gate lives
// in the shared mutation so both entry points — and any future one — are covered.
describe("useTimeline.addCameraFullscreen (camera gate)", () => {
	const cameraAsset = {
		...sampleDoc.assets[0],
		cameraTrack: {
			sourcePath: "/tmp/camera.webm",
			startMs: 0,
			offsetMs: 0,
			visible: true,
			// Dimensions filled in so the hook's backfill probe has nothing to do — an
			// unprobed camera would fire its own `saveDocument` alongside this test's.
			width: 1280,
			height: 720,
		},
	};

	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: sampleDoc,
			currentTimeSec: 1,
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it("writes nothing when no clip on the timeline has a camera", async () => {
		// sampleDoc's only asset carries `cameraTrack: null`.
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.addCameraFullscreen();
		});
		expect(bridgeMocks.save).not.toHaveBeenCalled();
		expect(useProjectStore.getState().document?.legacyEditor).toBeNull();
		expect(result.current.cameraFullscreenRegions).toEqual([]);
	});

	it("still writes a region when a clip's asset carries a camera", async () => {
		useProjectStore.setState({ document: { ...sampleDoc, assets: [cameraAsset] } });
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.addCameraFullscreen();
		});
		const legacy = useProjectStore.getState().document?.legacyEditor as Record<string, unknown>;
		const regions = legacy.cameraFullscreenRegions as Array<{ startMs: number; endMs: number }>;
		expect(regions).toHaveLength(1);
		// 2s at the playhead (currentTimeSec = 1), the shared default.
		expect(regions[0]).toMatchObject({ startMs: 1000, endMs: 3000 });
	});
});

describe("useTimeline shader effects (the Effects lane and its inspector)", () => {
	const effect = {
		id: "fx_1",
		name: "Dim",
		description: "",
		contract: 1,
		code: "fn effect(uv: vec2<f32>) -> vec4<f32> { return frame(uv) * params.level; }",
		params: [
			{ type: "number" as const, name: "level", label: "Level", default: 1, min: 0, max: 2 },
		],
		origin: "agent" as const,
	};
	const range = (id: string, startMs: number, endMs: number) => ({
		id,
		startMs,
		endMs,
		clipId: "clip_a",
		sourceStartSec: startMs / 1000,
		sourceEndSec: endMs / 1000,
		effectId: "fx_1",
		values: {},
		target: "image" as const,
	});
	const effectDoc: AxcutDocument = {
		...sampleDoc,
		shaderEffects: [effect],
		// Another value on the second, so it stays a pill of its own beside the first.
		shaderEffectRanges: [
			range("fxr_1", 1000, 3000),
			{ ...range("fxr_2", 5000, 7000), values: { level: 0.5 } },
		],
	};
	const ranges = () => useProjectStore.getState().document?.shaderEffectRanges ?? [];

	beforeEach(() => {
		useProjectStore.getState().clear();
		clearHistory();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: effectDoc,
			currentTimeSec: 1,
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it("moves an effect up to its neighbour, never over it: one effect at a time", async () => {
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.updateShaderEffectSpan("fxr_1", 2000, 6000);
		});
		const [moved, wall] = coalesceRegionsForRuler(ranges());
		expect(moved.end).toBeLessThanOrEqual(5);
		expect([wall.start, wall.end]).toEqual([5, 7]);
	});

	it("re-tunes a value live, then saves it as one undo step; retargets in one write", async () => {
		const { result } = renderTimeline();
		const before = past.length;
		act(() => {
			result.current.updateShaderEffectLive("fxr_1", { values: { level: 1.5 } });
			result.current.updateShaderEffectLive("fxr_1", { values: { level: 0.5 } });
		});
		await act(async () => {
			await result.current.commitShaderEffectChange();
		});
		expect(ranges().find((r) => r.id === "fxr_1")?.values).toEqual({ level: 0.5 });
		expect(past.length).toBe(before + 1);
		await act(async () => {
			await result.current.updateShaderEffect("fxr_1", { target: "text", values: { level: 1 } });
		});
		// Back at its default, the value is not stored.
		expect(ranges().find((r) => r.id === "fxr_1")).toMatchObject({ target: "text", values: {} });
		await act(async () => {
			await undo();
			await undo();
		});
		expect(ranges().find((r) => r.id === "fxr_1")).toMatchObject({ target: "image", values: {} });
	});

	it("deletes effects in a batch, and their definition with the last", async () => {
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.removeRegions([
				{ kind: "shaderEffect", id: "fxr_1" },
				{ kind: "shaderEffect", id: "fxr_2" },
			]);
		});
		const doc = useProjectStore.getState().document;
		expect(doc?.shaderEffectRanges).toEqual([]);
		expect(doc?.shaderEffects).toEqual([]);
	});
});

describe("useTimeline.addAnnotation", () => {
	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: sampleDoc,
			currentTimeSec: 1,
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it("creates a text annotation carrying the localised default text", async () => {
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.addAnnotation();
		});
		const annotations = useProjectStore.getState().document?.annotations ?? [];
		expect(annotations).toHaveLength(1);
		// Real text, not an empty field. An empty annotation renders nothing at
		// all, so adding one used to change nothing on the canvas; the
		// inspector's placeholder is CSS ghost text that never reaches `content`
		// and therefore never reached the compositor. DEFAULT_LOCALE is `en`.
		expect(annotations[0]).toMatchObject({ type: "text", content: "Hello" });
		// Still auto-selected, so its inspector opens ready to be typed over.
		expect(result.current.selection).toEqual({
			kind: "annotation",
			id: (annotations[0] as { id: string }).id,
		});
	});

	it("centres the new text box and puts it on a dark plate that reads on any page", async () => {
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.addAnnotation();
		});
		const [annotation] = useProjectStore.getState().document?.annotations ?? [];
		const { position, size } = annotation as {
			position: { x: number; y: number };
			size: { width: number; height: number };
		};
		expect([position.x + size.width / 2, position.y + size.height / 2]).toEqual([50, 50]);
		expect(annotation.style.backgroundColor).toBe(DEFAULT_TEXT_PLATE);
	});

	it("gives a project with no look Inter 32 on the plate and no fx (pinned before part 4)", async () => {
		expect(useProjectStore.getState().document?.project.look).toBeUndefined();
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.addAnnotation();
		});
		const [annotation] = useProjectStore.getState().document?.annotations ?? [];
		expect(annotation.style.fontFamily).toBe("Inter");
		expect(annotation.style.fontSize).toBe(32);
		expect(annotation.style.backgroundColor).toBe(DEFAULT_TEXT_PLATE);
		expect("fx" in annotation).toBe(false);
		expect("fx" in annotation.style).toBe(false);
		expect("fontFallback" in annotation).toBe(false);
	});

	it("dresses a new title in the Filmareto look and fits its box with the plate room", async () => {
		useProjectStore.setState({
			document: withLook(sampleDoc, builtInLook("filmareto") as Look),
		});
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.addAnnotation();
		});
		const [annotation] = useProjectStore.getState().document?.annotations ?? [];
		expect(annotation.style).toMatchObject({
			fontFamily: "Geologica Black",
			fontSize: 40,
			backgroundColor: "transparent",
		});
		expect((annotation.style.fx as { linePlate: { block: boolean } }).linePlate.block).toBe(true);
		const doc = useProjectStore.getState().document as AxcutDocument;
		const fitted = fitTextBox(
			annotation,
			resolveAspectRatioValue(doc, getEditorSettings(doc).aspectRatio),
		);
		expect(annotation.size.width).toBeCloseTo(fitted.size.width, 6);
		expect(annotation.size.height).toBeCloseTo(fitted.size.height, 6);
	});

	it("keeps Inter bold under the Editorial look", async () => {
		useProjectStore.setState({
			document: withLook(sampleDoc, builtInLook("editorial") as Look),
		});
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.addAnnotation();
		});
		const [annotation] = useProjectStore.getState().document?.annotations ?? [];
		expect(annotation.style).toMatchObject({ fontFamily: "Inter", fontWeight: "bold" });
	});
});

describe("useTimeline.addKeycaps under a look", () => {
	const CAPS = [{ startMs: 5000, endMs: 6400, label: "\u2318 K", tokens: ["\u2318", "K"] }];
	const picture = (token: string, aspect = 1) => ({
		token,
		image: { dataUrl: `data:image/png;base64,${token}`, aspect },
		delayMs: 0,
	});
	const planWithParts = (startMs: number, endMs: number) => ({
		startMs,
		endMs,
		label: "Cmd K",
		tokens: ["Cmd", "+", "K"],
		parts: [picture("Cmd", 2), picture("+", 0.5), picture("K", 1)],
	});

	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
	});

	function open(doc: AxcutDocument) {
		useProjectStore.setState({
			projectId: "proj_1",
			document: doc,
			currentTimeSec: 0,
			revision: 1,
			status: "ready",
			error: null,
		});
		return renderTimeline();
	}
	const annotationsOf = () =>
		(useProjectStore.getState().document?.annotations ?? []) as unknown as Array<{
			type: string;
			startMs: number;
			keycapToken?: string;
			position: { x: number; y: number };
			size: { width: number; height: number };
		}>;

	it("puts the pictures on the pill's row, 5.7 % tall, with their token", async () => {
		const { result } = open(graphicsDocument());
		await act(async () => {
			await result.current.addKeycaps([planWithParts(5000, 6400)]);
		});
		const caps = annotationsOf();
		expect(caps).toHaveLength(3);
		for (const cap of caps) {
			expect(cap.position.y + cap.size.height / 2).toBeCloseTo(71.09, 1);
			expect(cap.size.height).toBeCloseTo(5.7, 6);
		}
		expect(caps.map((cap) => cap.keycapToken)).toEqual(["Cmd", "+", "K"]);
		expect(Math.min(...caps.map((cap) => cap.position.x))).toBeGreaterThanOrEqual(6.02);
		expect(Math.max(...caps.map((cap) => cap.position.x + cap.size.width))).toBeLessThanOrEqual(
			86.11,
		);
	});

	it("lifts them above the subtitle while a pill is on", async () => {
		const doc = graphicsDocument({
			graphics: [graphic("sg_1", "w1", "w3", "pill", { text: "P" })],
		});
		const { result } = open(doc);
		await act(async () => {
			await result.current.addKeycaps([planWithParts(500, 1900)]);
		});
		for (const cap of annotationsOf()) {
			expect(cap.position.y + cap.size.height / 2).toBeCloseTo(52.6, 1);
		}
	});

	it("keeps the pill's row for caps that start after the pill", async () => {
		const doc = graphicsDocument({
			graphics: [graphic("sg_1", "w1", "w3", "pill", { text: "P" })],
		});
		const { result } = open(doc);
		await act(async () => {
			await result.current.addKeycaps([planWithParts(5000, 6400)]);
		});
		for (const cap of annotationsOf()) {
			expect(cap.position.y + cap.size.height / 2).toBeCloseTo(71.09, 1);
		}
	});

	it("keeps today's place and height on a project with no look", async () => {
		const { result } = open(graphicsDocument({ look: null }));
		await act(async () => {
			await result.current.addKeycaps([planWithParts(5000, 6400)]);
		});
		for (const cap of annotationsOf()) {
			expect(cap.position.y + cap.size.height / 2).toBeCloseTo(86, 6);
			expect(cap.size.height).toBeCloseTo(6.5, 6);
		}
	});

	it("keeps the text caps' place a drawn-less plan always had, no look", async () => {
		const { result } = open(graphicsDocument({ look: null }));
		await act(async () => {
			await result.current.addKeycaps(CAPS);
		});
		const [cap] = annotationsOf();
		expect(cap.position.y + cap.size.height / 2).toBeCloseTo(86);
	});
});

describe("useTimeline.addKeycaps", () => {
	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: sampleDoc,
			currentTimeSec: 0,
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it("adds one centred text annotation per keycap, low on the frame, in one write", async () => {
		const { result } = renderTimeline();
		let added = 0;
		await act(async () => {
			added = await result.current.addKeycaps([
				{ startMs: 1000, endMs: 2400, label: "\u2318 K", tokens: ["\u2318", "K"] },
				{ startMs: 3000, endMs: 4400, label: "\u21e7\u2318 C", tokens: ["\u21e7", "\u2318", "C"] },
			]);
		});
		expect(added).toBe(2);
		const annotations = useProjectStore.getState().document?.annotations ?? [];
		expect(annotations).toHaveLength(2);
		expect(annotations.map((a) => a.content)).toEqual(["\u2318 K", "\u21e7\u2318 C"]);
		for (const annotation of annotations) {
			expect(annotation).toMatchObject({ type: "text", space: "frame" });
			const { position, size } = annotation as {
				position: { x: number; y: number };
				size: { width: number; height: number };
			};
			expect(position.x + size.width / 2).toBeCloseTo(50);
			expect(position.y + size.height / 2).toBeCloseTo(86);
		}
		expect(bridgeMocks.save).toHaveBeenCalledTimes(1);
	});

	it("puts the keycaps above the speaker's head in the cutout layout", async () => {
		const doc = useProjectStore.getState().document as typeof sampleDoc;
		useProjectStore.setState({
			document: {
				...doc,
				legacyEditor: { ...(doc.legacyEditor as object), webcamLayoutPreset: "cutout-stack" },
			} as typeof sampleDoc,
		});
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.addKeycaps([
				{ startMs: 1000, endMs: 2400, label: "\u2318 K", tokens: ["\u2318", "K"] },
			]);
		});
		const [annotation] = useProjectStore.getState().document?.annotations ?? [];
		const { position, size } = annotation as {
			position: { x: number; y: number };
			size: { width: number; height: number };
		};
		expect(position.y + size.height / 2).toBeCloseTo(62);
	});

	it("draws each cap and each + as its own picture, side by side, coming in one after another", async () => {
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.addKeycaps([
				{
					startMs: 1000,
					endMs: 2400,
					label: "Cmd K",
					tokens: ["Cmd", "+", "K"],
					parts: [
						{
							token: "Cmd",
							image: { dataUrl: "data:image/png;base64,AAAA", aspect: 2 },
							delayMs: 0,
						},
						{
							token: "+",
							image: { dataUrl: "data:image/png;base64,BBBB", aspect: 0.5 },
							delayMs: 110,
						},
						{
							token: "K",
							image: { dataUrl: "data:image/png;base64,CCCC", aspect: 1 },
							delayMs: 220,
						},
					],
				},
			]);
		});
		const annotations = (useProjectStore.getState().document?.annotations ??
			[]) as unknown as Array<{
			type: string;
			content: string;
			startMs: number;
			endMs: number;
			position: { x: number; y: number };
			size: { width: number; height: number };
			style: { textAnimation?: string };
		}>;
		expect(annotations).toHaveLength(3);
		expect(annotations.map((a) => a.content)).toEqual([
			"data:image/png;base64,AAAA",
			"data:image/png;base64,BBBB",
			"data:image/png;base64,CCCC",
		]);
		expect(annotations.every((a) => a.type === "image" && a.style.textAnimation === "press")).toBe(
			true,
		);
		// Each comes in a beat after the one before, and all of them leave together.
		expect(annotations.map((a) => a.startMs)).toEqual([1000, 1110, 1220]);
		expect(new Set(annotations.map((a) => a.endMs)).size).toBe(1);
		// Side by side, left to right, the group centred.
		const [first, , last] = annotations;
		expect(first.position.x).toBeLessThan(last.position.x);
		const left = first.position.x;
		const right = last.position.x + last.size.width;
		expect((left + right) / 2).toBeCloseTo(50);
		expect(first.size.height).toBeCloseTo(6.5);
	});

	it("writes nothing for an empty plan", async () => {
		const { result } = renderTimeline();
		let added = -1;
		await act(async () => {
			added = await result.current.addKeycaps([]);
		});
		expect(added).toBe(0);
		expect(bridgeMocks.save).not.toHaveBeenCalled();
	});
});

describe("useTimeline.applySmartCuts", () => {
	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: sampleDoc,
			currentTimeSec: 0,
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it("writes the idle stretches as trims and the doing stretches as speed regions, in one save", async () => {
		const doc = useProjectStore.getState().document as typeof sampleDoc;
		const assetId = doc.timeline.clips[0].assetId;
		const { result } = renderTimeline();
		let outcome = { cuts: 0, speeds: 0 };
		await act(async () => {
			outcome = await result.current.applySmartCuts([
				{
					assetId,
					plan: {
						cuts: [{ start: 1, end: 2 }],
						speeds: [{ start: 3, end: 4.5, speed: 4 }],
						stats: { cutSec: 1, speedSec: 1.5, keptSec: 9 },
					},
				},
			]);
		});
		expect(outcome).toEqual({ cuts: 1, speeds: 1 });
		const next = useProjectStore.getState().document as typeof sampleDoc;
		const trim = next.timeline.trimRanges.find((t) => t.reason === "smart cut: idle");
		expect(trim).toMatchObject({ assetId, startSec: 1, endSec: 2, origin: "system" });
		const speed = (next.legacyEditor as { speedRegions: Array<{ speed: number }> }).speedRegions;
		expect(speed.some((r) => r.speed === 4)).toBe(true);
		expect(bridgeMocks.save).toHaveBeenCalledTimes(1);
	});

	it("writes nothing for an empty plan", async () => {
		const { result } = renderTimeline();
		let outcome = { cuts: -1, speeds: -1 };
		await act(async () => {
			outcome = await result.current.applySmartCuts([
				{
					assetId: "a",
					plan: { cuts: [], speeds: [], stats: { cutSec: 0, speedSec: 0, keptSec: 1 } },
				},
			]);
		});
		expect(outcome).toEqual({ cuts: 0, speeds: 0 });
		expect(bridgeMocks.save).not.toHaveBeenCalled();
	});
});

// The edit of a talking head hears the take again and lands that transcript on the document, so
// the work the user did on the old words goes the way it goes in a transcription: carried by time,
// and the rest counted and said.
describe("useTimeline.applyYapping lands a transcript", () => {
	const wordAt = (id: string, text: string, startSec: number, endSec: number) => ({
		id,
		segmentId: "seg",
		text,
		startSec,
		endSec,
	});
	const transcriptOf = (words: ReturnType<typeof wordAt>[]): AxcutTranscript => ({
		assetId: "asset_1",
		language: "en",
		segments: [
			{
				id: "seg",
				kind: "speech",
				startSec: 0,
				endSec: 10,
				text: words.map((w) => w.text).join(" "),
				wordIds: words.map((w) => w.id),
			},
		],
		words,
	});
	const plan = { cuts: [], zooms: [], stats: { cutSec: 0, badPieces: 0, pieces: 0 } };
	const yap = (transcript: AxcutTranscript) => [
		{ assetId: "asset_1", plan, face: null, talkingHeadOnly: false, transcript },
	];

	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		// One word the user fixed, and one he cut after.
		const heard = transcriptOf([wordAt("w1", "OpenScreen", 3, 4), wordAt("w2", "now", 5, 6)]);
		const edited = {
			...heard,
			words: heard.words.map((word) =>
				word.id === "w1"
					? { ...word, text: "OpenScreenApp", originalText: "OpenScreen", source: "user" as const }
					: { ...word, caption: { breakAfter: true as const } },
			),
		};
		useProjectStore.setState({
			projectId: "proj_test",
			document: { ...sampleDoc, transcripts: [edited] },
			currentTimeSec: 0,
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it("warns, with the count, when what the user did found no word to land on", async () => {
		const { result } = renderTimeline();
		// The new run heard both words elsewhere: a fix and a cut are lost.
		const moved = transcriptOf([wordAt("n1", "Open", 20, 21), wordAt("n2", "then", 22, 23)]);
		await act(async () => {
			await result.current.applyYapping(yap(moved));
		});
		expect(toastWarningMock).toHaveBeenCalledTimes(1);
		expect(toastWarningMock).toHaveBeenCalledWith(
			"2 caption edits could not be kept after transcribing again",
		);
	});

	it("says nothing when every edit found its word", async () => {
		const { result } = renderTimeline();
		const same = transcriptOf([wordAt("n1", "OpenScreen", 3, 4), wordAt("n2", "now", 5, 6)]);
		await act(async () => {
			await result.current.applyYapping(yap(same));
		});
		expect(toastWarningMock).not.toHaveBeenCalled();
		const words = useProjectStore.getState().document?.transcripts[0]?.words ?? [];
		expect(words.map((w) => w.text)).toEqual(["OpenScreenApp", "now"]);
	});

	it("says nothing when the edit is not saved", async () => {
		bridgeMocks.save.mockResolvedValue({ success: false, error: "disk full" });
		const { result } = renderTimeline();
		const moved = transcriptOf([wordAt("n1", "Open", 20, 21), wordAt("n2", "then", 22, 23)]);
		await act(async () => {
			await result.current.applyYapping(yap(moved));
		});
		expect(toastWarningMock).not.toHaveBeenCalled();
	});
});

// The Clear timeline button. Every edit region on every clip, one write; the content stays.
describe("useTimeline.clearTimeline", () => {
	type Timeline = ReturnType<typeof useTimeline>;
	type EditKind = Exclude<RegionKind, "audio">;

	// A Record rather than a list: a new region kind fails to compile here until this suite
	// decides whether "Clear timeline" takes it. Each adder goes through the real hook, so
	// every region is schema-valid by construction.
	const addOf: Record<EditKind, (tl: Timeline) => Promise<unknown>> = {
		zoom: (tl) => tl.addZoom(),
		trim: (tl) => tl.addTrim(),
		annotation: (tl) => tl.addAnnotation(),
		speed: (tl) => tl.addSpeed(),
		cameraFullscreen: (tl) => tl.addCameraFullscreen(),
		// The editor has no effect lane: agents add effects, so this one is written as they do.
		shaderEffect: async () => {
			const doc = useProjectStore.getState().document as AxcutDocument;
			const clip = doc.timeline.clips[0];
			await useProjectStore.getState().saveDocument(
				{
					...doc,
					shaderEffects: [
						{
							id: "fx_1",
							name: "Pass-through",
							description: "",
							contract: 1,
							code: "fn effect(uv: vec2<f32>) -> vec4<f32> { return frame(uv); }",
							params: [],
							origin: "agent",
						},
					],
					shaderEffectRanges: [
						{
							id: "fxr_1",
							startMs: 0,
							endMs: 1000,
							clipId: clip.id,
							sourceStartSec: clip.sourceStartSec,
							sourceEndSec: clip.sourceStartSec + 1,
							effectId: "fx_1",
							values: {},
							target: "image",
						},
					],
				},
				{ history: true },
			);
		},
	};
	const editKinds = Object.keys(addOf) as EditKind[];

	const regionCounts = (doc: AxcutDocument | null | undefined): Record<EditKind, number> => {
		const legacy = (doc?.legacyEditor ?? {}) as { cameraFullscreenRegions?: unknown[] };
		return {
			zoom: doc?.zoomRanges.length ?? 0,
			trim: doc?.timeline.trimRanges.length ?? 0,
			annotation: doc?.annotations.length ?? 0,
			speed: doc ? readSpeedRegions(doc).length : 0,
			cameraFullscreen: legacy.cameraFullscreenRegions?.length ?? 0,
			shaderEffect: doc?.shaderEffectRanges?.length ?? 0,
		};
	};
	const noRegions: Record<EditKind, number> = {
		zoom: 0,
		trim: 0,
		annotation: 0,
		speed: 0,
		cameraFullscreen: 0,
		shaderEffect: 0,
	};

	// A project holding everything that is NOT an edit: two clips, a webcam, an imported
	// audio track, a transcript, captions, a pause, and settings in the legacy envelope.
	const clipA = sampleDoc.timeline.clips[0];
	const contentDoc: AxcutDocument = {
		...sampleDoc,
		assets: [
			{
				...sampleDoc.assets[0],
				// Dimensions filled in so the hook's backfill probe has nothing to do.
				cameraTrack: {
					sourcePath: "/tmp/camera.webm",
					startMs: 0,
					offsetMs: 0,
					visible: true,
					width: 1280,
					height: 720,
				},
			},
			{
				id: "audio_1",
				kind: "audio",
				label: "vo.mp3",
				originalPath: "/tmp/vo.mp3",
				durationSec: 30,
				cameraTrack: null,
			},
		],
		transcripts: [{ assetId: "asset_1", language: "en", segments: [], words: [] }],
		timeline: {
			...sampleDoc.timeline,
			clips: [
				clipA,
				{
					...clipA,
					id: "clip_b",
					sourceStartSec: 10,
					sourceEndSec: 20,
					timelineStartSec: 10,
					timelineEndSec: 20,
				},
			],
			muteRanges: [{ startSec: 3, endSec: 4, reason: "pause" }],
			captionRanges: [{ startSec: 1, endSec: 2, reason: "caption" }],
		},
		audioTracks: [
			{
				id: "trk_1",
				assetId: "audio_1",
				kind: "voiceover",
				startMs: 0,
				endMs: 5000,
				durationSec: 30,
				offsetMs: 0,
				gainDb: 0,
				loop: false,
				fadeInMs: 0,
				fadeOutMs: 0,
				muted: false,
				label: "vo.mp3",
				origin: "user",
			},
		],
		legacyEditor: { aspectRatio: "16:9" },
	};

	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: contentDoc,
			currentTimeSec: 1,
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	const addEveryKind = async (result: { current: Timeline }) => {
		for (const kind of editKinds) {
			await act(async () => {
				await addOf[kind](result.current);
			});
		}
	};

	it.each(editKinds)("clears a timeline holding only a %s region", async (kind) => {
		const { result } = renderTimeline();
		await act(async () => {
			await addOf[kind](result.current);
		});
		expect(regionCounts(useProjectStore.getState().document)).toEqual({
			...noRegions,
			[kind]: 1,
		});
		// What the button's visibility reads: the stored regions, the same ones it clears.
		expect(result.current.hasEditRegions).toBe(true);

		await act(async () => {
			await result.current.clearTimeline();
		});
		expect(regionCounts(useProjectStore.getState().document)).toEqual(noRegions);
		expect(result.current.hasEditRegions).toBe(false);
	});

	// A trim whose carrying clip is gone is stored but not drawn: `coalescedTrimGroups` drops
	// it from the lane, and loading accepts it (no schema rule ties `clipId` to a clip). The
	// button follows the STORED regions, or it would hide while the action still had one to clear.
	it("counts and clears a stored trim whose clip no longer exists, though no pill shows it", async () => {
		const orphanDoc: AxcutDocument = {
			...contentDoc,
			timeline: {
				...contentDoc.timeline,
				trimRanges: [
					{
						id: "trim_orphan",
						assetId: "asset_1",
						clipId: "clip_gone",
						startSec: 1,
						endSec: 3,
						reason: "",
						origin: "user",
					},
				],
			},
		};
		// Loading keeps it: the schema does not tie a trim's `clipId` to an existing clip.
		expect(parseDocumentFile(orphanDoc).timeline.trimRanges).toHaveLength(1);
		useProjectStore.setState({ document: orphanDoc });
		const { result } = renderTimeline();
		expect(result.current.hasEditRegions).toBe(true);

		await act(async () => {
			await result.current.clearTimeline();
		});
		expect(useProjectStore.getState().document?.timeline.trimRanges).toEqual([]);
		expect(result.current.hasEditRegions).toBe(false);
	});

	it("clears every region kind at once and keeps clips, media, audio, captions and transcript", async () => {
		const { result } = renderTimeline();
		await addEveryKind(result);
		const before = useProjectStore.getState().document;
		expect(regionCounts(before)).toEqual({
			zoom: 1,
			trim: 1,
			annotation: 1,
			speed: 1,
			cameraFullscreen: 1,
			shaderEffect: 1,
		});

		await act(async () => {
			await result.current.clearTimeline();
		});
		const after = useProjectStore.getState().document;
		expect(regionCounts(after)).toEqual(noRegions);
		expect(after?.timeline.clips).toEqual(before?.timeline.clips);
		expect(after?.timeline.clips).toHaveLength(2);
		expect(after?.assets).toEqual(before?.assets);
		expect(after?.audioTracks).toEqual(before?.audioTracks);
		expect(after?.audioTracks).toHaveLength(1);
		expect(after?.transcripts).toEqual(before?.transcripts);
		expect(after?.timeline.captionRanges).toEqual(before?.timeline.captionRanges);
		expect(after?.timeline.muteRanges).toEqual(before?.timeline.muteRanges);
		expect((after?.legacyEditor as { aspectRatio?: string }).aspectRatio).toBe("16:9");
	});

	it("is one undo step: a single Ctrl+Z restores every region, redo clears them again", async () => {
		const { result } = renderTimeline();
		await addEveryKind(result);
		const before = useProjectStore.getState().document;
		const stepsBefore = past.length;

		await act(async () => {
			await result.current.clearTimeline();
		});
		expect(past).toHaveLength(stepsBefore + 1);

		act(() => {
			expect(undo()).toBe(true);
		});
		expect(useProjectStore.getState().document).toEqual(before);
		expect(regionCounts(useProjectStore.getState().document)).toEqual({
			zoom: 1,
			trim: 1,
			annotation: 1,
			speed: 1,
			cameraFullscreen: 1,
			shaderEffect: 1,
		});

		act(() => {
			expect(redo()).toBe(true);
		});
		expect(regionCounts(useProjectStore.getState().document)).toEqual(noRegions);
	});

	it("lets go of a selection that pointed at a region it just removed", async () => {
		const { result } = renderTimeline();
		// A fresh annotation is auto-selected.
		await act(async () => {
			await result.current.addAnnotation();
		});
		expect(result.current.selection?.kind).toBe("annotation");

		await act(async () => {
			await result.current.clearTimeline();
		});
		expect(result.current.selection).toBeNull();
		expect(result.current.multiSelection).toEqual([]);
	});

	it("writes nothing when the timeline holds no edit region, whatever else it holds", async () => {
		const { result } = renderTimeline();
		// Audio track, captions and clips are all there, and none of them is an edit.
		expect(result.current.hasEditRegions).toBe(false);
		await act(async () => {
			await result.current.clearTimeline();
		});
		expect(bridgeMocks.save).not.toHaveBeenCalled();
		expect(past).toHaveLength(0);
	});
});

describe("useTimeline zoom modifiers (rotation + focus mode)", () => {
	const docWithZoom: AxcutDocument = {
		...sampleDoc,
		zoomRanges: [
			{
				id: "zoom_a",
				startMs: 1000,
				endMs: 3000,
				depth: 3,
				focus: { cx: 0.5, cy: 0.5 },
				focusMode: "manual",
				// v5 clip anchor: clip_a draws source 0..10 at timeline 0..10, so the
				// 1000..3000ms ruler span is source 1..3 of that clip. `startMs`/`endMs`
				// stay as the derived cache. (The fixture used to carry a
				// `clipStartOffsetMs` that exists in no schema and no reader.)
				clipId: "clip_a",
				sourceStartSec: 1,
				sourceEndSec: 3,
			},
		],
	};

	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: docWithZoom,
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it("sets a 3D rotation preset on the region", async () => {
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.updateZoomRotation("zoom_a", "left");
		});
		expect(useProjectStore.getState().document?.zoomRanges[0]).toMatchObject({
			id: "zoom_a",
			rotationPreset: "left",
		});
	});

	it("clears the preset back to a flat frame", async () => {
		// "None" in the UI is the ABSENCE of a preset, not a fourth one: the schema field is
		// optional and the native side treats anything unrecognised as zero rotation.
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.updateZoomRotation("zoom_a", "left");
		});
		await act(async () => {
			await result.current.updateZoomRotation("zoom_a", undefined);
		});
		expect(useProjectStore.getState().document?.zoomRanges[0].rotationPreset).toBeUndefined();
	});

	it("switches focus mode without disturbing the rotation preset", async () => {
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.updateZoomRotation("zoom_a", "left");
		});
		await act(async () => {
			await result.current.updateZoomFocusMode("zoom_a", "auto");
		});
		expect(useProjectStore.getState().document?.zoomRanges[0]).toMatchObject({
			rotationPreset: "left",
			focusMode: "auto",
		});
	});

	it("stores a moving camera in the same field as the fixed angles", async () => {
		// One control, one field: a moving camera replaces a fixed angle instead of stacking on it.
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.updateZoomRotation("zoom_a", "left");
		});
		await act(async () => {
			await result.current.updateZoomRotation("zoom_a", "orbit");
		});
		const zoom = useProjectStore.getState().document?.zoomRanges[0];
		expect(zoom?.rotationPreset).toBe("orbit");
		expect(zoom).not.toHaveProperty("cameraMotion");
	});

	it("updates hideCursor on a zoom region", async () => {
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.updateZoomHideCursor("zoom_a", true);
		});
		expect(useProjectStore.getState().document?.zoomRanges[0].hideCursor).toBe(true);

		await act(async () => {
			await result.current.updateZoomHideCursor("zoom_a", false);
		});
		expect(useProjectStore.getState().document?.zoomRanges[0].hideCursor).toBeUndefined();
	});

	it("rolls a live focus edit back when its commit cannot be saved", async () => {
		bridgeMocks.save.mockResolvedValueOnce({ success: false, error: "project file locked" });
		const { result } = renderTimeline();

		act(() => result.current.updateZoomFocusLive("zoom_a", { cx: 0.8, cy: 0.2 }));
		expect(useProjectStore.getState().document?.zoomRanges[0]?.focus).toEqual({
			cx: 0.8,
			cy: 0.2,
		});

		await act(async () => {
			await result.current.commitZoomFocus();
		});

		expect(useProjectStore.getState().document?.zoomRanges[0]?.focus).toEqual({
			cx: 0.5,
			cy: 0.5,
		});
		// Still dirty, deliberately. The rollback target is the document this drag
		// started from, not the last SAVED one, so claiming "clean" would let the window
		// close on unsaved work without a prompt.
		expect(useProjectStore.getState().dirty).toBe(true);
		// The live edit advanced revision once; restoring a different document
		// advances it again so async work cannot mistake the rollback for the
		// optimistic document it replaced.
		expect(useProjectStore.getState().revision).toBe(3);
		expect(toastErrorMock).toHaveBeenCalledWith("Failed to save project", {
			description: "project file locked",
		});
	});

	it("does not restore another project's document after the project changed", async () => {
		// A drag does not always end in a commit: `ZoomFocusOverlay` unmounts the instant
		// `focusMode` flips to "auto", so `endDrag` never runs and the snapshot outlives
		// the project. Restoring it into the NEXT project put project A's document in
		// project B, and the following successful save wrote A over B on disk.
		const { result, rerender } = renderTimeline();

		act(() => result.current.updateZoomFocusLive("zoom_a", { cx: 0.8, cy: 0.2 }));

		const otherProjectDoc: AxcutDocument = {
			...docWithZoom,
			project: { ...docWithZoom.project, id: "proj_other", title: "Other" },
		};
		act(() => {
			useProjectStore.setState({ projectId: "proj_other", document: otherProjectDoc });
		});
		rerender();

		bridgeMocks.save.mockResolvedValueOnce({ success: false, error: "project file locked" });
		await act(async () => {
			await result.current.commitZoomFocus();
		});

		expect(useProjectStore.getState().document?.project.id).toBe("proj_other");
	});
});

describe("useTimeline edits one region of a merged pill (#1017)", () => {
	// One 4–13 s pill of two regions with the same properties: `zoom_x` on clip A, and
	// `zoom_p` drawn across the A|B junction, stored as one fragment per clip.
	const zoom = (id: string, clipId: string, startSec: number, endSec: number) => ({
		id,
		startMs: startSec * 1000,
		endMs: endSec * 1000,
		depth: 3 as const,
		focus: { cx: 0.5, cy: 0.5 },
		clipId,
		// Both clips play the source at its own timeline position.
		sourceStartSec: startSec,
		sourceEndSec: endSec,
	});
	const clipA = sampleDoc.timeline.clips[0];
	const docWithMergedPill: AxcutDocument = {
		...sampleDoc,
		timeline: {
			...sampleDoc.timeline,
			clips: [
				clipA,
				{
					...clipA,
					id: "clip_b",
					sourceStartSec: 10,
					sourceEndSec: 20,
					timelineStartSec: 10,
					timelineEndSec: 20,
				},
			],
		},
		zoomRanges: [
			zoom("zoom_x", "clip_a", 4, 7),
			zoom("zoom_p", "clip_a", 7, 10),
			zoom("zoom_p_b", "clip_b", 10, 13),
		],
	};

	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: docWithMergedPill,
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	it("changes the region picked and its fragments, not its look-alike, and the pill splits", async () => {
		expect(coalesceRegionsForRuler(docWithMergedPill.zoomRanges)).toHaveLength(1);
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.updateZoomDepth("zoom_p_b", 2);
		});
		const zooms = useProjectStore.getState().document?.zoomRanges ?? [];
		expect(zooms.map((z) => [z.id, z.depth])).toEqual([
			["zoom_x", 3],
			["zoom_p", 2],
			["zoom_p_b", 2],
		]);
		expect(coalesceRegionsForRuler(zooms).map((p) => p.ids)).toEqual([
			["zoom_x"],
			["zoom_p", "zoom_p_b"],
		]);
	});
});

// Regression guard for the playhead-stutter fix. `currentTimeSec` is rewritten on
// every animation frame during playback, and `useTimeline()` is called by the editor
// shell — so subscribing to the playhead here re-rendered the entire editor (timeline,
// clips, waveforms, inspector) 60×/s, which is exactly what made the playhead itself
// stutter. The hook must read the playhead imperatively: zero re-renders per tick, but
// still the LIVE value at the moment an action fires.
describe("useTimeline is not re-rendered by playhead ticks", () => {
	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: sampleDoc,
			revision: 1,
			status: "ready",
			error: null,
			currentTimeSec: 0,
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it("does not re-render across a second of 60 Hz playhead writes", () => {
		let renders = 0;
		renderHook(
			() => {
				renders++;
				return useTimeline();
			},
			{ wrapper: I18nProvider },
		);
		const baseline = renders;

		// One act() per write: a single batched act() would collapse all 60 into one
		// React pass and hide the very thing this asserts.
		for (let i = 1; i <= 60; i++) {
			act(() => {
				useProjectStore.getState().setCurrentTime(i / 60);
			});
		}

		expect(renders - baseline).toBe(0);
		expect(useProjectStore.getState().currentTimeSec).toBeCloseTo(1);
	});

	it("still anchors a new region at the live playhead", async () => {
		const { result } = renderTimeline();
		act(() => {
			useProjectStore.getState().setCurrentTime(4.2);
		});
		await act(async () => {
			await result.current.addZoom();
		});
		expect(useProjectStore.getState().document?.zoomRanges.at(-1)).toMatchObject({
			startMs: 4200,
			endMs: 6200,
			// Framing what the pointer does, not the middle of the screen.
			focusMode: "auto",
		});
	});

	// Pasting a copied trim is exactly this call: a trim carries no properties, so
	// all a copy holds is its length, and paste recreates one that long at the
	// playhead. Same primitive the toolbar's cut button uses.
	it("creates a trim of the requested length", async () => {
		const { result } = renderTimeline();
		act(() => {
			useProjectStore.getState().setCurrentTime(3);
		});
		await act(async () => {
			await result.current.addTrim(1.25);
		});
		const trim = useProjectStore.getState().document?.timeline.trimRanges.at(-1);
		expect((trim?.endSec ?? 0) - (trim?.startSec ?? 0)).toBeCloseTo(1.25, 6);
	});

	// The timeline's toolbar passes a duration worth a fixed number of pixels at
	// the current zoom; every other entry point keeps the 2 s above.
	it("honours a caller-supplied duration", async () => {
		const { result } = renderTimeline();
		act(() => {
			useProjectStore.getState().setCurrentTime(4.2);
		});
		await act(async () => {
			await result.current.addZoom(0.4);
		});
		expect(useProjectStore.getState().document?.zoomRanges.at(-1)).toMatchObject({
			startMs: 4200,
			endMs: 4600,
		});
	});
});

describe("useTimeline selection", () => {
	// A pill and a clip are one selection, not two. While both could be set at
	// once, copy/paste keyed off "is a clip selected?" and so acted on the clip
	// whatever the user had actually clicked.
	it("lets a clip and a pill cancel each other", () => {
		const { result } = renderTimeline();

		act(() => result.current.selectClip("clip_1"));
		expect(result.current.clipSelection).toBe("clip_1");

		act(() => result.current.selectRegion("zoom", "z1"));
		expect(result.current.selection).toMatchObject({ kind: "zoom", id: "z1" });
		expect(result.current.clipSelection).toBeNull();

		act(() => result.current.selectClip("clip_2"));
		expect(result.current.clipSelection).toBe("clip_2");
		expect(result.current.selection).toBeNull();
		expect(result.current.multiSelection).toEqual([]);

		act(() => result.current.clearSelection());
		expect(result.current.selection).toBeNull();
		expect(result.current.clipSelection).toBeNull();
	});
});

describe("useTimeline save failures", () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		toastErrorMock.mockReset();
		bridgeMocks.save.mockResolvedValue({ success: false, error: "disk full" });
		useProjectStore.setState({
			projectId: "proj_test",
			document: sampleDoc,
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	it("surfaces a rejected mutation without applying it or leaking the rejection", async () => {
		const { result } = renderTimeline();

		await act(async () => {
			await expect(result.current.removeClip("clip_a")).resolves.toBeUndefined();
		});

		expect(toastErrorMock).toHaveBeenCalledWith("Failed to save project", {
			description: "disk full",
		});
		expect(useProjectStore.getState().document?.timeline.clips).toHaveLength(1);
		expect(useProjectStore.getState().document?.timeline.clips[0]?.id).toBe("clip_a");
	});

	it("reports 0 zooms added when the bulk write fails", async () => {
		// The count is what the Auto-enhance caller shows in its success toast, so a
		// failed write returning `suggestions.length` produced "Added 3 automatic zooms"
		// stacked on "Failed to save project", with no zoom anywhere. The caller guards
		// on this 0 (`V4Timeline` runAutoZooms).
		const { result } = renderTimeline();

		let added: number | undefined;
		await act(async () => {
			added = await result.current.addZoomsBulk([
				{ span: { start: 1000, end: 2000 }, focus: { cx: 0.5, cy: 0.5 }, depth: 3 },
			]);
		});

		expect(added).toBe(0);
		expect(useProjectStore.getState().document?.zoomRanges).toHaveLength(0);
	});
});

describe("useTimeline undo history", () => {
	// `addAsset` (electron/ai-edition/document-service.ts) never writes `durationSec`,
	// so EVERY freshly imported asset lands at the 60s placeholder and fires the
	// background probe. Anything the probe records is therefore on the undo stack of
	// every single drop, which is what makes these two the common case and not an
	// edge one.
	const unprobed = {
		id: "asset_3",
		kind: "video" as const,
		label: "fresh-import.mp4",
		originalPath: "/tmp/fresh-import.mp4",
		durationSec: undefined,
		// No `video` either: that is what `addAsset` produces, and it is what makes
		// `probeAndCorrectClip` save even once the clip it came for is gone.
		cameraTrack: null,
	};

	const docWithZoom: AxcutDocument = {
		...sampleDoc,
		zoomRanges: [
			{
				id: "zoom_a",
				startMs: 1000,
				endMs: 3000,
				depth: 3,
				focus: { cx: 0.5, cy: 0.5 },
				focusMode: "manual",
				clipId: "clip_a",
				sourceStartSec: 1,
				sourceEndSec: 3,
			},
		],
	};

	beforeEach(() => {
		useProjectStore.getState().clear();
		clearHistory();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		probeVideoDurationMock.mockReset();
		probeVideoDimensionsMock.mockResolvedValue({ width: 1920, height: 1080 });
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	function seed(document: AxcutDocument) {
		useProjectStore.setState({
			projectId: "proj_test",
			document,
			revision: 1,
			status: "ready",
			error: null,
		});
	}

	it("keeps the background duration probe off the undo stack", async () => {
		// Without `{ history: false }` on `probeAndCorrectClip`'s save, dropping a clip
		// left `past` = [beforeDrop, dropWithPlaceholderClip]: the first Ctrl+Z snapped
		// the clip back to a 60s placeholder instead of removing it.
		seed({ ...sampleDoc, assets: [...sampleDoc.assets, unprobed] });
		probeVideoDurationMock.mockResolvedValue(5);
		const { result } = renderTimeline();

		await act(async () => {
			await result.current.insertClipAt("asset_3", 1);
		});
		await waitFor(() => {
			const inserted = useProjectStore
				.getState()
				.document?.timeline.clips.find((c) => c.assetId === "asset_3");
			expect(inserted?.sourceEndSec).toBe(5);
		});

		// One step for the drop the user made, none for the probe that corrected it.
		expect(past).toHaveLength(1);
		act(() => {
			expect(undo()).toBe(true);
		});
		expect(useProjectStore.getState().document?.timeline.clips).toHaveLength(1);
	});

	it("does not let a probe landing after an undo destroy the redo", async () => {
		// The probe is detached from the drop, so it can resolve at any point — including
		// after the user has already pressed Ctrl+Z. A recording save there ran
		// `pushHistory`, which clears `future` on its way past: redo was gone, wiped by a
		// write the user never made and never saw.
		seed({ ...sampleDoc, assets: [...sampleDoc.assets, unprobed] });
		let landProbe!: (durationSec: number) => void;
		probeVideoDurationMock.mockReturnValue(
			new Promise<number>((resolvePromise) => {
				landProbe = resolvePromise;
			}),
		);
		const { result } = renderTimeline();

		await act(async () => {
			await result.current.insertClipAt("asset_3", 1);
		});
		expect(past).toHaveLength(1);

		act(() => {
			expect(undo()).toBe(true);
		});
		expect(useProjectStore.getState().document?.timeline.clips).toHaveLength(1);
		expect(future).toHaveLength(1);

		await act(async () => {
			landProbe(5);
			// The clip is gone, so only the dimensions half of the probe still has
			// anything to write — and that is exactly the write that used to be recorded.
			await new Promise((resolveTick) => setTimeout(resolveTick, 0));
		});

		expect(past).toHaveLength(0);
		expect(future).toHaveLength(1);
		act(() => {
			expect(redo()).toBe(true);
		});
		expect(useProjectStore.getState().document?.timeline.clips).toHaveLength(2);
	});

	// Holds the first document save until the test releases it; every later one lands at once.
	const gateFirstSave = () => {
		const gate: { release?: () => void } = {};
		let calls = 0;
		bridgeMocks.save.mockImplementation(async (doc: AxcutDocument) => {
			calls += 1;
			if (calls === 1) {
				await new Promise<void>((resolve) => {
					gate.release = resolve;
				});
			}
			return { success: true, document: doc };
		});
		return gate;
	};

	it("lands rapid zoom-level steps in order, one undo step each", async () => {
		seed(docWithZoom);
		const gate = gateFirstSave();
		const { result } = renderTimeline();

		const p4 = result.current.updateZoomDepth("zoom_a", 4);
		const p5 = result.current.updateZoomDepth("zoom_a", 5);
		await waitFor(() => expect(gate.release).toEqual(expect.any(Function)));
		await act(async () => {
			gate.release?.();
			await Promise.all([p4, p5]);
		});

		expect(useProjectStore.getState().document?.zoomRanges[0]?.depth).toBe(5);
		act(() => {
			expect(undo()).toBe(true);
		});
		expect(useProjectStore.getState().document?.zoomRanges[0]?.depth).toBe(4);
	});

	// A custom scale overrides the depth, so a preset that left it in place would change a
	// field the render never reads.
	it("clamps a custom zoom level to the renderer's range, and a preset clears it", async () => {
		seed(docWithZoom);
		const { result } = renderTimeline();

		await act(async () => {
			await result.current.updateZoomCustomScale("zoom_a", 9);
		});
		expect(useProjectStore.getState().document?.zoomRanges[0]?.customScale).toBe(5);

		await act(async () => {
			await result.current.updateZoomDepth("zoom_a", 4);
		});
		const zoom = useProjectStore.getState().document?.zoomRanges[0];
		expect(zoom?.depth).toBe(4);
		expect(zoom?.customScale).toBeUndefined();
	});

	it("keeps a pending zoom level when the 3D tilt is changed before it lands", async () => {
		seed(docWithZoom);
		const gate = gateFirstSave();
		const { result } = renderTimeline();

		const pDepth = result.current.updateZoomDepth("zoom_a", 4);
		const pRotation = result.current.updateZoomRotation("zoom_a", "left");
		await waitFor(() => expect(gate.release).toEqual(expect.any(Function)));
		await act(async () => {
			gate.release?.();
			await Promise.all([pDepth, pRotation]);
		});

		expect(useProjectStore.getState().document?.zoomRanges[0]).toMatchObject({
			depth: 4,
			rotationPreset: "left",
		});
	});

	// A resize built its save from the render's document, outside the zoom chain: whichever of
	// the two saves landed last put the other's field back.
	it("keeps a pending zoom level when the pill is resized before it lands", async () => {
		seed(docWithZoom);
		const gate = gateFirstSave();
		const { result } = renderTimeline();

		const pDepth = result.current.updateZoomDepth("zoom_a", 4);
		const pSpan = result.current.updateZoomSpan("zoom_a", 1500, 3500);
		await waitFor(() => expect(gate.release).toEqual(expect.any(Function)));
		await act(async () => {
			gate.release?.();
			await Promise.all([pDepth, pSpan]);
		});

		expect(useProjectStore.getState().document?.zoomRanges[0]).toMatchObject({
			depth: 4,
			startMs: 1500,
			endMs: 3500,
		});
	});

	// The inspector's "Reset focus point" is a live write and its commit in one click, next to
	// the level buttons. The level landing first also takes the live focus off screen, so the
	// commit has to put it back on top rather than save what it finds.
	it("keeps a pending zoom level when a focus is committed before it lands", async () => {
		seed(docWithZoom);
		const gate = gateFirstSave();
		const { result } = renderTimeline();

		const pDepth = result.current.updateZoomDepth("zoom_a", 4);
		await waitFor(() => expect(gate.release).toEqual(expect.any(Function)));
		act(() => result.current.updateZoomFocusLive("zoom_a", { cx: 0.8, cy: 0.2 }));
		const pCommit = result.current.commitZoomFocus();
		await act(async () => {
			gate.release?.();
			await Promise.all([pDepth, pCommit]);
		});

		expect(useProjectStore.getState().document?.zoomRanges[0]).toMatchObject({
			depth: 4,
			focus: { cx: 0.8, cy: 0.2 },
		});
		// One undo step each, the focus first.
		act(() => {
			expect(undo()).toBe(true);
		});
		expect(useProjectStore.getState().document?.zoomRanges[0]).toMatchObject({
			depth: 4,
			focus: { cx: 0.5, cy: 0.5 },
		});
		act(() => {
			expect(undo()).toBe(true);
		});
		expect(useProjectStore.getState().document?.zoomRanges[0]?.depth).toBe(3);
	});

	// The commit's focus is put back only over a write of its own epoch. A drag abandoned
	// (`ZoomFocusOverlay` unmounts when the focus mode flips to auto) and then undone must stay
	// undone when a bare commit (`endDrag` with nothing in front of it) comes later.
	it("does not put an abandoned drag's focus back after an undo", async () => {
		seed(docWithZoom);
		const { result } = renderTimeline();

		await act(async () => {
			await result.current.updateZoomDepth("zoom_a", 4);
		});
		act(() => result.current.updateZoomFocusLive("zoom_a", { cx: 0.8, cy: 0.2 }));
		act(() => {
			expect(undo()).toBe(true);
		});
		expect(future).toHaveLength(1);

		await act(async () => {
			await result.current.commitZoomFocus();
		});

		expect(useProjectStore.getState().document?.zoomRanges[0]?.focus).toEqual({
			cx: 0.5,
			cy: 0.5,
		});
		expect(future).toHaveLength(1);
	});

	// A zoom write that runs while a focus drag is on screen saves the dragged focus too, so the
	// commit finds nothing left to record. That write's undo step has to reach back to before
	// the drag, or no Ctrl+Z could ever bring the old focus back.
	it("undoes a focus drag with the zoom write that saved it", async () => {
		seed(docWithZoom);
		const { result } = renderTimeline();

		act(() => result.current.updateZoomFocusLive("zoom_a", { cx: 0.8, cy: 0.2 }));
		await act(async () => {
			await result.current.updateZoomDepth("zoom_a", 4);
		});
		await act(async () => {
			await result.current.commitZoomFocus();
		});

		act(() => {
			expect(undo()).toBe(true);
		});
		expect(useProjectStore.getState().document?.zoomRanges[0]).toMatchObject({
			depth: 3,
			focus: { cx: 0.5, cy: 0.5 },
		});
	});

	// Rebase-review finding (queued zoom writes vs. document replacement): a zoom write
	// queued behind a still-pending one starts AFTER an undo has restored the document,
	// and must not apply its stale patch to the replacement. The in-flight write itself
	// is dropped by `saveDocument`'s epoch check; the queued one is the hole.
	it("drops a queued zoom write that starts after an undo replaces the document", async () => {
		seed(docWithZoom);
		const { result } = renderTimeline();
		// One settled write so the undo has a recorded state to restore.
		await act(async () => {
			await result.current.updateZoomDepth("zoom_a", 4);
		});
		expect(useProjectStore.getState().document?.zoomRanges[0]?.depth).toBe(4);

		const gate = gateFirstSave();
		const pRotation = result.current.updateZoomRotation("zoom_a", "left");
		const pCursor = result.current.updateZoomHideCursor("zoom_a", true);
		await waitFor(() => expect(gate.release).toEqual(expect.any(Function)));
		let undid = false;
		act(() => {
			undid = undo();
		});
		expect(undid).toBe(true);
		expect(useProjectStore.getState().document?.zoomRanges[0]?.depth).toBe(3);

		await act(async () => {
			gate.release?.();
			await Promise.allSettled([pRotation, pCursor]);
		});

		// The undo's result stands; neither queued write landed on the restored document.
		expect(useProjectStore.getState().document?.zoomRanges[0]).toMatchObject({ depth: 3 });
		expect(useProjectStore.getState().document?.zoomRanges[0]?.rotationPreset).toBeUndefined();
		expect(useProjectStore.getState().document?.zoomRanges[0]?.hideCursor).toBeUndefined();
	});

	// Same finding through the project-switch path: `loadProject` replaces projectId and
	// document without superseding the queue, and project B deliberately contains the same
	// region id, so a stale patch must not escape detection by id coincidence.
	it("drops queued zoom writes when a project switch replaces the document", async () => {
		seed(docWithZoom);
		const { result } = renderTimeline();
		const projectB: AxcutDocument = {
			...docWithZoom,
			project: { ...docWithZoom.project, id: "proj_b", title: "Project B" },
			zoomRanges: [{ ...docWithZoom.zoomRanges[0]!, depth: 2 }],
		};

		const gate = gateFirstSave();
		const pRotation = result.current.updateZoomRotation("zoom_a", "left");
		const pCursor = result.current.updateZoomHideCursor("zoom_a", true);
		await waitFor(() => expect(gate.release).toEqual(expect.any(Function)));
		bridgeMocks.get.mockResolvedValue({ success: true, document: projectB });
		await act(async () => {
			await useProjectStore.getState().loadProject("proj_b");
		});
		expect(useProjectStore.getState().projectId).toBe("proj_b");

		await act(async () => {
			gate.release?.();
			await Promise.allSettled([pRotation, pCursor]);
		});

		// Project B's own zoom_a is untouched by the stale project-A queue.
		expect(useProjectStore.getState().document?.zoomRanges[0]).toMatchObject({
			id: "zoom_a",
			depth: 2,
		});
		expect(useProjectStore.getState().document?.zoomRanges[0]?.rotationPreset).toBeUndefined();
		expect(useProjectStore.getState().document?.zoomRanges[0]?.hideCursor).toBeUndefined();
	});

	// Rebase-review finding (stalled save blocks the zoom queue): while one zoom save's
	// answer is unknown (bridge never settles), later zoom-pane writes must not queue
	// behind it forever — they are refused until the unknown save settles, then work
	// again. The refusal is the safe half: the unknown save may still land, so racing
	// it would recreate the stale-document overwrite this chain exists to prevent.
	it("refuses zoom writes while a save is unknown and recovers when it settles", async () => {
		seed(docWithZoom);
		vi.useFakeTimers();
		try {
			let hungDoc: AxcutDocument | undefined;
			let releaseHungSave: (result: { success: boolean; document: AxcutDocument }) => void;
			bridgeMocks.save.mockImplementation((doc: AxcutDocument) => {
				hungDoc = doc;
				return new Promise((resolve) => {
					releaseHungSave = (result) => {
						// Settle this one call only; later saves answer immediately.
						bridgeMocks.save.mockImplementation(async (next: AxcutDocument) => ({
							success: true,
							document: next,
						}));
						resolve(result);
					};
				});
			});
			const { result } = renderTimeline();

			let depthOk: boolean | undefined;
			act(() => {
				void result.current.updateZoomDepth("zoom_a", 4).then((ok) => {
					depthOk = ok;
				});
			});
			// Deadline passes with the bridge still silent: the write's result is unknown,
			// reported to the caller as not-taken, and the document is left alone.
			await act(async () => {
				await vi.advanceTimersByTimeAsync(10_000);
			});
			expect(depthOk).toBe(false);
			expect(useProjectStore.getState().document?.zoomRanges[0]?.depth).toBe(3);

			// A later zoom write is refused while that save is still unknown.
			let rotationOk: boolean | undefined;
			await act(async () => {
				rotationOk = await result.current.updateZoomRotation("zoom_a", "left");
			});
			expect(rotationOk).toBe(false);
			expect(useProjectStore.getState().document?.zoomRanges[0]?.rotationPreset).toBeUndefined();

			// The unknown save settles late — it may land — and the refusal clears.
			await act(async () => {
				releaseHungSave({ success: true, document: hungDoc! });
				for (let i = 0; i < 20; i++) await Promise.resolve();
			});
			await act(async () => {
				await result.current.updateZoomDepth("zoom_a", 5);
			});
			expect(useProjectStore.getState().document?.zoomRanges[0]?.depth).toBe(5);
		} finally {
			vi.useRealTimers();
		}
	});

	// A focus commit out of time leaves the zoom chain, but its save can still fail. The drag
	// must come off screen then, as for any failed commit, or a later save persists it.
	it("rolls a focus drag back when its commit fails after the deadline", async () => {
		seed(docWithZoom);
		vi.useFakeTimers();
		try {
			let failHungSave: () => void;
			bridgeMocks.save.mockImplementation(
				() =>
					new Promise((resolve) => {
						failHungSave = () => resolve({ success: false, error: "disk full" });
					}),
			);
			const { result } = renderTimeline();

			act(() => result.current.updateZoomFocusLive("zoom_a", { cx: 0.8, cy: 0.2 }));
			act(() => {
				void result.current.commitZoomFocus();
			});
			// No answer by the deadline: the save may still land, so the drag stays.
			await act(async () => {
				await vi.advanceTimersByTimeAsync(10_000);
			});
			expect(useProjectStore.getState().document?.zoomRanges[0]?.focus).toEqual({
				cx: 0.8,
				cy: 0.2,
			});

			await act(async () => {
				failHungSave();
				for (let i = 0; i < 20; i++) await Promise.resolve();
			});
			expect(useProjectStore.getState().document?.zoomRanges[0]?.focus).toEqual({
				cx: 0.5,
				cy: 0.5,
			});
		} finally {
			vi.useRealTimers();
		}
	});

	// Rebase-review follow-up (unknown save × replacement): the refusal must not outlive
	// its reason. Once an undo bumps the epoch, the stuck save can no longer install
	// anything (`saveDocument` drops it), so it must stop blocking zoom writes — even if
	// the bridge never answers. A project switch does NOT bump the epoch, so there the
	// stuck save can still land and the refusal correctly stays.
	it("stops refusing zoom writes once a replacement makes the unknown save unable to land", async () => {
		seed(docWithZoom);
		vi.useFakeTimers();
		try {
			let hungDoc: AxcutDocument | undefined;
			let releaseHungSave: (result: { success: boolean; document: AxcutDocument }) => void = () => {
				// replaced once the hung save registers
			};
			let saveCalls = 0;
			bridgeMocks.save.mockImplementation((doc: AxcutDocument) => {
				saveCalls += 1;
				if (saveCalls === 2) {
					// The write whose answer never comes; the test never releases it until
					// the very end, and then only to prove the epoch guard drops it.
					hungDoc = doc;
					return new Promise((resolve) => {
						releaseHungSave = resolve;
					});
				}
				return Promise.resolve({ success: true, document: doc });
			});
			const { result } = renderTimeline();

			// One settled write so the undo has a recorded state to restore.
			await act(async () => {
				await result.current.updateZoomDepth("zoom_a", 4);
			});
			expect(useProjectStore.getState().document?.zoomRanges[0]?.depth).toBe(4);

			let depthOk: boolean | undefined;
			act(() => {
				void result.current.updateZoomDepth("zoom_a", 5).then((ok) => {
					depthOk = ok;
				});
			});
			await act(async () => {
				await vi.advanceTimersByTimeAsync(10_000);
			});
			expect(depthOk).toBe(false);

			// The undo replaces the document; the stuck save can no longer install it.
			let undid = false;
			act(() => {
				undid = undo();
			});
			expect(undid).toBe(true);

			// Zoom writes must work again on the restored document.
			await act(async () => {
				const ok = await result.current.updateZoomDepth("zoom_a", 5);
				expect(ok).toBe(true);
			});
			expect(useProjectStore.getState().document?.zoomRanges[0]?.depth).toBe(5);

			// When the stuck save finally settles, the epoch guard drops it — the restored
			// (and since re-edited) document stands.
			await act(async () => {
				releaseHungSave({ success: true, document: hungDoc! });
				for (let i = 0; i < 20; i++) await Promise.resolve();
			});
			expect(useProjectStore.getState().document?.zoomRanges[0]?.depth).toBe(5);
		} finally {
			vi.useRealTimers();
		}
	});

	it("resolves a zoom-level write with whether the save took effect", async () => {
		seed(docWithZoom);
		const { result } = renderTimeline();
		bridgeMocks.save.mockResolvedValueOnce({ success: false, error: "read-only" });

		let ok: boolean | undefined;
		await act(async () => {
			ok = await result.current.updateZoomDepth("zoom_a", 4);
		});

		expect(ok).toBe(false);
		expect(useProjectStore.getState().document?.zoomRanges[0]?.depth).toBe(3);
	});

	it("leaves no undo step behind a focus drag whose commit failed", async () => {
		// The drag used to push its pre-drag document from the FIRST `setDocument`. When
		// the commit then failed, `commitZoomFocus` restored that same document through
		// `setState` — which cannot pop the entry. `past` was left holding a snapshot
		// identical to what was on screen (a Ctrl+Z that visibly does nothing) and
		// `future` had already been wiped by the push.
		seed(docWithZoom);
		const { result } = renderTimeline();

		// An edit and an undo, so there is a redo entry to lose.
		await act(async () => {
			await result.current.updateZoomDepth("zoom_a", 5);
		});
		act(() => {
			expect(undo()).toBe(true);
		});
		expect(past).toHaveLength(0);
		expect(future).toHaveLength(1);

		const beforeDrag = useProjectStore.getState().document;
		bridgeMocks.save.mockResolvedValue({ success: false, error: "disk full" });
		act(() => {
			result.current.updateZoomFocusLive("zoom_a", { cx: 0.2, cy: 0.3 });
			result.current.updateZoomFocusLive("zoom_a", { cx: 0.25, cy: 0.35 });
		});
		await act(async () => {
			await result.current.commitZoomFocus();
		});

		expect(useProjectStore.getState().document).toBe(beforeDrag);
		expect(past).toHaveLength(0);
		expect(future).toHaveLength(1);
		act(() => {
			expect(redo()).toBe(true);
		});
		expect(useProjectStore.getState().document?.zoomRanges[0].depth).toBe(5);
	});

	it("records one undo step for a whole focus drag once it commits", async () => {
		// The other half of the same change: moving the record to the commit must not
		// lose it. Sixty pointermoves, one Ctrl+Z, back to where the drag started.
		seed(docWithZoom);
		const { result } = renderTimeline();

		act(() => {
			for (let i = 0; i < 60; i++) {
				result.current.updateZoomFocusLive("zoom_a", { cx: 0.2 + i / 1000, cy: 0.3 });
			}
		});
		expect(past).toHaveLength(0);

		await act(async () => {
			await result.current.commitZoomFocus();
		});

		expect(past).toHaveLength(1);
		act(() => {
			expect(undo()).toBe(true);
		});
		expect(useProjectStore.getState().document?.zoomRanges[0].focus).toEqual({
			cx: 0.5,
			cy: 0.5,
		});
	});
});

// What a drag's snapshot is allowed to still be holding once the drag is over.
//
// `zoomFocusRollbackRef` / `annotationRollbackRef` hold the document a drag started
// from, kept until the commit that records it. A drag does not always reach a commit,
// and both commits are reachable without one: the inspector's annotation `<textarea>`
// writes live on every keystroke and commits `onBlur`, so closing the panel unmounts the
// focused node before blur can fire (the region's own delete button is an `onClick`, which
// runs after blur, so that route does not reach here) -- and `SliderCell` wires
// mouseup/touchend/keyup straight to `onCommit` with no `onChange` in front, so a bare
// click on a stroke-width thumb reaches `commitAnnotationChange()` carrying that
// leftover. `NewEditorShell` builds ONE `useTimeline()` and hands it to the inspector,
// so the abandonable live write and the bare commit share an instance.
describe("useTimeline drag snapshots", () => {
	const docWithRegions: AxcutDocument = {
		...sampleDoc,
		zoomRanges: [
			{
				id: "zoom_a",
				startMs: 1000,
				endMs: 3000,
				depth: 3,
				focus: { cx: 0.5, cy: 0.5 },
				focusMode: "manual",
				clipId: "clip_a",
				sourceStartSec: 1,
				sourceEndSec: 3,
			},
		],
		annotations: [
			{
				id: "ann_a",
				startMs: 1000,
				endMs: 3000,
				clipId: "clip_a",
				sourceStartSec: 1,
				sourceEndSec: 3,
				type: "text",
				content: "before",
				textContent: "",
				position: { x: 50, y: 50 },
				size: { width: 30, height: 20 },
				style: {
					color: "#ffffff",
					backgroundColor: "transparent",
					fontSize: 32,
					fontFamily: "Inter",
					fontWeight: "bold",
					fontStyle: "normal",
					textDecoration: "none",
					textAlign: "center",
					textAnimation: "none",
				},
				zIndex: 1,
			},
		],
	};

	beforeEach(() => {
		useProjectStore.getState().clear();
		clearHistory();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		probeVideoDimensionsMock.mockResolvedValue({ width: 1920, height: 1080 });
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: docWithRegions,
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	afterEach(() => {
		clearHistory();
		vi.clearAllMocks();
	});

	/** Two recording edits between the abandoned live write and the bare commit, so the
	 *  stale snapshot is one the stack has already buried. */
	async function twoZoomDepthEdits(result: { current: ReturnType<typeof useTimeline> }) {
		await act(async () => {
			await result.current.updateZoomDepth("zoom_a", 4);
		});
		await act(async () => {
			await result.current.updateZoomDepth("zoom_a", 5);
		});
	}

	it("does not hand a bare annotation commit a base the edits since have buried", async () => {
		const { result } = renderTimeline();

		// The keystrokes that never reach their `onBlur`.
		act(() => result.current.updateAnnotationLive("ann_a", { content: "typed" }));
		await twoZoomDepthEdits(result);
		expect(past).toHaveLength(2);

		// The bare click on a slider thumb.
		await act(async () => {
			await result.current.commitAnnotationChange();
		});

		// Same project, so nothing is cleared -- the cost is that one Ctrl+Z jumps over
		// BOTH zoom edits and lands on the document the abandoned typing started from.
		expect(past).toHaveLength(2);
		act(() => {
			expect(undo()).toBe(true);
		});
		const doc = useProjectStore.getState().document;
		expect(doc?.zoomRanges[0].depth).toBe(4);
		expect(doc?.annotations[0].content).toBe("typed");
	});

	it("does not restore a buried document when a bare annotation commit fails", async () => {
		// The worse half: `rollback` is used as a DOCUMENT here, not only as a
		// `historyBase`, so a failed bare commit wrote the stale snapshot back into the
		// store and both zoom edits were silently gone.
		const { result } = renderTimeline();

		act(() => result.current.updateAnnotationLive("ann_a", { content: "typed" }));
		await twoZoomDepthEdits(result);

		const onScreen = useProjectStore.getState().document;
		bridgeMocks.save.mockResolvedValueOnce({ success: false, error: "disk full" });
		await act(async () => {
			await result.current.commitAnnotationChange();
		});

		expect(useProjectStore.getState().document).toBe(onScreen);
		expect(onScreen?.zoomRanges[0].depth).toBe(5);
		expect(onScreen?.annotations[0].content).toBe("typed");
	});

	it("does not hand a bare focus commit a base the edits since have buried", async () => {
		// `ZoomFocusOverlay.handlePointerDown` sets `draggingRef` BEFORE its live write,
		// and that write returns early on a zero-size overlay rect -- so `endDrag` fires
		// `commitZoomFocus()` with nothing in front of it.
		const { result } = renderTimeline();

		act(() => result.current.updateZoomFocusLive("zoom_a", { cx: 0.8, cy: 0.2 }));
		await twoZoomDepthEdits(result);
		expect(past).toHaveLength(2);

		await act(async () => {
			await result.current.commitZoomFocus();
		});

		expect(past).toHaveLength(2);
		act(() => {
			expect(undo()).toBe(true);
		});
		const doc = useProjectStore.getState().document;
		expect(doc?.zoomRanges[0].depth).toBe(4);
		expect(doc?.zoomRanges[0].focus).toEqual({ cx: 0.8, cy: 0.2 });
	});

	it("does not restore a buried document when a bare focus commit fails", async () => {
		const { result } = renderTimeline();

		act(() => result.current.updateZoomFocusLive("zoom_a", { cx: 0.8, cy: 0.2 }));
		await twoZoomDepthEdits(result);

		const onScreen = useProjectStore.getState().document;
		bridgeMocks.save.mockResolvedValueOnce({ success: false, error: "disk full" });
		await act(async () => {
			await result.current.commitZoomFocus();
		});

		expect(useProjectStore.getState().document).toBe(onScreen);
		expect(onScreen?.zoomRanges[0].depth).toBe(5);
	});

	it("still records the pre-drag document when an annotation drag reaches its commit", async () => {
		// The guard must not cost the feature it guards: a drag that ends the way a drag
		// normally ends is still ONE undo step, back to before it.
		const { result } = renderTimeline();

		act(() => result.current.updateAnnotationLive("ann_a", { content: "ty" }));
		act(() => result.current.updateAnnotationLive("ann_a", { content: "typed" }));
		await act(async () => {
			await result.current.commitAnnotationChange();
		});

		expect(past).toHaveLength(1);
		act(() => {
			expect(undo()).toBe(true);
		});
		expect(useProjectStore.getState().document?.annotations[0].content).toBe("before");
	});
});

// Issue #350 — imported audio tracks. The hook wraps the pure ops in
// document/audioTracks.ts (unit-tested separately); these cover the wiring:
// asset lookup, playhead placement, the save, and undo.
describe("useTimeline audio tracks", () => {
	const audioDoc: AxcutDocument = {
		...sampleDoc,
		assets: [
			...sampleDoc.assets,
			{
				id: "audio_1",
				kind: "audio",
				label: "voiceover.mp3",
				originalPath: "/tmp/vo.mp3",
				durationSec: 30,
				cameraTrack: null,
			},
		],
	};

	beforeEach(() => {
		useProjectStore.getState().clear();
		clearHistory();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		probeAudioDurationMock.mockReset();
		probeAudioDurationMock.mockResolvedValue(null);
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: audioDoc,
			revision: 1,
			status: "ready",
			error: null,
			currentTimeSec: 4,
		});
	});

	afterEach(() => {
		vi.clearAllMocks();
	});

	it("addAudioTrack places a track for the asset at the playhead and returns its id", async () => {
		const { result } = renderTimeline();
		let id: string | null = null;
		await act(async () => {
			id = await result.current.addAudioTrack("audio_1");
		});
		const tracks = useProjectStore.getState().document?.audioTracks ?? [];
		expect(tracks).toHaveLength(1);
		expect(id).toBe(tracks[0]?.id);
		expect(tracks[0]).toMatchObject({
			assetId: "audio_1",
			durationSec: 30,
			// Head at the playhead (4s), span the source's own length.
			startMs: 4000,
			label: "voiceover.mp3",
		});
	});

	it("addAudioTrack refuses a non-audio (or unknown) asset", async () => {
		const { result } = renderTimeline();
		let videoId: string | null = "x";
		let missingId: string | null = "x";
		await act(async () => {
			videoId = await result.current.addAudioTrack("asset_1"); // a video asset
			missingId = await result.current.addAudioTrack("nope");
		});
		expect(videoId).toBeNull();
		expect(missingId).toBeNull();
		expect(useProjectStore.getState().document?.audioTracks).toEqual([]);
	});

	it("place / gain update the track and each is one undo step", async () => {
		const { result } = renderTimeline();
		let id = "";
		await act(async () => {
			id = (await result.current.addAudioTrack("audio_1", 2)) ?? "";
		});
		// A lane drag commits the whole span in one write and re-ventilates it.
		await act(async () => {
			await result.current.placeAudioTrack(id, { startMs: 3000, endMs: 8000 });
		});
		await act(async () => {
			await result.current.setAudioTrackGain(id, -6);
		});

		const track = useProjectStore.getState().document?.audioTracks[0];
		expect(track).toMatchObject({
			startMs: 3000,
			endMs: 8000,
			gainDb: -6,
		});

		// Three writes (add + place + gain) → the gain edit undoes first.
		act(() => {
			expect(undo()).toBe(true);
		});
		// Back to the level a new music bed is placed at.
		expect(useProjectStore.getState().document?.audioTracks[0]?.gainDb).toBe(-18);
	});

	it("clamps a track to the content under it, like every other anchored region", async () => {
		// The sample timeline is one 0..10s clip. A track dragged past the end has
		// nothing to anchor to out there — and the exported programme stops at the
		// last clip regardless — so the span is cut at the content, not stored
		// hanging off the end where it could never play.
		const { result } = renderTimeline();
		let id = "";
		await act(async () => {
			id = (await result.current.addAudioTrack("audio_1", 2)) ?? "";
		});
		await act(async () => {
			await result.current.placeAudioTrack(id, { startMs: 9000, endMs: 16_000 });
		});
		const track = useProjectStore.getState().document?.audioTracks[0];
		expect(track).toMatchObject({ startMs: 9000, endMs: 10_000 });
	});

	it("turning loop on fills the rest of the programme, in one undo step", async () => {
		// Looping only means anything when the span exceeds the source, so a toggle
		// that changed nothing else did nothing at all. The sample timeline is one
		// 0..10s clip and the asset is 30s, so the track is created 2..10 (clamped
		// to the content) and filling is a no-op — place it short first.
		const { result } = renderTimeline();
		let id = "";
		await act(async () => {
			id = (await result.current.addAudioTrack("audio_1", 2)) ?? "";
		});
		await act(async () => {
			await result.current.placeAudioTrack(id, { startMs: 2000, endMs: 4000 });
		});
		await act(async () => {
			await result.current.setAudioTrackLoop(id, true);
		});
		const tracks = useProjectStore.getState().document?.audioTracks ?? [];
		expect(tracks[0]).toMatchObject({ startMs: 2000, endMs: 10_000, loop: true });

		// One step: the flag and the fill undo together.
		act(() => {
			expect(undo()).toBe(true);
		});
		const back = useProjectStore.getState().document?.audioTracks[0];
		expect(back).toMatchObject({ endMs: 4000, loop: false });
	});

	it("turning loop off leaves the span alone", async () => {
		// Shrinking back would throw away a length the user may have set by hand.
		const { result } = renderTimeline();
		let id = "";
		await act(async () => {
			id = (await result.current.addAudioTrack("audio_1", 2)) ?? "";
		});
		await act(async () => {
			await result.current.setAudioTrackLoop(id, true);
		});
		const filled = useProjectStore.getState().document?.audioTracks[0]?.endMs;
		await act(async () => {
			await result.current.setAudioTrackLoop(id, false);
		});
		const track = useProjectStore.getState().document?.audioTracks[0];
		expect(track?.loop).toBe(false);
		expect(track?.endMs).toBe(filled);
	});

	it("removeAudioTrack deletes the track", async () => {
		const { result } = renderTimeline();
		let id = "";
		await act(async () => {
			id = (await result.current.addAudioTrack("audio_1")) ?? "";
		});
		await act(async () => {
			await result.current.removeAudioTrack(id);
		});
		expect(useProjectStore.getState().document?.audioTracks).toEqual([]);
	});

	// #350: the toolbar button and the `M` shortcut both call `tl.addAudio`, which opens
	// the OS file picker and hands the result to `importAudioAsset`. Spy on the store's
	// import so these assert the wiring (picker → import), not the import itself.
	it("addAudio imports the picked file, and is a no-op when the picker is cancelled", async () => {
		const importSpy = vi.fn().mockResolvedValue(null);
		useProjectStore.setState({ importAudioAsset: importSpy });
		const pickerMock = vi.fn();
		Object.defineProperty(window, "electronAPI", {
			configurable: true,
			value: { openAudioFilePicker: pickerMock },
		});
		const { result } = renderTimeline();

		// Cancelled picker → nothing imported.
		pickerMock.mockResolvedValueOnce({ success: false });
		await act(async () => {
			await result.current.addAudio();
		});
		expect(importSpy).not.toHaveBeenCalled();

		// Picked a file → imported with its path and display name.
		pickerMock.mockResolvedValueOnce({ success: true, path: "/tmp/bgm.mp3", name: "bgm.mp3" });
		await act(async () => {
			await result.current.addAudio();
		});
		expect(importSpy).toHaveBeenCalledWith("/tmp/bgm.mp3", "bgm.mp3");
	});

	it("addAudio clears region/clip selections after a successful import", async () => {
		// importAudioAsset must resolve an asset for the success path to run.
		useProjectStore.setState({ importAudioAsset: vi.fn().mockResolvedValue({ id: "audio_1" }) });
		Object.defineProperty(window, "electronAPI", {
			configurable: true,
			value: {
				openAudioFilePicker: vi
					.fn()
					.mockResolvedValue({ success: true, path: "/tmp/bgm.mp3", name: "bgm.mp3" }),
			},
		});
		const { result } = renderTimeline();

		// A clip selected before the import (selectClip and selectRegion are mutually
		// exclusive, so a clip is enough to prove the import wipes the local selection)…
		act(() => result.current.selectClip("clip_1"));
		expect(result.current.clipSelection).toBe("clip_1");

		await act(async () => {
			await result.current.addAudio();
		});
		// …is gone after it (the imported track becomes the sole selection).
		expect(result.current.selection).toBeNull();
		expect(result.current.multiSelection).toEqual([]);
		expect(result.current.clipSelection).toBeNull();
	});

	it("addAudio toasts when the file picker itself rejects", async () => {
		toastErrorMock.mockClear();
		const importSpy = vi.fn();
		useProjectStore.setState({ importAudioAsset: importSpy });
		Object.defineProperty(window, "electronAPI", {
			configurable: true,
			value: { openAudioFilePicker: vi.fn().mockRejectedValueOnce(new Error("ipc down")) },
		});
		const { result } = renderTimeline();

		await act(async () => {
			await result.current.addAudio();
		});
		// A picker rejection reaches the localized toast, not an unhandled rejection, and never
		// attempts an import.
		expect(importSpy).not.toHaveBeenCalled();
		expect(toastErrorMock).toHaveBeenCalledTimes(1);
	});

	// #350 regression: a failed import-time probe leaves durationSec at 0, which
	// makes the playback window zero-length. The on-load backfill re-probes and
	// stamps the real duration onto the asset AND the track, so it can play again.
	it("backfills a missing audio duration on load", async () => {
		probeAudioDurationMock.mockResolvedValue(12.5);
		// Asset imported with an unknown duration (probe failed), and a track that
		// cached the resulting 0.
		useProjectStore.setState({
			projectId: "proj_test",
			document: {
				...sampleDoc,
				assets: [
					...sampleDoc.assets,
					{
						id: "audio_2",
						kind: "audio",
						label: "bgm.mp3",
						originalPath: "/tmp/bgm.mp3",
						cameraTrack: null,
					},
				],
				audioTracks: [
					{
						id: "trk_2",
						assetId: "audio_2",
						kind: "music" as const,
						startMs: 0,
						endMs: 1,
						durationSec: 0,
						offsetMs: 0,
						gainDb: 0,
						loop: false,
						fadeInMs: 0,
						fadeOutMs: 0,
						muted: false,
						label: "bgm.mp3",
						origin: "user" as const,
					},
				],
			},
			revision: 1,
			status: "ready",
			error: null,
		});
		renderTimeline();
		await waitFor(() => {
			const doc = useProjectStore.getState().document;
			expect(doc?.assets.find((a) => a.id === "audio_2")?.durationSec).toBe(12.5);
			expect(doc?.audioTracks[0]?.durationSec).toBe(12.5);
		});
		expect(probeAudioDurationMock).toHaveBeenCalledTimes(1);
	});
});

// The wand (`V4Timeline.runAutoZooms`) captures this callback, awaits a
// multi-second cursor-telemetry IPC, and only then calls it. Anything the user
// commits during that wait is in the store but not in the callback's render
// closure, so reading the closure writes back a snapshot that drops their edit.
// Its `add*` siblings compute and save in the same tick, which is why this one
// is the reachable case.
describe("useTimeline.addZoomsBulk reads the document at write time", () => {
	afterEach(() => {
		vi.clearAllMocks();
	});

	beforeEach(() => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		toastErrorMock.mockReset();
		bridgeMocks.save.mockImplementation(async (document: AxcutDocument) => ({
			success: true,
			document,
		}));
		useProjectStore.setState({
			projectId: "proj_test",
			document: sampleDoc,
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	it("does not write back the document from before the telemetry wait", async () => {
		const { result } = renderTimeline();
		// Captured the way the wand captures it: before the wait, not after.
		const addZoomsBulk = result.current.addZoomsBulk;

		// The user's edit lands while the wand is off fetching telemetry.
		const edited: AxcutDocument = {
			...sampleDoc,
			project: { ...sampleDoc.project, title: "Edited while the wand was busy" },
		};
		act(() => {
			useProjectStore.setState({ document: edited, revision: 2 });
		});

		let added: number | undefined;
		await act(async () => {
			added = await addZoomsBulk([
				{ span: { start: 1000, end: 2000 }, focus: { cx: 0.5, cy: 0.5 }, depth: 3 },
			]);
		});

		expect(added).toBe(1);
		const saved = bridgeMocks.save.mock.calls.at(-1)?.[0] as AxcutDocument;
		// The zoom was added, and the edit is still there.
		expect(saved.zoomRanges).toHaveLength(1);
		expect(saved.project.title).toBe("Edited while the wand was busy");
		expect(useProjectStore.getState().document?.project.title).toBe(
			"Edited while the wand was busy",
		);
	});

	// Reading the document fresh is what makes this reachable: the spans were built
	// from the OLD project's telemetry and its ruler, so writing them into whatever is
	// loaded now puts one project's zooms in another. `saveDocument`'s epoch check does
	// not cover it -- the write is issued after the switch, not across it.
	it("writes nothing when the project changed during the telemetry wait", async () => {
		const { result } = renderTimeline();
		const addZoomsBulk = result.current.addZoomsBulk;

		// The user switches projects while the wand is off fetching telemetry.
		act(() => {
			useProjectStore.setState({
				projectId: "proj_switched_to",
				document: sampleDoc,
				revision: 2,
			});
		});

		let added: number | undefined;
		await act(async () => {
			added = await addZoomsBulk([
				{ span: { start: 1000, end: 2000 }, focus: { cx: 0.5, cy: 0.5 }, depth: 3 },
			]);
		});

		expect(added).toBe(0);
		expect(bridgeMocks.save).not.toHaveBeenCalled();
	});
});

describe("useTimeline camera zoom lane", () => {
	const screenDoc: AxcutDocument = {
		...sampleDoc,
		zoomRanges: [],
		cameraZoomRanges: [],
	};
	const talkingHeadDoc: AxcutDocument = {
		...sampleDoc,
		assets: [
			{
				...sampleDoc.assets[0],
				originalPath: "/tmp/recording-7.mov",
				face: null,
			},
		],
	};
	const seed = (doc: AxcutDocument, playheadSec = 2) => {
		useProjectStore.setState({
			projectId: "proj_test",
			document: doc,
			revision: 1,
			status: "ready",
			error: null,
			currentTimeSec: playheadSec,
		});
	};
	const doc = () => useProjectStore.getState().document as AxcutDocument;

	beforeEach(() => {
		useProjectStore.getState().clear();
		clearHistory();
		cursorDataMock.mockRejectedValue(new Error("not read"));
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (d: typeof sampleDoc) => ({
			success: true,
			document: d,
		}));
	});

	it("adds a camera zoom at the playhead, in its own lane", async () => {
		seed(screenDoc, 2);
		const { result } = renderTimeline();
		let id: string | null = null;
		await act(async () => {
			id = result.current.addCameraZoom(2);
		});
		expect(id).toEqual(expect.any(String));
		expect(doc().zoomRanges).toHaveLength(0);
		expect(doc().cameraZoomRanges).toHaveLength(1);
		expect(doc().cameraZoomRanges?.[0]).toMatchObject({
			id,
			startMs: 2000,
			endMs: 4000,
			depth: 3,
			focus: { cx: 0.5, cy: 0.4 },
			focusMode: "auto",
			source: "manual",
		});
		expect(result.current.cameraZoomRegions).toHaveLength(1);
	});

	it("a camera zoom and a screen zoom may overlap; two camera zooms may not", async () => {
		seed(screenDoc, 2);
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.addZoom(2);
		});
		expect(doc().zoomRanges).toHaveLength(1);
		await act(async () => {
			expect(result.current.addCameraZoom(2)).not.toBeNull();
		});
		expect(doc().cameraZoomRanges).toHaveLength(1);
		useProjectStore.setState({ currentTimeSec: 3 });
		await act(async () => {
			expect(result.current.addCameraZoom(2)).toBeNull();
		});
		expect(doc().cameraZoomRanges).toHaveLength(1);
	});

	it("moves a zoom to the camera lane and back, one undo each, id kept", async () => {
		seed(screenDoc, 2);
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.addZoom(2);
		});
		const id = doc().zoomRanges[0].id;
		const depthBefore = doc().zoomRanges[0].depth;
		clearHistory();

		let moved = false;
		await act(async () => {
			moved = await result.current.moveZoomToLane(id, "camera");
		});
		expect(moved).toBe(true);
		expect(doc().zoomRanges).toHaveLength(0);
		// Its point was the screen's: on the camera it follows the face, else the upper middle.
		expect(doc().cameraZoomRanges?.[0]).toMatchObject({
			id,
			depth: depthBefore,
			startMs: 2000,
			endMs: 4000,
			focus: { cx: 0.5, cy: 0.4 },
			focusMode: "auto",
		});

		await act(async () => {
			moved = await result.current.moveZoomToLane(id, "screen");
		});
		expect(moved).toBe(true);
		expect(doc().cameraZoomRanges).toHaveLength(0);
		expect(doc().zoomRanges[0].id).toBe(id);

		await act(async () => {
			await undo();
		});
		expect(doc().cameraZoomRanges?.[0]?.id).toBe(id);
		expect(doc().zoomRanges).toHaveLength(0);
		await act(async () => {
			await undo();
		});
		expect(doc().zoomRanges[0].id).toBe(id);
		expect(doc().cameraZoomRanges).toHaveLength(0);
	});

	it("a camera zoom moved to a screen without a pointer rests on the centre", async () => {
		cursorDataMock.mockResolvedValue({ samples: [] });
		await recordingHasCursor("/tmp/recording-7.mov");
		seed(talkingHeadDoc, 2);
		const { result } = renderTimeline();
		let id: string | null = null;
		await act(async () => {
			id = result.current.addCameraZoom(2);
		});
		await act(async () => {
			await result.current.moveZoomToLane(id as unknown as string, "screen");
		});
		expect(doc().zoomRanges[0]).toMatchObject({
			focus: { cx: 0.5, cy: 0.5 },
			focusMode: "manual",
		});
	});

	it("refuses a move that would overlap", async () => {
		seed(screenDoc, 2);
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.addZoom(2);
			result.current.addCameraZoom(2);
		});
		const id = doc().zoomRanges[0].id;
		const before = doc();
		let moved = true;
		await act(async () => {
			moved = await result.current.moveZoomToLane(id, "camera");
		});
		expect(moved).toBe(false);
		expect(doc()).toBe(before);
	});

	it("Z on a talking head adds a camera zoom", async () => {
		seed(talkingHeadDoc, 2);
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.addZoom(2);
		});
		expect(doc().zoomRanges).toHaveLength(0);
		expect(doc().cameraZoomRanges).toHaveLength(1);
	});

	it("resizing a camera zoom clamps against its own lane only", async () => {
		seed(screenDoc, 5);
		const { result } = renderTimeline();
		await act(async () => {
			// A screen zoom at 2..4 s and one at 5..7 s; the camera zooms at 5..7 s.
			useProjectStore.setState({ currentTimeSec: 2 });
			await result.current.addZoom(2);
			useProjectStore.setState({ currentTimeSec: 5 });
			result.current.addCameraZoom(2);
		});
		const id = doc().cameraZoomRanges?.[0].id as string;
		await act(async () => {
			// Over the screen zoom at 2..4: no wall, it is the other lane.
			await result.current.updateZoomSpan(id, 3000, 7000);
		});
		expect(doc().cameraZoomRanges?.[0]).toMatchObject({ startMs: 3000, endMs: 7000 });
		expect(doc().zoomRanges[0]).toMatchObject({ startMs: 2000, endMs: 4000 });
	});

	it("patches a camera zoom's depth and focus mode in its own lane", async () => {
		seed(screenDoc, 2);
		const { result } = renderTimeline();
		let id = "";
		await act(async () => {
			id = result.current.addCameraZoom(2) as string;
		});
		await act(async () => {
			await result.current.updateZoomDepth(id, 5);
			await result.current.updateZoomFocusMode(id, "manual");
		});
		expect(doc().cameraZoomRanges?.[0]).toMatchObject({ depth: 5, focusMode: "manual" });
		expect(doc().zoomRanges).toHaveLength(0);
	});

	it("deletes camera zooms, one and many", async () => {
		seed(screenDoc, 2);
		const { result } = renderTimeline();
		let id = "";
		await act(async () => {
			id = result.current.addCameraZoom(1) as string;
		});
		await act(async () => {
			await result.current.removeRegions([{ kind: "cameraZoom", id }]);
		});
		expect(doc().cameraZoomRanges).toHaveLength(0);
	});
});

describe("useTimeline face track", () => {
	const point = { t: 1, x: 0.4, y: 0.3 };
	const seedDoc = (asset: Record<string, unknown>) => {
		useProjectStore.setState({
			projectId: "proj_test",
			document: { ...sampleDoc, assets: [{ ...sampleDoc.assets[0], ...asset }] },
			revision: 1,
			status: "ready",
			error: null,
		});
	};
	const findFaceTrack = vi.fn();
	const faceTrackOf = () => useProjectStore.getState().document?.assets[0]?.faceTrack;

	beforeEach(() => {
		useProjectStore.getState().clear();
		clearHistory();
		cursorDataMock.mockRejectedValue(new Error("not read"));
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (d: typeof sampleDoc) => ({
			success: true,
			document: d,
		}));
		findFaceTrack.mockReset();
		Object.defineProperty(window, "electronAPI", {
			configurable: true,
			value: { findFaceTrack, findFace: vi.fn() },
		});
	});

	it("looks once in a talking head's own file and keeps the track", async () => {
		findFaceTrack.mockResolvedValue([point]);
		seedDoc({ originalPath: "/tmp/recording-7.mov", face: null });
		renderTimeline();
		await waitFor(() => expect(faceTrackOf()).toEqual([point]));
		expect(findFaceTrack).toHaveBeenCalledTimes(1);
		expect(findFaceTrack).toHaveBeenCalledWith("/tmp/recording-7.mov", 30, 0, 0);
	});

	it("looks in a screen take's camera file, shifted by the camera's offset", async () => {
		findFaceTrack.mockResolvedValue(null);
		seedDoc({
			cameraTrack: {
				sourcePath: "/tmp/recording-7-webcam.mov",
				startMs: 0,
				offsetMs: -1500,
				visible: true,
				width: 1280,
				height: 720,
			},
		});
		renderTimeline();
		await waitFor(() => expect(faceTrackOf()).toBeNull());
		expect(findFaceTrack).toHaveBeenCalledWith("/tmp/recording-7-webcam.mov", 31.5, -1.5, 0);
	});

	it("writes nothing when the look could not be made", async () => {
		findFaceTrack.mockResolvedValue(undefined);
		seedDoc({ originalPath: "/tmp/recording-7.mov", face: null });
		renderTimeline();
		await waitFor(() => expect(findFaceTrack).toHaveBeenCalledTimes(1));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(faceTrackOf()).toBeUndefined();
	});

	it("puts the track back after an undo across its landing, without looking again", async () => {
		let land: (track: unknown) => void = () => undefined;
		findFaceTrack.mockImplementation(
			() =>
				new Promise((resolve) => {
					land = resolve;
				}),
		);
		seedDoc({ originalPath: "/tmp/recording-7.mov", face: null });
		const { result } = renderTimeline();
		await waitFor(() => expect(findFaceTrack).toHaveBeenCalledTimes(1));
		// An edit made while the look runs, then the track lands.
		await act(async () => {
			result.current.addCameraZoom(2);
		});
		await waitFor(() =>
			expect(useProjectStore.getState().document?.cameraZoomRanges).toHaveLength(1),
		);
		await act(async () => {
			land([point]);
		});
		await waitFor(() => expect(faceTrackOf()).toEqual([point]));
		// Undoing the edit restores the snapshot from before it, which has no track.
		act(() => {
			expect(undo()).toBe(true);
		});
		expect(useProjectStore.getState().document?.cameraZoomRanges ?? []).toHaveLength(0);
		await waitFor(() => expect(faceTrackOf()).toEqual([point]));
		expect(useProjectStore.getState().document?.cameraZoomRanges ?? []).toHaveLength(0);
		expect(findFaceTrack).toHaveBeenCalledTimes(1);
		// The put-back is not an edit: redo is still there.
		expect(future.length).toBe(1);
	});

	it("leaves the picture queued and writes nothing while a take is recording", async () => {
		findFaceTrack.mockResolvedValueOnce("busy").mockResolvedValue([point]);
		seedDoc({ originalPath: "/tmp/recording-7.mov", face: null });
		renderTimeline();
		await waitFor(() => expect(findFaceTrack).toHaveBeenCalledTimes(1));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(faceTrackOf()).toBeUndefined();
		// Any later run of the effect (a document change) asks again.
		act(() => {
			const current = useProjectStore.getState().document;
			if (current)
				useProjectStore.setState({ document: { ...current, zoomRanges: [] }, revision: 2 });
		});
		await waitFor(() => expect(faceTrackOf()).toEqual([point]));
		expect(findFaceTrack).toHaveBeenCalledTimes(2);
	});
});

describe("useTimeline face detection follows the camera's rotation", () => {
	const upright = { t: 1, x: 0.4, y: 0.3 };
	const turned = { t: 1, x: 0.7, y: 0.2 };
	const asset0 = sampleDoc.assets[0];
	const doc = () => useProjectStore.getState().document as AxcutDocument;
	const faceTrackOf = () => doc().assets[0].faceTrack;
	const seed = (asset: Record<string, unknown>) =>
		useProjectStore.setState({
			projectId: "proj_test",
			document: { ...sampleDoc, assets: [{ ...asset0, ...asset } as AxcutDocument["assets"][0]] },
			revision: 1,
			status: "ready",
			error: null,
		});
	const findFaceTrack = vi.fn();
	const findFace = vi.fn();
	const camera = {
		sourcePath: "/tmp/screen-cam.mov",
		startMs: 0,
		offsetMs: 0,
		visible: true,
		width: 1920,
		height: 1080,
	};

	beforeEach(() => {
		useProjectStore.getState().clear();
		clearHistory();
		cursorDataMock.mockRejectedValue(new Error("not read"));
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (d: typeof sampleDoc) => ({
			success: true,
			document: d,
		}));
		findFaceTrack.mockReset();
		findFace.mockReset();
		Object.defineProperty(window, "electronAPI", {
			configurable: true,
			value: { findFaceTrack, findFace },
		});
	});

	it("looks at a rotated take's own picture with its rotation", async () => {
		findFaceTrack.mockResolvedValue([turned]);
		seed({
			originalPath: "/tmp/recording-7.mov",
			face: null,
			video: { codec: "unknown", width: 1080, height: 1920, fps: 0, rotation: 90 },
		});
		renderTimeline();
		await waitFor(() => expect(faceTrackOf()).toEqual([turned]));
		expect(findFaceTrack).toHaveBeenCalledWith("/tmp/recording-7.mov", 30, 0, 90);
	});

	it("looks in a rotated camera file with the camera's rotation, not the take's", async () => {
		findFaceTrack.mockResolvedValue([turned]);
		seed({
			video: { codec: "unknown", width: 1920, height: 1080, fps: 0, rotation: 180 },
			cameraTrack: { ...camera, width: 1080, height: 1920, rotation: 270 },
		});
		renderTimeline();
		await waitFor(() => expect(faceTrackOf()).toEqual([turned]));
		expect(findFaceTrack).toHaveBeenCalledWith("/tmp/screen-cam.mov", 30, 0, 270);
	});

	it("turning a camera drops the old track and looks again at the new rotation", async () => {
		findFaceTrack.mockResolvedValueOnce([upright]);
		seed({ cameraTrack: camera, face: { x: 0.4, y: 0.3 } });
		const { result } = renderTimeline();
		await waitFor(() => expect(faceTrackOf()).toEqual([upright]));
		expect(findFaceTrack).toHaveBeenCalledTimes(1);
		expect(findFaceTrack).toHaveBeenLastCalledWith("/tmp/screen-cam.mov", 30, 0, 0);

		// The second look is held open, so a track put back in the old orientation would show.
		let land: (track: unknown) => void = () => undefined;
		findFaceTrack.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					land = resolve;
				}),
		);
		await act(async () => {
			await result.current.setCameraRotation("asset_1", "camera", 90);
		});
		await waitFor(() => expect(findFaceTrack).toHaveBeenCalledTimes(2));
		expect(findFaceTrack).toHaveBeenLastCalledWith("/tmp/screen-cam.mov", 30, 0, 90);
		await new Promise((resolve) => setTimeout(resolve, 20));
		// Neither the old orientation's track nor a stale restore: nothing until the new look lands.
		expect(faceTrackOf()).toBeUndefined();
		await act(async () => {
			land([turned]);
		});
		await waitFor(() => expect(faceTrackOf()).toEqual([turned]));
		expect(findFaceTrack).toHaveBeenCalledTimes(2);
	});

	it("turning a take's own picture does the same for the head track", async () => {
		findFaceTrack.mockResolvedValueOnce([upright]).mockResolvedValueOnce([turned]);
		seed({ originalPath: "/tmp/recording-7.mov", face: null });
		const { result } = renderTimeline();
		await waitFor(() => expect(faceTrackOf()).toEqual([upright]));
		await act(async () => {
			await result.current.setCameraRotation("asset_1", "main", 90);
		});
		await waitFor(() => expect(faceTrackOf()).toEqual([turned]));
		expect(findFaceTrack).toHaveBeenCalledTimes(2);
		expect(findFaceTrack).toHaveBeenLastCalledWith("/tmp/recording-7.mov", 30, 0, 90);
	});

	it("an undo back to a rotation puts that rotation's track back without a new look", async () => {
		findFaceTrack.mockResolvedValueOnce([upright]).mockResolvedValueOnce([turned]);
		seed({ cameraTrack: camera, face: { x: 0.4, y: 0.3 } });
		const { result } = renderTimeline();
		await waitFor(() => expect(faceTrackOf()).toEqual([upright]));
		await act(async () => {
			await result.current.setCameraRotation("asset_1", "camera", 90);
		});
		await waitFor(() => expect(faceTrackOf()).toEqual([turned]));
		act(() => {
			expect(undo()).toBe(true);
		});
		await waitFor(() => expect(faceTrackOf()).toEqual([upright]));
		expect(findFaceTrack).toHaveBeenCalledTimes(2);
	});

	it("a look that lands after the camera was turned again is not written", async () => {
		let land: (track: unknown) => void = () => undefined;
		findFaceTrack.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					land = resolve;
				}),
		);
		findFaceTrack.mockResolvedValue([turned]);
		seed({ cameraTrack: camera, face: { x: 0.4, y: 0.3 } });
		const { result } = renderTimeline();
		await waitFor(() => expect(findFaceTrack).toHaveBeenCalledTimes(1));
		await act(async () => {
			await result.current.setCameraRotation("asset_1", "camera", 90);
		});
		await act(async () => {
			land([upright]);
		});
		await waitFor(() => expect(faceTrackOf()).toEqual([turned]));
		expect(findFaceTrack).toHaveBeenLastCalledWith("/tmp/screen-cam.mov", 30, 0, 90);
	});

	it("a put-back still waiting when the camera is turned again is dropped, and the new rotation is looked at", async () => {
		const faceLooks: Array<(track: unknown) => void> = [];
		findFaceTrack
			.mockResolvedValueOnce([upright]) // rotation 0
			.mockResolvedValueOnce(undefined) // rotation 90: could not look, nothing is cached for it
			.mockImplementation(
				() =>
					new Promise((resolve) => {
						faceLooks.push(resolve);
					}),
			);
		seed({ cameraTrack: camera, face: { x: 0.4, y: 0.3 } });
		const { result } = renderTimeline();
		await waitFor(() => expect(faceTrackOf()).toEqual([upright]));
		await act(async () => {
			await result.current.setCameraRotation("asset_1", "camera", 90);
		});
		await waitFor(() => expect(findFaceTrack).toHaveBeenCalledTimes(2));

		// Back to 0: the rotation-0 track is put back from the cache, but the put-back is held.
		let release: (outcome: "idle") => void = () => undefined;
		waitForDocumentSavesMock.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					release = resolve as typeof release;
				}),
		);
		await act(async () => {
			await result.current.setCameraRotation("asset_1", "camera", 0);
		});
		await waitFor(() => expect(waitForDocumentSavesMock).toHaveBeenCalled());
		expect(faceTrackOf()).toBeUndefined();

		// Turned again while it waits: this look is held open too.
		await act(async () => {
			await result.current.setCameraRotation("asset_1", "camera", 180);
		});
		await waitFor(() => expect(findFaceTrack).toHaveBeenCalledTimes(3));
		expect(findFaceTrack).toHaveBeenLastCalledWith("/tmp/screen-cam.mov", 30, 0, 180);

		// The put-back is released first: the rotation-0 track must not be installed on a 180 picture.
		await act(async () => {
			release("idle");
		});
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(faceTrackOf()).toBeUndefined();

		await act(async () => {
			faceLooks[0]([turned]);
		});
		await waitFor(() => expect(faceTrackOf()).toEqual([turned]));
		expect(findFaceTrack).toHaveBeenCalledTimes(3);
	});

	it("looks for a take's first face at its rotation", async () => {
		findFace.mockResolvedValue({ x: 0.5, y: 0.3, h: 0.2 });
		findFaceTrack.mockResolvedValue(undefined);
		seed({
			originalPath: "/tmp/me-talking.mp4",
			video: { codec: "unknown", width: 1080, height: 1920, fps: 0, rotation: 90 },
		});
		renderTimeline();
		await waitFor(() => expect(doc().assets[0].face).toEqual({ x: 0.5, y: 0.3, h: 0.2 }));
		expect(findFace).toHaveBeenCalledWith("/tmp/me-talking.mp4", 30, 90);
	});

	it("writes null for a take's first look that finds no face", async () => {
		findFace.mockResolvedValue(null);
		findFaceTrack.mockResolvedValue(undefined);
		seed({ originalPath: "/tmp/me-talking.mp4" });
		renderTimeline();
		await waitFor(() => expect(doc().assets[0].face).toBeNull());
	});

	it("does not look again for a face that is there while the rotation stays", async () => {
		findFaceTrack.mockResolvedValue(undefined);
		seed({ originalPath: "/tmp/me-talking.mp4", face: { x: 0.5, y: 0.3 } });
		renderTimeline();
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(findFace).not.toHaveBeenCalled();
	});

	describe("the eye line of a camera take that is turned", () => {
		const faces: unknown[] = [];
		let unsubscribe = () => undefined;
		beforeEach(() => {
			faces.length = 0;
			findFaceTrack.mockResolvedValue(undefined);
			seed({ originalPath: "/tmp/me-talking.mp4", face: { x: 0.5, y: 0.3 } });
			unsubscribe = useProjectStore.subscribe((state) => {
				faces.push(state.document?.assets[0]?.face);
			});
		});
		afterEach(() => unsubscribe());

		it("is looked for again on the upright picture and written over, never unset", async () => {
			findFace.mockResolvedValue({ x: 0.2, y: 0.6, h: 0.1 });
			const { result } = renderTimeline();
			await act(async () => {
				await result.current.setCameraRotation("asset_1", "main", 90);
			});
			await waitFor(() => expect(doc().assets[0].face).toEqual({ x: 0.2, y: 0.6, h: 0.1 }));
			expect(findFace).toHaveBeenCalledTimes(1);
			expect(findFace).toHaveBeenCalledWith("/tmp/me-talking.mp4", 30, 90);
			expect(faces.length).toBeGreaterThan(0);
			expect(faces).not.toContain(undefined);
		});

		// `findFace` answers null both for "no face" and for a look that failed (no helper, a
		// picture that could not be read): the eye line the turn carried over is kept, not wiped.
		it("keeps the face turned with the picture when the new look finds none", async () => {
			findFace.mockResolvedValue(null);
			const { result } = renderTimeline();
			await act(async () => {
				await result.current.setCameraRotation("asset_1", "main", 90);
			});
			await waitFor(() => expect(findFace).toHaveBeenCalledTimes(1));
			await new Promise((resolve) => setTimeout(resolve, 20));
			// (0.5, 0.3) turned 90 clockwise.
			const face = doc().assets[0].face;
			expect(face?.x).toBeCloseTo(0.7, 10);
			expect(face?.y).toBeCloseTo(0.5, 10);
			expect(faces).not.toContain(null);
			expect(faces).not.toContain(undefined);
		});

		it("is one undo step: the turn and its turned face come back together", async () => {
			findFace.mockResolvedValue(undefined);
			const { result } = renderTimeline();
			await act(async () => {
				await result.current.setCameraRotation("asset_1", "main", 90);
			});
			await waitFor(() => expect(findFace).toHaveBeenCalledTimes(1));
			expect(doc().assets[0].video?.rotation).toBe(90);
			act(() => {
				expect(undo()).toBe(true);
			});
			expect(doc().assets[0].video?.rotation).toBeUndefined();
			expect(doc().assets[0].face).toEqual({ x: 0.5, y: 0.3 });
			act(() => {
				expect(undo()).toBe(false);
			});
		});

		it("keeps what it had when the look could not be made", async () => {
			findFace.mockResolvedValue(undefined);
			const { result } = renderTimeline();
			await act(async () => {
				await result.current.setCameraRotation("asset_1", "main", 90);
			});
			await waitFor(() => expect(findFace).toHaveBeenCalledTimes(1));
			await new Promise((resolve) => setTimeout(resolve, 20));
			// What the turn carried over: (0.5, 0.3) turned 90 clockwise.
			const face = doc().assets[0].face;
			expect(face?.x).toBeCloseTo(0.7, 10);
			expect(face?.y).toBeCloseTo(0.5, 10);
			expect(faces).not.toContain(undefined);
		});
	});
});

describe("useTimeline a take's first face moves its screen zooms to the camera lane", () => {
	const yours = {
		id: "zoom_yours",
		startMs: 1000,
		endMs: 2000,
		depth: 3 as const,
		focus: { cx: 0.7, cy: 0.2 },
		focusMode: "manual" as const,
		clipId: "clip_a",
	};
	// A camera take imported as a file: nothing says it is a talking head until its face is found.
	const cameraFileDoc: AxcutDocument = {
		...sampleDoc,
		assets: [{ ...sampleDoc.assets[0], originalPath: "/tmp/me-talking.mp4" }],
		zoomRanges: [yours],
		cameraZoomRanges: [],
	};
	const doc = () => useProjectStore.getState().document as AxcutDocument;
	const seed = (document: AxcutDocument) =>
		useProjectStore.setState({
			projectId: "proj_test",
			document,
			revision: 1,
			status: "ready",
			error: null,
			currentTimeSec: 0,
		});

	beforeEach(() => {
		useProjectStore.getState().clear();
		clearHistory();
		cursorDataMock.mockRejectedValue(new Error("not read"));
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (d: typeof sampleDoc) => ({
			success: true,
			document: d,
		}));
	});

	it("in the background face write, which undo skips", async () => {
		const findFace = vi.fn().mockResolvedValue({ x: 0.5, y: 0.3, h: 0.2 });
		Object.defineProperty(window, "electronAPI", {
			configurable: true,
			value: { findFace, findFaceTrack: vi.fn().mockResolvedValue(undefined) },
		});
		seed(cameraFileDoc);
		renderTimeline();
		await waitFor(() => expect(doc().assets[0].face).toEqual({ x: 0.5, y: 0.3, h: 0.2 }));
		expect(doc().zoomRanges).toEqual([]);
		// Its own focus: it already framed that picture.
		expect(doc().cameraZoomRanges).toEqual([yours]);
		expect(past.length).toBe(0);
	});

	it("in the yapping edit's own save", async () => {
		Object.defineProperty(window, "electronAPI", {
			configurable: true,
			value: { findFace: vi.fn(), findFaceTrack: vi.fn().mockResolvedValue(undefined) },
		});
		seed(cameraFileDoc);
		const { result } = renderTimeline();
		clearHistory();
		await act(async () => {
			await result.current.applyYapping([
				{
					assetId: "asset_1",
					face: { x: 0.5, y: 0.35 },
					talkingHeadOnly: true,
					transcript: null,
					plan: {
						cuts: [],
						zooms: [{ start: 5, end: 7, scale: 1.3, motion: "hold" }],
						stats: { cutSec: 0, badPieces: 0, pieces: 1 },
					},
				},
			]);
		});
		expect(doc().zoomRanges).toEqual([]);
		expect(doc().cameraZoomRanges?.map((z) => z.id)).toContain("zoom_yours");
		expect(doc().cameraZoomRanges?.find((z) => z.id === "zoom_yours")).toEqual(yours);
		expect(past.length).toBe(1);
	});
});

describe("useTimeline auto camera zooms and the yapping punch-ins", () => {
	const clipOf = (id: string, startSec: number, endSec: number) => ({
		id,
		assetId: "asset_1",
		sourceStartSec: startSec,
		sourceEndSec: endSec,
		timelineStartSec: startSec,
		timelineEndSec: endSec,
		wordRefs: [],
		origin: "user" as const,
		reason: "",
	});
	const headDoc = (extra: Partial<AxcutDocument> = {}): AxcutDocument => ({
		...sampleDoc,
		assets: [{ ...sampleDoc.assets[0], originalPath: "/tmp/recording-7.mov", face: null }],
		timeline: {
			...sampleDoc.timeline,
			clips: [clipOf("c1", 0, 4), clipOf("c2", 4, 8), clipOf("c3", 8, 12), clipOf("c4", 12, 16)],
		},
		zoomRanges: [],
		cameraZoomRanges: [],
		...extra,
	});
	const seed = (document: AxcutDocument) => {
		useProjectStore.setState({
			projectId: "proj_test",
			document,
			revision: 1,
			status: "ready",
			error: null,
			currentTimeSec: 0,
		});
	};
	const doc = () => useProjectStore.getState().document as AxcutDocument;

	beforeEach(() => {
		useProjectStore.getState().clear();
		clearHistory();
		cursorDataMock.mockRejectedValue(new Error("not read"));
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (d: typeof sampleDoc) => ({
			success: true,
			document: d,
		}));
		// The face look of a talking head would write the asset in the middle of these tests.
		Object.defineProperty(window, "electronAPI", {
			configurable: true,
			value: { findFaceTrack: vi.fn().mockResolvedValue(undefined), findFace: vi.fn() },
		});
	});

	it("addAutoCameraZooms pushes in clip 2, clip 4 being yours in one undo step, and a re-run replaces only its own", async () => {
		const manual = {
			id: "camzoom_mine",
			startMs: 12_500,
			endMs: 13_500,
			depth: 3 as const,
			focus: { cx: 0.5, cy: 0.4 },
			source: "manual" as const,
		};
		seed(headDoc({ cameraZoomRanges: [manual] }));
		const { result } = renderTimeline();
		clearHistory();
		let count = 0;
		await act(async () => {
			count = await result.current.addAutoCameraZooms();
		});
		expect(count).toBe(1);
		const ids = () => (doc().cameraZoomRanges ?? []).map((z) => z.id);
		const punched = () => (doc().cameraZoomRanges ?? []).filter((z) => z.id.startsWith("cpunch_"));
		expect(punched().map((z) => z.startMs)).toEqual([4000]);
		expect(ids()).toContain("camzoom_mine");
		expect(past.length).toBe(1);

		const firstRun = punched().map((z) => z.id);
		// Its punch-in was changed since (deepened): a re-run puts back its own, under a new id.
		act(() => {
			useProjectStore.setState({
				document: {
					...doc(),
					cameraZoomRanges: (doc().cameraZoomRanges ?? []).map((z) =>
						z.id.startsWith("cpunch_") ? { ...z, depth: 4 as const } : z,
					),
				},
			});
		});
		await act(async () => {
			count = await result.current.addAutoCameraZooms();
		});
		expect(count).toBe(1);
		expect(punched()).toHaveLength(1);
		expect(punched()[0].depth).toBe(2);
		expect(punched().map((z) => z.id)).not.toEqual(firstRun);
		expect(ids()).toContain("camzoom_mine");

		await act(async () => {
			await undo();
		});
		expect(punched().map((z) => z.id)).toEqual(firstRun);
	});

	it("yapping writes its punch-ins on the talking head to the camera lane, and replaces its own on both", async () => {
		const old = (id: string) => ({
			id,
			startMs: 1000,
			endMs: 2000,
			depth: 1 as const,
			focus: { cx: 0.5, cy: 0.5 },
			source: "auto" as const,
		});
		seed(headDoc({ zoomRanges: [old("yap_old_screen")], cameraZoomRanges: [old("yap_old_cam")] }));
		const { result } = renderTimeline();
		let ok = false;
		await act(async () => {
			ok = await result.current.applyYapping([
				{
					assetId: "asset_1",
					face: { x: 0.5, y: 0.4 },
					talkingHeadOnly: true,
					transcript: null,
					plan: {
						cuts: [],
						zooms: [{ start: 5, end: 7, scale: 1.5, motion: "hold" }],
						stats: { cutSec: 0, badPieces: 0, pieces: 1 },
					},
				},
			]);
		});
		expect(ok).toBe(true);
		expect(doc().zoomRanges).toEqual([]);
		expect(doc().cameraZoomRanges).toHaveLength(1);
		expect(doc().cameraZoomRanges?.[0]).toMatchObject({
			startMs: 5000,
			endMs: 7000,
			customScale: 1.5,
			motion: "hold",
			source: "auto",
		});
		expect(doc().cameraZoomRanges?.[0].id.startsWith("yap_")).toBe(true);
	});

	it("yapping puts a talking head's zooms on the camera lane even when no face was found", async () => {
		seed(headDoc());
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.applyYapping([
				{
					assetId: "asset_1",
					face: null,
					talkingHeadOnly: true,
					transcript: null,
					plan: {
						cuts: [],
						zooms: [{ start: 5, end: 7, scale: 1.2, motion: "in" }],
						stats: { cutSec: 0, badPieces: 0, pieces: 1 },
					},
				},
			]);
		});
		expect(doc().zoomRanges).toHaveLength(0);
		expect(doc().cameraZoomRanges).toHaveLength(1);
	});

	it("addAutoCameraZooms saves nothing and records no undo step when nothing would change", async () => {
		seed(headDoc());
		const { result } = renderTimeline();
		clearHistory();
		let count: number | null = null;
		await act(async () => {
			count = await result.current.addAutoCameraZooms();
		});
		expect(count).toBe(2);
		expect(past.length).toBe(1);
		const saves = bridgeMocks.save.mock.calls.length;
		const before = doc();
		await act(async () => {
			count = await result.current.addAutoCameraZooms();
		});
		// The same two punch-ins: answered as such, with no save and no empty undo step.
		expect(count).toBe(2);
		expect(doc()).toBe(before);
		expect(bridgeMocks.save.mock.calls.length).toBe(saves);
		expect(past.length).toBe(1);
	});

	it("addAutoCameraZooms punches in between the trim holes of one talking-head clip", async () => {
		const trim = (id: string, startSec: number, endSec: number) => ({
			id,
			assetId: "asset_1",
			clipId: "c1",
			startSec,
			endSec,
			reason: "",
			origin: "user" as const,
		});
		seed(
			headDoc({
				timeline: {
					...sampleDoc.timeline,
					clips: [clipOf("c1", 0, 20)],
					trimRanges: [trim("t1", 5, 7), trim("t2", 12, 14)],
				},
			}),
		);
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.addAutoCameraZooms();
		});
		expect((doc().cameraZoomRanges ?? []).map((z) => [z.startMs, z.endMs, z.clipId])).toEqual([
			[7000, 12_000, "c1"],
		]);
	});

	it("addAutoCameraZooms answers null when the save fails, not 0", async () => {
		seed(headDoc());
		const { result } = renderTimeline();
		bridgeMocks.save.mockResolvedValue({ success: false, error: "disk" });
		let count: number | null = 0;
		await act(async () => {
			count = await result.current.addAutoCameraZooms();
		});
		expect(count).toBeNull();
	});

	it("yapping keeps a screen take's zooms on the screen lane", async () => {
		seed({ ...sampleDoc, cameraZoomRanges: [] });
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.applyYapping([
				{
					assetId: "asset_1",
					face: null,
					talkingHeadOnly: false,
					transcript: null,
					plan: {
						cuts: [],
						zooms: [{ start: 2, end: 4, scale: 1.2, motion: "in" }],
						stats: { cutSec: 0, badPieces: 0, pieces: 1 },
					},
				},
			]);
		});
		expect(doc().zoomRanges).toHaveLength(1);
		expect(doc().cameraZoomRanges).toHaveLength(0);
	});
});

describe("useTimeline.setCameraRotation", () => {
	const crop = { x: 0.2, y: 0.1, width: 0.6, height: 0.6 };
	const camera = {
		sourcePath: "/tmp/screen-cam.mov",
		startMs: 0,
		offsetMs: 0,
		visible: true,
		width: 1920,
		height: 1080,
	};
	/** A screen take with its camera, framed by hand and followed by a face, with a camera zoom. */
	const framed = (): AxcutDocument => ({
		...sampleDoc,
		assets: [
			{
				...sampleDoc.assets[0],
				cameraTrack: camera,
				face: { x: 0.4, y: 0.3 },
				faceTrack: [{ t: 0, x: 0.4, y: 0.3 }],
			},
		],
		timeline: {
			...sampleDoc.timeline,
			clips: [
				{
					...sampleDoc.timeline.clips[0],
					look: { webcamCropRegion: crop, webcamCropPan: { x: 0.3, y: 0.9 } },
				},
			],
		},
		cameraZoomRanges: [
			{
				id: "cz_1",
				startMs: 1000,
				endMs: 2000,
				clipId: "clip_a",
				depth: 3,
				focus: { cx: 0.9, cy: 0.9 },
				focusMode: "manual",
			},
		],
	});
	const current = () => useProjectStore.getState().document as AxcutDocument;
	const track = () => current().assets[0].cameraTrack;

	beforeEach(() => {
		useProjectStore.getState().clear();
		clearHistory();
		cursorDataMock.mockRejectedValue(new Error("not read"));
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (d: typeof sampleDoc) => ({
			success: true,
			document: d,
		}));
		// The background look for a face finds nothing to write here.
		Object.defineProperty(window, "electronAPI", {
			configurable: true,
			value: { findFaceTrack: vi.fn().mockResolvedValue(undefined), findFace: vi.fn() },
		});
		useProjectStore.setState({
			projectId: "proj_test",
			document: framed(),
			revision: 1,
			status: "ready",
			error: null,
		});
	});

	it("turns the camera, with its size, in one saved document", async () => {
		const { result } = renderTimeline();
		let saved = false;
		await act(async () => {
			saved = await result.current.setCameraRotation("asset_1", "camera", 90);
		});
		expect(saved).toBe(true);
		expect(track()).toMatchObject({ rotation: 90, width: 1080, height: 1920 });
		expect(bridgeMocks.save).toHaveBeenCalledTimes(1);
		const written = bridgeMocks.save.mock.calls[0][0] as AxcutDocument;
		expect(written.assets[0].cameraTrack).toMatchObject({ rotation: 90, width: 1080 });
		expect(written.assets[0].faceTrack).toBeUndefined();
		expect(written.assets[0].face).toEqual({ x: 0.4, y: 0.3 });
	});

	it("is one undo step: rotation, size, crop, zoom focus and face track come back together", async () => {
		const before = current();
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.setCameraRotation("asset_1", "camera", 90);
		});
		expect(past).toHaveLength(1);
		const turned = current();
		expect(turned.timeline.clips[0].look).toBeUndefined();
		expect(turned.cameraZoomRanges[0]).toMatchObject({ focus: { cx: 0.5, cy: 0.4 } });

		act(() => {
			expect(undo()).toBe(true);
		});
		expect(current()).toEqual(before);
		expect(track()).toMatchObject({ width: 1920, height: 1080 });
		expect(track()?.rotation).toBeUndefined();
		expect(current().timeline.clips[0].look).toMatchObject({ webcamCropRegion: crop });
		expect(current().cameraZoomRanges[0].focus).toEqual({ cx: 0.9, cy: 0.9 });
		expect(current().assets[0].faceTrack).toEqual([{ t: 0, x: 0.4, y: 0.3 }]);

		act(() => {
			expect(redo()).toBe(true);
		});
		expect(current()).toEqual(turned);
		expect(track()).toMatchObject({ rotation: 90, width: 1080, height: 1920 });
		expect(current().assets[0].faceTrack).toBeUndefined();
	});

	it("writes nothing, and records no undo step, for the turn it already has", async () => {
		const { result } = renderTimeline();
		let saved = true;
		await act(async () => {
			saved = await result.current.setCameraRotation("asset_1", "camera", 0);
		});
		expect(saved).toBe(false);
		expect(bridgeMocks.save).not.toHaveBeenCalled();
		expect(past).toHaveLength(0);
	});
});

describe("useTimeline.refreshGraphics with a retired template", () => {
	// Regression pin, not a RED test: it passes before the change and must keep passing. The four
	// built-in HyperFrames templates leave the Graphics tab, but a project that has one still
	// re-renders it by its templateId. The tab's filter is tested in electron/graphics/retired.test.ts.
	it("still renders an old project's builtin:hook graphic with its template id", async () => {
		useProjectStore.getState().clear();
		for (const mock of Object.values(bridgeMocks)) mock.mockReset();
		bridgeMocks.save.mockImplementation(async (doc: typeof sampleDoc) => ({
			success: true,
			document: doc,
		}));
		const base = graphicsDocument();
		const doc = {
			...base,
			annotations: [
				{
					id: "ann_1",
					startMs: 0,
					endMs: 3000,
					type: "graphic",
					content: "",
					position: { x: 0, y: 0 },
					size: { width: 100, height: 100 },
					graphicData: {
						graphicId: "g_1",
						templateId: "builtin:hook",
						name: "Hook",
						fields: [{ id: "text", label: "Text", value: "Hi" }],
						frames: [{ path: "/old/frame.png", atMs: 0 }],
						durationMs: 3000,
						holdMs: 2600,
					},
				},
			],
		} as unknown as AxcutDocument;
		useProjectStore.setState({
			projectId: "proj_1",
			document: doc,
			currentTimeSec: 0,
			revision: 1,
			status: "ready",
			error: null,
		});
		const render = vi.fn().mockResolvedValue({
			frames: [{ path: "/old/frame.png", atMs: 0 }],
			durationMs: 3000,
			holdMs: 2600,
		});
		Object.defineProperty(window, "electronAPI", {
			configurable: true,
			value: { graphics: { render } },
		});
		const { result } = renderTimeline();
		await act(async () => {
			await result.current.refreshGraphics();
		});
		expect(render).toHaveBeenCalledWith(expect.objectContaining({ templateId: "builtin:hook" }));
	});
});
