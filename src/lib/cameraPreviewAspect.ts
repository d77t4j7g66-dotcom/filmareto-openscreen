/** The shape both recorder previews have until the camera has said what its picture is. */
export const DEFAULT_PREVIEW_ASPECT = 16 / 9;

export type PreviewRotation = 0 | 90 | 180 | 270;

/**
 * Width over height of the picture a recorder preview shows.
 *
 * `size` is what the camera delivers (a `<video>`'s `videoWidth`/`videoHeight`). A quarter turn
 * swaps the sides, because the preview is turned by that much; no turn and a half turn keep them.
 * A size that cannot be a picture yet (missing, zero, not a finite number: a `<video>` reports
 * 0x0 until its metadata has loaded) gives 16:9, so a bad value never reaches `aspect-ratio`.
 */
export function previewAspect(
	size: { width: number; height: number } | null | undefined,
	rotation?: PreviewRotation,
): number {
	if (!size) return DEFAULT_PREVIEW_ASPECT;
	const { width, height } = size;
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
		return DEFAULT_PREVIEW_ASPECT;
	}
	const quarterTurn = rotation === 90 || rotation === 270;
	return quarterTurn ? height / width : width / height;
}
