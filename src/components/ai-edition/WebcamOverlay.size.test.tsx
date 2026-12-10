// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assetSchema, clipSchema, createEmptyDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { clearWebcamNativeSizeCache, getWebcamNativeSize } from "@/native/webcamSizeCache";
import { WebcamOverlay } from "./WebcamOverlay";

const PATH = "/recordings/cam.mov";

function load(rotation?: 0 | 90 | 180 | 270) {
	const base = createEmptyDocument({ projectId: "p", title: "t" });
	const clip = clipSchema.parse({
		id: "c1",
		assetId: "a1",
		sourceStartSec: 0,
		sourceEndSec: 10,
		timelineStartSec: 0,
		timelineEndSec: 10,
		origin: "user",
	});
	useProjectStore.setState({
		document: {
			...base,
			assets: [
				assetSchema.parse({
					id: "a1",
					label: "take",
					originalPath: "/recordings/screen.mp4",
					cameraTrack: {
						sourcePath: PATH,
						startMs: 0,
						offsetMs: 0,
						visible: true,
						...(rotation ? { rotation } : {}),
					},
				}),
			],
			timeline: { ...base.timeline, clips: [clip] },
		},
	});
	return [clip];
}

/** The camera file's own picture is `width` x `height`: what the element reports, turned or not. */
function metadata(container: HTMLElement, width: number, height: number) {
	const video = container.querySelector("video") as HTMLVideoElement;
	Object.defineProperty(video, "videoWidth", { value: width, configurable: true });
	Object.defineProperty(video, "videoHeight", { value: height, configurable: true });
	act(() => {
		fireEvent.loadedMetadata(video);
	});
}

describe("WebcamOverlay's cached camera size is the upright size", () => {
	beforeEach(() => clearWebcamNativeSizeCache());
	afterEach(() => {
		cleanup();
		useProjectStore.setState({ document: null });
	});

	it("caches the file's size as it is when the camera is not turned", () => {
		const clips = load();
		const { container } = render(<WebcamOverlay clips={clips} currentTimeSec={0} />);
		metadata(container, 1920, 1080);
		expect(getWebcamNativeSize(PATH)).toEqual({ width: 1920, height: 1080 });
	});

	it("caches the size swapped for a quarter turn, which is what the picture is once turned", () => {
		const clips = load(90);
		const { container } = render(<WebcamOverlay clips={clips} currentTimeSec={0} />);
		metadata(container, 1920, 1080);
		expect(getWebcamNativeSize(PATH)).toEqual({ width: 1080, height: 1920 });
	});

	it("keeps a half turn's size", () => {
		const clips = load(180);
		const { container } = render(<WebcamOverlay clips={clips} currentTimeSec={0} />);
		metadata(container, 1920, 1080);
		expect(getWebcamNativeSize(PATH)).toEqual({ width: 1920, height: 1080 });
	});

	it("follows a turn made after the size was read, without reading the file again", () => {
		const clips = load();
		const { container } = render(<WebcamOverlay clips={clips} currentTimeSec={0} />);
		metadata(container, 1920, 1080);
		act(() => {
			const doc = useProjectStore.getState().document;
			if (!doc) return;
			useProjectStore.setState({
				document: {
					...doc,
					assets: doc.assets.map((asset) =>
						asset.cameraTrack
							? { ...asset, cameraTrack: { ...asset.cameraTrack, rotation: 270 as const } }
							: asset,
					),
				},
			});
		});
		expect(getWebcamNativeSize(PATH)).toEqual({ width: 1080, height: 1920 });
	});
});
