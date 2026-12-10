import { promises as fs } from "node:fs";
import path from "node:path";
import type { RecordingSession } from "../src/lib/recordingSession";

/**
 * Puts the turn the recorder gave a take's camera into the take's session manifest.
 *
 * The take is saved (and its manifest written) in the main process before the recorder window
 * knows it is done, and the turn lives in the recorder window. The editor links a take's camera
 * by reading that manifest back (`find-recording-camera`), so the turn has to be in it: this
 * adds it to the one already there. A manifest that is missing, unreadable, or another take's is
 * left as it is. Returns whether it wrote; every skip says why on the console (a take that comes
 * into the editor unturned is otherwise a silent mystery).
 */
export async function storeSessionRotations(
	manifestPath: string,
	session: Pick<RecordingSession, "screenVideoPath" | "webcamRotation" | "screenRotation">,
): Promise<boolean> {
	if (!session.webcamRotation && !session.screenRotation) return false;
	try {
		const written: unknown = JSON.parse(await fs.readFile(manifestPath, "utf8"));
		if (written === null || typeof written !== "object" || Array.isArray(written)) {
			skipped(manifestPath, "the manifest is not an object");
			return false;
		}
		const manifest = written as Record<string, unknown>;
		if (
			typeof manifest.screenVideoPath !== "string" ||
			path.resolve(manifest.screenVideoPath) !== path.resolve(session.screenVideoPath)
		) {
			skipped(
				manifestPath,
				`the manifest is for ${String(manifest.screenVideoPath)}, not ${session.screenVideoPath}`,
			);
			return false;
		}
		const { webcamRotation, screenRotation } = session;
		await fs.writeFile(
			manifestPath,
			JSON.stringify(
				{
					...manifest,
					...(webcamRotation ? { webcamRotation } : {}),
					...(screenRotation ? { screenRotation } : {}),
				},
				null,
				2,
			),
			"utf-8",
		);
		return true;
	} catch (error) {
		skipped(manifestPath, `it could not be read or written (${String(error)})`);
		return false;
	}
}

function skipped(manifestPath: string, reason: string): void {
	console.warn(`[recording-rotation] the camera turn was not stored in ${manifestPath}: ${reason}`);
}
