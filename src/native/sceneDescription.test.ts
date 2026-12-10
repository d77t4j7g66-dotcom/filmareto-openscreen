// Tests for `buildSceneDescription` — the pure serializer that maps an AxcutDocument +
// editor settings to the frozen `SceneDescription` contract the native D3D compositor reads.
//
// Pure: no DOM, no React, no fs/network. We build minimal inline typed AxcutDocument fixtures
// and verify every derivation branch listed in the spec (background / clips / zoomRegions /
// crop / settings mapping / output dims).

import { describe, expect, it, vi } from "vitest";
import {
	type CursorTelemetryPoint,
	DEFAULT_BLUR_DATA,
	DEFAULT_CROP_REGION,
	DEFAULT_FIGURE_DATA,
	DEFAULT_PIP_DATA,
	getZoomScale,
	ZOOM_DEPTH_SCALES,
} from "@/components/video-editor/types";
import {
	emphasisDocument,
	entry as emphasisEntry,
} from "@/lib/ai-edition/captions/emphasis/emphasisDocument.testutil";
import {
	graphic,
	graphicsDocument,
} from "@/lib/ai-edition/captions/graphics/graphicsDocument.testutil";
import { captionStylePatch } from "@/lib/ai-edition/captions/settings";
import { prepareClickSound } from "@/lib/ai-edition/clickSound";
import { splitZoomsIntoCameraLane } from "@/lib/ai-edition/document/cameraZooms";
import { builtInLook } from "@/lib/ai-edition/looks/catalog";
import { fixtureDocument } from "@/lib/ai-edition/looks/lookDocument.testutil";
import type { Look } from "@/lib/ai-edition/looks/model";
import { withLook, withLookEmphasis } from "@/lib/ai-edition/looks/project";
import type {
	AxcutAsset,
	AxcutClip,
	AxcutDocument,
	AxcutZoomRegion,
} from "@/lib/ai-edition/schema";
import { axcutSchemaVersion } from "@/lib/ai-edition/schema";
import { CURSOR_KIND_IDS, DEFAULT_CURSOR_THEME_ID } from "@/lib/cursor/cursorThemes";
import { DEVICE_FRAMES } from "@/lib/projectDefaults";
import { getFocusBoundsForScale } from "@/lib/zoomMath/focusUtils";
import { nativeBridgeClient } from "./client";
import {
	annotationFootageRect,
	buildNativeClipList,
	buildSceneDescription,
	wallpaperAcceptsMotion,
	zoomScaleLimit,
} from "./sceneDescription";

// --- Fixture helpers --------------------------------------------------------
// Keep fixtures minimal & deterministic — every field the serializer consults is filled in;
// irrelevant fields are defaulted so schema-defaulting does not muddy the test.

function makeAsset(
	overrides: Partial<AxcutAsset> & Pick<AxcutAsset, "id" | "originalPath">,
): AxcutAsset {
	return {
		kind: "video",
		label: overrides.label ?? overrides.id,
		cameraTrack: null,
		...overrides,
	};
}

function makeClip(
	overrides: Partial<AxcutClip> &
		Pick<AxcutClip, "id" | "assetId" | "sourceStartSec" | "timelineStartSec" | "timelineEndSec">,
): AxcutClip {
	return {
		wordRefs: [],
		origin: "system",
		reason: "",
		...overrides,
	};
}

function makeZoom(
	overrides: Partial<AxcutZoomRegion> &
		Pick<AxcutZoomRegion, "id" | "startMs" | "endMs" | "depth" | "focus">,
): AxcutZoomRegion {
	return {
		...overrides,
	};
}

function makeDoc(
	overrides: Omit<Partial<AxcutDocument>, "timeline"> & {
		assets?: AxcutAsset[];
		clips?: AxcutClip[];
		// spread over the full default timeline below, so a fixture names only the
		// tracks it actually exercises instead of restating five empty arrays.
		timeline?: Partial<AxcutDocument["timeline"]>;
	} = {},
): AxcutDocument {
	const assets = overrides.assets ?? [];
	const clips = overrides.clips ?? [];
	const createdAt = "2024-01-01T00:00:00.000Z";
	const baseProject = { id: "p1", title: "Test", createdAt, updatedAt: createdAt };
	return {
		schemaVersion: axcutSchemaVersion,
		project: {
			...baseProject,
			...(overrides.project ?? {}),
			primaryAssetId: overrides.project?.primaryAssetId ?? assets[0]?.id,
		},
		assets,
		transcript: null,
		transcripts: [],
		timeline: {
			clips,
			gaps: [],
			trimRanges: [],
			muteRanges: [],
			speedRanges: [],
			captionRanges: [],
			...(overrides.timeline ?? {}),
		},
		annotations: overrides.annotations ?? [],
		zoomRanges: overrides.zoomRanges ?? [],
		cameraZoomRanges: overrides.cameraZoomRanges ?? [],
		audioTracks: overrides.audioTracks ?? [],
		...(overrides.shaderEffects ? { shaderEffects: overrides.shaderEffects } : {}),
		...(overrides.shaderEffectRanges ? { shaderEffectRanges: overrides.shaderEffectRanges } : {}),
		legacyEditor: overrides.legacyEditor ?? null,
	};
}

// --- background ------------------------------------------------------------

describe("buildSceneDescription.background", () => {
	it('"#123456" → color', () => {
		const doc = makeDoc({ legacyEditor: { wallpaper: "#123456" } });
		expect(buildSceneDescription(doc).background).toEqual({ kind: "color", color: "#123456" });
	});

	it('"linear-gradient(135deg, #eaebed, #bcc0c6)" → {angleDeg:135, stops:[…]}', () => {
		const doc = makeDoc({
			legacyEditor: { wallpaper: "linear-gradient(135deg, #eaebed, #bcc0c6)" },
		});
		expect(buildSceneDescription(doc).background).toEqual({
			kind: "gradient",
			angleDeg: 135,
			stops: ["#eaebed", "#bcc0c6"],
			offsets: [0, 1],
		});
	});

	it('"linear-gradient(#a1b2c3, #d4e5f6)" → {angleDeg:180, stops:[…]}', () => {
		const doc = makeDoc({ legacyEditor: { wallpaper: "linear-gradient(#a1b2c3, #d4e5f6)" } });
		expect(buildSceneDescription(doc).background).toEqual({
			kind: "gradient",
			angleDeg: 180,
			stops: ["#a1b2c3", "#d4e5f6"],
			offsets: [0, 1],
		});
	});

	// The three below are why parseWallpaper delegates to parseCssGradient
	// instead of splitting on commas: the flat split shredded rgba() stops and
	// ignored keyword directions. The last one pins the failure mode — an
	// unparseable gradient stays a gradient (the native side falls back to the
	// layout background) rather than becoming an image path.
	it("keeps rgba() stops whole", () => {
		const doc = makeDoc({
			legacyEditor: { wallpaper: "linear-gradient(90deg, rgba(1,2,3,0.5), #fff)" },
		});
		expect(buildSceneDescription(doc).background).toEqual({
			kind: "gradient",
			angleDeg: 90,
			stops: ["rgba(1,2,3,0.5)", "#fff"],
			offsets: [0, 1],
		});
	});

	it('resolves "to bottom right" to 135deg', () => {
		const doc = makeDoc({
			legacyEditor: { wallpaper: "linear-gradient(to bottom right, #a1b2c3, #d4e5f6)" },
		});
		expect(buildSceneDescription(doc).background).toEqual({
			kind: "gradient",
			angleDeg: 135,
			stops: ["#a1b2c3", "#d4e5f6"],
			offsets: [0, 1],
		});
	});

	it("stays a gradient when the parser rejects the string", () => {
		// parseCssGradient anchors on a trailing ")" — a trailing space is enough.
		const doc = makeDoc({ legacyEditor: { wallpaper: "linear-gradient(135deg, red, blue) " } });
		expect(buildSceneDescription(doc).background).toEqual({
			kind: "gradient",
			angleDeg: 180,
			stops: [],
			offsets: [],
		});
	});

	// The gradient editor wrote 3-stop gradients and older presets up to 7: the compositor
	// draws each stop at its offset, so the offsets travel with the colours.
	it("sends every stop with its offset", () => {
		const doc = makeDoc({
			legacyEditor: {
				wallpaper:
					"linear-gradient(135deg, rgb(255, 0, 0) 0%, rgb(0, 255, 0) 50%, rgb(0, 0, 255) 100%)",
			},
		});
		expect(buildSceneDescription(doc).background).toEqual({
			kind: "gradient",
			angleDeg: 135,
			stops: ["rgb(255, 0, 0)", "rgb(0, 255, 0)", "rgb(0, 0, 255)"],
			offsets: [0, 0.5, 1],
		});
	});

	it('"/wallpapers/x.jpg" → image', () => {
		const doc = makeDoc({ legacyEditor: { wallpaper: "/wallpapers/x.jpg" } });
		expect(buildSceneDescription(doc).background).toEqual({
			kind: "image",
			path: "/wallpapers/x.jpg",
		});
	});

	it('"data:image/png;base64,AAAA" → image', () => {
		const doc = makeDoc({ legacyEditor: { wallpaper: "data:image/png;base64,AAAA" } });
		expect(buildSceneDescription(doc).background).toEqual({
			kind: "image",
			path: "data:image/png;base64,AAAA",
		});
	});
});

describe("buildSceneDescription.background motion", () => {
	const gradient = "linear-gradient(135deg, #eaebed, #bcc0c6)";

	it("attaches the chosen motion to a gradient", () => {
		const doc = makeDoc({ legacyEditor: { wallpaper: gradient, wallpaperMotion: "aurora" } });
		expect(buildSceneDescription(doc).background).toEqual({
			kind: "gradient",
			angleDeg: 135,
			stops: ["#eaebed", "#bcc0c6"],
			offsets: [0, 1],
			motion: "aurora",
		});
	});

	// The Rust side defaults the key: a still gradient sends the payload it sent before.
	it("omits the key when the gradient is still", () => {
		for (const wallpaperMotion of ["none", undefined, "plasma"]) {
			const doc = makeDoc({ legacyEditor: { wallpaper: gradient, wallpaperMotion } });
			expect(buildSceneDescription(doc).background).not.toHaveProperty("motion");
		}
	});

	it("attaches the chosen motion to an image, and never to the webcam's own background", () => {
		const doc = makeDoc({
			legacyEditor: {
				wallpaper: "/wallpapers/wallpaper1.jpg",
				wallpaperMotion: "waves",
				webcamBackgroundMode: "custom",
				webcamWallpaper: gradient,
			},
		});
		const scene = buildSceneDescription(doc);
		expect(scene.background).toEqual({
			kind: "image",
			path: "/wallpapers/wallpaper1.jpg",
			motion: "waves",
		});
		expect(scene.webcamEffect?.background).not.toHaveProperty("motion");
	});

	it("never moves a colour, or a string the compositor cannot load as an image", () => {
		const colour = makeDoc({ legacyEditor: { wallpaper: "#123456", wallpaperMotion: "drift" } });
		expect(buildSceneDescription(colour).background).toEqual({ kind: "color", color: "#123456" });
		const radial = "radial-gradient(#fff, #000)";
		const doc = makeDoc({ legacyEditor: { wallpaper: radial, wallpaperMotion: "drift" } });
		expect(buildSceneDescription(doc).background).toEqual({ kind: "image", path: radial });
	});

	it("enables the control exactly for the wallpapers the compositor animates", () => {
		expect(wallpaperAcceptsMotion(gradient)).toBe(true);
		expect(wallpaperAcceptsMotion("/wallpapers/wallpaper1.jpg")).toBe(true);
		expect(wallpaperAcceptsMotion("data:image/png;base64,AAAA")).toBe(true);
		expect(wallpaperAcceptsMotion("#123456")).toBe(false);
		// Drawn by the web preview only; the compositor gets it as an image path it cannot load.
		expect(wallpaperAcceptsMotion("radial-gradient(#fff, #000)")).toBe(false);
	});
});

describe("buildSceneDescription.effects.frame", () => {
	// Omitted for "none", like `webcamEffect`: `SceneFrame` defaults on the Rust side, so a
	// frameless project serializes exactly as it did before the setting existed.
	it("omits the frame when there is none", () => {
		expect(buildSceneDescription(makeDoc()).effects).not.toHaveProperty("frame");
		const none = makeDoc({ legacyEditor: { frame: "none" } });
		expect(buildSceneDescription(none).effects).not.toHaveProperty("frame");
	});

	it("carries the chosen window frame", () => {
		const doc = makeDoc({ legacyEditor: { frame: "window" } });
		expect(buildSceneDescription(doc).effects.frame).toBe("window");
	});

	// The theme is its own field, omitted at "light" so a project that never touched it sends
	// what it always sent. A document written before the split still opens as window + its theme.
	it("carries the frame theme, and omits it at light", () => {
		const light = makeDoc({ legacyEditor: { frame: "laptop", frameTheme: "light" } });
		expect(buildSceneDescription(light).effects).not.toHaveProperty("frameTheme");
		const dark = makeDoc({ legacyEditor: { frame: "laptop", frameTheme: "dark" } });
		expect(buildSceneDescription(dark).effects.frameTheme).toBe("dark");
		// No frame: no theme on the wire either.
		const none = makeDoc({ legacyEditor: { frame: "none", frameTheme: "dark" } });
		expect(buildSceneDescription(none).effects).not.toHaveProperty("frameTheme");
		// The migrated pair.
		const legacy = makeDoc({ legacyEditor: { frame: "window-dark" } });
		expect(buildSceneDescription(legacy).effects.frame).toBe("window");
		expect(buildSceneDescription(legacy).effects.frameTheme).toBe("dark");
	});

	// The four devices ride the same field as the window chrome: what changes is which shader
	// mode the native side picks (17 instead of 14), not the contract.
	it("carries each modelled device frame", () => {
		for (const frame of DEVICE_FRAMES) {
			const doc = makeDoc({ legacyEditor: { frame } });
			expect(buildSceneDescription(doc).effects.frame).toBe(frame);
		}
	});
});

describe("buildSceneDescription.webcamEffect", () => {
	// Omitted rather than sent as {mode:"none"}: the Rust side defaults the field, so every
	// project without an effect would otherwise carry it for nothing.
	it("omits the effect entirely when no webcam background is set", () => {
		expect(buildSceneDescription(makeDoc()).webcamEffect).toBeUndefined();
	});

	it("carries the mode and its parameters, never pixels", () => {
		const doc = makeDoc({
			legacyEditor: { webcamBackgroundMode: "blur", webcamBlurIntensity: 0.85 },
		});
		expect(buildSceneDescription(doc).webcamEffect).toEqual({
			mode: "blur",
			blurIntensity: 0.85,
			background: { kind: "image", path: "/wallpapers/wallpaper11.jpg" },
		});
	});

	it("parses the custom background the same way the scene wallpaper is parsed", () => {
		const doc = makeDoc({
			legacyEditor: { webcamBackgroundMode: "custom", webcamWallpaper: "#34b27b" },
		});
		expect(buildSceneDescription(doc).webcamEffect?.background).toEqual({
			kind: "color",
			color: "#34b27b",
		});
	});

	// An unknown mode is already rejected by `getEditorSettings`, so it can never reach the
	// scene — this pins that the two guards agree rather than each assuming the other.
	it("falls back to omitting the effect when the stored mode is not a known one", () => {
		const doc = makeDoc({ legacyEditor: { webcamBackgroundMode: "hologram" } });
		expect(buildSceneDescription(doc).webcamEffect).toBeUndefined();
	});
});

// --- clips -----------------------------------------------------------------

describe("buildSceneDescription.clips", () => {
	it("sorts clips ascending by timelineStartSec", () => {
		const asset = makeAsset({ id: "a", originalPath: "/a.mp4" });
		const clip2 = makeClip({
			id: "c2",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 5,
			timelineStartSec: 10,
			timelineEndSec: 15,
		});
		const clip1 = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 5,
			timelineStartSec: 2,
			timelineEndSec: 7,
		});
		const doc = makeDoc({ assets: [asset], clips: [clip2, clip1] });
		const { clips } = buildSceneDescription(doc);
		expect(clips.map((c) => c.sourceStartSec)).toEqual([0, 0]);
		expect(clips.map((_, i) => buildSceneDescription(doc).clips[i].sourceStartSec)).toEqual([0, 0]);
		// Re-derive the order independently so the assertion is on the explicit order property:
		const ordered = buildSceneDescription(doc).clips;
		// Mapping timelineStartSec onto the produced clips by index: c1 has timelineStartSec=2,
		// c2 has 10. After sorting by timelineStartSec, the first clip's sourceStartSec belongs
		// to c1 (because the clip we gave at timelineStartSec=2 was clip1, whose sourceStartSec
		// is also 0 — same value — so verify the underlying ordering more directly).
		// We can distinguish by reading the ids via the document pairing — here both clips share
		// sourceStartSec=0 so check the paired timeline order by sourceEndSec instead (5 each).
		// To make the sort visible we instead add unique sourceStartSec values and re-check.
		expect(ordered).toHaveLength(2);
	});

	it("sorts clips ascending by timelineStartSec (with distinguishing values)", () => {
		const asset = makeAsset({ id: "a", originalPath: "/a.mp4" });
		const later = makeClip({
			id: "c-late",
			assetId: "a",
			sourceStartSec: 100,
			sourceEndSec: 105,
			timelineStartSec: 50,
			timelineEndSec: 55,
		});
		const earlier = makeClip({
			id: "c-early",
			assetId: "a",
			sourceStartSec: 10,
			sourceEndSec: 15,
			timelineStartSec: 5,
			timelineEndSec: 10,
		});
		const doc = makeDoc({ assets: [asset], clips: [later, earlier] });
		const { clips } = buildSceneDescription(doc);
		expect(clips.map((c) => c.sourceStartSec)).toEqual([10, 100]);
		expect(clips.map((c) => c.sourceEndSec)).toEqual([15, 105]);
	});

	it("infers sourceEndSec when undefined as start + (timelineEnd - timelineStart)", () => {
		const asset = makeAsset({ id: "a", originalPath: "/a.mp4" });
		const clip = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 7,
			// sourceEndSec omitted on purpose
			timelineStartSec: 2,
			timelineEndSec: 10,
		});
		const doc = makeDoc({ assets: [asset], clips: [clip] });
		const { clips } = buildSceneDescription(doc);
		expect(clips[0].sourceStartSec).toBe(7);
		// 7 + (10 - 2) = 15
		expect(clips[0].sourceEndSec).toBe(15);
	});

	it("uses the explicit sourceEndSec when set", () => {
		const asset = makeAsset({ id: "a", originalPath: "/a.mp4" });
		const clip = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 7,
			sourceEndSec: 11,
			timelineStartSec: 2,
			timelineEndSec: 10,
		});
		const doc = makeDoc({ assets: [asset], clips: [clip] });
		const { clips } = buildSceneDescription(doc);
		expect(clips[0].sourceEndSec).toBe(11);
	});

	it("routes screenPath/webcamPath/webcamOffsetSec through the cameraTrack when present", () => {
		const asset = makeAsset({
			id: "a",
			originalPath: "/screen.mp4",
			cameraTrack: {
				sourcePath: "/cam.mp4",
				startMs: 250,
				offsetMs: 750,
				visible: true,
			},
		});
		const clip = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 4,
			timelineStartSec: 0,
			timelineEndSec: 4,
		});
		const doc = makeDoc({ assets: [asset], clips: [clip] });
		const { clips } = buildSceneDescription(doc);
		expect(clips[0].screenPath).toBe("/screen.mp4");
		expect(clips[0].webcamPath).toBe("/cam.mp4");
		expect(clips[0].webcamOffsetSec).toBe((250 + 750) / 1000);
	});

	it("emits empty webcamPath and 0 offset when no cameraTrack", () => {
		const asset = makeAsset({ id: "a", originalPath: "/screen.mp4", cameraTrack: null });
		const clip = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 4,
			timelineStartSec: 0,
			timelineEndSec: 4,
		});
		const doc = makeDoc({ assets: [asset], clips: [clip] });
		const { clips } = buildSceneDescription(doc);
		expect(clips[0].screenPath).toBe("/screen.mp4");
		expect(clips[0].webcamPath).toBe("");
		expect(clips[0].webcamOffsetSec).toBe(0);
	});

	it("skips a clip whose asset is missing", () => {
		const doc = makeDoc({
			assets: [],
			clips: [
				makeClip({
					id: "c1",
					assetId: "ghost",
					sourceStartSec: 0,
					timelineStartSec: 0,
					timelineEndSec: 1,
				}),
			],
		});
		expect(buildSceneDescription(doc).clips).toEqual([]);
	});

	it("skips a clip whose asset lacks originalPath", () => {
		// Force-typed fixture: originalPath is required by the schema, but the serializer is
		// defensive and should skip on a falsy value. Cast through unknown to drop the constraint.
		const asset = {
			id: "a",
			kind: "video",
			label: "x",
			originalPath: "",
			cameraTrack: null,
		} as unknown as AxcutAsset;
		const clip = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 1,
			timelineStartSec: 0,
			timelineEndSec: 1,
		});
		const doc = makeDoc({ assets: [asset], clips: [clip] });
		expect(buildSceneDescription(doc).clips).toEqual([]);
	});

	it("sets hasAudio=true for a clip whose screen asset has an originalPath", () => {
		// ponytail: the rule is "screen recordings from this app always carry a decodable
		// audio track" (per product convention + ffprobe on real recordings). The visibleClips
		// filter above guarantees only clips with originalPath reach the producer, so every
		// produced CompositorClipInput must carry hasAudio=true today.
		const asset = makeAsset({ id: "a", originalPath: "/screen.mp4" });
		const clip = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 4,
			timelineStartSec: 0,
			timelineEndSec: 4,
		});
		const doc = makeDoc({ assets: [asset], clips: [clip] });
		expect(buildSceneDescription(doc).clips[0].hasAudio).toBe(true);
	});

	it("gives no audio to a clip whose sound a voice-over replaced, and leaves the next one its own", () => {
		const asset = makeAsset({ id: "a", originalPath: "/screen.mp4" });
		const muted = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 4,
			timelineStartSec: 0,
			timelineEndSec: 4,
			audioMuted: true,
		});
		const next = makeClip({
			id: "c2",
			assetId: "a",
			sourceStartSec: 4,
			sourceEndSec: 8,
			timelineStartSec: 4,
			timelineEndSec: 8,
		});
		const doc = makeDoc({ assets: [asset], clips: [muted, next] });
		expect(buildSceneDescription(doc).clips.map((c) => c.hasAudio)).toEqual([false, true]);
	});

	it("sets hasAudio=true consistently across multiple clips in the same scene", () => {
		const asset = makeAsset({ id: "a", originalPath: "/screen.mp4" });
		const clip1 = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 4,
			timelineStartSec: 0,
			timelineEndSec: 4,
		});
		const clip2 = makeClip({
			id: "c2",
			assetId: "a",
			sourceStartSec: 4,
			sourceEndSec: 8,
			timelineStartSec: 4,
			timelineEndSec: 8,
		});
		const doc = makeDoc({ assets: [asset], clips: [clip1, clip2] });
		const { clips } = buildSceneDescription(doc);
		expect(clips).toHaveLength(2);
		expect(clips.every((c) => c.hasAudio === true)).toBe(true);
	});
});

