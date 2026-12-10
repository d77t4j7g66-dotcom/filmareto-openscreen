// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "../ui/tooltip";
import { HudDeviceSettings, type HudDeviceSettingsLabels } from "./HudDeviceSettings";

vi.mock("../../hooks/useAudioLevelMeter", () => ({
	useAudioLevelMeter: () => ({ level: 0 }),
}));

const preview = vi.hoisted(() => ({
	stream: null as object | null,
	error: null as string | null,
}));
vi.mock("../../hooks/useCameraPreviewStream", () => ({
	useCameraPreviewStream: () => ({ stream: preview.stream, error: preview.error }),
}));

const labels: HudDeviceSettingsLabels = {
	title: "Device settings",
	close: "Close",
	microphone: "Microphone",
	camera: "Camera",
	micLevel: "Input level",
	micHint: "Speak to check",
	noMicrophones: "No microphone found",
	searching: "Searching...",
	noCameras: "No camera found",
	cameraUnavailable: "Camera unavailable",
	preview: "Preview",
	previewUnavailable: "Preview unavailable",
	about: "About",
	checkForUpdates: "Check for updates",
	checkingForUpdates: "Checking…",
	cameraQuality: "Camera quality",
	cameraQualityOptions: { "1080p": "1080p", "1440p": "1440p", "2160p": "4K" },
	cameraRotate: "Rotate camera",
	cameraRotateLeft: "Turn left",
	cameraRotateRight: "Turn right",
	cameraRotationUnsupported: "Rotation is not supported on this system yet.",
};

function renderPanel(
	options: {
		rotation?: 0 | 90 | 180 | 270;
		supported?: boolean;
		locked?: boolean;
		onSelectCameraRotation?: (rotation: 0 | 90 | 180 | 270) => void;
	} = {},
) {
	return render(
		<TooltipProvider>
			<HudDeviceSettings
				showMicrophone={false}
				micDevices={[]}
				cameraDevices={[{ deviceId: "cam-1", label: "DJI Pocket 4P", groupId: "group-1" }]}
				activeMicId={undefined}
				activeCameraId="cam-1"
				cameraLoading={false}
				cameraError={null}
				labels={labels}
				versionLabel={null}
				canCheckForUpdates={false}
				checkingForUpdates={false}
				cameraQuality="2160p"
				onSelectCameraQuality={vi.fn()}
				cameraRotation={options.rotation ?? 0}
				rotationSupported={options.supported ?? true}
				rotationLocked={options.locked ?? false}
				onSelectCameraRotation={options.onSelectCameraRotation ?? vi.fn()}
				onSelectMic={vi.fn()}
				onSelectCamera={vi.fn()}
				onCheckForUpdates={vi.fn()}
				onClose={vi.fn()}
				panelRef={() => undefined}
			/>
		</TooltipProvider>,
	);
}

function deliver(video: HTMLVideoElement, width: number, height: number) {
	Object.defineProperty(video, "videoWidth", { configurable: true, value: width });
	Object.defineProperty(video, "videoHeight", { configurable: true, value: height });
	act(() => {
		video.dispatchEvent(new Event("loadedmetadata"));
	});
}

describe("HudDeviceSettings camera preview shape", () => {
	beforeEach(() => {
		preview.stream = {};
		preview.error = null;
	});
	afterEach(cleanup);

	it("takes a portrait camera's shape and shows it whole", () => {
		const { container } = renderPanel();
		const video = container.querySelector("video") as HTMLVideoElement;
		const frame = video.parentElement as HTMLElement;
		expect(frame.style.getPropertyValue("--cam-aspect")).toBe("");
		expect(video.className).not.toContain("cameraPreviewPortrait");

		deliver(video, 1080, 1920);

		expect(frame.style.getPropertyValue("--cam-aspect")).toBe("0.5625");
		expect(video.className).toContain("cameraPreviewPortrait");
	});

	it("takes a landscape camera's shape and keeps covering", () => {
		const { container } = renderPanel();
		const video = container.querySelector("video") as HTMLVideoElement;

		deliver(video, 1920, 1080);

		expect(
			Number((video.parentElement as HTMLElement).style.getPropertyValue("--cam-aspect")),
		).toBeCloseTo(16 / 9, 10);
		expect(video.className).not.toContain("cameraPreviewPortrait");
	});

	it("leaves the unavailable box on its own 16:9", () => {
		preview.stream = null;
		preview.error = "NotReadableError";
		const { container } = renderPanel();

		expect(container.querySelector("video")).toBeNull();
		expect(screen.getByText("Preview unavailable")).toBeTruthy();
		const box = screen.getByText("Preview unavailable").parentElement as HTMLElement;
		expect(box.style.getPropertyValue("--cam-aspect")).toBe("");
		expect(box.className).not.toContain("cameraPreviewPortrait");
	});
});

