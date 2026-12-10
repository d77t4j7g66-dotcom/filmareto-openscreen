// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const recorder = vi.hoisted(() => ({
	handle: undefined as unknown,
}));
vi.mock("./recorderHandle", () => ({
	createRecorderHandle: () => recorder.handle,
}));

import { useCameraOnlyTake } from "./useCameraOnlyTake";

type ElectronAPI = Window["electronAPI"];

const SESSION = { screenVideoPath: "/r/recording-9.mov", createdAt: 9 };

let api: Record<string, ReturnType<typeof vi.fn>>;
let getUserMedia: ReturnType<typeof vi.fn>;

function stubElectronAPI(native: boolean) {
	api = {
		getPlatform: vi.fn(() => (native ? "darwin" : "win32")),
		isNativeMacCaptureAvailable: vi.fn(async () => ({ success: true, available: native })),
		startNativeMacRecording: vi.fn(async () => ({ success: true, recordingId: 9 })),
		releaseNativeMacHold: vi.fn(async () => ({ success: true })),
		stopNativeMacRecording: vi.fn(async () => ({
			success: true,
			path: SESSION.screenVideoPath,
			session: SESSION,
		})),
		storeRecordedSession: vi.fn(async () => ({
			success: true,
			path: SESSION.screenVideoPath,
			session: SESSION,
		})),
		showCountdownOverlay: vi.fn(async () => true),
		setCountdownOverlayValue: vi.fn(async () => true),
		hideCountdownOverlay: vi.fn(async () => true),
		setRecordingState: vi.fn(async () => undefined),
		setCurrentRecordingSession: vi.fn(async () => ({ success: true })),
		setCurrentVideoPath: vi.fn(async () => ({ success: true })),
		switchToEditor: vi.fn(async () => undefined),
		onStopRecordingFromTray: vi.fn(() => vi.fn()),
	};
	window.electronAPI = api as unknown as ElectronAPI;
}

async function settle(ms = 0) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

type Take = ReturnType<typeof useCameraOnlyTake>;
async function recordAndStop(take: { result: { current: Take } }) {
	await act(async () => {
		void take.result.current.start();
	});
	await settle(3_500);
	expect(take.result.current.active).toBe(true);
	await act(async () => {
		void take.result.current.stop();
	});
	await settle();
}

const base = {
	webcamDeviceName: "Sony ZV-E10",
	webcamQuality: "1080p" as const,
	microphoneEnabled: false,
};

beforeEach(() => {
	vi.useFakeTimers();
	getUserMedia = vi.fn(async () => {
		throw new Error("no camera in this test");
	});
	Object.defineProperty(navigator, "mediaDevices", {
		configurable: true,
		value: { getUserMedia },
	});
});

