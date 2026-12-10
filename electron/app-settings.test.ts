import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AppSettingsStore, DEFAULT_RECORDING_PREFERENCES } from "./app-settings";

const dirs: string[] = [];
const temp = () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "openscreen-app-settings-"));
	dirs.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("app settings store", () => {
	it("uses defaults for absent fields and preserves unknown keys", () => {
		const dir = temp();
		const file = path.join(dir, "recording-settings.json");
		writeFileSync(file, JSON.stringify({ future: { keep: true } }));
		const store = new AppSettingsStore(dir);
		expect(store.getSnapshot().recording).toEqual(DEFAULT_RECORDING_PREFERENCES);
		store.setRecordingPreferences({ micEnabled: true, camDeviceName: "Camera A" });
		expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
			future: { keep: true },
			micEnabled: true,
			camDeviceName: "Camera A",
		});
	});

	it("uses validated defaults for absent, corrupt, and invalid fields", () => {
		const dir = temp();
		const file = path.join(dir, "recording-settings.json");
		const store = new AppSettingsStore(dir);
		expect(store.getSnapshot().recording).toEqual(DEFAULT_RECORDING_PREFERENCES);
		for (const raw of ["{broken", "[]", JSON.stringify({ micEnabled: "yes" })]) {
			writeFileSync(file, raw);
			expect(store.getSnapshot().recording.micEnabled).toBe(false);
		}
	});

	// getopenscreen/openscreen#723 — the auto-zoom choice has to survive a restart, and a
	// file written before the preference existed must read as on rather than as off.
	it("persists the auto-zoom choice and reads a missing key as on", () => {
		const dir = temp();
		const file = path.join(dir, "recording-settings.json");
		const store = new AppSettingsStore(dir);
		expect(store.getSnapshot().recording.autoZoomEnabled).toBe(true);
		expect(
			store.setRecordingPreferences({ autoZoomEnabled: false }).recording.autoZoomEnabled,
		).toBe(false);
		expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ autoZoomEnabled: false });
		expect(new AppSettingsStore(dir).getSnapshot().recording.autoZoomEnabled).toBe(false);

		writeFileSync(file, JSON.stringify({ micEnabled: true }), "utf8");
		expect(store.getSnapshot().recording.autoZoomEnabled).toBe(true);
		writeFileSync(file, JSON.stringify({ autoZoomEnabled: "false" }), "utf8");
		expect(store.getSnapshot().recording.autoZoomEnabled).toBe(true);
		expect(() => store.setRecordingPreferences({ autoZoomEnabled: "no" as never })).toThrow(
			TypeError,
		);
	});

	it("stores the last source beside the recording preferences", () => {
		const dir = temp();
		const store = new AppSettingsStore(dir);
		const source = {
			platform: "win32",
			kind: "screen",
			id: "screen:1",
			name: "Display",
			displayId: "1",
		} as const;
		store.setRecordingPreferences({ micEnabled: true, micDeviceId: "mic" });
		expect(store.setLastSource(source).lastSource).toEqual(source);
		expect(
			JSON.parse(readFileSync(path.join(dir, "recording-settings.json"), "utf8")),
		).toMatchObject({ micEnabled: true, micDeviceId: "mic", lastSource: source });
		expect(store.setLastSource(null).lastSource).toBeNull();
		expect(store.getSnapshot().recording).toMatchObject({ micEnabled: true, micDeviceId: "mic" });
	});

	it("rejects invalid or failed writes without changing the published durable value", () => {
		const dir = temp();
		const store = new AppSettingsStore(dir);
		store.setRecordingPreferences({ micEnabled: true });
		expect(() => store.setRecordingPreferences({ micEnabled: "yes" as never })).toThrow(TypeError);
		expect(() => store.setRecordingPreferences({ hideDesktopIcons: 1 as never })).toThrow(
			TypeError,
		);
		expect(() => store.setRecordingPreferences({ shortcutCaptureEnabled: 1 as never })).toThrow(
			TypeError,
		);
		// Recording keyboard shortcuts is opt-in.
		expect(DEFAULT_RECORDING_PREFERENCES.shortcutCaptureEnabled).toBe(false);
		expect(store.getSnapshot().recording.micEnabled).toBe(true);
		const missing = new AppSettingsStore(path.join(dir, "missing"));
		expect(() => missing.setRecordingPreferences({ micEnabled: true })).toThrow();
		expect(missing.getSnapshot().recording.micEnabled).toBe(false);
	});

	it("counts exports until the user answers, then stops counting for good", () => {
		const dir = temp();
		const store = new AppSettingsStore(dir);
		expect(store.getSnapshot().starPrompt).toEqual({ successfulExports: 0, dismissed: false });
		expect(store.recordSuccessfulExport().successfulExports).toBe(1);
		expect(store.recordSuccessfulExport().successfulExports).toBe(2);
		store.dismissStarPrompt();
		// Past the answer the number cannot change any decision, so it stops moving rather than
		// quietly becoming a lifetime usage count.
		expect(store.recordSuccessfulExport()).toEqual({ successfulExports: 2, dismissed: true });
		expect(store.getSnapshot().starPrompt).toEqual({ successfulExports: 2, dismissed: true });
	});

	it("survives a settings file that lies about the prompt state", () => {
		const dir = temp();
		const file = path.join(dir, "recording-settings.json");
		// A hand-edited or truncated file must never turn into "ask on every export".
		for (const bad of ['{"starPrompt":{"successfulExports":-4}}', '{"starPrompt":"nope"}']) {
			writeFileSync(file, bad, "utf8");
			expect(new AppSettingsStore(dir).getSnapshot().starPrompt).toEqual({
				successfulExports: 0,
				dismissed: false,
			});
		}
	});

	it("keeps the recording preferences untouched when the prompt state changes", () => {
		const dir = temp();
		const store = new AppSettingsStore(dir);
		store.setRecordingPreferences({ micEnabled: true, micDeviceId: "mic" });
		store.recordSuccessfulExport();
		store.dismissStarPrompt();
		expect(store.getSnapshot().recording).toMatchObject({ micEnabled: true, micDeviceId: "mic" });
	});

	it("stores a camera quality and rejects one it cannot capture at", () => {
		const dir = temp();
		const store = new AppSettingsStore(dir);

		expect(store.setRecordingPreferences({ camQuality: "1080p" }).recording.camQuality).toBe(
			"1080p",
		);
		expect(() => store.setRecordingPreferences({ camQuality: "4320p" as never })).toThrow(
			TypeError,
		);
		expect(store.getSnapshot().recording.camQuality).toBe("1080p");
	});

	it("leaves the camera quality alone when a patch does not mention it", () => {
		// Every other window writes narrow patches; a camera toggle from the HUD
		// must not quietly reset the resolution the user picked.
		const dir = temp();
		const store = new AppSettingsStore(dir);
		store.setRecordingPreferences({ camQuality: "1440p" });

		store.setRecordingPreferences({ camEnabled: true });

		expect(store.getSnapshot().recording.camQuality).toBe("1440p");
	});

	it("reads a settings file written before the camera had a quality", () => {
		const dir = temp();
		writeFileSync(
			path.join(dir, "recording-settings.json"),
			JSON.stringify({ micEnabled: true }),
			"utf8",
		);

		expect(new AppSettingsStore(dir).getSnapshot().recording.camQuality).toBe("2160p");
	});

	it("keeps the camera's turn per camera name, and a camera never seen is not turned", () => {
		const dir = temp();
		const store = new AppSettingsStore(dir);
		store.setRecordingPreferences({ camDeviceName: "Sony ZV-E10", camRotation: 90 });
		expect(store.getSnapshot().recording).toMatchObject({
			camDeviceName: "Sony ZV-E10",
			camRotation: 90,
		});

		// Another camera starts at 0 and keeps its own turn; the Sony's is still there.
		store.setRecordingPreferences({ camDeviceName: "FaceTime HD Camera" });
		expect(store.getSnapshot().recording.camRotation).toBe(0);
		store.setRecordingPreferences({ camRotation: 180 });
		expect(store.getSnapshot().recording.camRotation).toBe(180);
		store.setRecordingPreferences({ camDeviceName: "Sony ZV-E10" });
		expect(store.getSnapshot().recording.camRotation).toBe(90);

		// And it survives a restart.
		expect(new AppSettingsStore(dir).getSnapshot().recording.camRotation).toBe(90);
	});

	it("names the camera the same way Chromium and AVFoundation do", () => {
		const store = new AppSettingsStore(temp());
		store.setRecordingPreferences({ camDeviceName: "Sony ZV-E10 (054c:0e1f)", camRotation: 270 });
		store.setRecordingPreferences({ camDeviceName: "Sony ZV-E10" });
		expect(store.getSnapshot().recording.camRotation).toBe(270);
	});

	it("takes the turn with the name in one patch, whichever order the keys come in", () => {
		const store = new AppSettingsStore(temp());
		store.setRecordingPreferences({ camRotation: 90, camDeviceName: "Sony" });
		expect(store.getSnapshot().recording.camRotation).toBe(90);
		store.setRecordingPreferences({ camDeviceName: "Other" });
		expect(store.getSnapshot().recording.camRotation).toBe(0);
	});

	it("turning a camera back to 0 forgets it, and other patches leave the turn alone", () => {
		const dir = temp();
		const store = new AppSettingsStore(dir);
		store.setRecordingPreferences({ camDeviceName: "Sony", camRotation: 90 });
		store.setRecordingPreferences({ camEnabled: true, camQuality: "1080p" });
		expect(store.getSnapshot().recording.camRotation).toBe(90);

		store.setRecordingPreferences({ camRotation: 0 });
		expect(store.getSnapshot().recording.camRotation).toBe(0);
		const onDisk = JSON.parse(readFileSync(path.join(dir, "recording-settings.json"), "utf8"));
		expect(onDisk.camRotations).toEqual({});
		// The map is the stored form; the scalar is only what the snapshot answers.
		expect(onDisk).not.toHaveProperty("camRotation");
	});

	it("rejects a turn that is not a quarter turn, and reads a bad file as not turned", () => {
		const dir = temp();
		const store = new AppSettingsStore(dir);
		expect(() => store.setRecordingPreferences({ camRotation: 45 as never })).toThrow(TypeError);
		expect(() => store.setRecordingPreferences({ camRotation: "90" as never })).toThrow(TypeError);

		writeFileSync(
			path.join(dir, "recording-settings.json"),
			JSON.stringify({ camDeviceName: "Sony", camRotations: { Sony: 45 } }),
			"utf8",
		);
		expect(new AppSettingsStore(dir).getSnapshot().recording.camRotation).toBe(0);
	});

	it("reads a settings file written before the camera could be turned", () => {
		const dir = temp();
		writeFileSync(
			path.join(dir, "recording-settings.json"),
			JSON.stringify({ camDeviceName: "Sony" }),
			"utf8",
		);
		expect(new AppSettingsStore(dir).getSnapshot().recording.camRotation).toBe(0);
	});

	it("keeps the Resolve export off by default, persists it and leaves other settings alone", () => {
		const dir = temp();
		const store = new AppSettingsStore(dir);
		expect(store.getSnapshot().resolveExportEnabled).toBe(false);
		store.setRecordingPreferences({ micEnabled: true });
		expect(store.setResolveExportEnabled(true).resolveExportEnabled).toBe(true);
		const reread = new AppSettingsStore(dir).getSnapshot();
		expect(reread.resolveExportEnabled).toBe(true);
		expect(reread.recording.micEnabled).toBe(true);
		expect(store.setResolveExportEnabled(false).resolveExportEnabled).toBe(false);
	});

	// The larger Whisper model is one app-wide choice, kept at the top of the settings file beside
	// the Resolve export switch: a file written before it existed has no key.
	it("reads the transcription model as small unless the file says medium", () => {
		const dir = temp();
		const file = path.join(dir, "recording-settings.json");
		const store = new AppSettingsStore(dir);
		expect(store.getSnapshot().transcriptionModel).toBe("small");

		writeFileSync(file, JSON.stringify({ micEnabled: true }), "utf8");
		expect(store.getSnapshot().transcriptionModel).toBe("small");
		for (const bad of ['"large"', '"Medium"', "true", "1", "null", '{"size":"medium"}']) {
			writeFileSync(file, `{"transcriptionModel":${bad}}`, "utf8");
			expect(store.getSnapshot().transcriptionModel).toBe("small");
		}
		writeFileSync(file, "{broken", "utf8");
		expect(store.getSnapshot().transcriptionModel).toBe("small");

		writeFileSync(file, JSON.stringify({ transcriptionModel: "medium" }), "utf8");
		expect(store.getSnapshot().transcriptionModel).toBe("medium");
		writeFileSync(file, JSON.stringify({ transcriptionModel: "small" }), "utf8");
		expect(store.getSnapshot().transcriptionModel).toBe("small");
	});

	it("persists the transcription model and leaves every other setting alone", () => {
		const dir = temp();
		const file = path.join(dir, "recording-settings.json");
		const store = new AppSettingsStore(dir);
		const source = {
			platform: "darwin",
			kind: "screen",
			id: "screen:1",
			name: "Display",
			displayId: "1",
		} as const;
		store.setRecordingPreferences({ micEnabled: true, autoZoomEnabled: false });
		store.setLastSource(source);
		store.setResolveExportEnabled(true);

		expect(store.setTranscriptionModel("medium").transcriptionModel).toBe("medium");
		expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({
			transcriptionModel: "medium",
			micEnabled: true,
			autoZoomEnabled: false,
			lastSource: source,
			resolveExportEnabled: true,
		});
		expect(new AppSettingsStore(dir).getSnapshot()).toMatchObject({
			transcriptionModel: "medium",
			resolveExportEnabled: true,
			lastSource: source,
			recording: { micEnabled: true, autoZoomEnabled: false },
		});

		// A recording write keeps the choice: it rewrites the whole file around its own keys.
		store.setRecordingPreferences({ camEnabled: true });
		expect(store.getSnapshot().transcriptionModel).toBe("medium");
		expect(store.setTranscriptionModel("small").transcriptionModel).toBe("small");
		expect(store.getSnapshot().recording).toMatchObject({ micEnabled: true, camEnabled: true });
	});

	it("rejects a transcription model it cannot load", () => {
		const dir = temp();
		const store = new AppSettingsStore(dir);
		store.setTranscriptionModel("medium");
		for (const bad of ["large", "", null, 3, undefined]) {
			expect(() => store.setTranscriptionModel(bad as never)).toThrow(TypeError);
		}
		expect(store.getSnapshot().transcriptionModel).toBe("medium");
	});

	it("keeps the transcription model out of the recording preferences", () => {
		expect(DEFAULT_RECORDING_PREFERENCES).not.toHaveProperty("transcriptionModel");
		expect(() =>
			new AppSettingsStore(temp()).setRecordingPreferences({
				transcriptionModel: "medium",
			} as never),
		).toThrow(/unknown recording preference/);
	});
});
