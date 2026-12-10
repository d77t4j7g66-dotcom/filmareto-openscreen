// @vitest-environment jsdom
// A camera filmed on its side is shown upright in the camera pane: its framing thumbnail turns with
// CSS and takes the swapped natural size, so the frame the user drags is in the space the crop is
// stored in. The "Rotate camera" control is a slot of the pane, placed ahead of "Frame position".

import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { LOCALE_STORAGE_KEY } from "@/i18n/config";
import type { QuarterTurns } from "@/lib/ai-edition/document/cameraRotation";
import { type AxcutDocument, createEmptyDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { LayoutPane } from "./RightPanes";

// A Mac: the camera can be turned, which is what makes a take of the camera alone worth a pane.
vi.mock("@/utils/platformUtils", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/utils/platformUtils")>()),
	canRotateCamera: () => true,
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));
const segmentation = vi.hoisted(() => ({ supported: false, segmentCameraFrame: vi.fn() }));
vi.mock("@/native/hooks/useSegmentationSupport", () => ({
	useCanSegmentCamera: () => segmentation.supported,
}));
vi.mock("@/native/compositorViewClient", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/native/compositorViewClient")>()),
	segmentCameraFrame: segmentation.segmentCameraFrame,
}));

function screenWithCamera(rotation?: QuarterTurns): AxcutDocument {
	const base = createEmptyDocument({ title: "T", projectId: "p1" });
	return {
		...base,
		assets: [
			{
				kind: "video",
				id: "a1",
				label: "a1",
				originalPath: "/a1.mp4",
				cameraTrack: {
					sourcePath: "/cam.mov",
					startMs: 0,
					offsetMs: 0,
					visible: true,
					// Stored as shown: a turned camera has its size swapped.
					width: rotation === 90 || rotation === 270 ? 1080 : 1920,
					height: rotation === 90 || rotation === 270 ? 1920 : 1080,
					...(rotation ? { rotation } : {}),
				},
				video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
			},
		],
		timeline: {
			...base.timeline,
			clips: [
				{
					id: "c1",
					assetId: "a1",
					sourceStartSec: 0,
					sourceEndSec: 5,
					timelineStartSec: 0,
					timelineEndSec: 5,
					wordRefs: [],
					origin: "user" as const,
					reason: "",
				},
			],
		},
		legacyEditor: {},
	} as unknown as AxcutDocument;
}

function mount(doc: AxcutDocument, ui: React.ReactNode = <LayoutPane />) {
	useProjectStore.setState({
		document: doc,
		projectId: doc.project.id,
		revision: 1,
		status: "ready",
		currentTimeSec: 0,
	});
	return render(<I18nProvider>{ui}</I18nProvider>);
}

/** The framing thumbnail's video, its file reporting `width` x `height`. */
function framingVideo(width: number, height: number) {
	const video = document.querySelector("video") as HTMLVideoElement;
	Object.defineProperty(video, "videoWidth", { value: width, configurable: true });
	Object.defineProperty(video, "videoHeight", { value: height, configurable: true });
	Object.defineProperty(video, "duration", { value: 4, configurable: true });
	act(() => {
		fireEvent.loadedMetadata(video);
	});
	return video;
}
const box = (video: HTMLVideoElement) => {
	const found = video.closest("[data-aspect]") as HTMLElement | null;
	if (!found) throw new Error("no framing box");
	return found;
};

beforeEach(() => {
	localStorage.clear();
	localStorage.setItem(LOCALE_STORAGE_KEY, "en");
});
afterEach(() => {
	cleanup();
	localStorage.clear();
	useProjectStore.getState().clear();
});

describe("the camera pane's framing thumbnail", () => {
	it("shows the file as it is, in its own shape, when the camera is not turned", () => {
		mount(screenWithCamera());
		const video = framingVideo(1920, 1080);
		expect(video.style.transform).toBe("");
		expect(Number(box(video).dataset.aspect)).toBeCloseTo(16 / 9);
	});

	it("turns the video and shapes the frame by the upright picture for a quarter turn", () => {
		mount(screenWithCamera(90));
		const video = framingVideo(1920, 1080);
		expect(video.style.transform).toContain("rotate(90deg)");
		// 1080 wide and 1920 tall once turned: the frame is dragged over THAT, the space the crop is in.
		expect(Number(box(video).dataset.aspect)).toBeCloseTo(9 / 16);
	});

	it("turns a half turn in place", () => {
		mount(screenWithCamera(180));
		const video = framingVideo(1920, 1080);
		expect(video.style.transform).toContain("rotate(180deg)");
		expect(Number(box(video).dataset.aspect)).toBeCloseTo(16 / 9);
	});
});

