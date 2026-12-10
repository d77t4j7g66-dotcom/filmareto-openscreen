// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { withCameraRotation } from "@/lib/ai-edition/document/cameraRotation";
import { assetSchema, clipSchema, createEmptyDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { clearHistory, undo } from "@/lib/ai-edition/store/undo";
import { useSequentialTimelineOps } from "@/lib/ai-edition/store/useSequentialTimelineOps";

vi.mock("@/contexts/I18nContext", () => ({
	useScopedT: (scope: string) => (key: string) => `${scope}.${key}`,
}));

const platform = vi.hoisted(() => ({ canRotate: true }));
vi.mock("@/utils/platformUtils", () => ({ canRotateCamera: () => platform.canRotate }));

// The save goes through main in the app; here it takes a moment, like a disk, and hands the document back.
vi.mock("@/native/client", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/native/client")>();
	return {
		...actual,
		nativeBridgeClient: {
			...actual.nativeBridgeClient,
			aiEdition: {
				...actual.nativeBridgeClient.aiEdition,
				save: vi.fn(async (document: unknown) => {
					await new Promise((resolve) => setTimeout(resolve, 20));
					return { success: true, document };
				}),
			},
		},
	};
});

import { CameraRotateControl } from "./CameraRotateControl";

const CAMERA = { sourcePath: "/cam.mov", startMs: 0, offsetMs: 0, visible: true };

function load(assets: Array<Record<string, unknown>>, clipAssetId = "a1") {
	const base = createEmptyDocument({ projectId: "p", title: "t" });
	useProjectStore.setState({
		projectId: "p",
		currentTimeSec: 0,
		document: {
			...base,
			assets: assets.map((a) => assetSchema.parse(a)),
			timeline: {
				...base.timeline,
				clips: [
					clipSchema.parse({
						id: "c1",
						assetId: clipAssetId,
						sourceStartSec: 0,
						sourceEndSec: 10,
						timelineStartSec: 0,
						timelineEndSec: 10,
						origin: "user",
					}),
				],
			},
		},
	});
}

const screenTake = (extra: Record<string, unknown> = {}) => ({
	id: "a1",
	label: "take",
	originalPath: "/recordings/screen.mp4",
	video: { codec: "hevc", width: 2560, height: 1440, fps: 30 },
	cameraTrack: { ...CAMERA, width: 1920, height: 1080 },
	...extra,
});

const cameraOnlyTake = {
	id: "a1",
	label: "take",
	originalPath: "/recordings/recording-7.mov",
	video: { codec: "hevc", width: 1920, height: 1080, fps: 30 },
};

/** The store action the editor passes, on the real document: the same patch it saves. */
function setCameraRotation() {
	return vi.fn(
		async (assetId: string, picture: "camera" | "main", rotation: 0 | 90 | 180 | 270) => {
			const doc = useProjectStore.getState().document;
			if (!doc) return false;
			const next = withCameraRotation(doc, assetId, picture, rotation);
			if (next === doc) return false;
			useProjectStore.setState({ document: next });
			return true;
		},
	);
}

const renderControl = (action: ReturnType<typeof setCameraRotation>) =>
	render(
		<TooltipProvider>
			<CameraRotateControl setCameraRotation={action} />
		</TooltipProvider>,
	);

