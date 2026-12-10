import { afterEach, describe, expect, it, vi } from "vitest";
import { NativeBridgeRequestError } from "./client";
import {
	cancelExportNative,
	exportGifNative,
	exportMultiNative,
	queryFontsInstalled,
} from "./compositorViewClient";
import type { NativeBridgeRequest } from "./contracts";

afterEach(() => vi.unstubAllGlobals());

describe("export bridge client", () => {
	it("keeps the export ID independent from RPC IDs", async () => {
		const invoke = vi.fn(async (_request: NativeBridgeRequest) => ({
			ok: true,
			data: { accepted: true },
		}));
		vi.stubGlobal("window", { electronAPI: { invokeNativeBridge: invoke } });
		await exportGifNative([], "/tmp/test.gif", undefined, { fps: 15 }, "gif-1");
		await cancelExportNative("gif-1");
		expect(invoke.mock.calls).toHaveLength(2);
		const first = invoke.mock.calls[0]?.[0];
		expect(first?.requestId).not.toBe(invoke.mock.calls[1]?.[0].requestId);
		expect(first).toEqual(
			expect.objectContaining({
				action: "exportGif",
				payload: expect.objectContaining({ exportId: "gif-1" }),
			}),
		);
		expect(invoke.mock.calls[1]?.[0]).toEqual(
			expect.objectContaining({ action: "cancelExport", payload: { exportId: "gif-1" } }),
		);
	});

	it("sends the MP4 export ID that a cancel names", async () => {
		const invoke = vi.fn(async (_request: NativeBridgeRequest) => ({ ok: true, data: {} }));
		vi.stubGlobal("window", { electronAPI: { invokeNativeBridge: invoke } });
		await exportMultiNative([], "/tmp/test.mp4", undefined, { fps: 30 }, "mp4-1");
		expect(invoke.mock.calls[0]?.[0]).toEqual(
			expect.objectContaining({
				action: "exportMulti",
				payload: expect.objectContaining({ exportId: "mp4-1", params: { fps: 30 } }),
			}),
		);
	});

	it("preserves confirmed cancellation as a typed error", async () => {
		vi.stubGlobal("window", {
			electronAPI: {
				invokeNativeBridge: vi.fn(async () => ({
					ok: false,
					error: { code: "CANCELLED", message: "Export cancelled.", retryable: false },
				})),
			},
		});
		for (const run of [
			() => exportGifNative([], "/tmp/test.gif", undefined, undefined, "gif-2"),
			() => exportMultiNative([], "/tmp/test.mp4", undefined, undefined, "mp4-2"),
		]) {
			const error = await run().catch((e: unknown) => e);
			expect(error).toBeInstanceOf(NativeBridgeRequestError);
			expect(error).toMatchObject({ code: "CANCELLED", message: "Export cancelled." });
		}
	});
});

describe("queryFontsInstalled", () => {
	const answering = (response: unknown) => {
		const invoke = vi.fn(async (_request: NativeBridgeRequest) => response);
		vi.stubGlobal("window", { electronAPI: { invokeNativeBridge: invoke } });
		return invoke;
	};

	it("asks the compositor domain and returns what the machine says", async () => {
		const invoke = answering({
			ok: true,
			data: { installed: { "CF Asty Std Black": false, Inter: true } },
		});
		expect(await queryFontsInstalled(["CF Asty Std Black", "Inter"])).toEqual({
			"CF Asty Std Black": false,
			Inter: true,
		});
		expect(invoke.mock.calls[0]?.[0]).toEqual(
			expect.objectContaining({
				domain: "compositor",
				action: "fontsInstalled",
				payload: { names: ["CF Asty Std Black", "Inter"] },
			}),
		);
	});

	it("answers every name true when the bridge fails", async () => {
		answering({
			ok: false,
			error: { code: "INTERNAL", message: "boom", retryable: false },
		});
		expect(await queryFontsInstalled(["A", "B"])).toEqual({ A: true, B: true });
	});

	it("answers every name true when there is no bridge", async () => {
		vi.stubGlobal("window", {});
		expect(await queryFontsInstalled(["A"])).toEqual({ A: true });
	});

	it("answers every name true when the bridge says nothing (a browser tab)", async () => {
		answering({ ok: true, data: null });
		expect(await queryFontsInstalled(["A"])).toEqual({ A: true });
	});

	it("answers every name true when the answer carries no list", async () => {
		answering({ ok: true, data: {} });
		expect(await queryFontsInstalled(["A"])).toEqual({ A: true });
		answering({ ok: true, data: { installed: null } });
		expect(await queryFontsInstalled(["toString"])).toEqual({ toString: true });
	});

	it("reads only a plain false as missing, and answers a name the machine skipped with true", async () => {
		answering({ ok: true, data: { installed: { A: false, B: "no", C: 0 } } });
		expect(await queryFontsInstalled(["A", "B", "C", "D"])).toEqual({
			A: false,
			B: true,
			C: true,
			D: true,
		});
	});
});
