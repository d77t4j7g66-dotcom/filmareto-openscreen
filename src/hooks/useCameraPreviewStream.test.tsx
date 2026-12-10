// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./useNativeCameraClaimed", () => ({ useNativeCameraClaimed: () => false }));

import { useCameraPreviewStream } from "./useCameraPreviewStream";

let getUserMedia: ReturnType<typeof vi.fn>;
let applyConstraints: ReturnType<typeof vi.fn>;

function streamWith(capabilities: { width: { max: number }; height: { max: number } }) {
	const track = { stop: vi.fn(), getCapabilities: () => capabilities, applyConstraints };
	return { getTracks: () => [track], getVideoTracks: () => [track] };
}

beforeEach(() => {
	applyConstraints = vi.fn(async () => undefined);
	getUserMedia = vi.fn();
	Object.defineProperty(navigator, "mediaDevices", {
		configurable: true,
		value: { getUserMedia },
	});
});

afterEach(() => {
	Reflect.deleteProperty(navigator, "mediaDevices");
	vi.restoreAllMocks();
});

describe("useCameraPreviewStream", () => {
	it("shows a camera that only delivers portrait frames at its upright size", async () => {
		const stream = streamWith({ width: { max: 1080 }, height: { max: 1920 } });
		getUserMedia.mockResolvedValue(stream);
		const view = renderHook(() => useCameraPreviewStream({ enabled: true, deviceId: "pocket" }));
		await waitFor(() => expect(view.result.current.stream).toBe(stream));
		expect(applyConstraints).toHaveBeenCalledTimes(1);
		expect(applyConstraints).toHaveBeenCalledWith(
			expect.objectContaining({ width: { ideal: 1080 }, height: { ideal: 1920 } }),
		);
		view.unmount();
	});

	it("opens a landscape camera once, with no second request", async () => {
		const stream = streamWith({ width: { max: 3840 }, height: { max: 2160 } });
		getUserMedia.mockResolvedValue(stream);
		const view = renderHook(() => useCameraPreviewStream({ enabled: true, deviceId: "cam" }));
		await waitFor(() => expect(view.result.current.stream).toBe(stream));
		expect(getUserMedia).toHaveBeenCalledWith(
			expect.objectContaining({
				video: expect.objectContaining({ width: { ideal: 1920 }, height: { ideal: 1080 } }),
			}),
		);
		expect(applyConstraints).not.toHaveBeenCalled();
		view.unmount();
	});
});