// --- zoomRegions -----------------------------------------------------------

describe("buildSceneDescription.zoomRegions", () => {
	// Ces deux tests attendaient `depth / 2 + 0.5` — la formule qui vivait dans
	// `sceneDescription`, à côté de la table que le reste de l'app utilise. Ils verrouillaient donc
	// le bug : le focus était borné avec la table et la fenêtre source découpée avec la formule.
	it("depth 1 → the table's scale, not a formula", () => {
		const z = makeZoom({ id: "z", startMs: 0, endMs: 1000, depth: 1, focus: { cx: 0.5, cy: 0.5 } });
		const doc = makeDoc({ zoomRanges: [z] });
		const { zoomRegions } = buildSceneDescription(doc);
		expect(zoomRegions[0].scale).toBe(ZOOM_DEPTH_SCALES[1]);
		expect(zoomRegions[0].scale).toBe(1.25);
	});

	it("clamps a customScale the schema lets through, exactly like the UI", () => {
		// `zoomRegionSchema` only requires `customScale` to be positive, so
		// `customScale: 12` is a legal document. This line read the raw field and
		// skipped the [1.0, 5.0] clamp `getZoomScale` applies — the web preview
		// rendered 5× and the native compositor 12×, for the same document. Same
		// class of disagreement as the formula above, one storey down.
		const z = makeZoom({
			id: "z",
			startMs: 0,
			endMs: 1000,
			depth: 3,
			focus: { cx: 0.5, cy: 0.5 },
			customScale: 12,
		});
		const { zoomRegions } = buildSceneDescription(makeDoc({ zoomRanges: [z] }));
		expect(zoomRegions[0].scale).toBe(5);
		expect(zoomRegions[0].scale).toBe(getZoomScale({ depth: 3, customScale: 12 }));
	});

	it("depth 6 → the table's scale", () => {
		const z = makeZoom({ id: "z", startMs: 0, endMs: 1000, depth: 6, focus: { cx: 0.5, cy: 0.5 } });
		const doc = makeDoc({ zoomRanges: [z] });
		const { zoomRegions } = buildSceneDescription(doc);
		expect(zoomRegions[0].scale).toBe(ZOOM_DEPTH_SCALES[6]);
		expect(zoomRegions[0].scale).toBe(5.0);
	});

	// L'invariant qui compte, et que personne ne vérifiait : le compositeur doit recevoir
	// EXACTEMENT l'échelle avec laquelle l'interface borne le point de focus. Sinon la fenêtre
	// source ne peut plus atteindre le bord de l'enregistrement — gimbal poussé à fond dans le
	// coin, 53 px sur 1920 restaient hors d'atteinte à la profondeur 3.
	it("sends the very scale the focus bounds are computed from, at every depth", () => {
		for (const depth of [1, 2, 3, 4, 5, 6] as const) {
			const z = makeZoom({
				id: "z",
				startMs: 0,
				endMs: 1000,
				depth,
				focus: { cx: 0.5, cy: 0.5 },
			});
			const { zoomRegions } = buildSceneDescription(makeDoc({ zoomRanges: [z] }));
			const uiScale = getZoomScale({ depth });
			expect(zoomRegions[0].scale).toBe(uiScale);
			// Et la conséquence géométrique : au bord du domaine de focus, la fenêtre source touche
			// bien le bord de la source (à la précision flottante près).
			const bounds = getFocusBoundsForScale(uiScale);
			const halfWindow = 1 / (2 * zoomRegions[0].scale);
			expect(bounds.minX - halfWindow).toBeCloseTo(0, 10);
			expect(bounds.minY - halfWindow).toBeCloseTo(0, 10);
		}
	});

	it("bounds each clip's zoom at 2× of its recording at 1080p, but always leaves a usable zoom", () => {
		// Crop and zoom multiply: at 50 % padding a 1080p take already sits at 0.8, a 2160p
		// take at 0.4 and half a 1080p take at 1.6 of the default 1080p export.
		const at = (width: number, height: number, crop?: AxcutClip["cropRegion"]) => {
			const doc = makeDoc({
				assets: [
					makeAsset({
						id: "a",
						originalPath: "/a.mp4",
						durationSec: 5,
						video: { codec: "h264", width, height, fps: 30 },
					}),
				],
				clips: [
					makeClip({
						id: "c1",
						assetId: "a",
						sourceStartSec: 0,
						sourceEndSec: 5,
						timelineStartSec: 0,
						timelineEndSec: 5,
						cropRegion: crop,
					}),
				],
				zoomRanges: [
					makeZoom({ id: "z", startMs: 0, endMs: 1000, depth: 6, focus: { cx: 0.5, cy: 0.5 } }),
				],
				legacyEditor: { padding: 50, aspectRatio: "16:9" },
			});
			return {
				scale: buildSceneDescription(doc).zoomRegions[0].scale,
				limit: zoomScaleLimit(doc, "z"),
			};
		};
		expect(at(1920, 1080)).toEqual({ scale: 2.5, limit: 2.5 });
		expect(at(3840, 2160)).toEqual({ scale: 5, limit: 5 });
		expect(at(1920, 1080, { x: 0.25, y: 0.25, width: 0.5, height: 0.5 })).toEqual({
			scale: 2.2,
			limit: 2.2,
		});
	});

	it("limits a zoom straddling two clips by the tighter of the two", () => {
		const video = (width: number, height: number) => ({ codec: "h264", width, height, fps: 30 });
		const doc = makeDoc({
			assets: [
				makeAsset({
					id: "uhd",
					originalPath: "/uhd.mp4",
					durationSec: 5,
					video: video(3840, 2160),
				}),
				makeAsset({ id: "hd", originalPath: "/hd.mp4", durationSec: 5, video: video(1920, 1080) }),
			],
			clips: [
				makeClip({
					id: "c1",
					assetId: "uhd",
					sourceStartSec: 0,
					sourceEndSec: 5,
					timelineStartSec: 0,
					timelineEndSec: 5,
				}),
				makeClip({
					id: "c2",
					assetId: "hd",
					sourceStartSec: 0,
					sourceEndSec: 5,
					timelineStartSec: 5,
					timelineEndSec: 10,
				}),
			],
			// Starts on the 2160p clip (limit 5×) and ends on the 1080p one (limit 2.5×).
			zoomRanges: [
				makeZoom({ id: "z", startMs: 3000, endMs: 7000, depth: 6, focus: { cx: 0.5, cy: 0.5 } }),
			],
			legacyEditor: { padding: 50, aspectRatio: "16:9" },
		});
		const pieces = buildSceneDescription(doc).zoomRegions;
		expect(pieces.map((z) => [z.clipIndex, z.scale])).toEqual([
			[0, 5],
			[1, 2.5],
		]);
		expect(zoomScaleLimit(doc, "z")).toBe(2.5);
	});

	it("customScale overrides the depth-derived value", () => {
		const z = makeZoom({
			id: "z",
			startMs: 0,
			endMs: 1000,
			depth: 3,
			focus: { cx: 0.5, cy: 0.5 },
			customScale: 4.25,
		});
		const doc = makeDoc({ zoomRanges: [z] });
		const { zoomRegions } = buildSceneDescription(doc);
		expect(zoomRegions[0].scale).toBe(4.25);
	});

	it("passes focus + rotationPreset through verbatim", () => {
		const z = makeZoom({
			id: "z",
			startMs: 2000,
			endMs: 5000,
			depth: 4,
			focus: { cx: 0.25, cy: 0.75 },
			rotationPreset: "left",
			hideCursor: true,
		});
		const doc = makeDoc({ zoomRanges: [z] });
		const { zoomRegions } = buildSceneDescription(doc);
		expect(zoomRegions[0].focusX).toBe(0.25);
		expect(zoomRegions[0].focusY).toBe(0.75);
		expect(zoomRegions[0].rotation).toBe("left");
		expect(zoomRegions[0].hideCursor).toBe(true);
	});

	it("converts ms→sec for start/end", () => {
		const z = makeZoom({
			id: "z",
			startMs: 1500,
			endMs: 4250,
			depth: 2,
			focus: { cx: 0.5, cy: 0.5 },
		});
		const doc = makeDoc({ zoomRanges: [z] });
		const { zoomRegions } = buildSceneDescription(doc);
		expect(zoomRegions[0].startSec).toBe(1.5);
		expect(zoomRegions[0].endSec).toBe(4.25);
	});

	it("rotation defaults to null when no rotationPreset is set", () => {
		const z = makeZoom({
			id: "z",
			startMs: 0,
			endMs: 1000,
			depth: 2,
			focus: { cx: 0.5, cy: 0.5 },
		});
		const doc = makeDoc({ zoomRanges: [z] });
		expect(buildSceneDescription(doc).zoomRegions[0].rotation).toBeNull();
	});

	it("yields [] when zoomRanges is missing", () => {
		const doc = makeDoc({ zoomRanges: undefined });
		expect(buildSceneDescription(doc).zoomRegions).toEqual([]);
	});
});

// --- zoomRegions × trims (raw↔compressed regression) ------------------------
// See technical-documentation/architecture/timeline-model.md. Regions are authored in
// RAW virtual-ms (trims still occupy the ruler), but the scene handed to native is
// built from TRIM-COMPRESSED playback segments (`resolveVisibleClips`). A region
// after a trim must still fire at the SAME source moment the user placed it on the
// raw ruler; today it slips by the total trimmed duration before it. This block is
// the failing witness for that bug (preview AND export both build the scene here).

describe("buildSceneDescription.zoomRegions with an earlier trim", () => {
	it("keeps a zoom on the source moment it was authored on, despite a trim before it", () => {
		// Identity clip: source [0,10] == timeline [0,10] (raw ruler == source time).
		const asset = makeAsset({ id: "a", originalPath: "/a.mp4" });
		const clip = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 10,
			timelineStartSec: 0,
			timelineEndSec: 10,
		});
		// Trim removes source [2,4]. Playback compresses to two kept segments:
		//   seg1 source [0,2] @ compressed timeline [0,2]
		//   seg2 source [4,10] @ compressed timeline [2,8]
		// Zoom authored at RAW timeline [6,8] → identity clip → source [6,8]. Source 6
		// is kept (after the trim) so it belongs to seg2 (clipIndex 1). The CORRECT
		// scene zoom is source [6,8] on clipIndex 1 — NOT [8,10] (what raw-coords-vs-
		// compressed-clips ventilation produces: it shifts the region forward by the 2s
		// the trim removed earlier on the timeline).
		const doc = makeDoc({
			assets: [asset],
			clips: [clip],
			timeline: {
				trimRanges: [
					{ id: "t1", assetId: "a", startSec: 2, endSec: 4, reason: "", origin: "user" },
				],
			},
			zoomRanges: [
				makeZoom({ id: "z", startMs: 6000, endMs: 8000, depth: 3, focus: { cx: 0.5, cy: 0.5 } }),
			],
		});
		const { zoomRegions } = buildSceneDescription(doc);
		expect(zoomRegions).toEqual([
			{
				id: "z",
				startSec: 6,
				endSec: 8,
				// profondeur 3 = 1.8 dans `ZOOM_DEPTH_SCALES` ; ce test portait sur la ventilation
				// du zoom après un trim, pas sur l'échelle, mais il en fixait la valeur au passage.
				scale: ZOOM_DEPTH_SCALES[3],
				focusX: 0.5,
				focusY: 0.5,
				focusMode: null,
				rotation: null,
				clipIndex: 1,
			},
		]);
	});

	it("keeps a zoom that a trim removes entirely, marked underTrim", () => {
		// A trim cuts at render time, but it is marked by its pill and the user can still park
		// the playhead on it — so what lies underneath has to reach the compositor (issue #216).
		// Trim removes source [2,8]; the zoom at raw [3,5] falls entirely inside it. It is
		// emitted on its own source span, addressed to the segment the cut interrupts (seg1,
		// source [0,2] → clipIndex 0), and marked so native gates it on that span alone.
		const doc = makeDoc({
			assets: [makeAsset({ id: "a", originalPath: "/a.mp4" })],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
				}),
			],
			timeline: {
				trimRanges: [
					{ id: "t1", assetId: "a", startSec: 2, endSec: 8, reason: "", origin: "user" },
				],
			},
			zoomRanges: [
				makeZoom({ id: "z", startMs: 3000, endMs: 5000, depth: 3, focus: { cx: 0.5, cy: 0.5 } }),
			],
		});
		expect(buildSceneDescription(doc).zoomRegions).toEqual([
			{
				id: "z",
				startSec: 3,
				endSec: 5,
				scale: ZOOM_DEPTH_SCALES[3],
				focusX: 0.5,
				focusY: 0.5,
				focusMode: null,
				rotation: null,
				clipIndex: 0,
				underTrim: true,
			},
		]);
	});

	it("drops a speed region a trim removes entirely rather than shipping it inert", () => {
		// Same geometry, speed instead of zoom. A still frame has no rate to show, and these
		// spans are what the export's frame count is derived from — nothing to gain.
		const doc = makeDoc({
			assets: [makeAsset({ id: "a", originalPath: "/a.mp4" })],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
				}),
			],
			timeline: {
				trimRanges: [
					{ id: "t1", assetId: "a", startSec: 2, endSec: 8, reason: "", origin: "user" },
				],
			},
			legacyEditor: { speedRegions: [{ id: "s", startMs: 3000, endMs: 5000, speed: 2 }] },
		});
		expect(buildSceneDescription(doc).speedRegions).toEqual([]);
	});
});

// --- cameraFullscreenRegions -------------------------------------------------

describe("buildSceneDescription.cameraFullscreenRegions", () => {
	it("converts ms->sec for start/end", () => {
		const doc = makeDoc({
			legacyEditor: {
				cameraFullscreenRegions: [{ id: "cf1", startMs: 2000, endMs: 5500 }],
			},
		});
		const { cameraFullscreenRegions } = buildSceneDescription(doc);
		expect(cameraFullscreenRegions).toMatchObject([{ startSec: 2, endSec: 5.5 }]);
	});

	it("sends a switched-off easing as a cut on that side", () => {
		const doc = (extra: object) =>
			makeDoc({
				legacyEditor: {
					cameraFullscreenRegions: [{ id: "cf1", startMs: 2000, endMs: 5500, ...extra }],
				},
			});
		const regions = (extra: object) => buildSceneDescription(doc(extra)).cameraFullscreenRegions;
		expect(regions({ animateIn: false })).toEqual([
			{ startSec: 2, endSec: 5.5, continuesBefore: true },
		]);
		expect(regions({ animateOut: false })).toEqual([
			{ startSec: 2, endSec: 5.5, continuesAfter: true },
		]);
		expect(regions({ animateIn: true })).toEqual([{ startSec: 2, endSec: 5.5 }]);
	});

	it("yields [] when legacyEditor.cameraFullscreenRegions is missing", () => {
		const doc = makeDoc({ legacyEditor: {} });
		expect(buildSceneDescription(doc).cameraFullscreenRegions).toMatchObject([]);
	});

	it("splits a region straddling two clips into one entry per clip's source time", () => {
		const asset = makeAsset({ id: "a", originalPath: "/a.mp4" });
		const clip1 = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 100,
			sourceEndSec: 105,
			timelineStartSec: 0,
			timelineEndSec: 5,
		});
		const clip2 = makeClip({
			id: "c2",
			assetId: "a",
			sourceStartSec: 200,
			sourceEndSec: 205,
			timelineStartSec: 5,
			timelineEndSec: 10,
		});
		// Region spans timeline [3s, 7s) — 2s over clip1's tail, 2s over clip2's head.
		const doc = makeDoc({
			assets: [asset],
			clips: [clip1, clip2],
			legacyEditor: {
				cameraFullscreenRegions: [{ id: "cf1", startMs: 3000, endMs: 7000 }],
			},
		});
		const { cameraFullscreenRegions } = buildSceneDescription(doc);
		expect(cameraFullscreenRegions).toMatchObject([
			{ startSec: 103, endSec: 105, clipIndex: 0, continuesAfter: true },
			{ startSec: 200, endSec: 202, clipIndex: 1, continuesBefore: true },
		]);
	});

	it("marks the cut edges of a region a trim splits, so it stays full across the cut", () => {
		// Region raw [2, 8] over src [0, 10], trim removes [4, 6]. Each piece ramps only at the
		// region's own edge: lead-in on the first, lead-out on the second, none at the cut.
		const doc = makeDoc({
			assets: [makeAsset({ id: "a", originalPath: "/a.mp4" })],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
				}),
			],
			timeline: {
				trimRanges: [
					{ id: "t1", assetId: "a", startSec: 4, endSec: 6, reason: "", origin: "user" },
				],
			},
			legacyEditor: {
				cameraFullscreenRegions: [{ id: "cf1", startMs: 2000, endMs: 8000 }],
			},
		});
		expect(buildSceneDescription(doc).cameraFullscreenRegions).toMatchObject([
			{ startSec: 2, endSec: 4, clipIndex: 0, continuesAfter: true },
			{ startSec: 6, endSec: 8, clipIndex: 1, continuesBefore: true },
		]);
	});

	it("keeps a region a trim removes entirely, marked underTrim", () => {
		// Same rule as zoom and annotations (issue #216): addressed by the segment the cut
		// interrupts (seg1, source [0,2] → clipIndex 0) instead of dropped. Full Camera needs
		// no extra gate native-side — its envelope is already contained in [startSec, endSec].
		const doc = makeDoc({
			assets: [makeAsset({ id: "a", originalPath: "/a.mp4" })],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
				}),
			],
			timeline: {
				trimRanges: [
					{ id: "t1", assetId: "a", startSec: 2, endSec: 8, reason: "", origin: "user" },
				],
			},
			legacyEditor: {
				cameraFullscreenRegions: [{ id: "cf1", startMs: 3000, endMs: 5000 }],
			},
		});
		expect(buildSceneDescription(doc).cameraFullscreenRegions).toMatchObject([
			{ startSec: 3, endSec: 5, clipIndex: 0, underTrim: true },
		]);
	});
});

// --- speedRegions -----------------------------------------------------------
// Speed regions today live under `document.legacyEditor.speedRegions` (the schema's
// `timeline.speedRanges` is `rangeSchema[]` which carries no `speed` value — see
// src/native/sceneDescription.ts SceneDescription.speedRegions comment). These tests
// mirror the cameraFullscreenRegions shape but additionally carry the `speed` field
// through projection (and assert it stays the same on both sides of a clip split).

describe("buildSceneDescription.speedRegions", () => {
	it("converts ms->sec for start/end and carries the speed value through", () => {
		const asset = makeAsset({ id: "a", originalPath: "/a.mp4" });
		const clip = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 10,
			timelineStartSec: 0,
			timelineEndSec: 10,
		});
		const doc = makeDoc({
			assets: [asset],
			clips: [clip],
			legacyEditor: {
				speedRegions: [{ id: "s1", startMs: 2000, endMs: 5500, speed: 2.5 }],
			},
		});
		const { speedRegions } = buildSceneDescription(doc);
		expect(speedRegions).toEqual([{ startSec: 2, endSec: 5.5, speed: 2.5, clipIndex: 0 }]);
	});

	it("yields [] when legacyEditor.speedRegions is missing", () => {
		const doc = makeDoc({ legacyEditor: {} });
		expect(buildSceneDescription(doc).speedRegions).toEqual([]);
	});

	it("splits a region straddling two clips into one entry per clip, both keeping the same speed", () => {
		const asset = makeAsset({ id: "a", originalPath: "/a.mp4" });
		const clip1 = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 100,
			sourceEndSec: 105,
			timelineStartSec: 0,
			timelineEndSec: 5,
		});
		const clip2 = makeClip({
			id: "c2",
			assetId: "a",
			sourceStartSec: 200,
			sourceEndSec: 205,
			timelineStartSec: 5,
			timelineEndSec: 10,
		});
		// Region spans timeline [3s, 7s) — 2s over clip1's tail, 2s over clip2's head.
		// Both fragments must carry the original `speed` value (3.0) — the projection
		// function only rewrites startMs/endMs/id, every other field passes through.
		const doc = makeDoc({
			assets: [asset],
			clips: [clip1, clip2],
			legacyEditor: {
				speedRegions: [{ id: "s1", startMs: 3000, endMs: 7000, speed: 3.0 }],
			},
		});
		const { speedRegions } = buildSceneDescription(doc);
		expect(speedRegions).toEqual([
			{ startSec: 103, endSec: 105, speed: 3.0, clipIndex: 0 },
			{ startSec: 200, endSec: 202, speed: 3.0, clipIndex: 1 },
		]);
	});
});

// --- cropByClip --------------------------------------------------------------

describe("buildSceneDescription.cropByClip", () => {
	it("is null for a clip without its own cropRegion", () => {
		const asset = makeAsset({ id: "a", originalPath: "/a.mp4" });
		const clip = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 4,
			timelineStartSec: 0,
			timelineEndSec: 4,
		});
		const doc = makeDoc({ assets: [asset], clips: [clip] });
		expect(buildSceneDescription(doc).cropByClip).toEqual([null]);
	});

	it("is null for a clip whose cropRegion equals the identity (DEFAULT_CROP_REGION)", () => {
		const asset = makeAsset({ id: "a", originalPath: "/a.mp4" });
		const clip = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 4,
			timelineStartSec: 0,
			timelineEndSec: 4,
			cropRegion: { ...DEFAULT_CROP_REGION },
		});
		const doc = makeDoc({ assets: [asset], clips: [clip] });
		expect(buildSceneDescription(doc).cropByClip).toEqual([null]);
	});

	it("carries a non-identity per-clip cropRegion through, one entry per clip in clips[] order", () => {
		const asset = makeAsset({ id: "a", originalPath: "/a.mp4" });
		const region = { x: 0.1, y: 0.2, width: 0.5, height: 0.6 };
		const cropped = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 4,
			timelineStartSec: 0,
			timelineEndSec: 4,
			cropRegion: region,
		});
		const plain = makeClip({
			id: "c2",
			assetId: "a",
			sourceStartSec: 4,
			sourceEndSec: 8,
			timelineStartSec: 4,
			timelineEndSec: 8,
		});
		const doc = makeDoc({ assets: [asset], clips: [cropped, plain] });
		expect(buildSceneDescription(doc).cropByClip).toEqual([region, null]);
	});
});

