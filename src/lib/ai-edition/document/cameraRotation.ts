/**
 * A camera turned on its side: the rotation a media file's picture needs to be upright.
 *
 * It is a fact about ONE FILE, not a look (mirror is a look; two takes from two cameras need two
 * values, and a look would follow a clip that is split or reordered onto the wrong file). So it is
 * stored on the picture it belongs to:
 *
 * - `"camera"`: `asset.cameraTrack.rotation`, the separate camera file beside a screen take;
 * - `"main"`: `asset.video.rotation`, the take's own picture, turned only for a take that is
 *   itself the camera (a screen take's picture is never turned: `withCameraRotation` refuses it). A take that is itself the camera
 *   (`mainTakeIsCamera`) is drawn through the SCREEN path, so its turn reaches the compositor as
 *   `screenRotation`, not `webcamRotation` (`clipRotations`).
 *
 * The convention that keeps every other reader of the document untouched: the stored `width` and
 * `height` of a picture (`cameraTrack.width/height`, `video.width/height`) mean the picture AS
 * SHOWN, upright. `rotation` is the extra clockwise quarter turn from the file to that picture, so
 * a file turned 90 stores its size swapped. `withCameraRotation` is the one writer, and it changes
 * the two together, which is also why it needs no file size: the new size is the stored one,
 * turned by the CHANGE of rotation.
 *
 * Everything the user authors on a picture (the camera crop and its pans, the cut of a camera
 * take, a camera zoom's focus, `face`, `faceTrack`) is then in upright space, and a change of
 * rotation reinterprets all of it: what is hand-placed is put back, the eye line (`face`) is
 * turned with the picture until it is looked for again, and what a look computed (`faceTrack`) is
 * dropped to be recomputed.
 *
 * No schema-version bump: the field is optional and absent for 0, so an older document loads
 * unchanged and an older build drops the key on save.
 */

import { DEFAULT_CROP_REGION } from "@/components/video-editor/types";
import type { AxcutAsset, AxcutDocument, AxcutZoomRegion } from "../schema";
import {
	type EditorSettingsPatch,
	type EditorSettingsSnapshot,
	getClipEditorSettings,
	getEditorSettings,
	panOfCropRegion,
	patchEditorSettings,
} from "../store/editorSettings";
import { clipOfRegion, mainTakeIsCamera } from "./cameraTake";
import { cameraZoomDefaultFocus } from "./cameraZooms";

/** Clockwise quarter turns from a file's own picture to the upright one. */
export type QuarterTurns = 0 | 90 | 180 | 270;

/** Which picture of an asset: its camera file, or the take's own picture. */
export type CameraPicture = "camera" | "main";

/** `size` after a turn: the sides swap for a quarter turn either way, a half turn keeps them. */
export function turnedSize(
	size: { width: number; height: number },
	rotation: QuarterTurns,
): { width: number; height: number } {
	return rotation === 90 || rotation === 270
		? { width: size.height, height: size.width }
		: { width: size.width, height: size.height };
}

/**
 * The picture of `asset` that a "Rotate camera" control turns: a take that is its own camera turns
 * its own picture (`"main"`), a screen take its camera file (`"camera"`). Null where there is no
 * camera picture to turn (a screen take with no camera, audio): the control is not offered. A
 * screen take's own picture is never one (`withCameraRotation` refuses it).
 */
export function turnablePicture(asset: AxcutAsset | null | undefined): CameraPicture | null {
	if (!asset || asset.kind !== "video") return null;
	if (mainTakeIsCamera(asset)) return "main";
	return asset.cameraTrack ? "camera" : null;
}

/** The turn stored for one picture of an asset, 0 where nothing is. */
export function rotationOfPicture(asset: AxcutAsset, picture: CameraPicture): QuarterTurns {
	return (picture === "camera" ? asset.cameraTrack?.rotation : asset.video?.rotation) ?? 0;
}

/**
 * What a clip of `asset` tells the compositor about its two decoded pictures: the camera file's
 * turn (`webcamRotation`) and the take's own (`screenRotation`), each left out when it is 0.
 */
