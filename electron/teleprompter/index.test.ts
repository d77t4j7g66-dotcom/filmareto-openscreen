import { describe, expect, it, vi } from "vitest";

// `<app> mcp` (electron/cli/cliMain.ts) registers the IPC handlers but never the teleprompter, so
// this module runs with no PrompterController. The handlers still tell it about the camera and the
// recording: on 1.2.2 that crashed the MCP server at start, reading `uiState` of null.
const fake = vi.hoisted(() => ({
	send: vi.fn(),
}));

vi.mock("electron", async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const path = await import("node:path");
	const userData = fs.mkdtempSync(path.join(os.tmpdir(), "teleprompter-test-"));
	const display = { id: 1, label: "Built-in", size: { width: 1512, height: 982 } };
	return {
		app: { getPath: () => userData, isPackaged: false, getAppPath: () => userData },
		BrowserWindow: {
			getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: fake.send } }],
			getFocusedWindow: () => null,
		},
		ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
		screen: {
			getAllDisplays: () => [display],
			getPrimaryDisplay: () => display,
			getDisplayMatching: () => display,
		},
	};
});

describe("teleprompter without registerTeleprompter (the MCP server)", () => {
	it("takes a camera change without a prompter", async () => {
		const teleprompter = await import("./index");
		expect(() => teleprompter.teleprompterCameraChanged("FaceTime HD Camera")).not.toThrow();
		expect(() => teleprompter.teleprompterCameraChanged(null)).not.toThrow();
		expect(() => teleprompter.teleprompterCameraClaimChanged(true)).not.toThrow();
	});

	it("takes a recording starting, pausing and stopping without a prompter", async () => {
		const teleprompter = await import("./index");
		expect(() => teleprompter.teleprompterRecordingChanged(true)).not.toThrow();
		expect(() => teleprompter.teleprompterRecordingPaused(true)).not.toThrow();
		expect(() => teleprompter.teleprompterRecordingPaused(false)).not.toThrow();
		expect(() => teleprompter.teleprompterRecordingChanged(false)).not.toThrow();
		expect(teleprompter.teleprompterRunTakesOver({})).toBe(false);
	});

	it("sends no prompter state when there is no prompter", async () => {
		const teleprompter = await import("./index");
		fake.send.mockClear();
		teleprompter.teleprompterCameraChanged("Another Camera");
		expect(fake.send).not.toHaveBeenCalledWith("teleprompter:state", expect.anything());
	});
});
