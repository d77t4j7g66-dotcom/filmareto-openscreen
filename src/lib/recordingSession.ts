import type { QuarterTurns } from "./ai-edition/document/cameraRotation";
import { quarterTurnsFrom } from "./camRotation";

export interface ProjectMedia {
	screenVideoPath: string;
	webcamVideoPath?: string;
	/**
	 * Milliseconds to shift the webcam asset's playback position relative to
	 * the screen recording. Negative when the webcam started capturing before
	 * the screen recording's real start (e.g. the browser MediaRecorder for
	 * the webcam is started in the renderer before the native Windows helper
	 * process finishes spawning and confirms recording), so the editor skips
	 * that much extra leading footage instead of showing stale camera frames.
	 */
	webcamOffsetMs?: number;
	cursorCaptureMode?: CursorCaptureMode;
	/**
	 * 1.2.0: the take's microphone as a 48 kHz 24-bit WAV at unity, `<take>.mic.wav`. The
	 * take's own audio track still carries the mix for preview; this is the master.
	 */
	micAudioPath?: string;
	/**
	 * The turn the recorder's "Rotate camera" gave the camera file beside the screen take
	 * (`webcamVideoPath`): clockwise quarter turns from the file to the upright picture. The file
	 * itself stays as the camera delivered it; the editor stamps this on `cameraTrack.rotation`
	 * when it links the take. Absent for 0.
	 */
	webcamRotation?: QuarterTurns;
	/**
	 * The same for a take that IS the camera (a camera-only take): the turn of `screenVideoPath`,
	 * stamped on `asset.video.rotation`. Absent for 0 and for a screen take.
	 */
	screenRotation?: QuarterTurns;
}

export type CursorCaptureMode = "editable-overlay" | "system";

export interface RecordingSession extends ProjectMedia {
	createdAt: number;
}

export interface RecordedVideoAssetInput {
	fileName: string;
	videoData: ArrayBuffer;
}

export interface StoreRecordedSessionInput {
	screen: RecordedVideoAssetInput;
	webcam?: RecordedVideoAssetInput;
	createdAt?: number;
	cursorCaptureMode?: CursorCaptureMode;
	/**
	 * Recording wall-clock duration (ms). The main process patches the WebM Duration
	 * header on streamed recordings (the renderer no longer holds the bytes). Browser
	 * MediaRecorder writes no/zero duration, which breaks the editor seek bar and
	 * timeline for anything that took the streaming path.
	 */
	durationMs?: number;
	/** See {@link ProjectMedia.webcamOffsetMs}. */
	webcamOffsetMs?: number;
}

export function normalizeCursorCaptureMode(value: unknown): CursorCaptureMode | undefined {
	return value === "editable-overlay" || value === "system" ? value : undefined;
}

function normalizePath(value: unknown): string | undefined {
	if (typeof value !== "string") {
		return undefined;
	}

	const trimmed = value.trim();
	return trimmed ? trimmed : undefined;
}

export function normalizeProjectMedia(candidate: unknown): ProjectMedia | null {
	if (!candidate || typeof candidate !== "object") {
		return null;
	}

	const raw = candidate as Partial<ProjectMedia>;
	const screenVideoPath = normalizePath(raw.screenVideoPath);

	if (!screenVideoPath) {
		return null;
	}

	const webcamVideoPath = normalizePath(raw.webcamVideoPath);
	const micAudioPath = normalizePath(raw.micAudioPath);
	const cursorCaptureMode = normalizeCursorCaptureMode(raw.cursorCaptureMode);
	const webcamOffsetMs =
		typeof raw.webcamOffsetMs === "number" && Number.isFinite(raw.webcamOffsetMs)
			? raw.webcamOffsetMs
			: undefined;

	// A turn that is not a quarter turn is dropped, as 0 is (the editor's setter would refuse it).
	const webcamRotation = webcamVideoPath ? quarterTurnsFrom(raw.webcamRotation) : 0;
	const screenRotation = quarterTurnsFrom(raw.screenRotation);

	return {
		screenVideoPath,
		...(webcamVideoPath ? { webcamVideoPath } : {}),
		...(webcamOffsetMs !== undefined ? { webcamOffsetMs } : {}),
		...(cursorCaptureMode ? { cursorCaptureMode } : {}),
		...(micAudioPath ? { micAudioPath } : {}),
		...(webcamRotation ? { webcamRotation } : {}),
		...(screenRotation ? { screenRotation } : {}),
	};
}

export function normalizeRecordingSession(candidate: unknown): RecordingSession | null {
	if (!candidate || typeof candidate !== "object") {
		return null;
	}

	const raw = candidate as Partial<RecordingSession>;
	const media = normalizeProjectMedia(raw);
	if (!media) {
		return null;
	}

	return {
		...media,
		createdAt:
			typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt)
				? raw.createdAt
				: Date.now(),
	};
}
