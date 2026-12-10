import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { storeSessionRotations } from "./recordingRotation";

const dirs: string[] = [];
const temp = () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "openscreen-session-rotation-"));
	dirs.push(dir);
	return dir;
};
afterEach(() => {
	vi.restoreAllMocks();
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const manifestOf = (dir: string) => path.join(dir, "recording-1.session.json");
const read = (dir: string) => JSON.parse(readFileSync(manifestOf(dir), "utf8"));

describe("storeSessionRotations", () => {
	it("adds the turn of a screen take's camera to the manifest main wrote", async () => {
		const dir = temp();
		const written = {
			screenVideoPath: "/r/recording-1.mov",
			webcamVideoPath: "/r/recording-1-webcam.mov",
			webcamOffsetMs: 0,
			createdAt: 1,
		};
		writeFileSync(manifestOf(dir), JSON.stringify(written));

		const stored = await storeSessionRotations(manifestOf(dir), { ...written, webcamRotation: 90 });

		expect(stored).toBe(true);
		expect(read(dir)).toEqual({ ...written, webcamRotation: 90 });
	});

	it("adds the turn of a camera-only take's own picture", async () => {
		const dir = temp();
		const written = { screenVideoPath: "/r/recording-1.mov", createdAt: 1 };
		writeFileSync(manifestOf(dir), JSON.stringify(written));

		await storeSessionRotations(manifestOf(dir), { ...written, screenRotation: 270 });

		expect(read(dir)).toEqual({ ...written, screenRotation: 270 });
	});

	it("writes nothing for a session with no turn", async () => {
		const dir = temp();
		const written = { screenVideoPath: "/r/recording-1.mov", createdAt: 1 };
		writeFileSync(manifestOf(dir), JSON.stringify(written));

		expect(await storeSessionRotations(manifestOf(dir), written)).toBe(false);
		expect(read(dir)).toEqual(written);
	});

	it("leaves a manifest that is not there, or is another take's, alone", async () => {
		const dir = temp();
		expect(
			await storeSessionRotations(manifestOf(dir), {
				screenVideoPath: "/r/recording-1.mov",
				createdAt: 1,
				screenRotation: 90,
			}),
		).toBe(false);

		const other = { screenVideoPath: "/r/recording-2.mov", createdAt: 2 };
		writeFileSync(manifestOf(dir), JSON.stringify(other));
		expect(
			await storeSessionRotations(manifestOf(dir), {
				screenVideoPath: "/r/recording-1.mov",
				createdAt: 1,
				screenRotation: 90,
			}),
		).toBe(false);
		expect(read(dir)).toEqual(other);
	});

	it("leaves an unreadable manifest alone", async () => {
		const dir = temp();
		writeFileSync(manifestOf(dir), "{ not json");
		expect(
			await storeSessionRotations(manifestOf(dir), {
				screenVideoPath: "/r/recording-1.mov",
				createdAt: 1,
				screenRotation: 90,
			}),
		).toBe(false);
		expect(readFileSync(manifestOf(dir), "utf8")).toBe("{ not json");
	});

	it("says why on the console whenever it skips a turn that was to be stored", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const dir = temp();
		const turned = {
			screenVideoPath: "/r/recording-1.mov",
			createdAt: 1,
			screenRotation: 90 as const,
		};

		// No manifest.
		await storeSessionRotations(manifestOf(dir), turned);
		// Another take's manifest.
		writeFileSync(
			manifestOf(dir),
			JSON.stringify({ screenVideoPath: "/r/recording-2.mov", createdAt: 2 }),
		);
		await storeSessionRotations(manifestOf(dir), turned);
		// A manifest that is not an object.
		writeFileSync(manifestOf(dir), "[]");
		await storeSessionRotations(manifestOf(dir), turned);

		expect(warn).toHaveBeenCalledTimes(3);
		expect(warn.mock.calls[1][0]).toContain("recording-2.mov");
		for (const [message] of warn.mock.calls) expect(message).toContain("[recording-rotation]");
	});

	it("stays quiet for a session with no turn, which has nothing to store", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		await storeSessionRotations(manifestOf(temp()), {
			screenVideoPath: "/r/recording-1.mov",
			createdAt: 1,
		});
		expect(warn).not.toHaveBeenCalled();
	});
});