/** The camera is turned again while the pane is open: the store changes, the pane follows. */
const turnTo = (rotation: QuarterTurns) =>
	act(() => {
		useProjectStore.setState({ document: screenWithCamera(rotation) });
	});

describe("the camera pane's framing thumbnail when the camera is turned again", () => {
	it("follows a half turn made from a quarter turn without the file being read again", () => {
		mount(screenWithCamera(90));
		const first = framingVideo(1920, 1080);
		expect(Number(box(first).dataset.aspect)).toBeCloseTo(9 / 16);

		turnTo(180);
		// No new metadata: the shape is the file's size turned by the CURRENT turn.
		const video = document.querySelector("video") as HTMLVideoElement;
		expect(video.style.transform).toContain("rotate(180deg)");
		expect(Number(box(video).dataset.aspect)).toBeCloseTo(16 / 9);

		turnTo(270);
		expect(
			Number(box(document.querySelector("video") as HTMLVideoElement).dataset.aspect),
		).toBeCloseTo(9 / 16);
	});

	it("goes back to the file's own shape when the turn is taken off", () => {
		mount(screenWithCamera(270));
		framingVideo(1920, 1080);
		turnTo(0);
		const video = document.querySelector("video") as HTMLVideoElement;
		expect(video.style.transform).toBe("");
		expect(Number(box(video).dataset.aspect)).toBeCloseTo(16 / 9);
	});
});

describe("the camera pane's background cutout on a turned camera", () => {
	const rotate = vi.fn();
	beforeEach(() => {
		segmentation.supported = true;
		segmentation.segmentCameraFrame.mockReset();
		segmentation.segmentCameraFrame.mockResolvedValue(new Uint8Array(256 * 144).fill(255));
		rotate.mockReset();
		// jsdom has no 2D canvas; the thumbnail only draws into one and reads it back.
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
			drawImage: vi.fn(),
			save: vi.fn(),
			restore: vi.fn(),
			translate: vi.fn(),
			rotate,
			getImageData: (_x: number, _y: number, w: number, h: number) => ({
				data: new Uint8ClampedArray(w * h * 4),
			}),
			createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
			putImageData: vi.fn(),
		} as unknown as CanvasRenderingContext2D);
		vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,AA");
	});
	afterEach(() => {
		segmentation.supported = false;
		vi.restoreAllMocks();
	});

	it("segments the picture turned upright, and puts the mask on the box, not on the turned video", async () => {
		const doc = screenWithCamera(90);
		mount({ ...doc, legacyEditor: { webcamBackgroundMode: "blur" } });
		const video = framingVideo(1920, 1080);
		fireEvent.seeked(video);

		const maskedBox = video.parentElement as HTMLElement;
		await waitFor(() => expect(maskedBox.style.maskImage).toContain("data:image/png"));
		// The frame was drawn turned a quarter, and the mask turns with the box, not twice with the video.
		expect(rotate).toHaveBeenCalledWith(Math.PI / 2);
		expect(video.style.maskImage).toBe("");
	});

	it("is taken again from the frame as it is turned, when the camera is turned later", async () => {
		mount({ ...screenWithCamera(), legacyEditor: { webcamBackgroundMode: "blur" } });
		fireEvent.seeked(framingVideo(1920, 1080));
		await waitFor(() => expect(segmentation.segmentCameraFrame).toHaveBeenCalledTimes(1));

		act(() => {
			const doc = screenWithCamera(90);
			useProjectStore.setState({
				document: { ...doc, legacyEditor: { webcamBackgroundMode: "blur" } },
			});
		});
		// The element is new for the turn: its metadata and its frame arrive, and the cutout is redone.
		const video = framingVideo(1920, 1080);
		fireEvent.seeked(video);
		const maskedBox = video.parentElement as HTMLElement;
		await waitFor(() => expect(maskedBox.style.maskImage).toContain("data:image/png"));
		expect(segmentation.segmentCameraFrame).toHaveBeenCalledTimes(2);
		expect(rotate).toHaveBeenCalledWith(Math.PI / 2);
	});
});

describe("the pane's Rotate camera slot", () => {
	it("is placed in the pane", () => {
		mount(screenWithCamera(), <LayoutPane cameraTurn={<div data-testid="turn-slot" />} />);
		expect(screen.getByTestId("turn-slot")).toBeInTheDocument();
	});

	it("is placed for a take that is the camera alone, whatever its format", () => {
		const doc = screenWithCamera();
		const head = {
			...doc,
			assets: [{ ...doc.assets[0], originalPath: "/rec/recording-3.mov", cameraTrack: null }],
		} as unknown as AxcutDocument;
		mount(head, <LayoutPane cameraTurn={<div data-testid="turn-slot" />} />);
		expect(screen.getByTestId("turn-slot")).toBeInTheDocument();
	});
});
