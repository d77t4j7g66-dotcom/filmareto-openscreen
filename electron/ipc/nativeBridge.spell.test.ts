import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NativeBridgeResponse } from "../../src/native/contracts";
import { type NativeBridgeContext, registerNativeBridgeHandlers } from "./nativeBridge";

const mocks = vi.hoisted(() => ({
	handle: vi.fn(),
	checkSpelling: vi.fn(),
}));
vi.mock("electron", () => ({
	app: { getAppPath: () => "", isPackaged: false },
	ipcMain: { handle: mocks.handle, removeHandler: vi.fn() },
	shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => "") },
}));
// The bridge builds these at registration; only the spell check is under test here.
vi.mock("../native-bridge/services/compositorViewService", () => ({
	CompositorViewService: class {},
}));
vi.mock("../native-bridge/services/aiEditionService", () => ({
	AiEditionService: class {
		checkSpelling = mocks.checkSpelling;
	},
}));

let invoke: (request: unknown) => Promise<NativeBridgeResponse>;

beforeEach(() => {
	mocks.handle.mockClear();
	mocks.checkSpelling.mockReset().mockResolvedValue({ λάθος: ["λάθος2"] });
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

describe("native bridge aiEdition captions.checkSpelling", () => {
	it("passes the words to the service and returns what it answers", async () => {
		const response = await invoke({
			domain: "aiEdition",
			action: "captions.checkSpelling",
			payload: { words: ["λάθος", "καλά"] },
		});

		expect(response).toMatchObject({ ok: true, data: { λάθος: ["λάθος2"] } });
		expect(mocks.checkSpelling).toHaveBeenCalledWith(["λάθος", "καλά"]);
	});

	it("passes a payload with no words on as it is, for the service to answer {}", async () => {
		await invoke({ domain: "aiEdition", action: "captions.checkSpelling", payload: {} });

		expect(mocks.checkSpelling).toHaveBeenCalledWith(undefined);
	});
});