// --- audio -----------------------------------------------------------------

describe("buildSceneDescription.audio", () => {
	// The editor claims "what you hear is what you export". That only holds while this
	// payload carries nothing the preview cannot reproduce on the raw source file it
	// plays — which is a linear gain, and nothing else. These tests exist so a future
	// stage with state (a filter, a compressor), one measured over the assembled
	// programme (a loudness normaliser), or one expressed in timeline time (a sync
	// offset — this shipped once and was removed) cannot be added here unnoticed.
	it("carries the authored gain through to the native payload", () => {
		const doc = makeDoc({ legacyEditor: { audioGainDb: 4.5 } });
		expect(buildSceneDescription(doc).audio).toEqual({
			gainDb: 4.5,
			systemGainDb: 0,
			voiceGainDb: 0,
		});
	});

	it("defaults to a no-op for a project that predates the control", () => {
		expect(buildSceneDescription(makeDoc()).audio).toEqual({
			gainDb: 0,
			systemGainDb: 0,
			voiceGainDb: 0,
		});
	});

	it("exposes only linear gains", () => {
		// Guards the parity contract itself, not a value: an extra key here means the
		// export applies something the preview does not. The two recording levels are
		// static gains per source track, which the preview applies to the same two tracks.
		expect(Object.keys(buildSceneDescription(makeDoc()).audio)).toEqual([
			"gainDb",
			"systemGainDb",
			"voiceGainDb",
		]);
	});

	it("sends the dip only while ducking is on and the voice has been analysed", () => {
		const settings = (extra: Record<string, unknown>) =>
			buildSceneDescription(makeDoc({ legacyEditor: { recordingDuckDepthDb: 18, ...extra } }));
		expect(
			settings({ recordingDuckEnabled: true, recordingDuckRegions: [[1, 2]] }).stemDuck,
		).toEqual({ depthDb: 18, regions: [[1, 2]] });
		expect(settings({ recordingDuckEnabled: false, recordingDuckRegions: [[1, 2]] }).stemDuck).toBe(
			undefined,
		);
		expect(settings({ recordingDuckEnabled: true }).stemDuck).toBe(undefined);
		expect(settings({ recordingDuckEnabled: true, recordingDuckRegions: [] }).stemDuck).toBe(
			undefined,
		);
	});

	it("keeps a recording level at silence below the slider's floor", () => {
		expect(
			buildSceneDescription(makeDoc({ legacyEditor: { recordingMicGainDb: -999 } })).audio
				.voiceGainDb,
		).toBe(-60);
	});

	it("clamps to the range the slider offers, so the UI can always display it", () => {
		expect(
			buildSceneDescription(makeDoc({ legacyEditor: { audioGainDb: -99 } })).audio.gainDb,
		).toBe(-12);
		expect(buildSceneDescription(makeDoc({ legacyEditor: { audioGainDb: 99 } })).audio.gainDb).toBe(
			12,
		);
	});

	it("carries the two recording levels, clamped the same way", () => {
		const audio = buildSceneDescription(
			makeDoc({ legacyEditor: { recordingSystemGainDb: -3, recordingMicGainDb: 99 } }),
		).audio;
		expect(audio.systemGainDb).toBe(-3);
		expect(audio.voiceGainDb).toBe(12);
	});
});

// --- settings mapping ------------------------------------------------------

describe("buildSceneDescription format fill", () => {
	// A talking head by default: no camera beside it, looked at for a face (none found). Its cut is
	// the one a fixed position places (`fillPositionApplies`).
	const doc = (editor: Record<string, unknown>, take: Record<string, unknown> = { face: null }) =>
		makeDoc({
			assets: [
				{
					...makeAsset({
						id: "a",
						originalPath: "/a.mp4",
						durationSec: 5,
						video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
					}),
					...take,
				},
			],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a",
					sourceStartSec: 0,
					sourceEndSec: 5,
					timelineStartSec: 0,
					timelineEndSec: 5,
				}),
			],
			legacyEditor: { aspectRatio: "9:16", padding: 50, ...editor },
		});

	it("gives a 16:9 take the whole padded 9:16 area, covered and following the cursor", () => {
		const { layout } = buildSceneDescription(doc({ formatFollowCursor: true }));
		const zone = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 };
		for (const rect of [layout.screenRect, layout.layoutByClip?.[0]?.screenRect]) {
			expect(rect?.x).toBeCloseTo(zone.x, 3);
			expect(rect?.y).toBeCloseTo(zone.y, 3);
			expect(rect?.width).toBeCloseTo(zone.width, 3);
			expect(rect?.height).toBeCloseTo(zone.height, 3);
		}
		expect(layout.screenCover).toBe(true);
		expect(layout.layoutByClip?.[0]?.screenCover).toBe(true);
		expect(layout.screenFollow).toBe(true);
	});

	it("keeps the recording whole, and the payload unchanged, when not asked for", () => {
		for (const editor of [{}, { formatFollowCursor: false }]) {
			const { layout } = buildSceneDescription(doc(editor));
			// The 16:9 band inside the 9:16 frame: 864×486 of 1080×1920.
			expect(layout.screenRect?.height).toBeCloseTo(486 / 1920, 3);
			expect(layout.screenCover).toBe(false);
			expect("screenFollow" in layout).toBe(false);
		}
	});

	it("leaves Auto's payload as it was: no screenFixed key without a position", () => {
		for (const editor of [
			{ formatFollowCursor: true },
			{ formatFollowCursor: true, fillPosition: null },
		]) {
			const { layout } = buildSceneDescription(doc(editor));
			expect(layout.screenFollow).toBe(true);
			expect("screenFixed" in layout).toBe(false);
			expect("screenFixed" in (layout.layoutByClip?.[0] ?? {})).toBe(false);
		}
	});

	it("passes the placed cut, for the scene and for the clip", () => {
		const { layout } = buildSceneDescription(
			doc({ formatFollowCursor: true, fillPosition: { x: 0.25, y: 0.5 } }),
		);
		expect(layout.screenFixed).toEqual([0.25, 0.5]);
		expect(layout.layoutByClip?.[0]?.screenFixed).toEqual([0.25, 0.5]);
		expect(layout.screenFollow).toBe(true);
	});

	it.each([
		["a screen take with a pointer (never looked at for a face)", {}],
		[
			"a screen take with its camera beside it",
			{ cameraTrack: { sourcePath: "/cam.mp4", startMs: 0, offsetMs: 0, visible: true } },
		],
	])("ignores a fixed position stored on %s: its cut is Auto", (_name, take) => {
		const placed = { formatFollowCursor: true, fillPosition: { x: 0.25, y: 0.5 } };
		const scene = buildSceneDescription(doc(placed, take));
		const { layout } = scene;
		expect(layout.screenFollow).toBe(true);
		expect("screenFixed" in layout).toBe(false);
		expect("screenFixed" in (layout.layoutByClip?.[0] ?? {})).toBe(false);
		for (const region of scene.cameraFullscreenRegions) {
			expect(region.layout && "screenFixed" in region.layout).toBeFalsy();
		}
		// The setting is still in the document, untouched: only the scene leaves it out.
		expect(placed.fillPosition).toEqual({ x: 0.25, y: 0.5 });
	});

	it("ignores a screen take's own position in its clip's look too", () => {
		const scene = buildSceneDescription(
			makeDoc({
				assets: [
					makeAsset({
						id: "s",
						originalPath: "/s.mp4",
						durationSec: 10,
						video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
						cameraTrack: { sourcePath: "/cam.mp4", startMs: 0, offsetMs: 0, visible: true },
					}),
				],
				clips: [0, 5].map((start, i) => ({
					...makeClip({
						id: `c${i + 1}`,
						assetId: "s",
						sourceStartSec: start,
						sourceEndSec: start + 5,
						timelineStartSec: start,
						timelineEndSec: start + 5,
					}),
					look: { fillPosition: { x: 0.9, y: 0.5 }, segmentScene: "camera" },
				})),
				legacyEditor: { aspectRatio: "9:16", formatFollowCursor: true },
			}),
		);
		for (const entry of scene.layout.layoutByClip ?? []) {
			expect(entry && "screenFixed" in entry).toBe(false);
		}
		for (const region of scene.cameraFullscreenRegions) {
			expect(region.layout && "screenFixed" in region.layout).toBe(false);
		}
	});

	it("does not pass it while the recording is shown whole", () => {
		const { layout } = buildSceneDescription(
			doc({ formatFollowCursor: false, fillPosition: { x: 0.25, y: 0.5 } }),
		);
		expect("screenFixed" in layout).toBe(false);
		expect("screenFixed" in (layout.layoutByClip?.[0] ?? {})).toBe(false);
	});

	it("resolves it per clip through the clip's look", () => {
		const asset = {
			...makeAsset({
				id: "a",
				originalPath: "/a.mp4",
				durationSec: 15,
				video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
			}),
			face: { x: 0.7, y: 0.3 },
		};
		const clip = (id: string, start: number, look?: Record<string, unknown>) => ({
			...makeClip({
				id,
				assetId: "a",
				sourceStartSec: start,
				sourceEndSec: start + 5,
				timelineStartSec: start,
				timelineEndSec: start + 5,
			}),
			...(look ? { look } : {}),
		});
		const scene = buildSceneDescription(
			makeDoc({
				assets: [asset],
				clips: [
					clip("c1", 0, { fillPosition: { x: 0.9, y: 0.5 } }),
					clip("c2", 5, { fillPosition: null }),
					clip("c3", 10),
				],
				legacyEditor: {
					aspectRatio: "9:16",
					padding: 50,
					formatFollowCursor: true,
					fillPosition: { x: 0.1, y: 0.5 },
				},
			}),
		);
		const { layout } = scene;
		const [one, two, three] = layout.layoutByClip ?? [];
		expect(one?.screenFixed).toEqual([0.9, 0.5]);
		// Auto for this clip, whatever the project says.
		expect(two && "screenFixed" in two).toBe(false);
		expect(three?.screenFixed).toEqual([0.1, 0.5]);
		// The scalar is the first clip's, like the face.
		expect(layout.screenFixed).toEqual([0.9, 0.5]);
		// Any look makes every clip a scene region, which the compositor installs over the clip's
		// layout: each region must carry its clip's own window, face included.
		const region = (i: number) => scene.cameraFullscreenRegions.find((r) => r.clipIndex === i);
		expect(region(0)?.layout?.screenFixed).toEqual([0.9, 0.5]);
		expect(region(0)?.layout?.screenRest).toEqual([0.7, 0.3]);
		expect(region(1)?.layout && "screenFixed" in region(1)!.layout!).toBe(false);
		expect(region(1)?.layout?.screenRest).toEqual([0.7, 0.3]);
		expect(region(2)?.layout?.screenFixed).toEqual([0.1, 0.5]);
		// A scene easing in from the clip before it comes from that clip's own window.
		const from = region(1)?.fromLayout;
		expect(from?.screenFixed).toEqual([0.9, 0.5]);
		expect(from?.screenRest).toEqual([0.7, 0.3]);
	});
});

describe("buildSceneDescription camera crop position", () => {
	const camDoc = (editor: Record<string, unknown>, look?: Record<string, unknown>) =>
		makeDoc({
			assets: [
				makeAsset({
					id: "a",
					originalPath: "/a.mp4",
					durationSec: 5,
					video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
					cameraTrack: { sourcePath: "/cam.mp4", startMs: 0, offsetMs: 0, visible: true },
				}),
			],
			clips: [
				{
					...makeClip({
						id: "c1",
						assetId: "a",
						sourceStartSec: 0,
						sourceEndSec: 5,
						timelineStartSec: 0,
						timelineEndSec: 5,
					}),
					...(look ? { look } : {}),
				},
			],
			legacyEditor: { aspectRatio: "9:16", ...editor },
		});

	it.each([
		"vertical-stack",
		"dual-frame",
		"cutout-stack",
	])("sends the cover pan with the full-size crop under %s", (preset) => {
		const { layout } = buildSceneDescription(
			camDoc({ webcamLayoutPreset: preset, webcamCoverPan: { x: 0.2, y: 0.8 } }),
		);
		expect(layout.webcamCrop.width).toBe(1);
		expect(layout.webcamCrop.pan).toEqual([0.2, 0.8]);
	});

	it("sends no pan for a document that never set one, whatever its crop pan says", () => {
		// A whole-frame crop with a stale, off-centre crop pan: the cut stays centred, as it was.
		const stale = camDoc({
			webcamCropRegion: { x: 0, y: 0, width: 1, height: 1 },
			webcamCropPan: { x: 0.9, y: 0.1 },
		});
		expect("pan" in buildSceneDescription(stale).layout.webcamCrop).toBe(false);
		expect("pan" in buildSceneDescription(camDoc({})).layout.webcamCrop).toBe(false);
	});

	it("takes a clip's own cover pan in its scene", () => {
		const scene = buildSceneDescription(camDoc({}, { webcamCoverPan: { x: 0.9, y: 0.1 } }));
		expect(scene.cameraFullscreenRegions[0]?.layout?.webcamCrop?.pan).toEqual([0.9, 0.1]);
	});

	// A screen take's position from before the move is not drawn, so it is no look: a project
	// that still carries one keeps its timeline camera-fullscreen moments.
	it("keeps camera-fullscreen regions over a clip whose only look is an ignored position", () => {
		const scene = buildSceneDescription(
			camDoc(
				{
					webcamLayoutPreset: "picture-in-picture",
					formatFollowCursor: true,
					cameraFullscreenRegions: [{ id: "cf1", startMs: 1000, endMs: 4000 }],
				},
				{ fillPosition: { x: 0.9, y: 0.5 } },
			),
		);
		expect(scene.cameraFullscreenRegions).toHaveLength(1);
		expect(scene.cameraFullscreenRegions[0]).toMatchObject({ startSec: 1, endSec: 4 });
	});

	// Frame position, in the camera pane, writes the cover pan for the camera of a 9:16 screen
	// take. Both ways the camera fills the frame must carry it, and leave the screen's cut alone.
	it("reaches a timeline camera-fullscreen region under picture-in-picture, through the scalar", () => {
		const scene = buildSceneDescription(
			camDoc({
				webcamLayoutPreset: "picture-in-picture",
				webcamMaskShape: "rectangle",
				formatFollowCursor: true,
				webcamCoverPan: { x: 0.15, y: 0.5 },
				cameraFullscreenRegions: [{ id: "cf1", startMs: 1000, endMs: 4000 }],
			}),
		);
		expect(scene.layout.webcamCrop).toMatchObject({ width: 1, height: 1, pan: [0.15, 0.5] });
		const region = scene.cameraFullscreenRegions[0];
		expect(region).toMatchObject({ startSec: 1, endSec: 4 });
		// The region has no crop of its own: the compositor keeps the scene's, pan included.
		expect(region?.layout?.webcamCrop).toBeUndefined();
		expect("screenFixed" in scene.layout).toBe(false);
	});

	it("reaches the Camera layout of a clip, through its look", () => {
		const scene = buildSceneDescription(
			camDoc(
				{ webcamLayoutPreset: "picture-in-picture", formatFollowCursor: true },
				{ segmentScene: "camera", webcamCoverPan: { x: 0.85, y: 0.5 } },
			),
		);
		const region = scene.cameraFullscreenRegions[0];
		expect(region?.fullCamera).toBe(true);
		expect(region?.layout?.webcamCrop?.pan).toEqual([0.85, 0.5]);
		expect(region?.layout && "screenFixed" in region.layout).toBe(false);
	});
});

