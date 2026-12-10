/**
 * The recorder's "Rotate camera" preference: a camera turned on its side delivers a sideways
 * picture, and the user turns it upright before the take. Kept per camera, by the camera's NAME
 * (a device id changes between launches and machines; the name is what the person recognises).
 *
 * Plain functions with no imports beyond a type, so the Electron main process (which persists the
 * preference) and the renderer (which shows and stamps it) share one definition.
 */

import type { QuarterTurns } from "./ai-edition/document/cameraRotation";
import type { RecordingSession } from "./recordingSession";

export type { QuarterTurns };

/** The turns by camera name. A camera with no entry is not turned. */
export type CamRotations = Record<string, QuarterTurns>;

/** Narrows a persisted or IPC-delivered value to a quarter turn; anything else is "not turned". */
export function quarterTurnsFrom(value: unknown): QuarterTurns {
	return value === 90 || value === 180 || value === 270 ? value : 0;
}

/** The camera-name key: what is stored for a camera with no name (the system's default) is "". */
export function camRotationKey(deviceName: string | null | undefined): string {
	return (deviceName ?? "").trim();
}

/** A stored map, cleaned: only keys with a real quarter turn (0 is the absence of an entry). */
export function camRotationsFrom(value: unknown): CamRotations {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
	const clean: CamRotations = {};
	for (const [name, turn] of Object.entries(value)) {
		const rotation = quarterTurnsFrom(turn);
		if (rotation !== 0) clean[name] = rotation;
	}
	return clean;
}

export function camRotationOf(
	rotations: CamRotations,
	deviceName: string | null | undefined,
): QuarterTurns {
	return rotations[camRotationKey(deviceName)] ?? 0;
}

/** `rotations` with one camera's turn set; 0 removes its entry, so a file never fills with zeros. */
export function withCamRotation(
	rotations: CamRotations,
	deviceName: string | null | undefined,
	rotation: QuarterTurns,
): CamRotations {
	const { [camRotationKey(deviceName)]: _previous, ...rest } = rotations;
	return rotation === 0 ? rest : { ...rest, [camRotationKey(deviceName)]: rotation };
}

/** One step of the control: a quarter turn clockwise ("right") or counter-clockwise ("left"). */
export function turnCamRotation(current: QuarterTurns, direction: "left" | "right"): QuarterTurns {
	return quarterTurnsFrom((current + (direction === "right" ? 90 : 270)) % 360);
}

/**
 * One step of the control as the person SEES it turn. A self-view preview is mirrored, drawn
 * `scaleX(-1) rotate(turn)`: turned upright first, then mirrored, so the stamp is right but the
 * picture on screen shows the stored turn the other way round (a mirror of a turn by θ is a turn
 * by -θ). On a mirrored view the step is therefore stored the other way, so "Turn right" turns the
 * picture right on screen. What is stored keeps its meaning (the clockwise turn that makes the
 * file upright; a horizontal mirror keeps up up), so the take and the editor are unaffected.
 */
export function turnCamRotationAsSeen(
	current: QuarterTurns,
	direction: "left" | "right",
	mirrored: boolean,
): QuarterTurns {
	const stored = mirrored ? (direction === "right" ? "left" : "right") : direction;
	return turnCamRotation(current, stored);
}

/**
 * `session` with the turn this take was recorded with, for the editor to stamp when it links the
 * take. `picture` is which file of the session turned: the camera file beside a screen take
 * (only if the session has one: a take whose camera was lost must not turn the screen), or the
 * take's own picture, for a take that is the camera. 0 stamps nothing.
 */
export function sessionWithCameraRotation(
	session: RecordingSession,
	picture: "camera" | "main",
	rotation: QuarterTurns,
): RecordingSession {
	if (rotation === 0) return session;
	if (picture === "camera") {
		return session.webcamVideoPath ? { ...session, webcamRotation: rotation } : session;
	}
	return { ...session, screenRotation: rotation };
}