export function clipRotations(asset: AxcutAsset | undefined): {
	webcamRotation?: QuarterTurns;
	screenRotation?: QuarterTurns;
} {
	if (!asset) return {};
	const webcam = rotationOfPicture(asset, "camera");
	const screen = rotationOfPicture(asset, "main");
	return {
		...(webcam ? { webcamRotation: webcam } : {}),
		...(screen ? { screenRotation: screen } : {}),
	};
}

type Face = NonNullable<AxcutAsset["face"]>;

/**
 * The eye line of a take (`face`, 0-1 from the top left of its upright picture) after that picture
 * turns by `delta` clockwise: 90 takes (x, y) to (1 - y, x), 180 to (1 - x, 1 - y), 270 to
 * (y, 1 - x). `h` is the face's height over the picture's: a half turn keeps it; a quarter turn
 * makes the picture's old width its height, so `h` is rescaled to keep the face's size in pixels
 * (a face is about as wide as it is tall, the best guess with no width stored), which also makes
 * a turn and its way back give the same `h`. With the picture's size unknown, `h` is dropped and
 * readers fall back to a usual face height.
 *
 * `size` is the picture's upright size BEFORE the turn.
 */
export function turnedFace(
	face: Face,
	delta: QuarterTurns,
	size: { width: number; height: number },
): Face {
	const { x, y, h } = face;
	if (delta === 0) return face;
	if (delta === 180) return { x: 1 - x, y: 1 - y, ...(h !== undefined ? { h } : {}) };
	const point = delta === 90 ? { x: 1 - y, y: x } : { x: y, y: 1 - x };
	if (h === undefined || !(size.width > 0 && size.height > 0)) return point;
	// The new height is the old width. A face never taller than the picture (where it is clamped,
	// the way back no longer restores the old `h` exactly).
	return { ...point, h: Math.min(1, (h * size.height) / size.width) };
}

/** `asset` with one picture turned to `rotation`, its stored size turned by `delta` with it. */
function turnedAsset(
	asset: AxcutAsset,
	picture: CameraPicture,
	rotation: QuarterTurns,
	delta: QuarterTurns,
): AxcutAsset {
	// The face-follow cache is in the old picture's space; it is recomputed in the background.
	const { faceTrack: _faceTrack, ...rest } = asset;
	if (picture === "camera" && asset.cameraTrack) {
		const { rotation: _old, ...track } = asset.cameraTrack;
		// A size not probed yet stays unknown: the backfill stamps it turned (`rotation` is here).
		const size =
			track.width && track.height
				? turnedSize({ width: track.width, height: track.height }, delta)
				: {};
		return {
			...rest,
			cameraTrack: { ...track, ...size, ...(rotation ? { rotation } : {}) },
		};
	}
	const { rotation: _old, ...video } = asset.video ?? {
		codec: "unknown",
		width: 0,
		height: 0,
		fps: 0,
	};
	// `face` is the eye line in this picture, so it turns with it, and stays what it was otherwise:
	// null (looked, none there) stays null and absent stays absent, since `face !== undefined` is
	// what marks a take as a camera take. The background look then writes the face it finds over it.
	return {
		...rest,
		...(asset.face ? { face: turnedFace(asset.face, delta, video) } : {}),
		video: {
			...video,
			// 0 x 0 (not probed yet) turns into itself.
			...turnedSize({ width: video.width, height: video.height }, delta),
			...(rotation ? { rotation } : {}),
		},
	};
}

type CropBox = { x: number; y: number; width: number; height: number };
const isWholeCrop = (crop: CropBox) =>
	crop.x === 0 && crop.y === 0 && crop.width === 1 && crop.height === 1;

/**
 * What is framed by hand on a picture, as the editor's settings store it: the key a look keeps it
 * under, what "not framed" is, and how to tell that from the settings as they read back.
 */
interface Framing {
	home: () => unknown;
	isHome: (settings: EditorSettingsSnapshot) => boolean;
}