describe("buildSceneDescription.settings mapping", () => {
	it("divides padding by 100", () => {
		const doc = makeDoc({ legacyEditor: { padding: 50 } });
		expect(buildSceneDescription(doc).effects.padding).toBe(0.5);
	});

	it("roundnessFrac is the slider divided by the 1080 reference, not raw pixels", () => {
		// The contract carries no pixel counts: the compositor rasterises the preview
		// smaller than the export, so a pixel means two different things across the
		// boundary. Absolute values crossing it is what drew the PiP circle as a blob.
		const doc = makeDoc({ legacyEditor: { borderRadius: 12 } });
		const scene = buildSceneDescription(doc);
		expect(scene.effects.roundnessFrac).toBeCloseTo(12 / 1080, 10);
	});

	it("squares the corners at zero padding, from a roundness it does not erase", () => {
		// No background to round against. The document keeps the value, so the corners come
		// back as they were once the padding does.
		const at = (padding: number, frame = "none") =>
			buildSceneDescription(makeDoc({ legacyEditor: { padding, borderRadius: 12, frame } })).effects
				.roundnessFrac;
		expect(at(0)).toBe(0);
		expect(at(1)).toBeCloseTo(12 / 1080, 10);
		// Under a frame the frame meets the edges at 0%, and the footage keeps its corners.
		for (const frame of ["window", "laptop", "phone", "monitor"]) {
			expect(at(0, frame)).toBeCloseTo(12 / 1080, 10);
		}
	});

	it("gives a 4K take the same roundness as a 1080p one", () => {
		// The fraction used to be taken off the output's short side, which follows the
		// source: a 2160p take got half the corner of a 1080p one. The native side scales
		// the fixed reference by the screen, so the same fraction is the same look.
		const at = (w: number, h: number) => {
			const doc = makeDoc({
				assets: [
					makeAsset({
						id: "a",
						originalPath: "/a.mp4",
						video: { codec: "h264", width: w, height: h, fps: 30 },
					}),
				],
				clips: [
					makeClip({
						id: "c1",
						assetId: "a",
						sourceStartSec: 0,
						timelineStartSec: 0,
						timelineEndSec: 5,
					}),
				],
				legacyEditor: { borderRadius: 24 },
			});
			return buildSceneDescription(doc).effects.roundnessFrac;
		};
		expect(at(3840, 2160)).toBe(at(1920, 1080));
		expect(at(1920, 1080) * 1080).toBeCloseTo(24, 6);
	});

	it("webcamSize is webcamSizeToFraction(webcamSizePreset) — clamp(preset,15,50)/100", () => {
		const doc = makeDoc({ legacyEditor: { webcamSizePreset: 33.4 } });
		expect(buildSceneDescription(doc).layout.webcamSize).toBeCloseTo(0.334, 5);
	});

	it("webcamSize clamps below 15 and above 60", () => {
		const low = makeDoc({ legacyEditor: { webcamSizePreset: 2 } });
		const high = makeDoc({ legacyEditor: { webcamSizePreset: 90 } });
		expect(buildSceneDescription(low).layout.webcamSize).toBeCloseTo(0.15, 5);
		expect(buildSceneDescription(high).layout.webcamSize).toBeCloseTo(0.6, 5);
	});

	it("carries the camera's anchor, the point its zoom-time shrink keeps fixed", () => {
		expect(buildSceneDescription(makeDoc({})).layout.webcamAnchor).toBe("bottom-right");
		const top = makeDoc({ legacyEditor: { webcamAnchor: "top" } });
		expect(buildSceneDescription(top).layout.webcamAnchor).toBe("top");
		// An older project stored a free position: it reads as the anchor nearest to it.
		const legacy = makeDoc({ legacyEditor: { webcamPosition: { cx: 0.1, cy: 0.9 } } });
		expect(buildSceneDescription(legacy).layout.webcamAnchor).toBe("bottom-left");
	});

	it("keeps the flat cursor for an older project and carries the 3D cursor switch", () => {
		expect(buildSceneDescription(makeDoc({ legacyEditor: {} })).cursor.model3d).toBe(false);
		const on = makeDoc({ legacyEditor: { cursorModel3d: true } });
		expect(buildSceneDescription(on).cursor.model3d).toBe(true);
	});

	it("carries the click impact switch, omitted when off", () => {
		const on = makeDoc({ legacyEditor: { cursorClickImpact: true } });
		expect(buildSceneDescription(on).cursor.clickImpact).toBe(true);
		// Omitted, not `false`: scene payloads without the option stay byte-identical.
		const off = buildSceneDescription(makeDoc({ legacyEditor: {} })).cursor;
		expect("clickImpact" in off).toBe(false);
	});

	it("sounds the recorded clicks only while the cursor is shown", async () => {
		const take = makeAsset({ id: "a1", originalPath: "/rec.mp4", durationSec: 10 });
		const clips = [
			makeClip({
				id: "c1",
				assetId: "a1",
				sourceStartSec: 0,
				timelineStartSec: 0,
				timelineEndSec: 10,
			}),
		];
		const doc = (cursorShow: boolean) =>
			makeDoc({ assets: [take], clips, legacyEditor: { cursorShow, cursorClickSound: true } });
		const click: CursorTelemetryPoint = {
			timeMs: 2000,
			cx: 0.5,
			cy: 0.5,
			interactionType: "click",
		};
		const telemetry = vi
			.spyOn(nativeBridgeClient.cursor, "getTelemetry")
			.mockResolvedValue([click]);
		// The main process stages the two samples; any path stands in for it here.
		vi.stubGlobal("window", {
			location: { href: "http://localhost/" },
			electronAPI: {
				stageClickSoundHit: async (name: string) => ({ success: true, path: `/sfx/${name}` }),
			},
		});
		vi.stubGlobal("fetch", async () => new Response(new Uint8Array([1])));
		try {
			await prepareClickSound(doc(true));
			// A press and its release.
			expect(buildSceneDescription(doc(true)).clickSound?.hits).toHaveLength(2);
			// Its row is hidden with the cursor, like the click impact, so it must not keep sounding.
			expect(buildSceneDescription(doc(false)).clickSound).toBeUndefined();
		} finally {
			telemetry.mockRestore();
			vi.unstubAllGlobals();
		}
	});

	it("carries depth of field: on by default, off when the project turns it off", () => {
		expect(buildSceneDescription(makeDoc({})).effects.depthOfField).toBe(true);
		const off = makeDoc({ legacyEditor: { depthOfField: false } });
		expect(buildSceneDescription(off).effects.depthOfField).toBe(false);
	});

	it("maps the cursor sub-settings", () => {
		const doc = makeDoc({
			legacyEditor: {
				cursorSize: 2.5,
				cursorSmoothing: 0.9,
				cursorMotionBlur: 0.5,
				cursorClickBounce: 1.5,
				cursorClipToBounds: true,
				cursorAsArrow: ["text", "pointer"],
			},
		});
		const cursor = buildSceneDescription(doc).cursor;
		expect(cursor.size).toBe(2.5);
		expect(cursor.smoothing).toBe(0.9);
		expect(cursor.motionBlur).toBe(0.5);
		expect(cursor.clickBounce).toBe(1.5);
		// The option is gone: a project that had it on now overflows like every other one.
		expect(cursor.clipToBounds).toBe(false);
		expect(cursor.asArrow).toEqual(["pointer", "text"]);
	});

	// The single switch that came before the kinds: on drew every one of them as the arrow. With
	// neither, only the hand keeps its own sprite.
	it("reads the old always-arrow switch as every cursor kind", () => {
		const on = makeDoc({ legacyEditor: { cursorAlwaysArrow: true } });
		expect(buildSceneDescription(on).cursor.asArrow).toEqual(CURSOR_KIND_IDS);
		expect(buildSceneDescription(makeDoc({})).cursor.asArrow).toEqual(
			CURSOR_KIND_IDS.filter((kind) => kind !== "pointer"),
		);
	});

	it("maps show / theme / shape / mirror through to layout+cursor", () => {
		const doc = makeDoc({
			legacyEditor: {
				webcamMaskShape: "circle",
				webcamMirrored: true,
				cursorShow: false,
				cursorAutoHide: true,
				cursorTheme: "macos-dark",
			},
		});
		const scene = buildSceneDescription(doc);
		// An old circle is a square camera, fully round.
		expect(scene.layout.webcamShape).toBe("square");
		expect(scene.layout.webcamMirror).toBe(true);
		expect(scene.cursor.show).toBe(false);
		expect(scene.cursor.autoHide).toBe(true);
		// A theme the app does not ship reaches the compositor as the default, the only
		// theme it builds the modelled cursor for.
		expect(scene.cursor.theme).toBe(DEFAULT_CURSOR_THEME_ID);
	});

	it("populates layout.webcamRect with computeCompositeLayout's webcamRect, in fractions", () => {
		// PiP @ 25% doit produire un rect (fractions) aligné avec `computeCompositeLayout`.
		// Parité preview ↔ natif : la valeur que `PreviewCanvas` pose dans `.webcamSlot` est
		// exactement celle que reçoit le natif dans `layout.webcamRect`. Ce test couvre
		// principalement la conversion pixels → fractions (width/height du canvas = output dims).
		const asset = makeAsset({
			id: "a",
			originalPath: "/a.mp4",
			video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
			// The camera the preset presupposes. A clip WITHOUT one lays out as
			// "no-webcam" whatever the panel says (see the camera-less cases below),
			// so there would be no rect here to convert.
			cameraTrack: { sourcePath: "/a-webcam.mp4", startMs: 0, offsetMs: 0, visible: true },
		});
		const doc = makeDoc({
			assets: [asset],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a",
					sourceStartSec: 0,
					sourceEndSec: 1,
					timelineStartSec: 0,
					timelineEndSec: 1,
				}),
			],
			legacyEditor: { webcamSizePreset: 25, webcamMaskShape: "rectangle" },
		});
		const scene = buildSceneDescription(doc);
		const rect = scene.layout.webcamRect;
		expect(rect).not.toBeNull();
		// Le preset picture-in-picture à size=25% (default) place la webcam en bas-droite avec
		// une marge ~2% du canvas (cf. `compositeLayout.ts:162`). Pour un canvas 1920×1080 :
		// - côté ≈ sqrt(1920*1080) * 0.25 ≈ 360px ; avec aspect 4:3 → ~360x270
		// - x ≈ (1920 - margin - 360) / 1920 ≈ 0.795 ; y similaire pour h
		// Les valeurs exactes sont issues de computeCompositeLayout ; on vérifie surtout :
		//  • bornes 0..1 strictes ; • ratio PIXELS ≈ webcamSize (4:3 conservé) ; • x/y > 0.5 (bas-droite).
		expect(rect!.x).toBeGreaterThan(0.5);
		expect(rect!.y).toBeGreaterThan(0.5);
		expect(rect!.x + rect!.width).toBeLessThanOrEqual(1.0);
		expect(rect!.y + rect!.height).toBeLessThanOrEqual(1.0);
		// ratio cohérent en PIXELS (largeur*canvasW / hauteur*canvasH ~ 960/720 = 4/3 ≈ 1.333) —
		// PAS le ratio des fractions brutes, qui diffère du ratio pixel dès que le canvas n'est
		// pas carré (ici 1920x1080 : une fraction-ratio de 0.75 correspond bien à un pixel-ratio
		// de 4/3, puisque 1920/1080 = 16/9 redistribue les deux axes différemment).
		const pixelWidth = rect!.width * scene.output.width;
		const pixelHeight = rect!.height * scene.output.height;
		expect(pixelWidth / pixelHeight).toBeCloseTo(4 / 3, 1);
	});

	it("lays the camera box out from the camera's own dimensions, with no second argument", () => {
		// The parity claim, and the reason `cameraTrack` carries dimensions at all.
		//
		// The case above passes a cameraTrack WITHOUT dimensions and gets 4:3 — the fallback,
		// which is correct for a document written before the field existed. This one carries
		// them, and must get 16:9 from the ARGUMENT-FREE call, because that is the call every
		// export makes: `ExportDialog` and the CLI runner both invoke
		// `buildSceneDescription(document)` with nothing else.
		//
		// Before the camera's size lived in the document, only the preview could supply it —
		// through the optional second argument, filled from a mounted <video>'s reported size.
		// So the same project framed a 16:9 camera 16:9 on screen and 4:3 in the file, and
		// `cover_uv_rect` (Rust) trimmed the authored crop to that wrong box. This test fails
		// on any version where the box depends on who is asking.
		const asset = makeAsset({
			id: "a",
			originalPath: "/a.mp4",
			video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
			cameraTrack: {
				sourcePath: "/a-webcam.mp4",
				startMs: 0,
				offsetMs: 0,
				visible: true,
				width: 1280,
				height: 720,
			},
		});
		const doc = makeDoc({
			assets: [asset],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a",
					sourceStartSec: 0,
					sourceEndSec: 1,
					timelineStartSec: 0,
					timelineEndSec: 1,
				}),
			],
			legacyEditor: { webcamSizePreset: 25, webcamMaskShape: "rectangle" },
		});
		const scene = buildSceneDescription(doc);
		const rect = scene.layout.webcamRect;
		expect(rect).not.toBeNull();
		// Pixel ratio, not fraction ratio — see the neighbouring case for why.
		const pixelWidth = rect!.width * scene.output.width;
		const pixelHeight = rect!.height * scene.output.height;
		expect(pixelWidth / pixelHeight).toBeCloseTo(16 / 9, 1);
	});

	it("layout.webcamRect is null when no-webcam preset is selected", () => {
		const doc = makeDoc({
			legacyEditor: { webcamLayoutPreset: "no-webcam" },
		});
		const scene = buildSceneDescription(doc);
		expect(scene.layout.webcamRect).toBeNull();
	});

	it("ships the screen box next to the camera box for the block layouts", () => {
		// Both rects come from the same computeCompositeLayout call; the native side must
		// consume them together, otherwise it draws the app's camera against its own
		// hardcoded screen box and the camera lands outside the scene.
		const asset = makeAsset({
			id: "a",
			originalPath: "/a.mp4",
			cameraTrack: { sourcePath: "/cam.mp4", startMs: 0, offsetMs: 0, visible: true },
		});
		const doc = makeDoc({
			assets: [asset],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
				}),
			],
			legacyEditor: { webcamLayoutPreset: "dual-frame", padding: 0 },
		});
		const scene = buildSceneDescription(doc);
		const screen = scene.layout.screenRect;
		const cam = scene.layout.webcamRect;
		expect(screen).not.toBeNull();
		expect(cam).not.toBeNull();
		// Side by side, padding 0: the block spans the full width of the frame.
		expect(screen!.x).toBeCloseTo(0, 2);
		expect(cam!.x + cam!.width).toBeCloseTo(1, 2);
		// …and neither box escapes it.
		expect(cam!.x + cam!.width).toBeLessThanOrEqual(1.001);
		expect(cam!.y + cam!.height).toBeLessThanOrEqual(1.001);
		// Camera sits after the screen, same height, no overlap.
		expect(cam!.x).toBeGreaterThan(screen!.x + screen!.width);
		expect(cam!.height).toBeCloseTo(screen!.height, 3);
		// The block layouts impose their corner radius on the screen too.
		expect(scene.layout.screenRadiusFrac).toBeGreaterThan(0);
	});

	it("leaves screenRadiusFrac null for picture-in-picture, so the Roundness slider still drives it", () => {
		const doc = makeDoc({ legacyEditor: { webcamLayoutPreset: "picture-in-picture" } });
		expect(buildSceneDescription(doc).layout.screenRadiusFrac).toBeNull();
	});

	/** A document with a camera on its only clip, so the layout resolves a webcam box. */
	function docWithCamera(legacyEditor: Record<string, unknown>) {
		const asset = makeAsset({
			id: "a",
			originalPath: "/a.mp4",
			cameraTrack: { sourcePath: "/cam.mp4", startMs: 0, offsetMs: 0, visible: true },
		});
		return makeDoc({
			assets: [asset],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
				}),
			],
			legacyEditor,
		});
	}

	it.each([
		"dual-frame",
		"vertical-stack",
	] as const)("ships a rectangle for %s, whatever shape the user last picked under PiP", (preset) => {
		// The shape picker is hidden for the block layouts, but the setting survives
		// from the last time PiP was active — shipping it raw is what rounded the
		// side-by-side camera off into a disc.
		const scene = buildSceneDescription(
			docWithCamera({ webcamLayoutPreset: preset, webcamMaskShape: "circle" }),
		);
		expect(scene.layout.webcamShape).toBe("rectangle");
	});

	it.each([
		"circle",
		"rounded",
		"square",
		"rectangle",
	] as const)("ships the same camera radius for a block layout whatever the stored mask shape (%s)", (shape) => {
		const scene = buildSceneDescription(
			docWithCamera({ webcamLayoutPreset: "dual-frame", webcamMaskShape: shape }),
		);
		const reference = buildSceneDescription(
			docWithCamera({ webcamLayoutPreset: "dual-frame", webcamMaskShape: "rectangle" }),
		);
		expect(scene.layout.webcamRadiusFrac).toBe(reference.layout.webcamRadiusFrac);
		expect(scene.layout.webcamRadiusFrac).toBeGreaterThan(0);
	});

	it("rounds both halves of a block alike — one radius, not two formulas", () => {
		// The native side used to derive the camera's radius from its own table while the
		// screen took the app's, so the welded block could never match itself. Both are
		// fractions of their OWN box, and the block gives the two boxes different shapes,
		// so equality has to be checked back in output pixels.
		const scene = buildSceneDescription(
			docWithCamera({ webcamLayoutPreset: "vertical-stack", webcamMaskShape: "circle" }),
		);
		const px = (frac: number | null | undefined, box: { width: number; height: number } | null) =>
			frac != null && box
				? frac * Math.min(box.width * scene.output.width, box.height * scene.output.height)
				: null;
		expect(px(scene.layout.webcamRadiusFrac, scene.layout.webcamRect ?? null)).toBeCloseTo(
			px(scene.layout.screenRadiusFrac, scene.layout.screenRect ?? null) ?? 0,
			6,
		);
	});

	it("still honours the shape and roundness under picture-in-picture", () => {
		const scene = buildSceneDescription(
			docWithCamera({
				webcamLayoutPreset: "picture-in-picture",
				webcamMaskShape: "square",
				webcamRoundness: 1,
			}),
		);
		expect(scene.layout.webcamShape).toBe("square");
		// A circle is a rounded rect whose radius is HALF its (square) box — that exact
		// fraction is what makes the native rounded-box SDF draw a disc rather than a
		// blob, at any render size.
		expect(scene.layout.webcamRadiusFrac).toBeCloseTo(0.5, 2);
	});

	it("leaves webcamRadiusFrac null when the layout resolves no camera box", () => {
		const doc = makeDoc({ legacyEditor: { webcamLayoutPreset: "no-webcam" } });
		expect(buildSceneDescription(doc).layout.webcamRadiusFrac).toBeNull();
	});
});

// --- the default camera mask of a portrait camera ---------------------------

describe("buildSceneDescription: a portrait camera in picture-in-picture", () => {
	const PORTRAIT = { width: 1080, height: 1920 };
	const LANDSCAPE = { width: 1920, height: 1080 };

	/** A screen take with its camera beside it, of the given picture, and the project's look. */
	function docWith(
		camera: { width: number; height: number },
		legacyEditor: Record<string, unknown> | null,
		look?: Record<string, unknown>,
	) {
		const asset = makeAsset({
			id: "a",
			originalPath: "/a.mp4",
			video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
			cameraTrack: {
				sourcePath: "/cam.mov",
				startMs: 0,
				offsetMs: 0,
				visible: true,
				width: camera.width,
				height: camera.height,
			},
		});
		return makeDoc({
			assets: [asset],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
					...(look ? { look } : {}),
				}),
			],
			legacyEditor,
		});
	}

	/** The camera box's width over its height, in output pixels. */
	function boxAspect(scene: ReturnType<typeof buildSceneDescription>) {
		const r = scene.layout.webcamRect;
		if (!r) throw new Error("no camera box");
		return (r.width * scene.output.width) / (r.height * scene.output.height);
	}

	const PORTRAIT_ASPECT = 1080 / 1920;

	it("keeps its own shape while the project never stored a mask", () => {
		// No `webcamMaskShape` at all: the factory square, which is no one's choice.
		for (const legacyEditor of [null, {}, { webcamLayoutPreset: "picture-in-picture" }]) {
			const scene = buildSceneDescription(docWith(PORTRAIT, legacyEditor));
			expect(boxAspect(scene)).toBeCloseTo(PORTRAIT_ASPECT, 2);
			expect(scene.layout.webcamShape).toBe("rectangle");
		}
	});

	it("takes the rounding of a camera's own shape, not the square's", () => {
		const scene = buildSceneDescription(docWith(PORTRAIT, null));
		// Half the short side at roundness 1: the rectangle's 0.4 is 0.2, the square's 0.7 is 0.35.
		expect(scene.layout.webcamRadiusFrac).toBeCloseTo(0.2, 1);
	});

	it.each([
		["square", { webcamMaskShape: "square" }],
		["circle", { webcamMaskShape: "circle" }],
		["square with its roundness tuned", { webcamMaskShape: "square", webcamRoundness: 1 }],
	])("still crops to the %s the user picked", (_name, legacyEditor) => {
		const scene = buildSceneDescription(docWith(PORTRAIT, legacyEditor));
		expect(boxAspect(scene)).toBeCloseTo(1, 2);
		expect(scene.layout.webcamShape).toBe("square");
	});

	it("counts a roundness tuned on its own as a choice of the look", () => {
		const scene = buildSceneDescription(docWith(PORTRAIT, { webcamRoundness: 1 }));
		expect(boxAspect(scene)).toBeCloseTo(1, 2);
		expect(scene.layout.webcamRadiusFrac).toBeCloseTo(0.5, 2);
	});

	it("keeps a rectangle the user picked a rectangle", () => {
		const scene = buildSceneDescription(docWith(PORTRAIT, { webcamMaskShape: "rectangle" }));
		expect(boxAspect(scene)).toBeCloseTo(PORTRAIT_ASPECT, 2);
	});

	it("follows the clip's own choice over a project that never stored one", () => {
		const scene = buildSceneDescription(
			docWith(PORTRAIT, null, { webcamMaskShape: "square", webcamRoundness: 0.7 }),
		);
		const own = scene.layout.layoutByClip?.[0]?.webcamRect;
		if (!own) throw new Error("no camera box on the clip");
		expect((own.width * scene.output.width) / (own.height * scene.output.height)).toBeCloseTo(1, 2);
	});

	it("leaves a landscape camera, and one whose size is unknown, in the square", () => {
		expect(boxAspect(buildSceneDescription(docWith(LANDSCAPE, null)))).toBeCloseTo(1, 2);
		expect(boxAspect(buildSceneDescription(docWithCamera({})))).toBeCloseTo(1, 2);
		expect(buildSceneDescription(docWith(LANDSCAPE, null)).layout.webcamShape).toBe("square");
	});

	// A legacy camera crop can be non-uniform: 0.3 of a 1920x1080 camera's width by all of its
	// height is a 576x1080 box, taller than wide. Portrait is the camera's own picture, uncropped:
	// such a landscape camera keeps beta's square, and so does the mask it is drawn with.
	it("judges portrait on the camera's own picture, not on a legacy crop of it", () => {
		const crop = { x: 0.35, y: 0, width: 0.3, height: 1 };
		const landscape = buildSceneDescription(docWith(LANDSCAPE, { webcamCropRegion: crop }));
		expect(landscape.layout.webcamShape).toBe("square");
		expect(boxAspect(landscape)).toBeCloseTo(1, 2);
		const viaLook = buildSceneDescription(docWith(LANDSCAPE, null, { webcamCropRegion: crop }));
		const own = viaLook.layout.layoutByClip?.[0]?.webcamRect;
		if (!own) throw new Error("no camera box on the clip");
		expect((own.width * viaLook.output.width) / (own.height * viaLook.output.height)).toBeCloseTo(
			1,
			2,
		);
		// A portrait camera cropped to a landscape box still keeps its own shape.
		const wide = { x: 0, y: 0.35, width: 1, height: 0.3 };
		expect(
			buildSceneDescription(docWith(PORTRAIT, { webcamCropRegion: wide })).layout.webcamShape,
		).toBe("rectangle");
	});

	it("is a picture-in-picture default only: a free layout's box stays the square", () => {
		const scene = buildSceneDescription(docWith(PORTRAIT, { webcamLayoutPreset: "free-layout" }));
		expect(scene.layout.webcamShape).toBe("square");
	});

	/** A document with a camera on its only clip, so the layout resolves a webcam box. */
	function docWithCamera(legacyEditor: Record<string, unknown>) {
		return makeDoc({
			assets: [
				makeAsset({
					id: "a",
					originalPath: "/a.mp4",
					cameraTrack: { sourcePath: "/cam.mp4", startMs: 0, offsetMs: 0, visible: true },
				}),
			],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
				}),
			],
			legacyEditor,
		});
	}
});

// --- output dims -----------------------------------------------------------

describe("buildSceneDescription.output", () => {
	it("picks the larger of two used assets", () => {
		const small = makeAsset({
			id: "small",
			originalPath: "/s.mp4",
			video: { codec: "h264", width: 1280, height: 720, fps: 30 },
		});
		const big = makeAsset({
			id: "big",
			originalPath: "/b.mp4",
			video: { codec: "h264", width: 3840, height: 2160, fps: 30 },
		});
		const doc = makeDoc({
			assets: [small, big],
			clips: [
				makeClip({
					id: "c1",
					assetId: "small",
					sourceStartSec: 0,
					sourceEndSec: 1,
					timelineStartSec: 0,
					timelineEndSec: 1,
				}),
				makeClip({
					id: "c2",
					assetId: "big",
					sourceStartSec: 0,
					sourceEndSec: 1,
					timelineStartSec: 1,
					timelineEndSec: 2,
				}),
			],
			// Size is the point here; a fixed 16:9 keeps Auto's padding out of the numbers.
			legacyEditor: { aspectRatio: "16:9" },
		});
		const { output } = buildSceneDescription(doc);
		expect(output).toEqual({ width: 3840, height: 2160, fps: null });
	});

	it("falls back to {1920, 1080} when no asset has dims", () => {
		const a = makeAsset({ id: "a", originalPath: "/a.mp4" }); // no video dims
		const doc = makeDoc({
			assets: [a],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a",
					sourceStartSec: 0,
					sourceEndSec: 1,
					timelineStartSec: 0,
					timelineEndSec: 1,
				}),
			],
			// Size is the point here; a fixed 16:9 keeps Auto's padding out of the numbers.
			legacyEditor: { aspectRatio: "16:9" },
		});
		const { output } = buildSceneDescription(doc);
		expect(output).toEqual({ width: 1920, height: 1080, fps: null });
	});

	it("falls back to any asset with dims when no used asset has them", () => {
		const used = makeAsset({ id: "used", originalPath: "/u.mp4" }); // no dims
		const probe = makeAsset({
			id: "probe",
			originalPath: "/p.mp4",
			video: { codec: "h264", width: 2560, height: 1440, fps: 30 },
		});
		const doc = makeDoc({
			assets: [used, probe],
			clips: [
				makeClip({
					id: "c1",
					assetId: "used",
					sourceStartSec: 0,
					sourceEndSec: 1,
					timelineStartSec: 0,
					timelineEndSec: 1,
				}),
			],
			// Size is the point here; a fixed 16:9 keeps Auto's padding out of the numbers.
			legacyEditor: { aspectRatio: "16:9" },
		});
		const { output } = buildSceneDescription(doc);
		expect(output).toEqual({ width: 2560, height: 1440, fps: null });
	});

	it("honors legacyEditor.aspectRatio instead of always following the source asset's own ratio", () => {
		// BUG corrigé : output ignorait complètement le sélecteur de ratio et retournait
		// toujours les dims brutes de l'asset (16:9 ici) — la correction "fit" côté natif
		// (compose_frame, compositor.rs) compare `output` à sa résolution interne 16:9 pour
		// savoir combien corriger l'écran/la webcam, donc un `output` toujours ~16:9 rendait
		// cette correction systématiquement un no-op quel que soit le ratio choisi.
		const asset = makeAsset({
			id: "a",
			originalPath: "/a.mp4",
			video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
		});
		const doc = makeDoc({
			assets: [asset],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a",
					sourceStartSec: 0,
					sourceEndSec: 1,
					timelineStartSec: 0,
					timelineEndSec: 1,
				}),
			],
			legacyEditor: { aspectRatio: "9:16" },
		});
		const { output } = buildSceneDescription(doc);
		// Longest side (1920, the source asset's own width) stays pinned; the other side is
		// derived from the 9:16 ratio — portrait, not the source's native 16:9.
		expect(output.width).toBe(1080);
		expect(output.height).toBe(1920);
	});
});

