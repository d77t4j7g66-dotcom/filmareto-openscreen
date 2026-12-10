// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// One function for every render, as the real hook returns: `t` is a dependency of the camera's
// acquisition effect, so a new one per render would re-acquire the camera on any state change.
const translate = vi.hoisted(() => (key: string) => key);
vi.mock("@/contexts/I18nContext", () => ({
	useScopedT: () => translate,
}));

vi.mock("sonner", () => ({
	toast: { error: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { useScreenRecorder } from "./useScreenRecorder";

type ElectronAPI = Window["electronAPI"];

const SOURCE = { id: "screen:0:0", name: "Screen 1", display_id: "1", thumbnail: "" };
const SESSION = {
	screenVideoPath: "/r/recording-7.mov",
	webcamVideoPath: "/r/recording-7-webcam.mov",
	webcamOffsetMs: 0,
	createdAt: 7,
};

let api: Record<string, ReturnType<typeof vi.fn>>;
let getUserMedia: ReturnType<typeof vi.fn>;
let openedTracks: Array<{ stop: ReturnType<typeof vi.fn> }>;
let applied: ReturnType<typeof vi.fn>;

function fakeCameraStream(capabilities?: { width: { max: number }; height: { max: number } }) {
	const track = {
		kind: "video",
		label: "Sony ZV-E10",
		onended: null,
		stop: vi.fn(),
		getSettings: () => ({ deviceId: "camera-1" }),
		applyConstraints: applied,
		...(capabilities ? { getCapabilities: () => capabilities } : {}),
	};
	openedTracks.push(track);
	return {
		getTracks: () => [track],
		getVideoTracks: () => [track],
		getAudioTracks: () => [],
	};
}

function stubElectronAPI(options: {
	camRotation?: number;
	platform?: string;
	camEnabled?: boolean;
}) {
	const { camRotation, platform = "darwin", camEnabled = true } = options;
	api = {
		getRecordingPrefs: vi.fn(async () => ({
			micEnabled: false,
			camEnabled,
			camDeviceId: null,
			camDeviceName: "Sony ZV-E10",
			camRotation,
			systemAudioEnabled: false,
			cursorCaptureMode: "system",
		})),
		setRecordingPrefs: vi.fn(async () => undefined),
		getPlatform: vi.fn(() => platform),
		getSystemVersion: vi.fn(() => "15.5"),
		getSelectedSource: vi.fn(async () => SOURCE),
		isNativeMacCaptureAvailable: vi.fn(async () => ({ success: true, available: true })),
		startNativeMacRecording: vi.fn(async () => ({
			success: true,
			recordingId: 7,
			webcamNative: true,
		})),
		releaseNativeMacHold: vi.fn(async () => ({ success: true })),
		onNativeMacSystemAudioUnavailable: vi.fn(() => vi.fn()),
		stopNativeMacRecording: vi.fn(async () => ({
			success: true,
			path: SESSION.screenVideoPath,
			session: SESSION,
		})),
		showCountdownOverlay: vi.fn(async () => true),
		setCountdownOverlayValue: vi.fn(async () => true),
		hideCountdownOverlay: vi.fn(async () => true),
		setCurrentRecordingSession: vi.fn(async () => ({ success: true })),
		setCurrentVideoPath: vi.fn(async () => ({ success: true })),
		switchToEditor: vi.fn(async () => undefined),
	};
	window.electronAPI = api as unknown as ElectronAPI;
	Object.defineProperty(window.electronAPI, "permissions", {
		value: { openSettings: vi.fn(async () => undefined) },
	});
}

async function settle(ms = 0) {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});
}

beforeEach(() => {
	vi.useFakeTimers();
	openedTracks = [];
	applied = vi.fn(async () => undefined);
	getUserMedia = vi.fn(async () => fakeCameraStream());
	Object.defineProperty(navigator, "mediaDevices", {
		configurable: true,
		value: { getUserMedia, enumerateDevices: vi.fn(async () => []) },
	});
});

afterEach(() => {
	Reflect.deleteProperty(navigator, "mediaDevices");
	vi.useRealTimers();
	vi.restoreAllMocks();
});

async function recordAndStop(
	view: ReturnType<typeof renderHook<ReturnType<typeof useScreenRecorder>, unknown>>,
) {
	await act(async () => {
		view.result.current.toggleRecording();
	});
	await settle(3_500);
	expect(view.result.current.recording).toBe(true);
	await act(async () => {
		view.result.current.toggleRecording();
	});
	await settle();
}

describe("useScreenRecorder camera rotation", () => {
	it("reads the chosen camera's turn from the recording prefs", async () => {
		stubElectronAPI({ camRotation: 90 });
		const view = renderHook(() => useScreenRecorder());
		await settle();

		expect(view.result.current.webcamRotation).toBe(90);
	});

	it("is not turned when the prefs have no turn", async () => {
		stubElectronAPI({});
		const view = renderHook(() => useScreenRecorder());
		await settle();

		expect(view.result.current.webcamRotation).toBe(0);
	});

	it("is not turned where the camera cannot be turned, whatever is stored", async () => {
		stubElectronAPI({ camRotation: 90, platform: "win32" });
		const view = renderHook(() => useScreenRecorder());
		await settle();

		expect(view.result.current.webcamRotation).toBe(0);
	});

	it("follows a turn another window saves", async () => {
		stubElectronAPI({ camRotation: 0 });
		let push: ((prefs: unknown) => void) | undefined;
		api.onRecordingPrefsChanged = vi.fn((callback: (prefs: unknown) => void) => {
			push = callback;
			return vi.fn();
		});
		const view = renderHook(() => useScreenRecorder());
		await settle();

		await act(async () => {
			push?.({
				micEnabled: false,
				camEnabled: true,
				camDeviceName: "Sony ZV-E10",
				camRotation: 270,
				systemAudioEnabled: false,
				cursorCaptureMode: "system",
			});
		});

		expect(view.result.current.webcamRotation).toBe(270);
	});

	it("stamps the turn on the camera of the take it hands to the editor", async () => {
		stubElectronAPI({ camRotation: 90 });
		const view = renderHook(() => useScreenRecorder());
		await settle();
		await recordAndStop(view);

		expect(api.setCurrentRecordingSession).toHaveBeenCalledWith({
			...SESSION,
			webcamRotation: 90,
		});
		expect(api.switchToEditor).toHaveBeenCalled();
	});

	it("hands over a take that was not turned exactly as it was", async () => {
		stubElectronAPI({ camRotation: 0 });
		const view = renderHook(() => useScreenRecorder());
		await settle();
		await recordAndStop(view);

		expect(api.setCurrentRecordingSession).toHaveBeenCalledWith(SESSION);
		const handed = api.setCurrentRecordingSession.mock.calls[0][0];
		expect(handed).not.toHaveProperty("webcamRotation");
	});

	// A camera on its side still DELIVERS landscape frames: the turn is the user's, applied on top.
	// Asking the browser for a portrait ideal would make it pick a worse (smaller) landscape format.
	it("asks the browser for the same landscape picture whether or not the camera is turned", async () => {
		const landscape = expect.objectContaining({
			video: expect.objectContaining({ width: { ideal: 3840 }, height: { ideal: 2160 } }),
		});
		for (const camRotation of [0, 90, 180, 270]) {
			getUserMedia.mockClear();
			stubElectronAPI({ camRotation });
			const view = renderHook(() => useScreenRecorder());
			await settle();

			expect(getUserMedia).toHaveBeenCalledWith(landscape);
			view.unmount();
		}
	});

	// What the camera can deliver decides "portrait", never the user's turn.
	it("asks a camera that only delivers portrait frames for the preset's upright size", async () => {
		getUserMedia.mockImplementation(async () =>
			fakeCameraStream({ width: { max: 1080 }, height: { max: 1920 } }),
		);
		stubElectronAPI({ camRotation: 0 });
		const view = renderHook(() => useScreenRecorder());
		await settle();

		expect(applied).toHaveBeenCalledTimes(1);
		expect(applied).toHaveBeenCalledWith(
			expect.objectContaining({ width: { ideal: 2160 }, height: { ideal: 3840 } }),
		);
		view.unmount();
	});

	it("does not ask a landscape camera again, turned or not", async () => {
		getUserMedia.mockImplementation(async () =>
			fakeCameraStream({ width: { max: 3840 }, height: { max: 2160 } }),
		);
		for (const camRotation of [0, 90]) {
			stubElectronAPI({ camRotation });
			const view = renderHook(() => useScreenRecorder());
			await settle();
			view.unmount();
		}
		expect(getUserMedia).toHaveBeenCalled();
		expect(applied).not.toHaveBeenCalled();
	});

	it("keeps the camera it has open when the turn changes from 0 to 90", async () => {
		stubElectronAPI({ camRotation: 0 });
		let push: ((prefs: unknown) => void) | undefined;
		api.onRecordingPrefsChanged = vi.fn((callback: (prefs: unknown) => void) => {
			push = callback;
			return vi.fn();
		});
		const view = renderHook(() => useScreenRecorder());
		await settle();
		expect(getUserMedia).toHaveBeenCalledTimes(1);

		await act(async () => {
			push?.({
				micEnabled: false,
				camEnabled: true,
				camDeviceName: "Sony ZV-E10",
				camRotation: 90,
				systemAudioEnabled: false,
				cursorCaptureMode: "system",
			});
		});
		await settle();

		expect(view.result.current.webcamRotation).toBe(90);
		// Not asked again, and the stream it holds is not let go (that would end the camera).
		expect(getUserMedia).toHaveBeenCalledTimes(1);
		expect(openedTracks.every((track) => track.stop.mock.calls.length === 0)).toBe(true);
	});

	it("stamps the turn the camera had when the take began, not the one it has at the stop", async () => {
		stubElectronAPI({ camRotation: 90 });
		let push: ((prefs: unknown) => void) | undefined;
		api.onRecordingPrefsChanged = vi.fn((callback: (prefs: unknown) => void) => {
			push = callback;
			return vi.fn();
		});
		const view = renderHook(() => useScreenRecorder());
		await settle();
		await act(async () => {
			view.result.current.toggleRecording();
		});
		await settle(3_500);
		expect(view.result.current.recording).toBe(true);

		await act(async () => {
			push?.({
				micEnabled: false,
				camEnabled: true,
				camDeviceName: "Sony ZV-E10",
				camRotation: 0,
				systemAudioEnabled: false,
				cursorCaptureMode: "system",
			});
		});
		await act(async () => {
			view.result.current.toggleRecording();
		});
		await settle();

		expect(api.setCurrentRecordingSession).toHaveBeenCalledWith({
			...SESSION,
			webcamRotation: 90,
		});
	});
});
