import { describe, expect, it } from "vitest";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { axcutSchemaVersion } from "@/lib/ai-edition/schema";
import { getEditorSettings } from "@/lib/ai-edition/store/editorSettings";
import { layoutBoxes } from "./layoutThumb";

const doc = (legacyEditor: Record<string, unknown> | null): AxcutDocument => ({
	schemaVersion: axcutSchemaVersion,
	project: {
		id: "p",
		title: "T",
		createdAt: "2026-11-23T10:00:00Z",
		updatedAt: "2026-11-23T10:00:00Z",
		primaryAssetId: "a1",
	},
	assets: [],
	transcript: null,
	transcripts: [],
	timeline: {
		clips: [],
		gaps: [],
		trimRanges: [],
		muteRanges: [],
		speedRanges: [],
		captionRanges: [],
	},
	annotations: [],
	zoomRanges: [],
	audioTracks: [],
	legacyEditor,
});

const frameOf = (camera: { width: number; height: number }) => ({
	aspect: 16 / 9,
	fill: false,
	screen: { width: 1920, height: 1080 },
	camera,
});

const cameraAspect = (
	legacyEditor: Record<string, unknown> | null,
	camera: { width: number; height: number },
) => {
	const box = layoutBoxes(
		getEditorSettings(doc(legacyEditor)),
		"picture-in-picture",
		frameOf(camera),
	).camera;
	if (!box) throw new Error("no camera box");
	return box.width / box.height;
};

describe("layoutBoxes: the camera in picture-in-picture", () => {
	const PORTRAIT = { width: 1080, height: 1920 };

	it("draws a portrait camera nobody gave a mask in its own shape, like the scene", () => {
		expect(cameraAspect(null, PORTRAIT)).toBeCloseTo(1080 / 1920, 2);
	});

	it("draws the mask the user picked, and a landscape camera as it always was", () => {
		expect(cameraAspect({ webcamMaskShape: "square" }, PORTRAIT)).toBeCloseTo(1, 2);
		expect(cameraAspect({ webcamMaskShape: "circle" }, PORTRAIT)).toBeCloseTo(1, 2);
		expect(cameraAspect(null, { width: 1920, height: 1080 })).toBeCloseTo(1, 2);
	});
});