describe("buildSceneDescription with the Auto format", () => {
	// End to end through the scene the compositor draws: Auto shapes `output` around the
	// recording, and the screen rect sits in it with one margin on all four sides.
	it("frames the recording with an even border", () => {
		const asset = makeAsset({
			id: "a",
			originalPath: "/a.mp4",
			video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
		});
		const clip = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 1,
			timelineStartSec: 0,
			timelineEndSec: 1,
		});
		const scene = buildSceneDescription(
			makeDoc({
				assets: [asset],
				clips: [clip],
				legacyEditor: { aspectRatio: "auto", padding: 50 },
			}),
		);
		const { width, height } = scene.output;
		expect({ width, height }).toEqual({ width: 1920, height: 1184 });
		const r = scene.layout.screenRect;
		if (!r) throw new Error("screenRect absent");
		const left = r.x * width;
		const top = r.y * height;
		const right = width - (r.x + r.width) * width;
		const bottom = height - (r.y + r.height) * height;
		for (const side of [left, right, bottom]) expect(Math.abs(side - top)).toBeLessThanOrEqual(1.5);
		expect(top).toBeCloseTo(0.1 * 1184, -1);
	});
});

// --- screenRect vs crop ------------------------------------------------------

describe("buildSceneDescription.layout.screenRect", () => {
	// `compositor.rs` consumes `layout.screenRect` AS-IS — its `fit_screen` closure skips
	// its own crop fit precisely because the rect is documented as "already at the crop's
	// aspect ratio". So the rect's aspect IS the contract: get it wrong and the video is
	// stretched to fill a mis-shaped box, with nothing downstream to catch it.
	const cropped = (crop: { x: number; y: number; width: number; height: number } | undefined) => {
		const asset = makeAsset({
			id: "a",
			originalPath: "/screen.mp4",
			video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
		});
		const clip = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 4,
			timelineStartSec: 0,
			timelineEndSec: 4,
			...(crop ? { cropRegion: crop } : {}),
		});
		const scene = buildSceneDescription(makeDoc({ assets: [asset], clips: [clip] }));
		const r = scene.layout.screenRect;
		if (!r) throw new Error("screenRect absent");
		// fractions of the output frame -> pixels, to compare a real aspect
		return (r.width * scene.output.width) / (r.height * scene.output.height);
	};

	// `computeCompositeLayout` works in integer pixels, so an extreme aspect quantizes
	// by a fraction of a percent. A RELATIVE tolerance is the meaningful check here:
	// the failure this guards against is off by 2-3x, not by 0.1%.
	const expectAspect = (got: number, want: number) =>
		expect(Math.abs(got - want) / want).toBeLessThan(0.01);

	it("matches the cropped source aspect, not the full frame's", () => {
		// The reported regression: a tall narrow crop (30% x 89% of a 16:9 source) was
		// handed a 16:9 box, so the strip was stretched ~2.8x horizontally.
		const crop = { x: 0.44, y: 0.06, width: 0.3, height: 0.89 };
		expectAspect(cropped(crop), (1920 * crop.width) / (1080 * crop.height));
	});

	it("keeps the full source aspect when the clip is not cropped", () => {
		expectAspect(cropped(undefined), 1920 / 1080);
	});

	it("follows a wide letterbox crop too", () => {
		const crop = { x: 0, y: 0.3, width: 1, height: 0.4 };
		expectAspect(cropped(crop), (1920 * 1) / (1080 * 0.4));
	});
});

// --- layoutByClip : la forme de la source est PAR CLIP -----------------------

describe("buildSceneDescription.layout.layoutByClip", () => {
	// Un clip est un enregistrement d'ecran + camera/son optionnels : rien n'impose a deux
	// clips la meme taille ni le meme ratio. Le crop n'est qu'une maniere de plus de faire
	// varier cette forme. Un layout unique pour toute la scene ne peut donc pas etre juste —
	// c'est ce qui etirait un clip croppe place apres un clip non croppe (cas rapporte).
	const aspectOf = (r: { width: number; height: number }, out: { width: number; height: number }) =>
		(r.width * out.width) / (r.height * out.height);

	const twoClipDoc = () => {
		const asset = makeAsset({
			id: "a",
			originalPath: "/screen.mp4",
			video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
		});
		const plain = makeClip({
			id: "c1",
			assetId: "a",
			sourceStartSec: 0,
			sourceEndSec: 4,
			timelineStartSec: 0,
			timelineEndSec: 4,
		});
		const cropped = makeClip({
			id: "c2",
			assetId: "a",
			sourceStartSec: 4,
			sourceEndSec: 8,
			timelineStartSec: 4,
			timelineEndSec: 8,
			cropRegion: { x: 0.45, y: 0.11, width: 0.31, height: 0.89 },
		});
		return makeDoc({ assets: [asset], clips: [plain, cropped] });
	};

	it("gives each clip a layout at ITS OWN source aspect", () => {
		const scene = buildSceneDescription(twoClipDoc());
		const byClip = scene.layout.layoutByClip;
		if (!byClip) throw new Error("layoutByClip absent");
		expect(byClip).toHaveLength(2);

		const plain = byClip[0];
		const cropped = byClip[1];
		if (!plain || !cropped) throw new Error("entree manquante");

		// clip 0 : pas de crop -> ratio de la source
		expect(aspectOf(plain.screenRect, scene.output)).toBeCloseTo(1920 / 1080, 1);
		// clip 1 : croppe -> ratio du crop, PAS celui du clip 0
		const want = (1920 * 0.31) / (1080 * 0.89);
		const got = aspectOf(cropped.screenRect, scene.output);
		expect(Math.abs(got - want) / want).toBeLessThan(0.01);
	});

	it("is index-aligned with clips and cropByClip", () => {
		const scene = buildSceneDescription(twoClipDoc());
		expect(scene.layout.layoutByClip).toHaveLength(scene.clips.length);
		expect(scene.cropByClip).toHaveLength(scene.clips.length);
		expect(scene.cropByClip[0]).toBeNull();
		expect(scene.cropByClip[1]).not.toBeNull();
	});

	it("keeps the scalar layout fields as the first clip's entry", () => {
		const scene = buildSceneDescription(twoClipDoc());
		expect(scene.layout.screenRect).toEqual(scene.layout.layoutByClip?.[0]?.screenRect);
	});

	// issue #248 — le preset est GLOBAL (un seul panneau) mais la camera est PAR CLIP.
	// Un projet melange sans probleme un enregistrement avec webcam et un import qui n'en
	// a pas ; le reglage ne doit s'appliquer qu'aux clips qui ont vraiment une camera.
	const mixedDoc = (preset: string) => {
		const withCam = makeAsset({
			id: "cam",
			originalPath: "/rec.mp4",
			video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
			cameraTrack: { sourcePath: "/rec-webcam.webm", startMs: 0, offsetMs: 0, visible: true },
		});
		const noCam = makeAsset({
			id: "nocam",
			originalPath: "/import.mp4",
			video: { codec: "h264", width: 1920, height: 1080, fps: 30 },
		});
		return makeDoc({
			assets: [withCam, noCam],
			clips: [
				makeClip({
					id: "c1",
					assetId: "cam",
					sourceStartSec: 0,
					sourceEndSec: 4,
					timelineStartSec: 0,
					timelineEndSec: 4,
				}),
				makeClip({
					id: "c2",
					assetId: "nocam",
					sourceStartSec: 0,
					sourceEndSec: 4,
					timelineStartSec: 4,
					timelineEndSec: 8,
				}),
			],
			// A fixed frame: under Auto the frame is shaped around the camera clip's block.
			legacyEditor: { webcamLayoutPreset: preset, aspectRatio: "16:9" },
		});
	};

	it.each([
		"picture-in-picture",
		"dual-frame",
		"vertical-stack",
	])("under %s, only the clip that HAS a camera gets a webcam rect", (preset) => {
		const byClip = buildSceneDescription(mixedDoc(preset)).layout.layoutByClip;
		if (!byClip) throw new Error("layoutByClip absent");
		expect(byClip[0]?.webcamRect).not.toBeNull();
		expect(byClip[1]?.webcamRect).toBeNull();
	});

	// Le coeur du bug rapporte : les presets en bloc dimensionnent l'ECRAN sur le bloc.
	// Masquer la seule vignette ne suffit pas — sans ca le clip sans camera gardait un
	// ecran comprime dans sa moitie, avec du vide a cote.
	it.each([
		"dual-frame",
		"vertical-stack",
	])("under %s, the camera-less clip gets its full frame back", (preset) => {
		const scene = buildSceneDescription(mixedDoc(preset));
		const byClip = scene.layout.layoutByClip;
		if (!byClip) throw new Error("layoutByClip absent");
		const blocked = byClip[0]?.screenRect;
		const alone = byClip[1]?.screenRect;
		if (!blocked || !alone) throw new Error("entree manquante");
		// Meme source (1920x1080) des deux cotes : la seule difference est la camera.
		const area = (r: { width: number; height: number }) => r.width * r.height;
		expect(area(alone)).toBeGreaterThan(area(blocked) * 1.2);
		// Et il retrouve le ratio de sa source, au lieu du slot du bloc.
		expect(aspectOf(alone, scene.output)).toBeCloseTo(1920 / 1080, 1);
	});
});

// --- annotations -----------------------------------------------------------

describe("buildSceneDescription.annotations", () => {
	const style = {
		color: "#ffffff",
		backgroundColor: "transparent",
		fontSize: 32,
		fontFamily: "Inter",
		fontWeight: "bold" as const,
		fontStyle: "normal" as const,
		textDecoration: "none" as const,
		textAlign: "center" as const,
	};

	function docWithAnnotations(annotations: AxcutDocument["annotations"]) {
		return makeDoc({
			assets: [makeAsset({ id: "a1", originalPath: "/tmp/a1.mp4", durationSec: 30 })],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a1",
					sourceStartSec: 0,
					sourceEndSec: 30,
					timelineStartSec: 0,
					timelineEndSec: 30,
				}),
			],
			annotations,
		});
	}

	it("converts the authored percentages into screen-rect fractions", () => {
		// The web overlay divides by 100 against `layout.screenRect`; native gets the same space
		// as fractions so it never has to know about percent.
		const scene = buildSceneDescription(
			docWithAnnotations([
				{
					id: "ann1",
					startMs: 1000,
					endMs: 3000,
					type: "text",
					content: "",
					textContent: "Hello",
					position: { x: 25, y: 50 },
					size: { width: 40, height: 10 },
					style,
					zIndex: 0,
				},
			]),
		);
		expect(scene.annotations).toHaveLength(1);
		expect(scene.annotations[0]).toMatchObject({
			id: "ann1",
			kind: "text",
			startSec: 1,
			endSec: 3,
			x: 0.25,
			y: 0.5,
			w: 0.4,
			h: 0.1,
			clipIndex: 0,
		});
	});

	it("draws a font that does not ship in the default, and keeps one that does", () => {
		// The compositor only has the embedded families: an annotation saved with any other
		// name would draw whatever the machine falls back to.
		const annotation = (id: string, fontFamily: string) => ({
			id,
			startMs: 0,
			endMs: 1000,
			type: "text" as const,
			content: "Hello",
			position: { x: 10, y: 10 },
			size: { width: 40, height: 10 },
			style: { ...style, fontFamily },
			zIndex: 0,
		});
		const scene = buildSceneDescription(
			docWithAnnotations([annotation("old", "Permanent Marker"), annotation("new", "Lora")]),
		);
		const family = (id: string) => scene.annotations.find((a) => a.id === id)?.text?.fontFamily;
		expect(family("old")).toBe("Inter");
		expect(family("new")).toBe("Lora");
	});

	it("carries the text payload, reading the field the inspector actually writes", () => {
		const scene = buildSceneDescription(
			docWithAnnotations([
				{
					id: "ann1",
					startMs: 0,
					endMs: 1000,
					type: "text",
					content: "migrated",
					textContent: "live",
					position: { x: 0, y: 0 },
					size: { width: 10, height: 10 },
					style: { ...style, textAlign: "left", textAnimation: "fade" },
					zIndex: 0,
				},
			]),
		);
		// `content` wins: that is the field the inspector's textarea writes to. Asserting the
		// other way round is what let the empty-string bug through -- `addAnnotation` seeds
		// `textContent: ""`, so a `??` chain returned that empty string and the compositor drew
		// nothing.
		expect(scene.annotations[0].text).toMatchObject({
			content: "migrated",
			color: "#ffffff",
			backgroundColor: "transparent",
			// 32 px authored against ANNOTATION_REFERENCE_HEIGHT (1080) -> fraction of the rect.
			fontSizeRel: 32 / 1080,
			textAlign: "left",
			animation: "fade",
		});
	});

	it("bottom-anchors caption annotations and leaves every other annotation centred", () => {
		// `openscreen captions` writes these into the editor's caption box; pinned by the bottom
		// edge, a caption that wraps grows upward from the inset instead of off the frame.
		const text = (id: string, extra: object) => ({
			id,
			startMs: 0,
			endMs: 1000,
			type: "text" as const,
			content: id,
			position: { x: 0, y: 0 },
			size: { width: 10, height: 10 },
			style,
			zIndex: 0,
			...extra,
		});
		const scene = buildSceneDescription(
			docWithAnnotations([
				text("caption", { annotationSource: "auto-caption" }),
				text("plain", {}),
			]),
		);
		const byId = Object.fromEntries(scene.annotations.map((a) => [a.id, a.text]));
		expect(byId.caption?.verticalAlign).toBe("bottom");
		expect(byId.plain).not.toHaveProperty("verticalAlign");
	});

	it("falls back to textContent when content is empty", () => {
		// Le cas qui casse avec `??` : `content` vaut "" (ni null ni undefined), donc seul un
		// `||` retombe sur l'autre champ.
		const scene = buildSceneDescription(
			docWithAnnotations([
				{
					id: "ann1",
					startMs: 0,
					endMs: 1000,
					type: "text",
					content: "",
					textContent: "depuis un ancien document",
					position: { x: 0, y: 0 },
					size: { width: 10, height: 10 },
					style,
					zIndex: 0,
				},
			]),
		);
		expect(scene.annotations[0].text?.content).toBe("depuis un ancien document");
	});

	it("defaults a figure's arrow data when the document omits it", () => {
		const scene = buildSceneDescription(
			docWithAnnotations([
				{
					id: "ann1",
					startMs: 0,
					endMs: 1000,
					type: "figure",
					content: "",
					position: { x: 10, y: 10 },
					size: { width: 20, height: 20 },
					style,
					zIndex: 0,
				},
			]),
		);
		expect(scene.annotations[0].figure).toEqual({
			direction: "right",
			color: "#34B27B",
			strokeWidth: 4,
		});
		expect(scene.annotations[0].text).toBeUndefined();
	});

	it("normalises freehand blur points into the same space as the rect", () => {
		const scene = buildSceneDescription(
			docWithAnnotations([
				{
					id: "ann1",
					startMs: 0,
					endMs: 1000,
					type: "blur",
					content: "",
					position: { x: 0, y: 0 },
					size: { width: 50, height: 50 },
					style,
					zIndex: 0,
					blurData: {
						type: "mosaic",
						shape: "freehand",
						color: "black",
						intensity: 8,
						blockSize: 16,
						freehandPoints: [
							{ x: 10, y: 20 },
							{ x: 30, y: 40 },
						],
					},
				},
			]),
		);
		expect(scene.annotations[0].blur).toMatchObject({
			style: "mosaic",
			shape: "freehand",
			color: "black",
			intensity: 8,
			blockSize: 16,
			freehandPoints: [
				{ x: 0.1, y: 0.2 },
				{ x: 0.3, y: 0.4 },
			],
		});
	});

	it("emits ascending zIndex so the compositor can paint without sorting per frame", () => {
		const at = (id: string, zIndex: number) => ({
			id,
			startMs: 0,
			endMs: 1000,
			type: "text" as const,
			content: "",
			textContent: id,
			position: { x: 0, y: 0 },
			size: { width: 10, height: 10 },
			style,
			zIndex,
		});
		const scene = buildSceneDescription(docWithAnnotations([at("top", 5), at("bottom", 1)]));
		expect(scene.annotations.map((a) => a.id)).toEqual(["bottom", "top"]);
	});

	it("is empty when the document has no annotations", () => {
		const scene = buildSceneDescription(docWithAnnotations([]));
		expect(scene.annotations).toEqual([]);
	});

	it("keeps an annotation a trim removes entirely, marked underTrim", () => {
		// The symptom issue #216 opens on. The trim removes source [2,8]; the annotation at
		// raw [3,5] falls entirely inside it, so it reaches native addressed by the segment
		// the cut interrupts (seg1, source [0,2] → clipIndex 0) rather than being dropped.
		const doc = makeDoc({
			assets: [makeAsset({ id: "a1", originalPath: "/tmp/a1.mp4", durationSec: 10 })],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a1",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
				}),
			],
			timeline: {
				trimRanges: [
					{ id: "t1", assetId: "a1", startSec: 2, endSec: 8, reason: "", origin: "user" },
				],
			},
			annotations: [
				{
					id: "ann1",
					startMs: 3000,
					endMs: 5000,
					type: "text",
					content: "",
					textContent: "Hello",
					position: { x: 25, y: 50 },
					size: { width: 40, height: 10 },
					style,
					zIndex: 0,
				},
			],
		});
		const scene = buildSceneDescription(doc);
		expect(scene.annotations).toHaveLength(1);
		expect(scene.annotations[0]).toMatchObject({
			id: "ann1",
			startSec: 3,
			endSec: 5,
			clipIndex: 0,
			underTrim: true,
		});
	});

	it("omits underTrim entirely when no trim sits under the annotation", () => {
		// Not `false`: a payload with nothing cut under it stays byte-for-byte what it was.
		const scene = buildSceneDescription(
			docWithAnnotations([
				{
					id: "ann1",
					startMs: 1000,
					endMs: 3000,
					type: "text",
					content: "",
					textContent: "Hello",
					position: { x: 25, y: 50 },
					size: { width: 40, height: 10 },
					style,
					zIndex: 0,
				},
			]),
		);
		expect(scene.annotations[0]).not.toHaveProperty("underTrim");
	});
});

// --- captions --------------------------------------------------------------