describe("CameraRotateControl", () => {
	beforeEach(() => {
		platform.canRotate = true;
	});
	afterEach(() => {
		cleanup();
		useProjectStore.setState({ document: null });
	});

	it("turns the camera file of a screen take right, one quarter, and shows the angle", async () => {
		load([screenTake()]);
		const action = setCameraRotation();
		renderControl(action);
		expect(screen.getByTestId("camera-rotation-angle")).toHaveTextContent("0°");

		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "editor.studio.cameraRotateRight" }));
		});
		expect(action).toHaveBeenCalledWith("a1", "camera", 90);
		expect(screen.getByTestId("camera-rotation-angle")).toHaveTextContent("90°");
	});

	it("turns left from 0 to 270, and back round by quarters", async () => {
		load([screenTake()]);
		const action = setCameraRotation();
		renderControl(action);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "editor.studio.cameraRotateLeft" }));
		});
		expect(action).toHaveBeenLastCalledWith("a1", "camera", 270);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "editor.studio.cameraRotateRight" }));
		});
		expect(action).toHaveBeenLastCalledWith("a1", "camera", 0);
		expect(screen.getByTestId("camera-rotation-angle")).toHaveTextContent("0°");
	});

	it("starts from the turn the file already has", async () => {
		load([screenTake({ cameraTrack: { ...CAMERA, width: 1080, height: 1920, rotation: 90 } })]);
		const action = setCameraRotation();
		renderControl(action);
		expect(screen.getByTestId("camera-rotation-angle")).toHaveTextContent("90°");
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "editor.studio.cameraRotateRight" }));
		});
		expect(action).toHaveBeenCalledWith("a1", "camera", 180);
	});

	it("turns the take's own picture when the take is the camera", async () => {
		load([cameraOnlyTake]);
		const action = setCameraRotation();
		renderControl(action);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "editor.studio.cameraRotateRight" }));
		});
		expect(action).toHaveBeenCalledWith("a1", "main", 90);
		expect(screen.getByTestId("camera-rotation-angle")).toHaveTextContent("90°");
	});

	it("is not rendered for a take with no camera file and no face: there is nothing to turn", () => {
		load([screenTake({ cameraTrack: null })]);
		const { container } = renderControl(setCameraRotation());
		expect(container).toBeEmptyDOMElement();
	});

	it("acts on the asset of the clip under the playhead", async () => {
		load([screenTake(), { ...screenTake(), id: "a2", originalPath: "/recordings/b.mp4" }], "a2");
		const action = setCameraRotation();
		renderControl(action);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "editor.studio.cameraRotateRight" }));
		});
		expect(action).toHaveBeenCalledWith("a2", "camera", 90);
	});

	it("is replaced by the notice where a turned camera cannot be drawn", () => {
		platform.canRotate = false;
		load([screenTake()]);
		renderControl(setCameraRotation());
		// The row keeps its name, like the recorder's, with the notice where the buttons were.
		expect(screen.getByText("editor.studio.cameraRotate")).toBeInTheDocument();
		expect(screen.getByText("editor.studio.cameraRotationUnsupported")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "editor.studio.cameraRotateRight" })).toBeNull();
		expect(screen.queryByTestId("camera-rotation-angle")).toBeNull();
	});

	// The editor's own wiring: the real store write, with history, on the shared timeline queue.
	describe("two quick clicks", () => {
		function Harness() {
			const document = useProjectStore((state) => state.document);
			const { enqueue } = useSequentialTimelineOps({
				fallbackDocument: document,
				saveDocument: (next, opts) => useProjectStore.getState().saveDocument(next, opts),
			});
			const turn = async (
				assetId: string,
				picture: "camera" | "main",
				rotation: 0 | 90 | 180 | 270,
			) => {
				const doc = useProjectStore.getState().document;
				if (!doc) return false;
				const next = withCameraRotation(doc, assetId, picture, rotation);
				if (next === doc) return false;
				return useProjectStore.getState().saveDocument(next, { history: true });
			};
			return (
				<TooltipProvider>
					<CameraRotateControl setCameraRotation={turn} enqueueWrite={enqueue} />
				</TooltipProvider>
			);
		}
		const rotationNow = () =>
			useProjectStore.getState().document?.assets[0]?.cameraTrack?.rotation ?? 0;

		it("make two quarter turns and two undo steps, none lost or doubled", async () => {
			clearHistory();
			load([screenTake()]);
			render(<Harness />);
			const right = screen.getByRole("button", { name: "editor.studio.cameraRotateRight" });
			// Both before the first save has come back.
			fireEvent.click(right);
			fireEvent.click(right);

			await waitFor(() => expect(rotationNow()).toBe(180), { timeout: 2000 });
			expect(screen.getByTestId("camera-rotation-angle")).toHaveTextContent("180°");

			// One Ctrl+Z per click: 180, then 90, then 0, then nothing left to undo.
			expect(undo()).toBe(true);
			expect(rotationNow()).toBe(90);
			expect(undo()).toBe(true);
			expect(rotationNow()).toBe(0);
			expect(undo()).toBe(false);
		});
	});
});
