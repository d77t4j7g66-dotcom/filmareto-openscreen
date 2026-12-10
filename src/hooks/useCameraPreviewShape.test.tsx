// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useCameraPreviewShape } from "./useCameraPreviewShape";

const stream = (name: string) => ({ name }) as unknown as MediaStream;

function Probe({ source }: { source: MediaStream | null }) {
	const videoRef = useRef<HTMLVideoElement | null>(null);
	const shape = useCameraPreviewShape(videoRef, source);
	return (
		<video
			ref={videoRef}
			data-testid="video"
			data-portrait={String(shape.portrait)}
			style={shape.style}
		/>
	);
}

/** What a camera reports once its metadata is in: the size of the picture it delivers. */
function deliver(video: HTMLVideoElement, width: number, height: number, event = "loadedmetadata") {
	Object.defineProperty(video, "videoWidth", { configurable: true, value: width });
	Object.defineProperty(video, "videoHeight", { configurable: true, value: height });
	act(() => {
		video.dispatchEvent(new Event(event));
	});
}

function setup(source: MediaStream | null) {
	const view = render(<Probe source={source} />);
	const video = view.getByTestId("video") as HTMLVideoElement;
	const rerender = (next: MediaStream | null) => view.rerender(<Probe source={next} />);
	return { video, rerender };
}

const aspectOf = (video: HTMLVideoElement) => video.style.getPropertyValue("--cam-aspect");

describe("useCameraPreviewShape", () => {
	afterEach(cleanup);

	it("leaves the box on its own 16:9 until the camera has said what it delivers", () => {
		const { video } = setup(stream("a"));
		expect(aspectOf(video)).toBe("");
		expect(video.dataset.portrait).toBe("false");

		// Metadata that has not arrived reads as 0x0, and that must not reach the box.
		deliver(video, 0, 0);
		expect(aspectOf(video)).toBe("");
	});

	it("takes a portrait camera's shape on loadedmetadata, and fits it whole", () => {
		const { video } = setup(stream("a"));
		deliver(video, 1080, 1920);
		expect(aspectOf(video)).toBe("0.5625");
		expect(video.dataset.portrait).toBe("true");
	});

	it("takes a landscape camera's shape and keeps it covering", () => {
		const { video } = setup(stream("a"));
		deliver(video, 1920, 1080);
		expect(Number(aspectOf(video))).toBeCloseTo(16 / 9, 10);
		expect(video.dataset.portrait).toBe("false");
	});

	it("follows a camera that changes its format mid-stream", () => {
		const { video } = setup(stream("a"));
		deliver(video, 1920, 1080);
		deliver(video, 1080, 1920, "resize");
		expect(aspectOf(video)).toBe("0.5625");
		expect(video.dataset.portrait).toBe("true");
	});

	it("reads a size the element already has when it starts listening", () => {
		const view = render(<Probe source={null} />);
		const video = view.getByTestId("video") as HTMLVideoElement;
		Object.defineProperty(video, "videoWidth", { configurable: true, value: 1080 });
		Object.defineProperty(video, "videoHeight", { configurable: true, value: 1920 });
		act(() => view.rerender(<Probe source={stream("a")} />));
		expect(aspectOf(video)).toBe("0.5625");
	});

	it("forgets the shape when the stream is swapped, so the old camera's does not linger", () => {
		const { video, rerender } = setup(stream("a"));
		deliver(video, 1080, 1920);
		// The new stream's own size is not known yet.
		Object.defineProperty(video, "videoWidth", { configurable: true, value: 0 });
		Object.defineProperty(video, "videoHeight", { configurable: true, value: 0 });
		rerender(stream("b"));
		expect(aspectOf(video)).toBe("");
		expect(video.dataset.portrait).toBe("false");

		deliver(video, 1920, 1080);
		expect(video.dataset.portrait).toBe("false");
		expect(aspectOf(video)).not.toBe("");
	});

	it("forgets the shape when the stream goes away", () => {
		const { video, rerender } = setup(stream("a"));
		deliver(video, 1080, 1920);
		rerender(null);
		expect(aspectOf(video)).toBe("");
		expect(video.dataset.portrait).toBe("false");
	});

	it("stops listening when it unmounts", () => {
		const view = render(<Probe source={stream("a")} />);
		const video = view.getByTestId("video") as HTMLVideoElement;
		view.unmount();
		// Would be a state update on a component that is gone; it must not throw or warn.
		expect(() => deliver(video, 1080, 1920)).not.toThrow();
	});
});