const FRAMING: Record<string, Framing> = {
	// The camera crop, its pan (kept across zoom levels, so a pan can outlive a whole-frame crop) and
	// the cut of the camera while the crop is the whole frame.
	webcamCropRegion: {
		home: () => ({ ...DEFAULT_CROP_REGION }),
		isHome: (settings) => isWholeCrop(settings.webcamCropRegion),
	},
	webcamCropPan: {
		home: () => panOfCropRegion(DEFAULT_CROP_REGION),
		isHome: (settings) => {
			const centred = panOfCropRegion(DEFAULT_CROP_REGION);
			return settings.webcamCropPan.x === centred.x && settings.webcamCropPan.y === centred.y;
		},
	},
	webcamCoverPan: { home: () => null, isHome: (settings) => settings.webcamCoverPan === null },
	// The cut of a take that is its own camera (`framePositionTarget`).
	fillPosition: { home: () => null, isHome: (settings) => settings.fillPosition === null },
};

const CAMERA_FRAMING = ["webcamCropRegion", "webcamCropPan", "webcamCoverPan"] as const;
const MAIN_FRAMING = ["fillPosition"] as const;

/**
 * Puts back, on every clip of `assetId`, what was framed by hand on the picture that just turned.
 *
 * Where each lives decides how it is reset. The camera crop, its pans and the cut of a camera take
 * are looks (`SEGMENT_LOOK_KEYS`): the project's own value, which every clip without a look of its
 * own inherits (a project of one clip keeps what its controls write there), and a clip's look,
 * which is where a control writes once there is more than one clip.
 *
 * - The project's value is another camera's too, unless every clip on the timeline is this asset's:
 *   then it was framed for this picture alone, and a clip added or split off it later would inherit
 *   a framing that no longer means anything. In that case it is reset too; otherwise it is left.
 * - Each clip of this asset is then reset to what it SEES. A clip stores only where it differs from
 *   the project (`patchClipLook`'s rule), so a clip's own value goes when the project's is the
 *   default, and a look that says "default" takes its place when it is not. A clip with nothing to
 *   reset is not touched.
 *
 * `main` also puts back the clip's own crop (the Edit Clip dialog's), a share of that picture.
 */
function resetFraming(
	document: AxcutDocument,
	assetId: string,
	picture: CameraPicture,
): AxcutDocument {
	const keys: readonly string[] = picture === "camera" ? CAMERA_FRAMING : MAIN_FRAMING;
	const clipsOfAsset = document.timeline.clips.filter((clip) => clip.assetId === assetId);
	if (clipsOfAsset.length === 0) return document;

	let base = document;
	if (clipsOfAsset.length === document.timeline.clips.length) {
		const settings = getEditorSettings(document);
		const patch: Record<string, unknown> = {};
		for (const key of keys) if (!FRAMING[key].isHome(settings)) patch[key] = FRAMING[key].home();
		if (Object.keys(patch).length > 0) {
			base = patchEditorSettings(document, patch as EditorSettingsPatch);
		}
	}

	const project = getEditorSettings(base);
	let changed = base !== document;
	const clips = base.timeline.clips.map((clip) => {
		if (clip.assetId !== assetId) return clip;
		const own = getClipEditorSettings(base, clip);
		const look: Record<string, unknown> = { ...clip.look };
		let touched = false;
		for (const key of keys) {
			const framing = FRAMING[key];
			if (framing.isHome(own)) continue;
			touched = true;
			if (framing.isHome(project)) delete look[key];
			else look[key] = framing.home();
		}
		const { cropRegion, look: _look, ...rest } = clip;
		const dropCrop = picture === "main" && cropRegion !== undefined && !isWholeCrop(cropRegion);
		if (!touched && !dropCrop) return clip;
		changed = true;
		return {
			...rest,
			...(cropRegion && !dropCrop ? { cropRegion } : {}),
			...(Object.keys(look).length > 0 ? { look } : {}),
		};
	});
	return changed ? { ...base, timeline: { ...base.timeline, clips } } : base;
}

/**
 * Puts a camera zoom's focus back to where a new one starts (`cameraZoomDefaultFocus`: Auto, which
 * follows the face, on the upper middle) for every camera zoom on a clip of `assetId`. The focus is
 * 0-1 of the picture, and the picture just turned. Matched through the clip the zoom is anchored
 * to, as everywhere else (`clipOfRegion`). The list itself is returned when nothing moves.
 */