afterEach(() => {
	Reflect.deleteProperty(navigator, "mediaDevices");
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("useCameraOnlyTake camera rotation", () => {
	it("stamps the turn on the take's own picture when the helper recorded it", async () => {
		stubElectronAPI(true);
		const take = renderHook(() => useCameraOnlyTake({ ...base, webcamRotation: 90 }));
		await recordAndStop(take);

		expect(api.setCurrentRecordingSession).toHaveBeenCalledWith({
			...SESSION,
			screenRotation: 90,
		});
		// A camera-only take has no camera file beside it: nothing else is turned.
		expect(api.setCurrentRecordingSession.mock.calls[0][0]).not.toHaveProperty("webcamRotation");
		expect(api.switchToEditor).toHaveBeenCalled();
	});

	it("stamps the turn the camera had when the take began, not the one it has at the stop", async () => {
		stubElectronAPI(true);
		let rotation: 0 | 90 | 270 = 270;
		const take = renderHook(() => useCameraOnlyTake({ ...base, webcamRotation: rotation }));
		await act(async () => {
			void take.result.current.start();
		});
		await settle(3_500);
		rotation = 0;
		take.rerender();
		await act(async () => {
			void take.result.current.stop();
		});
		await settle();

		expect(api.setCurrentRecordingSession).toHaveBeenCalledWith({
			...SESSION,
			screenRotation: 270,
		});
	});

	it("hands over a take that was not turned exactly as it was", async () => {
		stubElectronAPI(true);
		const take = renderHook(() => useCameraOnlyTake({ ...base, webcamRotation: 0 }));
		await recordAndStop(take);

		expect(api.setCurrentRecordingSession).toHaveBeenCalledWith(SESSION);
		expect(api.setCurrentRecordingSession.mock.calls[0][0]).not.toHaveProperty("screenRotation");
	});

	it("stamps the turn on a take the browser recorded", async () => {
		stubElectronAPI(false);
		const track = { stop: vi.fn() };
		getUserMedia.mockResolvedValue({
			getTracks: () => [track],
			getVideoTracks: () => [{ getSettings: () => ({ width: 1920, height: 1080 }) }],
		});
		recorder.handle = {
			recorder: { state: "inactive", stop: vi.fn() },
			recordedBlobPromise: Promise.resolve(new Blob([])),
			isStreaming: () => true,
			discard: vi.fn(),
		};
		vi.stubGlobal("MediaRecorder", Object.assign(vi.fn(), { isTypeSupported: () => true }));

		const take = renderHook(() => useCameraOnlyTake({ ...base, webcamRotation: 180 }));
		await recordAndStop(take);

		expect(api.setCurrentRecordingSession).toHaveBeenCalledWith({
			...SESSION,
			screenRotation: 180,
		});
	});

	// A camera that only delivers portrait frames (a DJI Pocket 4P) is asked for the upright size
	// once its stream is open, before the take records anything; a landscape one is left alone.
	it("asks only a camera that delivers portrait frames for the upright size, before recording", async () => {
		for (const [caps, portrait] of [
			[{ width: { max: 1080 }, height: { max: 1920 } }, true],
			[{ width: { max: 1920 }, height: { max: 1080 } }, false],
		] as const) {
			stubElectronAPI(false);
			const applyConstraints = vi.fn(async () => undefined);
			const order: string[] = [];
			applyConstraints.mockImplementation(async () => {
				order.push("applyConstraints");
			});
			getUserMedia.mockResolvedValue({
				getTracks: () => [{ stop: vi.fn() }],
				getVideoTracks: () => [
					{
						getSettings: () => ({ width: 1920, height: 1080 }),
						getCapabilities: () => caps,
						applyConstraints,
					},
				],
			});
			recorder.handle = {
				recorder: { state: "inactive", stop: vi.fn() },
				recordedBlobPromise: Promise.resolve(new Blob([])),
				isStreaming: () => true,
				discard: vi.fn(),
			};
			vi.stubGlobal("MediaRecorder", Object.assign(vi.fn(), { isTypeSupported: () => true }));
			api.showCountdownOverlay.mockImplementation(async () => {
				order.push("countdown");
				return true;
			});
			// Turned by the user either way: that is not what makes it portrait.
			const take = renderHook(() => useCameraOnlyTake({ ...base, webcamRotation: 90 }));
			await act(async () => {
				void take.result.current.start();
			});
			await settle();

			if (portrait) {
				expect(applyConstraints).toHaveBeenCalledTimes(1);
				expect(applyConstraints).toHaveBeenCalledWith(
					expect.objectContaining({ width: { ideal: 1080 }, height: { ideal: 1920 } }),
				);
				expect(order[0]).toBe("applyConstraints");
			} else {
				expect(applyConstraints).not.toHaveBeenCalled();
			}
			take.unmount();
		}
	});

	// A camera on its side still DELIVERS landscape frames: the turn is the user's, applied on top.
	// Asking the browser for a portrait ideal would make it pick a worse (smaller) landscape format.
	it("asks the browser for the same landscape picture whether or not the camera is turned", async () => {
		for (const webcamRotation of [undefined, 90, 180, 270] as const) {
			stubElectronAPI(false);
			getUserMedia.mockClear();
			const take = renderHook(() => useCameraOnlyTake({ ...base, webcamRotation }));
			await act(async () => {
				void take.result.current.start();
			});
			await settle();

			expect(getUserMedia).toHaveBeenCalledWith(
				expect.objectContaining({
					video: expect.objectContaining({ width: { ideal: 1920 }, height: { ideal: 1080 } }),
				}),
			);
			take.unmount();
		}
	});
});