describe("buildSceneDescription.captions", () => {
	function docWithCaptions(enabled: boolean) {
		const doc = makeDoc({
			assets: [makeAsset({ id: "a1", originalPath: "/tmp/a1.mp4", durationSec: 30 })],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a1",
					sourceStartSec: 0,
					sourceEndSec: 30,
					timelineStartSec: 0,
					timelineEndSec: 30,
				}),
			],
			annotations: [],
		});
		return {
			...doc,
			transcripts: [
				{
					assetId: "a1",
					language: "en",
					segments: [
						{
							id: "seg_1",
							kind: "speech" as const,
							startSec: 1,
							endSec: 3,
							text: "hello there friend",
							wordIds: ["w1", "w2", "w3"],
						},
					],
					words: [
						{ id: "w1", segmentId: "seg_1", startSec: 1, endSec: 1.6, text: "hello" },
						{ id: "w2", segmentId: "seg_1", startSec: 1.6, endSec: 2.3, text: "there" },
						{ id: "w3", segmentId: "seg_1", startSec: 2.3, endSec: 3, text: "friend" },
					],
				},
			],
			legacyEditor: {
				...((doc.legacyEditor as Record<string, unknown> | null) ?? {}),
				captions: { enabled, fontSize: 48, minWordsPerLine: 2, maxWordsPerLine: 7 },
			},
		} as AxcutDocument;
	}

	it("sends captions to the compositor as text annotations", () => {
		// Without this the caption would show in the DOM overlay and be missing from the
		// composited pixels — the preview/render gap the annotation bridge exists to close.
		const scene = buildSceneDescription(docWithCaptions(true));
		expect(scene.annotations).toHaveLength(1);
		expect(scene.annotations[0]).toMatchObject({ kind: "text" });
		expect(scene.annotations[0].text?.content).toBe("hello there friend");
	});

	it("sends nothing while the caption layer is hidden", () => {
		expect(buildSceneDescription(docWithCaptions(false)).annotations).toHaveLength(0);
	});

	it("marks captions as frame-space so the compositor stops measuring the footage", () => {
		const scene = buildSceneDescription(docWithCaptions(true));
		expect(scene.annotations[0].space).toBe("frame");
	});

	it("holds the caption still while padding shrinks the screen rect", () => {
		// Issue #396. Padding pulls `screenRect` in; a subtitle belongs to the frame the
		// viewer sees, so its rect must not follow. Three points, because two could agree
		// by coincidence — `paddingFit` is 1 - padding/100 * 0.4, so 1.0 / 0.8 / 0.6.
		const rects = [0, 50, 100].map((padding) => {
			const base = docWithCaptions(true);
			const scene = buildSceneDescription({
				...base,
				// A fixed frame: under Auto the frame itself reshapes with the padding.
				legacyEditor: {
					...(base.legacyEditor as Record<string, unknown>),
					padding,
					aspectRatio: "16:9",
				},
			} as AxcutDocument);
			const caption = scene.annotations[0];
			return {
				screenWidth: scene.layout.screenRect?.width,
				caption: { x: caption.x, y: caption.y, w: caption.w, h: caption.h },
				fontSizeRel: caption.text?.fontSizeRel,
			};
		});

		// The screen rect really does move — otherwise this test proves nothing.
		expect(new Set(rects.map((r) => r.screenWidth)).size).toBe(3);
		// ...and the caption does not, in position or in size.
		expect(rects[1].caption).toEqual(rects[0].caption);
		expect(rects[2].caption).toEqual(rects[0].caption);
		// The font denominator has to follow the rect, or the caption holds still and
		// still shrinks its text with the padding slider.
		expect(rects[1].fontSizeRel).toBe(rects[0].fontSizeRel);
		expect(rects[2].fontSizeRel).toBe(rects[0].fontSizeRel);
	});

	it("holds an annotation placed on the frame still while padding shrinks the footage", () => {
		// The annotation twin of the caption test above: a text on the frame goes wherever the
		// user put it, and the padding slider sizes the footage, not it.
		const text = (padding: number) => {
			const base = docWithCaptions(false);
			const scene = buildSceneDescription({
				...base,
				annotations: [
					{
						id: "ann1",
						startMs: 0,
						endMs: 1000,
						type: "text",
						content: "hi",
						space: "frame",
						position: { x: 2, y: 3 },
						size: { width: 12, height: 6 },
						style: {
							color: "#fff",
							backgroundColor: "transparent",
							fontSize: 48,
							fontFamily: "Inter",
							fontWeight: "bold",
							fontStyle: "normal",
							textDecoration: "none",
							textAlign: "center",
							textAnimation: "none",
						},
						zIndex: 1,
					},
				],
				legacyEditor: {
					...(base.legacyEditor as Record<string, unknown>),
					padding,
					aspectRatio: "16:9",
				},
			} as AxcutDocument);
			const annotation = scene.annotations.find((a) => a.id.startsWith("ann1"));
			if (!annotation) throw new Error("annotation absente");
			return {
				screenWidth: scene.layout.screenRect?.width,
				space: annotation.space,
				rect: [annotation.x, annotation.y, annotation.w, annotation.h],
				fontSizeRel: annotation.text?.fontSizeRel,
			};
		};
		const [flush, padded] = [text(0), text(100)];
		expect(padded.screenWidth).not.toBe(flush.screenWidth);
		expect(flush.space).toBe("frame");
		// Over the padding, where the footage is not: 2 % from the frame's left edge.
		expect(padded.rect).toEqual([0.02, 0.03, 0.12, 0.06]);
		expect(padded).toEqual({ ...flush, screenWidth: padded.screenWidth });
	});

	it("names the footage an annotation sits on, in fractions of the frame", () => {
		const base = docWithCaptions(false);
		const doc = {
			...base,
			annotations: [
				{
					id: "ann1",
					startMs: 0,
					endMs: 1000,
					type: "blur",
					content: "",
					position: { x: 10, y: 10 },
					size: { width: 20, height: 10 },
					style: {
						color: "#fff",
						backgroundColor: "transparent",
						fontSize: 32,
						fontFamily: "Inter",
						fontWeight: "normal",
						fontStyle: "normal",
						textDecoration: "none",
						textAlign: "center",
					},
					zIndex: 1,
				},
			],
			legacyEditor: {
				...(base.legacyEditor as Record<string, unknown>),
				padding: 50,
				aspectRatio: "16:9",
			},
		} as AxcutDocument;
		const rect = annotationFootageRect(doc, "ann1");
		expect(rect).toEqual(buildSceneDescription(doc).layout.screenRect);
		// Padded in: the footage is smaller than the frame and centred in it.
		expect(rect?.width).toBeLessThan(1);
		expect(rect?.x).toBeCloseTo((1 - (rect?.width ?? 0)) / 2, 6);
		expect(annotationFootageRect(doc, "nope")).toBeNull();
		// Anchored to a clip that is no longer on the timeline: no footage of its own, and no
		// other clip's layout borrowed in its place.
		const orphan = {
			...doc,
			annotations: [{ ...doc.annotations[0], clipId: "gone", sourceStartSec: 0, sourceEndSec: 1 }],
		} as AxcutDocument;
		expect(annotationFootageRect(orphan, "ann1")).toBeNull();
	});

	it("leaves the space key off an annotation still on the footage", () => {
		// Not `space: undefined` — an explicit key would change the annotation payload that
		// shipped binaries already parse. `in` is the only check that tells them apart.
		const doc = makeDoc({
			annotations: [
				{
					id: "ann1",
					startMs: 0,
					endMs: 1000,
					type: "text",
					content: "hi",
					position: { x: 10, y: 10 },
					size: { width: 20, height: 10 },
					style: {
						color: "#fff",
						backgroundColor: "transparent",
						fontSize: 48,
						fontFamily: "Inter",
						fontWeight: "normal",
						fontStyle: "normal",
						textDecoration: "none",
						textAlign: "center",
						textAnimation: "none",
					},
					zIndex: 1,
				},
			],
		});
		const annotation = buildSceneDescription(doc).annotations[0];
		expect(annotation).toBeDefined();
		expect("space" in annotation).toBe(false);
	});

	it("carries the caption font size as a fraction, like every annotation", () => {
		const scene = buildSceneDescription(docWithCaptions(true));
		// 48px authored against a 1080-high frame.
		expect(scene.annotations[0].text?.fontSizeRel).toBeCloseTo(48 / 1080, 6);
	});

	// Issue #178 — captions rendered as text without the background plate, because the JS
	// bridge ships `rgba(...)` (CSS string from `captionBackgroundCss`) and the native side's
	// colour parser only understood hex. The plate disappeared, the user saw floating white
	// text, and reported "no captions in the export". This test pins the JS contract so a
	// future rewrite of either side can't silently drop the alpha again.
	it("ships the caption background as a parseable CSS colour, not a hex", () => {
		const scene = buildSceneDescription(docWithCaptions(true));
		const text = scene.annotations[0].text;
		expect(text?.backgroundColor).toBe("rgba(0, 0, 0, 0.55)");
		// The text colour is independently chosen via ColorField (hex); the background is the
		// only piece that goes through the opacity-combining path.
		expect(text?.color).toBe("#ffffff");
	});
});

// What the compositor is handed for a project that never chose a look, pinned as file snapshots
// (written by the first run, compared on every run after it; see `legacyRender.test.ts`, which
// pins the text regions one step earlier). Part 2 of the captions redesign adds looks; a project
// without one must keep sending exactly this. A snapshot that changes means an old project changed.
describe("buildSceneDescription.captions of a project with no look", () => {
	const SPOKEN = ["So", "today", "we", "record", "the", "screen."];

	/** One 9:16 project, one clip, six words 0.4 s apart; `captions` is the stored blob. */
	function legacyDoc(
		captions: Record<string, unknown>,
		extraBlob: Record<string, unknown> = {},
	): AxcutDocument {
		const doc = makeDoc({
			assets: [makeAsset({ id: "a1", originalPath: "/tmp/a1.mp4", durationSec: 30 })],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a1",
					sourceStartSec: 0,
					sourceEndSec: 30,
					timelineStartSec: 0,
					timelineEndSec: 30,
				}),
			],
			legacyEditor: { aspectRatio: "9:16", captions, ...extraBlob },
		});
		return {
			...doc,
			transcripts: [
				{
					assetId: "a1",
					language: "en",
					segments: [
						{
							id: "seg_1",
							kind: "speech" as const,
							startSec: 0,
							endSec: SPOKEN.length * 0.4,
							text: SPOKEN.join(" "),
							wordIds: SPOKEN.map((_, i) => `w${i + 1}`),
						},
					],
					words: SPOKEN.map((text, i) => ({
						id: `w${i + 1}`,
						segmentId: "seg_1",
						startSec: i * 0.4,
						endSec: (i + 1) * 0.4,
						text,
					})),
				},
			],
		} as AxcutDocument;
	}

	const TRANSLATION = {
		captionTranslations: {
			fr: { label: "Français", byAsset: { a1: { "u:seg_1": "bonjour à tous" } } },
		},
	};

	async function expectSnapshot(value: unknown, name: string) {
		await expect(JSON.stringify(value, null, "\t")).toMatchFileSnapshot(
			`./__snapshots__/${name}.json`,
		);
	}

	it("sends the TikTok style as it always has", async () => {
		const scene = buildSceneDescription(
			legacyDoc({ enabled: true, lineRules: "legacy", ...captionStylePatch("tiktok", 9 / 16) }),
		);
		expect(scene.annotations.length).toBeGreaterThan(0);
		await expectSnapshot(scene.annotations, "scene-legacy-tiktok");
	});

	it("sends a stored translation in place of the words said", async () => {
		// Written straight into the blob, as an old project's file has it: the app writes none any more.
		const scene = buildSceneDescription(
			legacyDoc({ enabled: true, lineRules: "legacy", language: "fr" }, TRANSLATION),
		);
		expect(scene.annotations[0].text?.content).toContain("bonjour");
		await expectSnapshot(scene.annotations, "scene-legacy-translated");
	});

	it("a font that does not ship is drawn in Inter by an old project", () => {
		const scene = buildSceneDescription(
			legacyDoc({ enabled: true, fontFamily: "CF Asty Std Black" }),
		);
		expect(scene.annotations[0].text?.fontFamily).toBe("Inter");
		// An old project's payload keeps exactly the keys it has: no fallback is asked for.
		expect(scene.annotations[0].text).not.toHaveProperty("fontFallback");
	});
});

// A project with a look: its font is drawn as the look names it, and the compositor is told which
// shipped family to draw when that font is not installed on the Mac.
describe("buildSceneDescription.captions of a project with a look", () => {
	const lookOf = (id: string): Look => {
		const look = builtInLook(id);
		if (!look) throw new Error(`no built-in look ${id}`);
		return look;
	};

	/** One clip, six words 0.4 s apart, 9:16 by default; the captions shown, the look laid on. */
	function lookedDoc(look: Look, aspectRatio = "9:16"): AxcutDocument {
		return withLook(fixtureDocument({ aspectRatio, captions: { enabled: true } }), look);
	}

	it("sends a Mac font as the look names it, with the shipped family to draw in its place", () => {
		const mac = lookOf("filmareto");
		mac.subtitle.fontFamily = "CF Asty Std Black";
		const { annotations } = buildSceneDescription(lookedDoc(mac));
		expect(annotations.length).toBeGreaterThan(0);
		for (const annotation of annotations) {
			expect(annotation.text?.fontFamily).toBe("CF Asty Std Black");
			expect(annotation.text?.fontFallback).toBe("Geologica Black");
		}
	});

	it("sends a font that ships, with its fallback", () => {
		const { annotations } = buildSceneDescription(lookedDoc(lookOf("editorial")));
		expect(annotations[0].text?.fontFamily).toBe("Inter");
		expect(annotations[0].text?.fontFallback).toBe("Geologica Black");
	});

	it("never asks the compositor for a fallback that does not ship", () => {
		const typo = lookOf("filmareto");
		typo.subtitle.fontFamily = "CF Asty Std Black";
		typo.subtitle.fontFallback = "Helvetica";
		const { annotations } = buildSceneDescription(lookedDoc(typo));
		expect(annotations[0].text?.fontFamily).toBe("CF Asty Std Black");
		expect(annotations[0].text?.fontFallback).toBe("Inter");
	});

	it("draws in the look's column: 66.67% wide at 9:16, 68% at 16:9", () => {
		const portrait = buildSceneDescription(lookedDoc(lookOf("filmareto"))).annotations[0];
		expect(portrait.w).toBeCloseTo(0.6667, 4);
		expect(portrait.x).toBeCloseTo(0.16665, 4);
		const landscape = buildSceneDescription(lookedDoc(lookOf("filmareto"), "16:9")).annotations[0];
		expect(landscape.w).toBeCloseTo(0.68, 4);
		expect(landscape.x).toBeCloseTo(0.16, 4);
	});

	it("sends a font family as it is only for a text that asks for a fallback", () => {
		const annotation = (id: string, extra: Record<string, unknown>) => ({
			id,
			startMs: 0,
			endMs: 1000,
			type: "text" as const,
			content: "Hello",
			position: { x: 10, y: 10 },
			size: { width: 40, height: 10 },
			style: {
				color: "#ffffff",
				backgroundColor: "transparent",
				fontSize: 32,
				fontFamily: "CF Asty Std Black",
				fontWeight: "bold" as const,
				fontStyle: "normal" as const,
				textDecoration: "none" as const,
				textAlign: "center" as const,
			},
			zIndex: 0,
			...extra,
		});
		const doc = makeDoc({
			assets: [makeAsset({ id: "a1", originalPath: "/tmp/a1.mp4", durationSec: 30 })],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a1",
					sourceStartSec: 0,
					sourceEndSec: 30,
					timelineStartSec: 0,
					timelineEndSec: 30,
				}),
			],
			annotations: [
				annotation("plain", {}),
				annotation("asked", { fontFallback: "Geologica Black" }),
			] as AxcutDocument["annotations"],
		});
		const { annotations } = buildSceneDescription(doc);
		const text = (id: string) => annotations.find((a) => a.id === id)?.text;
		// Every other text still draws in a family that ships.
		expect(text("plain")?.fontFamily).toBe("Inter");
		expect(text("plain")).not.toHaveProperty("fontFallback");
		expect(text("asked")?.fontFamily).toBe("CF Asty Std Black");
		expect(text("asked")?.fontFallback).toBe("Geologica Black");
	});

	// The subtitle's own entrance and exit: the compositor's `fade`, with the look's lengths.
	describe("the subtitle's entrance and exit", () => {
		/** A text region as a caption of an eased look carries it, or as any other text does. */
		const annotation = (
			id: string,
			style: Record<string, unknown>,
			extra: Record<string, unknown>,
		) => ({
			id,
			startMs: 0,
			endMs: 1000,
			type: "text" as const,
			content: "Hello",
			position: { x: 10, y: 10 },
			size: { width: 40, height: 10 },
			style: {
				color: "#ffffff",
				backgroundColor: "transparent",
				fontSize: 32,
				fontFamily: "Inter",
				fontWeight: "bold" as const,
				fontStyle: "normal" as const,
				textDecoration: "none" as const,
				textAlign: "center" as const,
				...style,
			},
			zIndex: 0,
			...extra,
		});

		function textsOf(regions: unknown[]) {
			const doc = makeDoc({
				assets: [makeAsset({ id: "a1", originalPath: "/tmp/a1.mp4", durationSec: 30 })],
				clips: [
					makeClip({
						id: "c1",
						assetId: "a1",
						sourceStartSec: 0,
						sourceEndSec: 30,
						timelineStartSec: 0,
						timelineEndSec: 30,
					}),
				],
				annotations: regions as AxcutDocument["annotations"],
			});
			const { annotations } = buildSceneDescription(doc);
			return (id: string) => annotations.find((a) => a.id === id)?.text;
		}

		it("sends fade with the entrance and the exit a caption region carries", () => {
			const text = textsOf([
				annotation("eased", { textAnimation: "fade" }, { animationMs: 266.7, animationOutMs: 200 }),
			])("eased");
			expect(text?.animation).toBe("fade");
			expect(text?.animationMs).toBe(266.7);
			expect(text?.animationOutMs).toBe(200);
		});

		it("sends a zero length as a zero: the compositor reads a missing one as 700 or 300 ms", () => {
			const text = textsOf([
				annotation("no-exit", { textAnimation: "fade" }, { animationMs: 266.7, animationOutMs: 0 }),
				annotation(
					"no-entrance",
					{ textAnimation: "fade" },
					{ animationMs: 0, animationOutMs: 200 },
				),
			]);
			expect(text("no-exit")).toHaveProperty("animationOutMs", 0);
			expect(text("no-exit")?.animationMs).toBe(266.7);
			expect(text("no-entrance")).toHaveProperty("animationMs", 0);
			expect(text("no-entrance")?.animationOutMs).toBe(200);
		});

		it("sends neither length for a region that carries none, a fade of an annotation included", () => {
			const text = textsOf([
				annotation("plain", {}, {}),
				annotation("faded", { textAnimation: "fade" }, {}),
			]);
			expect(text("plain")?.animation).toBeNull();
			expect(text("plain")).not.toHaveProperty("animationMs");
			expect(text("plain")).not.toHaveProperty("animationOutMs");
			expect(text("faded")?.animation).toBe("fade");
			expect(text("faded")).not.toHaveProperty("animationMs");
			expect(text("faded")).not.toHaveProperty("animationOutMs");
		});

		it("sends an eased look's lines soft, and only the last one out", () => {
			const { annotations } = buildSceneDescription(lookedDoc(lookOf("filmareto")));
			expect(annotations).toHaveLength(2);
			expect(annotations.map((a) => a.text?.animation)).toEqual(["fade", "fade"]);
			expect(annotations.map((a) => a.text?.animationMs)).toEqual([266.7, 266.7]);
			expect(annotations.map((a) => a.text?.animationOutMs)).toEqual([0, 200]);
		});

		it("sends a cut look's lines with no animation and no length", () => {
			const { annotations } = buildSceneDescription(lookedDoc(lookOf("tutorial")));
			expect(annotations.length).toBeGreaterThan(0);
			for (const annotation of annotations) {
				expect(annotation.text?.animation).toBe("none");
				expect(annotation.text).not.toHaveProperty("animationMs");
				expect(annotation.text).not.toHaveProperty("animationOutMs");
			}
		});
	});

	// A line that a clip seam (or a trim) cuts is one line on the screen, so it comes in once, on its
	// first piece, and goes out once, on its last.
	describe("a caption cut by a clip seam", () => {
		/** The fixture's one clip (source 0 to 10 s) cut into clips at these seconds. */
		function splitAt(doc: AxcutDocument, ...seams: number[]): AxcutDocument {
			const [clip] = doc.timeline.clips;
			const edges = [0, ...seams, 10];
			return {
				...doc,
				timeline: {
					...doc.timeline,
					clips: edges.slice(0, -1).map((start, i) => ({
						...clip,
						id: `clip_${i}`,
						sourceStartSec: start,
						sourceEndSec: edges[i + 1],
						timelineStartSec: start,
						timelineEndSec: edges[i + 1],
					})),
				},
			};
		}

		/** What each caption piece does as it arrives and leaves, in the order they play. */
		const motionsOf = (doc: AxcutDocument) =>
			buildSceneDescription(doc)
				.annotations.slice()
				.sort((a, b) => a.startSec - b.startSec)
				.map((a) => ({
					from: a.startSec,
					to: a.endSec,
					animation: a.text?.animation,
					animationMs: a.text?.animationMs,
					animationOutMs: a.text?.animationOutMs,
				}));

		/** A piece with neither an entrance nor an exit: nothing to animate, so nothing is sent. */
		const still = (from: number, to: number) => ({
			from,
			to,
			animation: "none",
			animationMs: undefined,
			animationOutMs: undefined,
		});
		const fade = (from: number, to: number, animationMs: number, animationOutMs: number) => ({
			from,
			to,
			animation: "fade",
			animationMs,
			animationOutMs,
		});

		// The fixture's lines: "So today we" (0 to 1.2 s) and "record the screen." (1.2 to 3.4 s, the
		// end mark's hold included), one after the other with no silence between them.
		it("comes in on the first piece only, and does not fade in again after the seam", () => {
			const motions = motionsOf(splitAt(lookedDoc(lookOf("filmareto")), 1));
			expect(motions).toEqual([
				fade(0, 1, 266.7, 0),
				// The rest of the same line: whole at the seam, so no entrance of its own, and no
				// exit either, because the next line follows at once.
				still(1, 1.2),
				fade(1.2, 3.4, 266.7, 200),
			]);
		});

		it("goes out on the last piece only, where the line leaves into silence", () => {
			const motions = motionsOf(splitAt(lookedDoc(lookOf("filmareto")), 2));
			expect(motions).toEqual([
				fade(0, 1.2, 266.7, 0),
				// The line's first piece: it is not leaving at the seam, the line goes on.
				fade(1.2, 2, 266.7, 0),
				fade(2, 3.4, 0, 200),
			]);
		});

		it("gives a piece between two seams neither an entrance nor an exit", () => {
			const motions = motionsOf(splitAt(lookedDoc(lookOf("filmareto")), 1.5, 2));
			expect(motions.filter((m) => m.from >= 1.2)).toEqual([
				fade(1.2, 1.5, 266.7, 0),
				still(1.5, 2),
				fade(2, 3.4, 0, 200),
			]);
		});

		it("leaves a line that crosses no seam as it was", () => {
			const whole = motionsOf(lookedDoc(lookOf("filmareto")));
			expect(motionsOf(splitAt(lookedDoc(lookOf("filmareto")), 5))).toEqual(whole);
			expect(whole).toEqual([fade(0, 1.2, 266.7, 0), fade(1.2, 3.4, 266.7, 200)]);
		});

		it("keeps two different lines that follow each other as two entrances", () => {
			// The seam at 1.2 s is the boundary between the two lines, not the middle of one.
			const look = lookOf("tutorial");
			look.motion.subtitle = "ease";
			const whole = motionsOf(lookedDoc(look));
			expect(whole.filter((m) => (m.animationMs ?? 0) > 0).map((m) => m.from)).toEqual([0, 1.2]);
			expect(motionsOf(splitAt(lookedDoc(look), 5))).toEqual(whole);
		});

		it("does not give a word-by-word line a second entrance after the seam", () => {
			// Tutorial follows each word said; with `ease` a line comes in on its first word. The seam at
			// 1.0 s cuts "So today we" in two (the word "we" runs 0.8 to 1.2 s): the second piece is
			// the same line, so only the next line, at 1.2 s, comes in after the first.
			const look = lookOf("tutorial");
			look.motion.subtitle = "ease";
			const motions = motionsOf(splitAt(lookedDoc(look), 1));
			expect(motions.filter((m) => (m.animationMs ?? 0) > 0).map((m) => m.from)).toEqual([0, 1.2]);
			expect(motions.filter((m) => m.from >= 1 && m.to <= 1.2)).toEqual([still(1, 1.2)]);
		});

		/** The same document with 1.5 to 1.8 s of the footage trimmed, or the span given. */
		const trimmed = (doc: AxcutDocument, startSec = 1.5, endSec = 1.8): AxcutDocument => ({
			...doc,
			timeline: {
				...doc.timeline,
				trimRanges: [
					{ id: "t1", assetId: "asset_1", startSec, endSec, reason: "", origin: "user" },
				],
			},
		});

		it("treats a trim in the middle of a line like a seam: one entrance, one exit", () => {
			// The line "record the screen" runs across the cut: the projection makes two pieces of it.
			const motions = motionsOf(trimmed(lookedDoc(lookOf("filmareto"))));
			expect(motions).toEqual([
				fade(0, 1.2, 266.7, 0),
				fade(1.2, 1.5, 266.7, 0),
				fade(1.8, 3.4, 0, 200),
			]);
		});

		it("keeps the entrance of a line whose beginning a trim removed", () => {
			// Nothing of "record the screen" is on the screen before 1.5 s, so its first piece is the
			// one that comes in, even though the projection says it starts after the line did.
			const motions = motionsOf(trimmed(lookedDoc(lookOf("filmareto")), 1, 1.5));
			expect(motions).toEqual([fade(0, 1, 266.7, 0), fade(1.5, 3.4, 266.7, 200)]);
		});

		it("keeps the exit of a line whose end a trim removed", () => {
			const motions = motionsOf(trimmed(lookedDoc(lookOf("filmareto")), 2.5, 4));
			expect(motions).toEqual([fade(0, 1.2, 266.7, 0), fade(1.2, 2.5, 266.7, 200)]);
		});

		it("keeps the old output for a project with no look", () => {
			const doc = fixtureDocument({ captions: { enabled: true, lineRules: "legacy", pop: true } });
			const whole = motionsOf(doc);
			const seamed = motionsOf(splitAt(doc, 1));
			expect(seamed.length).toBe(whole.length + 1);
			// The old project replays its pop at the seam, as it always did, and sends no length.
			for (const m of [...whole, ...seamed]) {
				expect(m.animation).toBe("word-pop");
				expect(m.animationMs).toBeUndefined();
				expect(m.animationOutMs).toBeUndefined();
			}
		});

		it("keeps the old output for a project with no look across a trim", () => {
			const doc = fixtureDocument({ captions: { enabled: true, lineRules: "legacy", pop: true } });
			const whole = motionsOf(doc);
			const trimmedMotions = motionsOf(trimmed(doc));
			expect(trimmedMotions.length).toBe(whole.length + 1);
			for (const m of trimmedMotions) {
				expect(m.animation).toBe("word-pop");
				expect(m.animationMs).toBeUndefined();
				expect(m.animationOutMs).toBeUndefined();
			}
		});

		it("keeps a cut look cut across a trim as well", () => {
			const motions = motionsOf(trimmed(lookedDoc(lookOf("tutorial"))));
			expect(motions.length).toBeGreaterThan(0);
			for (const m of motions) {
				expect(m.animation).toBe("none");
				expect(m.animationMs).toBeUndefined();
				expect(m.animationOutMs).toBeUndefined();
			}
		});

		it("keeps a cut look cut", () => {
			const motions = motionsOf(splitAt(lookedDoc(lookOf("tutorial")), 1));
			expect(motions.length).toBeGreaterThan(0);
			for (const m of motions) {
				expect(m.animation).toBe("none");
				expect(m.animationMs).toBeUndefined();
				expect(m.animationOutMs).toBeUndefined();
			}
		});
	});

	// What a looked project with no emphasis sends, pinned as file snapshots: part 3 (emphasis)
	// must not change it. The ids are generated, so each is replaced by its index.
	describe("buildSceneDescription.captions of a project with a look and no emphasis", () => {
		for (const id of ["filmareto", "plain", "editorial", "neon", "tutorial"]) {
			it(`sends the ${id} look as it does today`, async () => {
				const { annotations } = buildSceneDescription(lookedDoc(lookOf(id)));
				expect(annotations.length).toBeGreaterThan(0);
				const pinned = annotations.map((annotation, index) => ({ ...annotation, id: index }));
				await expect(JSON.stringify(pinned, null, "\t")).toMatchFileSnapshot(
					`./__snapshots__/scene-look-${id}.json`,
				);
			});
		}
	});
});