function resetZoomFocus(document: AxcutDocument, assetId: string): AxcutDocument {
	const ranges = document.cameraZoomRanges ?? [];
	const home = cameraZoomDefaultFocus();
	let changed = false;
	const reset = ranges.map((zoom: AxcutZoomRegion) => {
		const clip = clipOfRegion(document.timeline.clips, zoom);
		if (clip?.assetId !== assetId) return zoom;
		if (
			zoom.focusMode === home.focusMode &&
			zoom.focus.cx === home.focus.cx &&
			zoom.focus.cy === home.focus.cy
		) {
			return zoom;
		}
		changed = true;
		return { ...zoom, ...home };
	});
	return changed ? { ...document, cameraZoomRanges: reset } : document;
}

export interface WithCameraRotationOptions {
	/**
	 * The take was recorded as a camera and the caller knows it: the recorder, stamping the turn it
	 * recorded with as the take is linked. At that moment nothing in the document says the take is a
	 * camera yet (its face is not looked for, and a browser take is `recording-N.webm`, not the
	 * helper's `.mov`), so `mainTakeIsCamera` would refuse a turn that is right. A take with a camera
	 * file beside it is never one.
	 */
	recordedAsCamera?: boolean;
}

/**
 * `document` with one picture of an asset turned to `rotation`. Pure: one document patch, so one
 * undo step.
 *
 * - The stored size turns with it (see the header), so `rotation` and `width`/`height` always agree.
 * - What was authored in the old picture's space is put back (the camera crop and its pans, a camera
 *   take's cut, the focus of its camera zooms; see `resetFraming`, `resetZoomFocus`), `faceTrack` is
 *   dropped for the background look to redo, and the take's `face` is turned with its picture
 *   (`turnedFace`; null and absent stay as they are).
 * - The same document comes back, unchanged, for a turn the picture already has (or one that is not
 *   a quarter turn), an asset that is not there, a `"camera"` the asset has none of, a `"main"` on
 *   a screen take (see below), or an asset with no picture (audio).
 *
 * What is reset follows what turned. A take that is its own camera (`mainTakeIsCamera`) has its
 * camera zooms on its own picture, so turning it resets them. The main picture of a screen take is
 * never turned: it is refused, since the screen zoom's focus, the pointer track and the blur
 * annotations are authored in the old orientation.
 */
export function withCameraRotation(
	document: AxcutDocument,
	assetId: string,
	picture: CameraPicture,
	rotation: QuarterTurns,
	options: WithCameraRotationOptions = {},
): AxcutDocument {
	// A turn that is not a quarter turn is not a turn (an untyped caller): the size would go wrong.
	if (![0, 90, 180, 270].includes(rotation)) return document;
	const asset = document.assets.find((candidate) => candidate.id === assetId);
	if (!asset || asset.kind !== "video") return document;
	if (picture === "camera" && !asset.cameraTrack) return document;
	// The picture of a screen take is not a camera, and what is authored on it (the screen zoom's
	// manual focus, the pointer track, blur annotations) is in its old orientation, with nothing
	// here to put it back. Only a take that is its own camera has its main picture turned.
	const takeIsCamera = options.recordedAsCamera === true || mainTakeIsCamera(asset);
	if (picture === "main" && (asset.cameraTrack || !takeIsCamera)) return document;
	const previous = rotationOfPicture(asset, picture);
	if (previous === rotation) return document;

	const delta = ((rotation - previous + 360) % 360) as QuarterTurns;
	const turned: AxcutDocument = {
		...document,
		assets: document.assets.map((candidate) =>
			candidate.id === assetId ? turnedAsset(candidate, picture, rotation, delta) : candidate,
		),
	};
	const framed = resetFraming(turned, assetId, picture);
	// The camera zooms are on the picture that turned only for a camera beside a screen take, or a
	// take that is its own camera.
	return picture === "camera" || takeIsCamera ? resetZoomFocus(framed, assetId) : framed;
}