describe("HudDeviceSettings camera rotation", () => {
	beforeEach(() => {
		preview.stream = {};
		preview.error = null;
	});
	afterEach(cleanup);

	// The preview is a mirror (`scaleX(-1) rotate(--cam-turn)`), which shows a stored turn the
	// other way round: "Turn right" stores a turn to the left, so the picture on screen turns the
	// way the arrow points. What is stored is unchanged in meaning (the turn that makes the file
	// upright), and the readout shows it.
	it("shows the camera's turn, and turns the mirrored preview the way each arrow points", () => {
		const onSelectCameraRotation = vi.fn();
		renderPanel({ rotation: 90, onSelectCameraRotation });
		expect(screen.getByTestId("camera-rotation-angle").textContent).toBe("90°");

		fireEvent.click(screen.getByRole("button", { name: "Turn right" }));
		expect(onSelectCameraRotation).toHaveBeenLastCalledWith(0);
		fireEvent.click(screen.getByRole("button", { name: "Turn left" }));
		expect(onSelectCameraRotation).toHaveBeenLastCalledWith(180);
	});

	it("turns right past 0 to 270 and left past 270 to 0", () => {
		const onSelectCameraRotation = vi.fn();
		const { unmount } = renderPanel({ rotation: 0, onSelectCameraRotation });
		fireEvent.click(screen.getByTestId("camera-rotate-right"));
		expect(onSelectCameraRotation).toHaveBeenLastCalledWith(270);
		unmount();

		renderPanel({ rotation: 270, onSelectCameraRotation });
		fireEvent.click(screen.getByTestId("camera-rotate-left"));
		expect(onSelectCameraRotation).toHaveBeenLastCalledWith(0);
	});

	it("turns the preview upright: the frame takes the turned shape, the video is turned to fill it", () => {
		const { container } = renderPanel({ rotation: 90 });
		const video = container.querySelector("video") as HTMLVideoElement;
		const frame = video.parentElement as HTMLElement;
		expect(video.style.getPropertyValue("--cam-turn")).toBe("90deg");
		expect(video.className).toContain("cameraPreviewVideoQuarter");
		expect(frame.className).toContain("cameraPreviewFrameQuarter");

		// A sideways picture (1920x1080) turned a quarter is a portrait one.
		deliver(video, 1920, 1080);
		expect(frame.style.getPropertyValue("--cam-aspect")).toBe("0.5625");
		expect(video.className).toContain("cameraPreviewPortrait");
	});

	it("keeps a half turn in the landscape shape, with no swapped layout", () => {
		const { container } = renderPanel({ rotation: 180 });
		const video = container.querySelector("video") as HTMLVideoElement;
		deliver(video, 1920, 1080);

		expect(video.style.getPropertyValue("--cam-turn")).toBe("180deg");
		expect(video.className).not.toContain("cameraPreviewVideoQuarter");
		expect(
			Number((video.parentElement as HTMLElement).style.getPropertyValue("--cam-aspect")),
		).toBeCloseTo(16 / 9, 10);
	});

	it("says so, and shows the picture as it comes, where a turned camera cannot be shown", () => {
		const { container } = renderPanel({ rotation: 90, supported: false });

		expect(screen.getByText("Rotation is not supported on this system yet.")).toBeTruthy();
		expect(screen.queryByTestId("camera-rotate-right")).toBeNull();
		const video = container.querySelector("video") as HTMLVideoElement;
		expect(video.style.getPropertyValue("--cam-turn")).toBe("0deg");
	});

	it("switches the buttons off while a take is running", () => {
		renderPanel({ locked: true });
		expect((screen.getByTestId("camera-rotate-right") as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByTestId("camera-rotate-left") as HTMLButtonElement).disabled).toBe(true);
	});
});
