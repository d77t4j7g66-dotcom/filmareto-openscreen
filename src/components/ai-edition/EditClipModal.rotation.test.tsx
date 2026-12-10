// @vitest-environment jsdom
// The crop of a clip is drawn on the picture the clip shows: for a take that is its own camera, the
// turned one, since that is the space its crop is stored in.
import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import type { QuarterTurns } from "@/lib/ai-edition/document/cameraRotation";
import type { AxcutClip } from "@/lib/ai-edition/schema";
import { EditClipModal } from "./Modals";

const CLIP: AxcutClip = {
	id: "clip_1",
	assetId: "asset_1",
	sourceStartSec: 0,
	sourceEndSec: 10,
	timelineStartSec: 0,
	timelineEndSec: 10,
	wordRefs: [],
	origin: "user",
	reason: "",
};

beforeAll(() => {
	Object.defineProperty(HTMLMediaElement.prototype, "readyState", {
		configurable: true,
		get: () => 0,
	});
	HTMLMediaElement.prototype.pause = vi.fn();
});
afterEach(cleanup);

/** The modal on a file whose own picture is 1920x1080, turned by `rotation`. */
function open(rotation?: QuarterTurns) {
	const onApply = vi.fn();
	render(
		<I18nProvider>
			<EditClipModal
				open
				onClose={vi.fn()}
				clip={CLIP}
				assetMeta={{ label: "rec", durationSec: 10 }}
				videoSources={[{ id: "asset_1", src: "file:///rec.mov", label: "rec" }]}
				rotation={rotation}
				onApply={onApply}
			/>
		</I18nProvider>,
	);
	const video = document.querySelector("video") as HTMLVideoElement;
	Object.defineProperty(video, "videoWidth", { value: 1920, configurable: true });
	Object.defineProperty(video, "videoHeight", { value: 1080, configurable: true });
	act(() => {
		video.dispatchEvent(new Event("loadedmetadata"));
	});
	return { video, onApply };
}

const squareCrop = (onApply: ReturnType<typeof vi.fn>) => {
	fireEvent.click(screen.getByText("1:1"));
	fireEvent.click(screen.getByRole("button", { name: "Apply" }));
	return onApply.mock.calls[0][2] as { width: number; height: number };
};

describe("EditClipModal on a turned picture", () => {
	it("is the plain video, cut in the file's own shape, with no turn", () => {
		const { video, onApply } = open();
		expect(video.style.transform).toBe("");
		const crop = squareCrop(onApply);
		// A square on a 16:9 picture: full height, 9/16 of the width.
		expect(crop.height).toBeCloseTo(1);
		expect(crop.width).toBeCloseTo(9 / 16);
	});

	it("turns the video and cuts in the upright shape for a quarter turn", () => {
		const { video, onApply } = open(90);
		expect(video.style.transform).toContain("rotate(90deg)");
		const crop = squareCrop(onApply);
		// The picture is 1080 wide and 1920 tall once turned: a square is full width, 9/16 of the height.
		expect(crop.width).toBeCloseTo(1);
		expect(crop.height).toBeCloseTo(9 / 16);
	});

	it("turns a half turn without changing the shape", () => {
		const { video, onApply } = open(180);
		expect(video.style.transform).toContain("rotate(180deg)");
		const crop = squareCrop(onApply);
		expect(crop.height).toBeCloseTo(1);
		expect(crop.width).toBeCloseTo(9 / 16);
	});
});
