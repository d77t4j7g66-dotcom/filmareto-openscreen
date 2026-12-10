import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NativeBridgeResponse } from "../../src/native/contracts";
import { type NativeBridgeContext, registerNativeBridgeHandlers } from "./nativeBridge";

const mocks = vi.hoisted(() => ({
	handle: vi.fn(),
	fontsInstalled: vi.fn(),
}));
vi.mock("electron", () => ({
	app: { getAppPath: () => "", isPackaged: false },
	ipcMain: { handle: mocks.handle, removeHandler: vi.fn() },
	shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => "") },
}));
// The bridge builds these at registration; only the font question is under test here.
vi.mock("../native-bridge/services/compositorViewService", () => ({
	CompositorViewService: class {
		fontsInstalled = mocks.fontsInstalled;
	},
}));

let invoke: (request: unknown) => Promise<NativeBridgeResponse>;

beforeEach(() => {
	mocks.handle.mockClear();
	mocks.fontsInstalled.mockReset().mockReturnValue({ "CF Asty Std Black": false, Inter: true });
	registerNativeBridgeHandlers({
		getPlatform: () => "darwin",
		getAiEditionDocuments: () => ({}),
		getAiEditionLlmConfig: () => ({}),
	} as unknown as NativeBridgeContext);
	const handler = mocks.handle.mock.calls[0]?.[1] as (
		event: unknown,
		request: unknown,
	) => Promise<NativeBridgeResponse>;
	invoke = (request) => handler({ sender: {} }, request);
});

describe("native bridge compositor fontsInstalled", () => {
	it("passes the names to the service and answers what it says", async () => {
		const response = await invoke({
			domain: "compositor",
			action: "fontsInstalled",
			payload: { names: ["CF Asty Std Black", "Inter"] },
		});

		expect(response).toMatchObject({
			ok: true,
			data: { installed: { "CF Asty Std Black": false, Inter: true } },
		});
		expect(mocks.fontsInstalled).toHaveBeenCalledWith(["CF Asty Std Black", "Inter"]);
	});

	it("passes a payload with no names on as it is, for the service to answer {}", async () => {
		await invoke({ domain: "compositor", action: "fontsInstalled" });

		expect(mocks.fontsInstalled).toHaveBeenCalledWith(undefined);
	});
});
