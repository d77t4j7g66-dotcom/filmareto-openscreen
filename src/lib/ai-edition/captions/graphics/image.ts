// A picture for a Title or a Lower third: a data URL small enough for the project file. The model
// keeps data URLs of at most `GRAPHIC_IMAGE_MAX` characters; this brings a picked file under it.

import { GRAPHIC_IMAGE_MAX } from "./model";

export const IMAGE_MAX_SIDE = 512;

/** The largest file decoded: a bigger one is refused before the browser reads it. */
export const IMAGE_MAX_FILE_BYTES = 5 * 1024 * 1024;

export type ImageErrorCode = "not-image" | "unreadable" | "too-big";

/** Why a picked file cannot be a graphic's image; the pane maps `code` to its own words. */
export class ImageError extends Error {
	constructor(
		readonly code: ImageErrorCode,
		message: string,
	) {
		super(message);
		this.name = "ImageError";
	}
}

const notImage = () => new ImageError("not-image", "The file is not an image");
const unreadable = () => new ImageError("unreadable", "The image could not be read");
const tooBig = () => new ImageError("too-big", "The image is too large: use a smaller one");

/** The size that fits `max` on its long side, keeping the aspect. Never enlarges, never 0. */
export function fitSide(
	width: number,
	height: number,
	max: number = IMAGE_MAX_SIDE,
): { width: number; height: number } {
	const w = Math.max(1, Math.round(width));
	const h = Math.max(1, Math.round(height));
	const scale = Math.min(1, max / Math.max(w, h));
	return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

async function loadImage(file: File): Promise<ImageBitmap> {
	if (typeof createImageBitmap !== "function") throw unreadable();
	try {
		return await createImageBitmap(file);
	} catch {
		throw unreadable();
	}
}

function hasAlpha(context: CanvasRenderingContext2D, width: number, height: number): boolean {
	const { data } = context.getImageData(0, 0, width, height);
	for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
	return false;
}

/**
 * Draw the file on a canvas at `fitSide` and return it as a data URL: PNG when it has transparency,
 * else JPEG at 0.85, tried once more at 0.6 when over `maxChars`. Rejects with an {@link ImageError}
 * (`not-image`, `unreadable`, `too-big`); a file over {@link IMAGE_MAX_FILE_BYTES} is refused
 * before it is decoded.
 */
export async function fileToImageDataUrl(
	file: File,
	options: { maxSide?: number; maxChars?: number } = {},
): Promise<string> {
	const { maxSide = IMAGE_MAX_SIDE, maxChars = GRAPHIC_IMAGE_MAX } = options;
	if (!file.type.startsWith("image/")) throw notImage();
	if (file.size > IMAGE_MAX_FILE_BYTES) throw tooBig();
	const image = await loadImage(file);
	try {
		const { width, height } = fitSide(image.width, image.height, maxSide);
		if (typeof document === "undefined") throw unreadable();
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = height;
		const context = canvas.getContext("2d");
		if (!context) throw unreadable();
		context.drawImage(image, 0, 0, width, height);
		if (hasAlpha(context, width, height)) {
			const png = canvas.toDataURL("image/png");
			if (png.length <= maxChars) return png;
			throw tooBig();
		}
		const first = canvas.toDataURL("image/jpeg", 0.85);
		if (first.length <= maxChars) return first;
		const second = canvas.toDataURL("image/jpeg", 0.6);
		if (second.length <= maxChars) return second;
		throw tooBig();
	} finally {
		image.close?.();
	}
}
