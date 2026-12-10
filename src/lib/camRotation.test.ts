import { describe, expect, it } from "vitest";
import {
	camRotationOf,
	camRotationsFrom,
	quarterTurnsFrom,
	sessionWithCameraRotation,
	turnCamRotation,
	turnCamRotationAsSeen,
	withCamRotation,
} from "./camRotation";
import { normalizeRecordingSession } from "./recordingSession";

describe("camera rotation preference helpers", () => {
	it("keeps one turn per camera name, and a camera with no entry is not turned", () => {
		let turns = withCamRotation({}, "Sony ZV-E10", 90);
		turns = withCamRotation(turns, "FaceTime HD Camera", 180);
		expect(camRotationOf(turns, "Sony ZV-E10")).toBe(90);
		expect(camRotationOf(turns, "FaceTime HD Camera")).toBe(180);
		expect(camRotationOf(turns, "Elgato Facecam")).toBe(0);
		expect(camRotationOf(turns, null)).toBe(0);
	});

	it("turning a camera back to 0 removes its entry", () => {
		const turns = withCamRotation(withCamRotation({}, "Sony", 90), "Sony", 0);
		expect(turns).toEqual({});
	});

	it("reads a stored map defensively: only real quarter turns survive", () => {
		expect(camRotationsFrom({ A: 90, B: 45, C: "90", D: 0, E: 270, F: null })).toEqual({
			A: 90,
			E: 270,
		});
		expect(camRotationsFrom(null)).toEqual({});
		expect(camRotationsFrom([90])).toEqual({});
		expect(camRotationsFrom("nope")).toEqual({});
	});

	it("narrows anything that is not a quarter turn to 0", () => {
		expect([0, 90, 180, 270, 45, -90, 360, "90", null, undefined].map(quarterTurnsFrom)).toEqual([
			0, 90, 180, 270, 0, 0, 0, 0, 0, 0,
		]);
	});

	it("turns right clockwise and left counter-clockwise, round the circle", () => {
		expect(turnCamRotation(0, "right")).toBe(90);
		expect(turnCamRotation(270, "right")).toBe(0);
		expect(turnCamRotation(0, "left")).toBe(270);
		expect(turnCamRotation(90, "left")).toBe(0);
		expect(turnCamRotation(180, "left")).toBe(90);
	});
});

describe("turnCamRotationAsSeen", () => {
	/**
	 * The clockwise turn the picture visibly has on screen for a stored turn. A self-view is drawn
	 * `scaleX(-1) rotate(θ)` (turned upright, then mirrored), and a mirror of a turn by θ is a turn
	 * by -θ of the mirror: the picture shows -θ. Unmirrored it shows θ.
	 */
	const seen = (stored: number, mirrored: boolean) => (mirrored ? (360 - stored) % 360 : stored);

	it("turns a mirrored picture the way the button's arrow points", () => {
		for (const start of [0, 90, 180, 270] as const) {
			const right = turnCamRotationAsSeen(start, "right", true);
			const left = turnCamRotationAsSeen(start, "left", true);
			expect(seen(right, true)).toBe((seen(start, true) + 90) % 360);
			expect(seen(left, true)).toBe((seen(start, true) + 270) % 360);
		}
		// What is stored is still the turn that makes the file upright: right from 0 is 270.
		expect(turnCamRotationAsSeen(0, "right", true)).toBe(270);
		expect(turnCamRotationAsSeen(0, "left", true)).toBe(90);
	});

	it("is the plain turn where the picture is not mirrored", () => {
		for (const start of [0, 90, 180, 270] as const) {
			for (const direction of ["left", "right"] as const) {
				expect(turnCamRotationAsSeen(start, direction, false)).toBe(
					turnCamRotation(start, direction),
				);
			}
			expect(seen(turnCamRotationAsSeen(start, "right", false), false)).toBe((start + 90) % 360);
		}
	});
});

describe("sessionWithCameraRotation", () => {
	const screenTake = {
		screenVideoPath: "/r/recording-1.mov",
		webcamVideoPath: "/r/recording-1-webcam.mov",
		createdAt: 1,
	};

	it("stamps the camera file's turn on a take that has a camera", () => {
		expect(sessionWithCameraRotation(screenTake, "camera", 90).webcamRotation).toBe(90);
	});

	it("stamps nothing for 0", () => {
		expect(sessionWithCameraRotation(screenTake, "camera", 0)).toBe(screenTake);
		expect(sessionWithCameraRotation(screenTake, "main", 0)).toBe(screenTake);
	});

	it("does not turn the screen of a take whose camera was lost", () => {
		const lost = { screenVideoPath: "/r/recording-1.mov", createdAt: 1 };
		expect(sessionWithCameraRotation(lost, "camera", 90)).toBe(lost);
	});

	it("stamps a camera-only take's own picture", () => {
		const only = { screenVideoPath: "/r/recording-2.mov", createdAt: 2 };
		expect(sessionWithCameraRotation(only, "main", 270)).toEqual({
			...only,
			screenRotation: 270,
		});
	});

	it("survives the session normaliser that every IPC hand-over runs through", () => {
		const stamped = {
			...sessionWithCameraRotation(screenTake, "camera", 90),
			screenRotation: 180 as const,
		};
		expect(normalizeRecordingSession(stamped)).toMatchObject({
			webcamRotation: 90,
			screenRotation: 180,
		});
	});

	it("drops a turn that is not a quarter turn, and a camera turn with no camera file", () => {
		expect(
			normalizeRecordingSession({ ...screenTake, webcamRotation: 45, screenRotation: "90" }),
		).not.toHaveProperty("webcamRotation");
		const orphan = normalizeRecordingSession({
			screenVideoPath: "/r/recording-3.mov",
			webcamRotation: 90,
		});
		expect(orphan).not.toHaveProperty("webcamRotation");
		expect(orphan).not.toHaveProperty("screenRotation");
	});
});
