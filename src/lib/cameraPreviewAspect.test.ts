import { describe, expect, it } from "vitest";
import { previewAspect } from "./cameraPreviewAspect";

describe("previewAspect", () => {
	it("is width over height for a portrait camera", () => {
		expect(previewAspect({ width: 1080, height: 1920 })).toBe(0.5625);
	});

	it("is width over height for a landscape camera", () => {
		expect(previewAspect({ width: 1920, height: 1080 })).toBe(16 / 9);
		expect(previewAspect({ width: 640, height: 480 })).toBe(4 / 3);
	});

	it("is 16:9 while the size is unknown", () => {
		expect(previewAspect(null)).toBe(16 / 9);
		expect(previewAspect(undefined)).toBe(16 / 9);
	});

	it("is 16:9 for a size that cannot be a picture yet", () => {
		// A <video> reports 0x0 until its metadata has loaded; that must never reach aspect-ratio.
		expect(previewAspect({ width: 0, height: 0 })).toBe(16 / 9);
		expect(previewAspect({ width: 1920, height: 0 })).toBe(16 / 9);
		expect(previewAspect({ width: 0, height: 1080 })).toBe(16 / 9);
		expect(previewAspect({ width: Number.NaN, height: 1080 })).toBe(16 / 9);
		expect(previewAspect({ width: 1920, height: Number.POSITIVE_INFINITY })).toBe(16 / 9);
		expect(previewAspect({ width: -1920, height: 1080 })).toBe(16 / 9);
	});

	it("swaps the sides for a quarter turn", () => {
		expect(previewAspect({ width: 1920, height: 1080 }, 90)).toBe(0.5625);
		expect(previewAspect({ width: 1920, height: 1080 }, 270)).toBe(0.5625);
		expect(previewAspect({ width: 1080, height: 1920 }, 90)).toBe(16 / 9);
	});

	it("keeps the sides for no turn and for a half turn", () => {
		expect(previewAspect({ width: 1920, height: 1080 }, 0)).toBe(16 / 9);
		expect(previewAspect({ width: 1920, height: 1080 }, 180)).toBe(16 / 9);
		expect(previewAspect({ width: 1080, height: 1920 }, 180)).toBe(0.5625);
	});

	it("is 16:9 for an unknown size whatever the turn", () => {
		expect(previewAspect(null, 90)).toBe(16 / 9);
	});
});