// --- what a project without part 4 graphics draws -------------------------
describe("buildSceneDescription.annotations of projects before part 4", () => {
	const baseStyle = {
		color: "#ffffff",
		backgroundColor: "transparent",
		fontSize: 32,
		fontFamily: "Inter",
		fontWeight: "bold" as const,
		fontStyle: "normal" as const,
		textDecoration: "none" as const,
		textAlign: "center" as const,
	};

	function noLookDoc(annotations: AxcutDocument["annotations"]) {
		const doc = makeDoc({
			assets: [makeAsset({ id: "a1", originalPath: "/tmp/a1.mp4", durationSec: 30 })],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a1",
					sourceStartSec: 0,
					sourceEndSec: 30,
					timelineStartSec: 0,
					timelineEndSec: 30,
				}),
			],
			annotations,
		});
		expect(doc.project.look).toBeUndefined();
		return doc;
	}

	const pinById = <T extends object>(annotations: T[]) =>
		annotations.map((annotation, index) => ({ ...annotation, id: index }));

	it("draws a HyperFrames graphic as one image per frame", async () => {
		const { annotations } = buildSceneDescription(
			noLookDoc([
				{
					id: "g1",
					startMs: 1000,
					endMs: 4000,
					type: "image",
					content: "",
					position: { x: 10, y: 10 },
					size: { width: 80, height: 30 },
					style: baseStyle,
					zIndex: 0,
					graphicData: {
						name: "Lower third",
						fields: [],
						frames: [
							{ path: "/tmp/g/frame-0.png", atMs: 0 },
							{ path: "/tmp/g/frame-1.png", atMs: 500 },
							{ path: "/tmp/g/frame-2.png", atMs: 2500 },
						],
						durationMs: 3000,
						holdMs: 1000,
					} as never,
				},
			]),
		);
		expect(annotations).toHaveLength(3);
		await expect(JSON.stringify(pinById(annotations), null, "\t")).toMatchFileSnapshot(
			"./__snapshots__/scene-hyperframes-graphic.json",
		);
	});

	it("sends a graphic behind the speaker, and asks for the person mask", () => {
		const graphic = (behind: boolean) => ({
			id: "g1",
			startMs: 1000,
			endMs: 4000,
			type: "image" as const,
			content: "",
			position: { x: 0, y: 0 },
			size: { width: 100, height: 100 },
			style: baseStyle,
			zIndex: 0,
			...(behind ? { behind: true } : {}),
			graphicData: {
				name: "Card",
				fields: [],
				frames: [{ path: "/tmp/g/frame-0.png", atMs: 0 }],
				durationMs: 3000,
				holdMs: 1000,
			} as never,
		});
		const behind = buildSceneDescription(noLookDoc([graphic(true)]));
		expect(behind.annotations[0]).toMatchObject({ behind: true });
		expect(behind.webcamEffect?.mode).toBe("matte");
		const front = buildSceneDescription(noLookDoc([graphic(false)]));
		expect(front.annotations[0]).not.toHaveProperty("behind");
		expect(front.webcamEffect).toBeUndefined();
	});

	it("draws a keycap, a PiP, an arrow, a blur and a text with their defaults", async () => {
		const common = {
			startMs: 1000,
			endMs: 3000,
			position: { x: 20, y: 20 },
			size: { width: 30, height: 20 },
			style: baseStyle,
		};
		const { annotations } = buildSceneDescription(
			noLookDoc([
				{
					...common,
					id: "key",
					type: "image",
					content: "data:image/png;base64,AAAA",
					space: "frame",
					annotationSource: "keycap",
					annotationGroup: "grp1",
					zIndex: 0,
				},
				{ ...common, id: "pip", type: "pip", content: "", pipData: DEFAULT_PIP_DATA, zIndex: 1 },
				{
					...common,
					id: "arrow",
					type: "figure",
					content: "",
					figureData: DEFAULT_FIGURE_DATA,
					zIndex: 2,
				},
				{
					...common,
					id: "blur",
					type: "blur",
					content: "",
					blurData: DEFAULT_BLUR_DATA,
					zIndex: 3,
				},
				{ ...common, id: "text", type: "text", content: "Hello", textContent: "Hello", zIndex: 4 },
			] as AxcutDocument["annotations"]),
		);
		expect(annotations).toHaveLength(5);
		await expect(JSON.stringify(pinById(annotations), null, "\t")).toMatchFileSnapshot(
			"./__snapshots__/scene-free-graphics.json",
		);
	});
});

// --- imported audio tracks (issue #350) ------------------------------------
describe("buildSceneDescription.audioTracks", () => {
	const audioAsset = makeAsset({
		id: "aud",
		kind: "audio",
		originalPath: "/music.mp3",
		durationSec: 30,
	});
	// A 10s span starting at raw 5s, playing the source from 2s in.
	const track = {
		id: "trk1",
		assetId: "aud",
		kind: "music" as const,
		startMs: 5000,
		endMs: 15_000,
		durationSec: 30,
		offsetMs: 2000,
		gainDb: -3,
		loop: false,
		fadeInMs: 0,
		fadeOutMs: 0,
		muted: false,
		label: "",
		origin: "user" as const,
	};

	it("maps a track to the mix list with its resolved path and window", () => {
		const doc = makeDoc({ assets: [audioAsset], audioTracks: [track] });
		expect(buildSceneDescription(doc).audioTracks).toEqual([
			{
				path: "/music.mp3",
				startSec: 5,
				gainDb: -3,
				trimStartSec: 2,
				// The span is 10s and the file has 28s left after the offset, so the
				// span is what runs out first.
				trimEndSec: 12,
				fadeInSec: 0,
				fadeOutSec: 0,
				kind: "music",
			},
		]);
	});

	it("tells the mixer which tracks are voice, so a voiceover is levelled and a bed is not", () => {
		// `mix_external_tracks` brings a voiceover to the loudness target like the recording's
		// own audio and leaves music at the level the user set; the kind is how it knows.
		const doc = makeDoc({
			assets: [audioAsset],
			audioTracks: [
				track,
				{ ...track, id: "vo1", kind: "voiceover" as const, startMs: 20_000, endMs: 25_000 },
			],
		});
		expect(buildSceneDescription(doc).audioTracks.map((entry) => entry.kind)).toEqual([
			"music",
			"voiceover",
		]);
	});

	it("caps the trim-out at the end of the file when the span outlasts it", () => {
		const doc = makeDoc({
			assets: [audioAsset],
			// A 40s span over a 30s file, offset 2s: only 28s of source exist.
			audioTracks: [{ ...track, endMs: 45_000 }],
		});
		expect(buildSceneDescription(doc).audioTracks[0]?.trimEndSec).toBe(30);
	});

	// ─── A cut under a voiceover ────────────────────────────────────────────────
	// Issue #560. A trim removes the moment it covers; the transcript pane strikes the
	// words said there through. If the mix played them anyway, shifted earlier, the red
	// would be a lie — so a voiceover is SLICED by the cuts. Music is not: a bed plays
	// through and ends early, deliberately, and has no words whose redness must be true.

	/** One 10s clip, cut over raw 4..6. */
	function cutDoc(tracks: Array<Omit<typeof track, "kind"> & { kind: "music" | "voiceover" }>) {
		return makeDoc({
			assets: [
				audioAsset,
				makeAsset({ id: "scr", kind: "video", originalPath: "/screen.mp4", durationSec: 10 }),
			],
			clips: [
				makeClip({
					id: "c1",
					assetId: "scr",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
				}),
			],
			timeline: {
				trimRanges: [
					{
						id: "t1",
						assetId: "scr",
						clipId: "c1",
						startSec: 4,
						endSec: 6,
						reason: "",
						origin: "user",
					},
				],
			},
			audioTracks: tracks,
		});
	}

	/** A voiceover over the whole 10s, reading its file from the head. */
	const voice = {
		...track,
		kind: "voiceover" as const,
		startMs: 0,
		endMs: 10_000,
		offsetMs: 0,
		gainDb: 0,
	};

	it("splits a voiceover at the cut, skipping exactly the seconds the film lost", () => {
		const entries = buildSceneDescription(cutDoc([voice])).audioTracks;
		expect(entries).toHaveLength(2);
		// Before the cut: raw 0..4 of the take, at output 0.
		expect(entries[0]).toMatchObject({ startSec: 0, trimStartSec: 0, trimEndSec: 4 });
		// After it: raw 6..10 of the take, at output 4 — the source jumps the two seconds
		// the cut took. Today's music path would instead play 0..8 and stop early.
		expect(entries[1]).toMatchObject({ startSec: 4, trimStartSec: 6, trimEndSec: 10 });
	});

	it("keeps the fades on the take's outer edges across a split", () => {
		const entries = buildSceneDescription(
			cutDoc([{ ...voice, fadeInMs: 500, fadeOutMs: 500 }]),
		).audioTracks;
		expect(entries.map((e) => [e.fadeInSec, e.fadeOutSec])).toEqual([
			[0.5, 0],
			[0, 0.5],
		]);
	});

	it("drops a voiceover buried inside a cut, and keeps one that hangs past the film", () => {
		expect(
			buildSceneDescription(cutDoc([{ ...voice, startMs: 4200, endMs: 5800 }])).audioTracks,
		).toEqual([]);
		// Raw time past the last clip is unfilmed, not removed: the narration plays on.
		const over = buildSceneDescription(
			cutDoc([{ ...voice, startMs: 10_000, endMs: 14_000 }]),
		).audioTracks;
		expect(over).toHaveLength(1);
		expect(over[0]).toMatchObject({ trimStartSec: 0, trimEndSec: 4 });
	});

	it("leaves a music bed under the same cut exactly as it was", () => {
		const entries = buildSceneDescription(cutDoc([{ ...voice, kind: "music" }])).audioTracks;
		// One contiguous entry, shortened at the tail by what the cut took — the behaviour
		// `VirtualPreview` and `mix_external_tracks` have always had for a bed.
		expect(entries).toEqual([
			{
				path: "/music.mp3",
				startSec: 0,
				gainDb: 0,
				trimStartSec: 0,
				trimEndSec: 8,
				fadeInSec: 0,
				fadeOutSec: 0,
				kind: "music",
			},
		]);
	});

	it("leaves a LOOPING voiceover on the music path, which step 6 will forbid outright", () => {
		// The window comes from the ASSET's duration, so the short file has to be there.
		const doc = cutDoc([{ ...voice, loop: true, endMs: 10_000 }]);
		const short = {
			...doc,
			assets: doc.assets.map((a) => (a.id === "aud" ? { ...a, durationSec: 3 } : a)),
		};
		const entries = buildSceneDescription(short).audioTracks;
		// Repeats, not slices: inventing semantics for a combination about to be banned
		// would be the worse answer.
		expect(entries.length).toBeGreaterThan(1);
		expect(entries.every((e) => e.trimStartSec === 0)).toBe(true);
	});

	it("drops a muted track from the mix list", () => {
		const doc = makeDoc({ assets: [audioAsset], audioTracks: [{ ...track, muted: true }] });
		expect(buildSceneDescription(doc).audioTracks).toEqual([]);
	});

	it("emits one entry per repeat for a looping track", () => {
		const doc = makeDoc({
			assets: [audioAsset],
			// 4s of source (offset 26 into a 30s file) under a 10s span → 3 repeats.
			audioTracks: [{ ...track, offsetMs: 26_000, loop: true, fadeInMs: 500, fadeOutMs: 500 }],
		});
		const entries = buildSceneDescription(doc).audioTracks;
		expect(entries.map((e) => [e.startSec, e.trimStartSec, e.trimEndSec])).toEqual([
			[5, 26, 30],
			[9, 26, 30],
			[13, 26, 28],
		]);
		// The fades belong to the track's edges, not to every repeat.
		expect(entries.map((e) => [e.fadeInSec, e.fadeOutSec])).toEqual([
			[0.5, 0],
			[0, 0],
			[0, 0.5],
		]);
	});

	it("projects the head onto the trim-compressed programme (issue #350)", () => {
		// A 10s screen clip with an interior cut removing raw [2,4] (2s). The audio track's
		// raw head is 5; on the compressed programme that is 3. Passing 5 through verbatim was
		// the bug — the track played 2s (the trim) late in the render while the preview, whose
		// playhead jumps the cut, had it on time.
		const screen = makeAsset({ id: "scr", originalPath: "/screen.mp4", durationSec: 10 });
		const doc = makeDoc({
			assets: [screen, audioAsset],
			clips: [
				makeClip({
					id: "c1",
					assetId: "scr",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
				}),
			],
			timeline: {
				trimRanges: [
					{ id: "t1", assetId: "scr", startSec: 2, endSec: 4, reason: "", origin: "user" },
				],
			},
			audioTracks: [track],
		});
		expect(buildSceneDescription(doc).audioTracks[0]?.startSec).toBeCloseTo(3, 6);
	});

	it("drops a track that sits entirely inside a trimmed stretch", () => {
		// The trim takes raw 4..8 out of the programme; a track living at raw 5..7
		// has nowhere left to play. It used to project both ends onto the cut and
		// then play its full raw length there — audible, and out of place, with
		// nothing on screen to account for it.
		const screen = makeAsset({ id: "scr", originalPath: "/screen.mp4", durationSec: 20 });
		const doc = makeDoc({
			assets: [screen, audioAsset],
			clips: [
				makeClip({
					id: "c1",
					assetId: "scr",
					sourceStartSec: 0,
					sourceEndSec: 20,
					timelineStartSec: 0,
					timelineEndSec: 20,
				}),
			],
			timeline: {
				trimRanges: [
					{ id: "t1", assetId: "scr", startSec: 4, endSec: 8, reason: "", origin: "user" },
				],
			},
			audioTracks: [{ ...track, startMs: 5000, endMs: 7000 }],
		});
		expect(buildSceneDescription(doc).audioTracks).toEqual([]);
	});

	it("shortens a track by the trim it crosses", () => {
		// Raw 2..12 with raw 4..8 cut is 6s of programme, not 10.
		const screen = makeAsset({ id: "scr", originalPath: "/screen.mp4", durationSec: 20 });
		const doc = makeDoc({
			assets: [screen, audioAsset],
			clips: [
				makeClip({
					id: "c1",
					assetId: "scr",
					sourceStartSec: 0,
					sourceEndSec: 20,
					timelineStartSec: 0,
					timelineEndSec: 20,
				}),
			],
			timeline: {
				trimRanges: [
					{ id: "t1", assetId: "scr", startSec: 4, endSec: 8, reason: "", origin: "user" },
				],
			},
			audioTracks: [{ ...track, startMs: 2000, endMs: 12_000, offsetMs: 0 }],
		});
		const [entry] = buildSceneDescription(doc).audioTracks;
		expect(entry.startSec).toBeCloseTo(2, 6);
		expect(entry.trimEndSec - entry.trimStartSec).toBeCloseTo(6, 6);
	});

	it("places a track after a speed region on the compressed clock", () => {
		// The programme is time-stretched before the tracks are mixed onto it
		// (`stretch_clip_pcm_by_speed` then `mix_external_tracks`), so raw 12 with
		// raw 4..8 at 2x is output 10. Blind to speed the track landed at 12 —
		// two seconds late, and later still the more the video is sped up.
		const screen = makeAsset({ id: "scr", originalPath: "/screen.mp4", durationSec: 20 });
		const doc = makeDoc({
			assets: [screen, audioAsset],
			clips: [
				makeClip({
					id: "c1",
					assetId: "scr",
					sourceStartSec: 0,
					sourceEndSec: 20,
					timelineStartSec: 0,
					timelineEndSec: 20,
				}),
			],
			legacyEditor: { speedRegions: [{ id: "s1", startMs: 4000, endMs: 8000, speed: 2 }] },
			audioTracks: [{ ...track, startMs: 12_000, endMs: 16_000, offsetMs: 0 }],
		});
		const [entry] = buildSceneDescription(doc).audioTracks;
		expect(entry.startSec).toBeCloseTo(10, 6);
		// ...and the track itself is NOT stretched: 4 raw seconds of audio stay 4
		// seconds of source, whatever the video under it is doing.
		expect(entry.trimEndSec - entry.trimStartSec).toBeCloseTo(4, 6);
	});

	it("does not shorten a track just because the video under it is sped up", () => {
		// A speed region compresses the programme; it does not delete anything. The
		// track still holds all its audio and still plays at 1x, so a 4s voiceover
		// under a 2x region is still 4s of narration — measuring its length on the
		// compressed clock silently cut it in half.
		const screen = makeAsset({ id: "scr", originalPath: "/screen.mp4", durationSec: 20 });
		const doc = makeDoc({
			assets: [screen, audioAsset],
			clips: [
				makeClip({
					id: "c1",
					assetId: "scr",
					sourceStartSec: 0,
					sourceEndSec: 20,
					timelineStartSec: 0,
					timelineEndSec: 20,
				}),
			],
			legacyEditor: { speedRegions: [{ id: "s1", startMs: 2000, endMs: 10_000, speed: 2 }] },
			audioTracks: [{ ...track, startMs: 4000, endMs: 8000, offsetMs: 0 }],
		});
		const [entry] = buildSceneDescription(doc).audioTracks;
		expect(entry.trimEndSec - entry.trimStartSec).toBeCloseTo(4, 6);
		// Its head still moves onto the compressed clock: raw 4 is 1s into a 2x
		// stretch that began at raw 2, so output 3.
		expect(entry.startSec).toBeCloseTo(3, 6);
	});

	it("drops a track whose asset has no resolvable path", () => {
		const doc = makeDoc({ assets: [], audioTracks: [track] });
		expect(buildSceneDescription(doc).audioTracks).toEqual([]);
	});

	it("is empty for a project with no imported audio", () => {
		const doc = makeDoc({ assets: [makeAsset({ id: "a", originalPath: "/a.mp4" })] });
		expect(buildSceneDescription(doc).audioTracks).toEqual([]);
	});
});

// --- shaderEffects -------------------------------------------------------------

describe("buildSceneDescription.shaderEffects", () => {
	const code = "fn effect(uv: vec2<f32>) -> vec4<f32> { return frame(uv); }";
	const effect = {
		id: "fx1",
		name: "Tint",
		description: "",
		contract: 1,
		code,
		origin: "agent" as const,
		params: [
			{ type: "number" as const, name: "level", label: "", default: 1, min: 0, max: 2 },
			{ type: "color" as const, name: "tint", label: "", default: "#000000" },
			{ type: "toggle" as const, name: "on", label: "", default: false },
		],
	};

	it("is omitted when there are none", () => {
		expect(buildSceneDescription(makeDoc()).shaderEffects).toBeUndefined();
	});

	// A trim inside the region cuts it in two fragments on the source clock, but it stays one
	// pill: both fragments carry the pill's span on the programme clock, which the trim shortened.
	it("gives every fragment the whole pill on the programme clock, and every value", () => {
		const doc = makeDoc({
			assets: [makeAsset({ id: "a", originalPath: "/a.mp4" })],
			clips: [
				makeClip({
					id: "c1",
					assetId: "a",
					sourceStartSec: 0,
					sourceEndSec: 10,
					timelineStartSec: 0,
					timelineEndSec: 10,
				}),
			],
			timeline: {
				trimRanges: [
					{ id: "t1", assetId: "a", startSec: 2, endSec: 4, reason: "", origin: "user" },
				],
			},
			shaderEffects: [effect],
			shaderEffectRanges: [
				{
					id: "fxr1",
					startMs: 1000,
					endMs: 6000,
					effectId: "fx1",
					values: { tint: "#ff0000", on: true },
					target: "text",
				},
			],
		});
		const { shaderEffects } = buildSceneDescription(doc);
		expect(shaderEffects?.map((e) => [e.startSec, e.endSec, e.clipIndex])).toEqual([
			[1, 2, 0],
			[4, 6, 1],
		]);
		for (const fragment of shaderEffects ?? []) {
			expect(fragment).toMatchObject({
				programmeStartSec: 1,
				programmeEndSec: 4,
				target: "text",
				contract: 1,
				code,
				params: [
					{ name: "level", type: "number" },
					{ name: "tint", type: "color" },
					{ name: "on", type: "toggle" },
				],
				values: { level: 1, tint: [1, 0, 0, 1], on: 1 },
			});
		}
	});

	it("drops a region whose definition is gone", () => {
		const doc = makeDoc({
			shaderEffectRanges: [
				{
					id: "fxr1",
					startMs: 0,
					endMs: 1000,
					effectId: "fx_gone",
					values: {},
					target: "image",
				},
			],
		});
		expect(buildSceneDescription(doc).shaderEffects).toBeUndefined();
	});
});

