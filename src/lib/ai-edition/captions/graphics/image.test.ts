// @vitest-environment jsdom
// The picture a Title or a Lower third carries: fitted to the stored size, never enlarged, and
// refused with a message when it is not an image or stays too big.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileToImageDataUrl, fitSide, IMAGE_MAX_FILE_BYTES, IMAGE_MAX_SIDE } from "./image";

describe("fitSide", () => {
	it("scales the long side down to the maximum, keeping the aspect", () => {
		expect(IMAGE_MAX_SIDE).toBe(512);
		expect(fitSide(2000, 1000)).toEqual({ width: 512, height: 256 });
		expect(fitSide(1000, 2000)).toEqual({ width: 256, height: 512 });
	});

	it("never upscales", () => {
		expect(fitSide(300, 200)).toEqual({ width: 300, height: 200 });
	});

	it("never returns a zero side", () => {
		expect(fitSide(0, 100)).toEqual({ width: 1, height: 100 });
		expect(fitSide(4000, 1).height).toBe(1);
	});

	it("takes another maximum", () => {
		expect(fitSide(400, 200, 100)).toEqual({ width: 100, height: 50 });
	});
});

describe("fileToImageDataUrl", () => {
	it("rejects a file that is not an image", async () => {
		const file = new File(["hello"], "note.txt", { type: "text/plain" });
		await expect(fileToImageDataUrl(file)).rejects.toThrow("not an image");
	});

	it("rejects as unreadable when there is no decoder (jsdom)", async () => {
		const file = new File(["x"], "a.png", { type: "image/png" });
		await expect(fileToImageDataUrl(file)).rejects.toMatchObject({ code: "unreadable" });
	});
});

describe("fileToImageDataUrl: the contract, with a stubbed decoder and canvas", () => {
	const png = (size = 3) => new File([new Uint8Array(size)], "a.png", { type: "image/png" });
	let close: ReturnType<typeof vi.fn>;
	let drawn: Array<[number, number]>;
	let alpha: boolean;
	let urls: Record<string, string>;
	let calls: Array<[string, number | undefined]>;

	beforeEach(() => {
		close = vi.fn();
		drawn = [];
		calls = [];
		alpha = false;
		urls = { "image/png": "data:image/png;base64,PNG", "image/jpeg": "data:image/jpeg;base64,J" };
		vi.stubGlobal(
			"createImageBitmap",
			vi.fn(async () => ({ width: 2000, height: 1000, close })),
		);
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({
			drawImage: (_i: unknown, _x: number, _y: number, w: number, h: number) => drawn.push([w, h]),
			getImageData: () => ({ data: new Uint8ClampedArray([0, 0, 0, alpha ? 0 : 255]) }),
		})) as never);
		vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockImplementation(((
			type: string,
			quality?: number,
		) => {
			calls.push([type, quality]);
			return quality === 0.6 && urls.second ? urls.second : (urls[type] as string);
		}) as never);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it("draws at the fitted size and gives JPEG 0.85 when there is no alpha", async () => {
		await expect(fileToImageDataUrl(png())).resolves.toBe("data:image/jpeg;base64,J");
		expect(drawn).toEqual([[512, 256]]);
		expect(calls).toEqual([["image/jpeg", 0.85]]);
		expect(close).toHaveBeenCalledTimes(1);
	});

	it("gives PNG when there is alpha", async () => {
		alpha = true;
		await expect(fileToImageDataUrl(png())).resolves.toBe("data:image/png;base64,PNG");
		expect(calls).toEqual([["image/png", undefined]]);
	});

	it("tries JPEG 0.6 once when 0.85 is over maxChars", async () => {
		urls["image/jpeg"] = `data:image/jpeg;base64,${"A".repeat(50)}`;
		urls.second = "data:image/jpeg;base64,S";
		await expect(fileToImageDataUrl(png(), { maxChars: 30 })).resolves.toBe(urls.second);
		expect(calls).toEqual([
			["image/jpeg", 0.85],
			["image/jpeg", 0.6],
		]);
	});

	it("rejects too-big when still over maxChars, and releases the bitmap", async () => {
		urls["image/jpeg"] = `data:image/jpeg;base64,${"A".repeat(50)}`;
		await expect(fileToImageDataUrl(png(), { maxChars: 30 })).rejects.toMatchObject({
			code: "too-big",
		});
		expect(close).toHaveBeenCalledTimes(1);
	});

	it("rejects an alpha picture over maxChars as too-big", async () => {
		alpha = true;
		await expect(fileToImageDataUrl(png(), { maxChars: 5 })).rejects.toMatchObject({
			code: "too-big",
		});
	});

	it("honours maxSide", async () => {
		await fileToImageDataUrl(png(), { maxSide: 100 });
		expect(drawn).toEqual([[100, 50]]);
	});

	it("refuses a file over the size cap before decoding it", async () => {
		const big = png();
		Object.defineProperty(big, "size", { value: IMAGE_MAX_FILE_BYTES + 1 });
		await expect(fileToImageDataUrl(big)).rejects.toMatchObject({ code: "too-big" });
		expect(createImageBitmap).not.toHaveBeenCalled();
	});

	it("rejects a non-image file as not-image without decoding", async () => {
		const text = new File(["x"], "n.txt", { type: "text/plain" });
		await expect(fileToImageDataUrl(text)).rejects.toMatchObject({ code: "not-image" });
		expect(createImageBitmap).not.toHaveBeenCalled();
	});

	it("rejects unreadable when the decoder fails, and releases the bitmap when the canvas throws", async () => {
		vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("bad")));
		await expect(fileToImageDataUrl(png())).rejects.toMatchObject({ code: "unreadable" });
		vi.stubGlobal(
			"createImageBitmap",
			vi.fn(async () => ({ width: 10, height: 10, close })),
		);
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
		await expect(fileToImageDataUrl(png())).rejects.toMatchObject({ code: "unreadable" });
		expect(close).toHaveBeenCalledTimes(1);
	});
});
