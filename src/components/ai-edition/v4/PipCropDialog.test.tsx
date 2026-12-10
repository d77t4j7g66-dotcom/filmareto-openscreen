// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { QuarterTurns } from "@/lib/ai-edition/document/cameraRotation";

vi.mock("@/contexts/I18nContext", () => ({
	useScopedT: (scope: string) => (key: string) => `${scope}.${key}`,
}));

import { PipCropDialog, pickerWidth } from "./PipCropDialog";

afterEach(cleanup);

const WHOLE = { x: 0, y: 0, width: 1, height: 1 };

/** The dialog open on a file whose own picture is `width` x `height`, turned by `rotation`. */
function open(width: number, height: number, rotation?: QuarterTurns) {
	const onApply = vi.fn();
	render(
		<PipCropDialog
			open
			onOpenChange={vi.fn()}
			videoSrc="file:///take.mov"
			seekSec={1}
			value={WHOLE}
			rotation={rotation}
			onApply={onApply}
		/>,
	);
	const video = document.querySelector("video") as HTMLVideoElement;
	// The element reports the FILE's size: a CSS turn does not change it.
	Object.defineProperty(video, "videoWidth", { value: width, configurable: true });
	Object.defineProperty(video, "videoHeight", { value: height, configurable: true });
	act(() => {
		fireEvent.loadedMetadata(video);
	});
	return { video, onApply };
}

const apply = () => fireEvent.click(screen.getByText("settings.annotation.pipCropApply"));

describe("PipCropDialog on a turned picture", () => {
	it("is the plain video, and the file's own aspect, with no turn", () => {
		const { video, onApply } = open(1920, 1080);
		expect(video.style.transform).toBe("");
		apply();
		expect(onApply).toHaveBeenCalledWith(WHOLE, 1920 / 1080);
	});

	it("turns the video with CSS and hands back the upright aspect for a quarter turn", () => {
		const { video, onApply } = open(1920, 1080, 90);
		expect(video.style.transform).toContain("rotate(90deg)");
		// The crop is in the upright picture: 1080 wide, 1920 tall.
		apply();
		expect(onApply).toHaveBeenCalledWith(WHOLE, 1080 / 1920);
	});

	it("sizes the box to the upright shape, so the handles are in upright space", () => {
		open(1920, 1080, 270);
		const box = screen.getByTestId("turned-video-box").parentElement as HTMLElement;
		// The box the rectangle is laid over has the shape of the turned picture: width over height.
		expect(Number(box.dataset.uprightAspect)).toBeCloseTo(1080 / 1920);
	});

	it("turns a half turn too, without swapping the aspect", () => {
		const { video, onApply } = open(1920, 1080, 180);
		expect(video.style.transform).toContain("rotate(180deg)");
		apply();
		expect(onApply).toHaveBeenCalledWith(WHOLE, 1920 / 1080);
	});

	it("starts a turned picture at 16:9 until its size is known", () => {
		render(
			<PipCropDialog
				open
				onOpenChange={vi.fn()}
				videoSrc="file:///take.mov"
				seekSec={0}
				value={WHOLE}
				rotation={90}
				onApply={vi.fn()}
			/>,
		);
		const box = screen.getByTestId("turned-video-box").parentElement as HTMLElement;
		expect(Number(box.dataset.uprightAspect)).toBeCloseTo(16 / 9);
	});
});

describe("PipCropDialog picture height", () => {
	it("caps the width of the box by the window's height, so a portrait picture fits", () => {
		// 70vh of a 9:16 picture: its width, narrower than the dialog's for any window.
		expect(pickerWidth(9 / 16)).toBe("min(100%, calc(70vh * 0.5625))");
		expect(pickerWidth(3 / 4)).toBe("min(100%, calc(70vh * 0.75))");
	});

	// A landscape or square picture (the screen-region picker, a 16:9 camera) keeps the box it
	// always had: the dialog's own width, with no width set at all.
	it("leaves a landscape or square picture at the dialog's width", () => {
		expect(pickerWidth(16 / 9)).toBeUndefined();
		expect(pickerWidth(21 / 9)).toBeUndefined();
		expect(pickerWidth(1)).toBeUndefined();
		// Not a shape: the 16:9 the dialog starts from.
		expect(pickerWidth(0)).toBeUndefined();
		expect(pickerWidth(Number.NaN)).toBeUndefined();
	});
});

// The box is a direct child of the dialog's grid: with a width of its own and auto margins it is
// centred at that width, but auto margins with no width make a grid item shrink to its content
// (a turned landscape picture came out 0x0, a 640px screen picture 640px wide).
describe("PipCropDialog box in the dialog's grid", () => {
	const box = () => document.querySelector("[data-upright-aspect]") as HTMLElement;

	it.each([
		["a landscape screen picture", 1920, 1080, undefined],
		["a small landscape picture", 640, 360, undefined],
		["a square picture", 1080, 1080, undefined],
		["a portrait file turned upright to landscape", 1080, 1920, 90 as const],
	])("sets neither width nor margin for %s, so it stretches as on beta", (_n, w, h, rotation) => {
		open(w, h, rotation);
		expect(box().style.width).toBe("");
		expect(box().style.margin).toBe("");
	});

	// jsdom's style parser drops a `min()` width, so the width itself is pinned by `pickerWidth`'s
	// own test above; here, the margin that goes with it.
	it("centres a portrait picture, whose width is capped (pickerWidth)", () => {
		open(1920, 1080, 90);
		expect(pickerWidth(1080 / 1920)).toContain("70vh");
		expect(box().style.margin).toBe("0px auto");
	});
});