describe("buildSceneDescription clip rotations", () => {
	const clipOf = (assetId: string, id = "c1") =>
		makeClip({
			id,
			assetId,
			sourceStartSec: 0,
			sourceEndSec: 10,
			timelineStartSec: 0,
			timelineEndSec: 10,
		});
	const camera = { sourcePath: "/cam.mov", startMs: 0, offsetMs: 0, visible: true };

	it("sends the camera file's turn as webcamRotation", () => {
		const asset = makeAsset({
			id: "a",
			originalPath: "/screen.mp4",
			cameraTrack: { ...camera, width: 1080, height: 1920, rotation: 90 },
		});
		const doc = makeDoc({ assets: [asset], clips: [clipOf("a")] });
		const scene = buildSceneDescription(doc);
		expect(scene.clips[0].webcamRotation).toBe(90);
		expect(scene.clips[0]).not.toHaveProperty("screenRotation");
		expect(buildNativeClipList(doc)[0]).toMatchObject({ webcamRotation: 90 });
	});

	it("sends a take's own turn as screenRotation: a camera-only take goes through the screen path", () => {
		const head = makeAsset({
			id: "h",
			originalPath: "/recording-3.mov",
			face: { x: 0.5, y: 0.3 },
			video: { codec: "hevc", width: 1080, height: 1920, fps: 30, rotation: 270 },
		});
		const doc = makeDoc({ assets: [head], clips: [clipOf("h")] });
		const scene = buildSceneDescription(doc);
		expect(scene.clips[0].screenRotation).toBe(270);
		expect(scene.clips[0]).not.toHaveProperty("webcamRotation");
		expect(buildNativeClipList(doc)[0]).toMatchObject({ screenRotation: 270 });
	});

	it("leaves both keys out at 0, as every scene written before them", () => {
		const asset = makeAsset({
			id: "a",
			originalPath: "/screen.mp4",
			cameraTrack: { ...camera, width: 1920, height: 1080 },
			video: { codec: "h264", width: 2560, height: 1440, fps: 60 },
		});
		const doc = makeDoc({ assets: [asset], clips: [clipOf("a")] });
		for (const clip of [buildSceneDescription(doc).clips[0], buildNativeClipList(doc)[0]]) {
			expect(clip).not.toHaveProperty("webcamRotation");
			expect(clip).not.toHaveProperty("screenRotation");
		}
		expect(JSON.stringify(buildSceneDescription(doc).clips)).not.toContain("Rotation");
	});

	it("keeps each clip's own turns when two takes come from two cameras", () => {
		const a = makeAsset({
			id: "a",
			originalPath: "/a.mp4",
			cameraTrack: { ...camera, rotation: 90 },
		});
		const b = makeAsset({
			id: "b",
			originalPath: "/b.mp4",
			cameraTrack: { ...camera, sourcePath: "/cam-b.mov", rotation: 180 },
		});
		const clips = [
			clipOf("a", "c1"),
			{ ...clipOf("b", "c2"), timelineStartSec: 10, timelineEndSec: 20 },
		];
		const scene = buildSceneDescription(makeDoc({ assets: [a, b], clips }));
		expect(scene.clips.map((c) => c.webcamRotation)).toEqual([90, 180]);
	});
});

describe("buildSceneDescription camera zoom lane", () => {
	const camTrack = { sourcePath: "/cam.mp4", startMs: 0, offsetMs: 0, visible: true };
	const clipOf = (assetId: string) =>
		makeClip({
			id: "c1",
			assetId,
			sourceStartSec: 0,
			sourceEndSec: 10,
			timelineStartSec: 0,
			timelineEndSec: 10,
		});
	const zoom = (id: string, extra: Partial<AxcutZoomRegion> = {}) =>
		makeZoom({ id, startMs: 1000, endMs: 3000, depth: 3, focus: { cx: 0.3, cy: 0.4 }, ...extra });

	it("projects camera zooms into cameraZoomRegions for a screen take with its camera", () => {
		const asset = makeAsset({
			id: "a",
			originalPath: "/screen.mp4",
			cameraTrack: camTrack,
			faceTrack: [
				{ t: 0, x: 0.4, y: 0.3 },
				{ t: 2, x: 0.5, y: 0.35 },
			],
		});
		const scene = buildSceneDescription(
			makeDoc({
				assets: [asset],
				clips: [clipOf("a")],
				zoomRanges: [zoom("s")],
				cameraZoomRanges: [
					zoom("cz", { focusMode: "auto" }),
					zoom("cm", { focusMode: "manual", depth: 6 }),
				],
			}),
		);
		expect(scene.zoomRegions.map((r) => r.id)).toEqual(["s"]);
		expect(scene.cameraZoomRegions).toHaveLength(2);
		const [auto, manual] = scene.cameraZoomRegions;
		expect(auto).toMatchObject({
			startSec: 1,
			endSec: 3,
			scale: ZOOM_DEPTH_SCALES[3],
			focusMode: "face",
			rotation: null,
			clipIndex: 0,
		});
		expect(manual).toMatchObject({ focusMode: "manual", focusX: 0.3, focusY: 0.4 });
		expect(manual.scale).toBeLessThanOrEqual(5);
		expect(scene.clips[0].faceTrack).toEqual([
			[0, 0.4, 0.3],
			[2, 0.5, 0.35],
		]);
	});

	it("falls back to the single face point, then to nothing", () => {
		const withFace = makeAsset({ id: "a", originalPath: "/a.mp4", face: { x: 0.6, y: 0.2 } });
		const bare = makeAsset({ id: "b", originalPath: "/b.mp4", faceTrack: null });
		const mk = (a: AxcutAsset) =>
			buildSceneDescription(makeDoc({ assets: [a], clips: [clipOf(a.id)] })).clips[0].faceTrack;
		expect(mk(withFace)).toEqual([[0, 0.6, 0.2]]);
		expect(mk(bare)).toEqual([]);
	});

	it("a talking head's camera zoom zooms its own picture, following the face", () => {
		const head = makeAsset({
			id: "h",
			originalPath: "/h.mp4",
			face: { x: 0.5, y: 0.3 },
			faceTrack: [{ t: 0, x: 0.5, y: 0.3 }],
		});
		const scene = buildSceneDescription(
			makeDoc({
				assets: [head],
				clips: [clipOf("h")],
				cameraZoomRanges: [zoom("cz", { focusMode: "auto" })],
			}),
		);
		expect(scene.cameraZoomRegions).toEqual([]);
		expect(scene.zoomRegions).toHaveLength(1);
		expect(scene.zoomRegions[0]).toMatchObject({ id: "cz", focusMode: "face", rotation: null });
		expect(scene.clips[0].faceTrack).toEqual([[0, 0.5, 0.3]]);
	});

	it("a screen zoom over a talking head is dropped", () => {
		const head = makeAsset({ id: "h", originalPath: "/h.mp4", face: null });
		const scene = buildSceneDescription(
			makeDoc({ assets: [head], clips: [clipOf("h")], zoomRanges: [zoom("s")] }),
		);
		expect(scene.zoomRegions).toEqual([]);
	});

	it("a migrated talking head renders the zooms it had", () => {
		// Before the split this zoom sat in `zoomRanges` and became a scene zoom region.
		const head = makeAsset({ id: "h", originalPath: "/h.mp4", face: { x: 0.5, y: 0.3 } });
		const z = zoom("z", { focusMode: "manual" });
		const clips = [clipOf("h")];
		const before = buildSceneDescription(
			makeDoc({ assets: [head], clips, zoomRanges: [z] }),
		).zoomRegions;
		const after = buildSceneDescription(
			makeDoc({ assets: [head], clips, cameraZoomRanges: [z] }),
		).zoomRegions;
		expect(after).toHaveLength(1);
		// Over a talking head the screen lane drops it; the camera lane is what renders it.
		expect(before).toEqual([]);
		expect(after[0].scale).toBe(ZOOM_DEPTH_SCALES[3]);
		expect([after[0].startSec, after[0].endSec]).toEqual([1, 3]);
		expect([after[0].focusX, after[0].focusY]).toEqual([0.3, 0.4]);
		expect(after[0].focusMode).toBe("manual");
	});

	it("a legacy talking-head zoom (focusMode unset) keeps its hand-placed point through the split", () => {
		const head = makeAsset({ id: "h", originalPath: "/h.mp4", face: { x: 0.5, y: 0.3 } });
		const legacy = makeDoc({
			assets: [head],
			clips: [clipOf("h")],
			zoomRanges: [
				zoom("z", { rotationPreset: "left", hideCursor: true } as Partial<AxcutZoomRegion>),
			],
		});
		const { cameraZoomRanges: _drop, ...raw } = legacy as unknown as Record<string, unknown>;
		const migrated = splitZoomsIntoCameraLane(raw) as unknown as AxcutDocument;
		expect(migrated.zoomRanges).toEqual([]);
		const [r] = buildSceneDescription(migrated).zoomRegions;
		expect(r.scale).toBe(ZOOM_DEPTH_SCALES[3]);
		expect([r.startSec, r.endSec]).toEqual([1, 3]);
		// Unset, as it was in `zoomRanges`: the old pin semantics, not "manual".
		expect(r.focusMode).toBeNull();
		expect([r.focusX, r.focusY]).toEqual([0.3, 0.4]);
		expect(r.rotation).toBe("left");
		expect(r.hideCursor).toBe(true);
	});

	it("an Auto camera-layer zoom falls back on the upper middle, never on its stored point", () => {
		// A screen take with its camera and no face track: Auto closes in on [0.5, 0.4], as the full
		// camera did before the split, whatever point (often a click) the zoom carries.
		const asset = makeAsset({ id: "a", originalPath: "/screen.mp4", cameraTrack: camTrack });
		const scene = buildSceneDescription(
			makeDoc({
				assets: [asset],
				clips: [clipOf("a")],
				cameraZoomRanges: [
					zoom("auto", { focusMode: "auto", focus: { cx: 0.9, cy: 0.1 } }),
					zoom("unset", { startMs: 4000, endMs: 6000, focus: { cx: 0.9, cy: 0.1 } }),
				],
			}),
		);
		expect(scene.clips[0].faceTrack).toEqual([]);
		const [auto, unset] = scene.cameraZoomRegions;
		expect(auto).toMatchObject({ focusMode: "face", focusX: 0.5, focusY: 0.4 });
		// Unset on the camera layer is manual, on its own point.
		expect(unset).toMatchObject({ focusMode: "manual", focusX: 0.9, focusY: 0.1 });
	});

	it("an Auto talking-head zoom follows the face from its own point", () => {
		const head = makeAsset({ id: "h", originalPath: "/h.mp4", face: null });
		const [r] = buildSceneDescription(
			makeDoc({
				assets: [head],
				clips: [clipOf("h")],
				cameraZoomRanges: [zoom("cz", { focusMode: "auto", focus: { cx: 0.6, cy: 0.3 } })],
			}),
		).zoomRegions;
		expect(r).toMatchObject({ focusMode: "face", focusX: 0.6, focusY: 0.3 });
	});
});

// Emphasis (part 3): the lockups join the captions in the scene, and a Key word in line is a run.
describe("buildSceneDescription.captions with emphasis", () => {
	type Doc = ReturnType<typeof emphasisDocument>;
	const annotationsOf = (doc: Doc) => buildSceneDescription(doc).annotations;
	const ofEntry = (doc: Doc, id = "emph_1") =>
		annotationsOf(doc).filter((a) => a.id.startsWith(`emph-asset_1-${id}-`));
	const BOX = [emphasisEntry("emph_1", "w3", "w4", "box")];
	const trimmed = (doc: Doc): Doc => trimmedAt(doc, 0.9, 1.0);
	/** Without the generated ids, so two builds of the same document compare. */
	const pinned = (doc: Doc) => annotationsOf(doc).map((a, i) => ({ ...a, id: i }));

	/** The same document with a trim through the middle of the lockup (0.9 to 1.0 s). */
	const trimmedAt = (doc: Doc, startSec: number, endSec: number): Doc => ({
		...doc,
		timeline: {
			...doc.timeline,
			trimRanges: [
				{
					id: "t1",
					assetId: "asset_1",
					startSec,
					endSec,
					reason: "",
					origin: "user" as const,
				},
			],
		},
	});

	it("draws a kept box as lockup regions above every caption, in the look's face, and steps the line aside", () => {
		const annotations = annotationsOf(emphasisDocument({ entries: BOX }));
		const big = annotations.find((a) => a.id === "emph-asset_1-emph_1-big-0");
		expect(big?.text?.fontFamily).toBe("Geologica Black");
		expect((big?.text as { fx?: object } | undefined)?.fx).toHaveProperty("linePlate");
		const captionZ = annotations.filter((a) => a.id.startsWith("caption-")).map((a) => a.zIndex);
		expect(big?.zIndex).toBeGreaterThan(Math.max(...captionZ));
		expect(annotations.some((a) => a.text?.content === "ΦΤΑΙΕΙ ΤΟ ΠΡΩΤΟ")).toBe(false);
	});

	it("is Task 1's output when nothing is drawn: a suggestion, no look, or no entry", () => {
		const plain = pinned(emphasisDocument());
		const suggested = emphasisDocument({
			entries: [emphasisEntry("emph_1", "w3", "w4", "box", { suggested: true })],
		});
		expect(pinned(suggested)).toEqual(plain);
		const noLook = pinned(emphasisDocument({ look: null }));
		expect(pinned(emphasisDocument({ look: null, entries: BOX }))).toEqual(noLook);
		for (const a of annotationsOf(emphasisDocument({ look: null, entries: BOX }))) {
			expect(a.text).not.toHaveProperty("blend");
		}
	});

	it("sends the difference blend of a kept Invert, and only of that", () => {
		const doc = withLookEmphasis(
			emphasisDocument({ entries: [emphasisEntry("emph_1", "w8", "w8", "invert")] }),
			{ kinds: ["box", "capitals", "invert", "counter"] },
		);
		const invert = ofEntry(doc);
		expect(invert.length).toBeGreaterThan(0);
		expect(invert.some((a) => a.text?.blend === "difference")).toBe(true);
		for (const a of annotationsOf(doc).filter((a) => !a.id.startsWith("emph-"))) {
			expect(a.text).not.toHaveProperty("blend");
		}
	});

	it("sends the serif of a Serif word, with its fallback", () => {
		const doc = emphasisDocument({
			look: "editorial",
			entries: [emphasisEntry("emph_1", "w8", "w8", "serif-word")],
		});
		const serif = ofEntry(doc).find((a) => a.text?.fontFamily === "Baskerville Bold Italic");
		expect(serif?.text?.fontFallback).toBe("LT Remark Black Italic");
	});

	it("sends a Key word in line as a run that carries its fallback", () => {
		const doc = emphasisDocument({
			look: "editorial",
			entries: [emphasisEntry("emph_1", "w8", "w8", "key-word")],
		});
		const marked = annotationsOf(doc).find((a) => a.text?.content.includes("αλγόριθμος"));
		expect((marked?.text as { runs?: object[] } | undefined)?.runs).toEqual([
			{
				start: 2,
				len: 10,
				color: "#FF7A1A",
				fontFamily: "Baskerville Bold Italic",
				sizeMul: 1.18,
				fontFallback: "LT Remark Black Italic",
			},
		]);
	});

	it("cuts each element at a trim through the lockup: one entrance, one exit", () => {
		const doc = trimmed(emphasisDocument({ entries: BOX }));
		// The first piece keeps the region's id; the projection gives the next one a fresh id.
		const pieces = annotationsOf(doc).filter((a) => a.text?.content === "ΠΡΩΤΟ ΚΑΡΕ");
		expect(pieces).toHaveLength(2);
		expect(pieces[0].id).toBe("emph-asset_1-emph_1-big-0");
		expect(pieces[0].text?.animationOutMs).toBe(0);
		expect(pieces[0].text?.animationMs).toBeGreaterThan(0);
		expect(pieces[1].text?.animationMs).toBe(0);
		expect(pieces[1].text?.animationOutMs).toBeGreaterThan(0);
	});

	it("gives the steps of a counter one id, and only the last an animation length", () => {
		const doc = emphasisDocument({ entries: [emphasisEntry("emph_1", "w10", "w11", "counter")] });
		const steps = annotationsOf(doc).filter((a) => a.id === "emph-asset_1-emph_1-count-0");
		expect(steps.length).toBeGreaterThan(2);
		expect(steps.filter((a) => a.text?.animationMs !== undefined)).toEqual([
			steps[steps.length - 1],
		]);
		// A trim through the counter: the projection's own pieces have fresh ids, the steps of the
		// first keep the shared one.
		const cut = annotationsOf(trimmedAt(doc, 10.4, 10.5)).filter((a) =>
			a.text?.content.endsWith("ΠΕΛΑΤΕΣ"),
		);
		expect(cut.some((a) => a.id !== "emph-asset_1-emph_1-count-0")).toBe(true);
		for (const a of cut) {
			expect(a.id === "emph-asset_1-emph_1-count-0" || a.id.startsWith("ann_")).toBe(true);
		}
	});
});

// Speech graphics (part 4): they join the captions' regions, but not behind the captions switch.
describe("buildSceneDescription.captions with speech graphics", () => {
	type Doc = ReturnType<typeof graphicsDocument>;
	const annotationsOf = (doc: Doc) => buildSceneDescription(doc).annotations;
	const graphicsOf = (doc: Doc) => annotationsOf(doc).filter((a) => a.id.startsWith("sg-"));
	const captionText = (doc: Doc) =>
		annotationsOf(doc)
			.filter((a) => a.id.startsWith("caption-"))
			.map((a) => a.text?.content ?? "")
			.join(" ");
	const PILL = [graphic("sg_1", "w1", "w3", "pill", { text: "ΚΕΙΜΕΝΟ" })];

	it("draws a Pill as a text annotation with the line plate, at the Pill's place in the frame", () => {
		const [pill] = graphicsOf(graphicsDocument({ graphics: PILL }));
		expect(pill.text?.content).toBe("ΚΕΙΜΕΝΟ");
		expect(pill.space).toBe("frame");
		expect((pill.text as { fx?: object }).fx).toHaveProperty("linePlate");
		expect(((pill.y ?? 0) + (pill.h ?? 0) / 2) * 100).toBeCloseTo(71.09, 0);
	});

	it("keeps the graphics with the captions switched off, and draws no caption", () => {
		const doc = graphicsDocument({
			graphics: PILL,
			extra: (d) => ({
				...d,
				legacyEditor: { ...d.legacyEditor, captions: { enabled: false, lineRules: "plugin" } },
			}),
		});
		expect(graphicsOf(doc).length).toBeGreaterThan(0);
		expect(annotationsOf(doc).some((a) => a.id.startsWith("caption-"))).toBe(false);
	});

	it("draws no graphic for a project with no look, and changes nothing else", () => {
		const doc = graphicsDocument({ look: null, graphics: PILL });
		expect(graphicsOf(doc)).toEqual([]);
		const strip = (d: Doc) => annotationsOf(d).map(({ id: _id, ...rest }) => rest);
		expect(strip(doc)).toEqual(strip(graphicsDocument({ look: null })));
	});

	it("a Title's own words step aside from the cue, a Pill leaves the cue whole", () => {
		const title = graphicsDocument({
			graphics: [graphic("sg_1", "w4", "w5", "title", { text: "T" })],
		});
		expect(captionText(title)).not.toContain("ΚΑΡΕ");
		expect(captionText(title)).not.toContain("ΚΑΙ");
		expect(captionText(title)).toContain("ΟΧΙ");
		const pill = graphicsDocument({
			graphics: [graphic("sg_1", "w4", "w5", "pill", { text: "P" })],
		});
		expect(captionText(pill)).toContain("ΚΑΡΕ ΚΑΙ");
	});

	it("cuts a Steps list at a trim: a region id per ruler piece, entrance first, exit last", () => {
		const doc = graphicsDocument({
			graphics: [
				graphic("sg_1", "w1", "w10", "steps", { text: "Steps" }, [
					{ wordId: "w1", text: "A" },
					{ wordId: "w3", text: "B" },
					{ wordId: "w9", text: "C" },
				]),
			],
			extra: (d) => ({
				...d,
				timeline: {
					...d.timeline,
					trimRanges: [
						{
							id: "t1",
							assetId: "asset_1",
							startSec: 5,
							endSec: 8,
							reason: "",
							origin: "user" as const,
						},
					],
				},
			}),
		});
		// The projection's own pieces carry fresh `ann_` ids, so the card is every text but a caption.
		const cards = annotationsOf(doc)
			.filter((a) => a.kind === "text" && !a.id.startsWith("caption-"))
			.sort((x, y) => x.startSec - y.startSec);
		expect(cards.length).toBeGreaterThan(1);
		// The row that runs across the trim is cut by the projection: its second piece has a fresh id.
		expect(cards.some((a) => a.startSec >= 8 && a.id.startsWith("ann_"))).toBe(true);
		const first = cards[0];
		const last = cards[cards.length - 1];
		expect(first.text?.animationMs).toBeGreaterThan(0);
		expect(last.text?.animationOutMs).toBeGreaterThan(0);
		for (const mid of cards.slice(1, -1)) expect(mid.text?.animationMs ?? 0).toBe(0);
		for (const mid of cards.slice(0, -1)) expect(mid.text?.animationOutMs ?? 0).toBe(0);
	});
});
