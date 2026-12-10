import { type CSSProperties, type RefObject, useEffect, useState } from "react";
import { type PreviewRotation, previewAspect } from "@/lib/cameraPreviewAspect";

export interface CameraPreviewShape {
	/**
	 * Puts the picture's shape in the `--cam-aspect` custom property of the preview box. Undefined
	 * until the camera has said what it delivers, so the box keeps its own CSS fallback (16:9)
	 * while the picture is still loading and for the placeholder around it.
	 */
	style: CSSProperties | undefined;
	/** The picture is taller than it is wide, so it is fitted whole into the box instead of covering it. */
	portrait: boolean;
}

/**
 * Follows the shape of a live camera preview.
 *
 * Reads the `<video>`'s own size on `loadedmetadata` and on `resize` (a camera that changes
 * format mid-stream fires the second), starts from unknown again whenever the stream is
 * swapped or goes away, so the shape of the previous camera never lingers on the next one.
 *
 * Call it after the effect that attaches `stream` to the element.
 */
export function useCameraPreviewShape(
	videoRef: RefObject<HTMLVideoElement | null>,
	stream: MediaStream | null,
	rotation?: PreviewRotation,
): CameraPreviewShape {
	const [size, setSize] = useState<{ width: number; height: number } | null>(null);

	useEffect(() => {
		const video = videoRef.current;
		if (!video || !stream) return;
		const read = () => {
			const { videoWidth: width, videoHeight: height } = video;
			if (!(width > 0 && height > 0)) {
				setSize(null);
				return;
			}
			setSize((prev) =>
				prev?.width === width && prev.height === height ? prev : { width, height },
			);
		};
		read();
		video.addEventListener("loadedmetadata", read);
		video.addEventListener("resize", read);
		return () => {
			video.removeEventListener("loadedmetadata", read);
			video.removeEventListener("resize", read);
			setSize(null);
		};
	}, [videoRef, stream]);

	if (!size) return { style: undefined, portrait: false };
	const aspect = previewAspect(size, rotation);
	return { style: { "--cam-aspect": aspect } as CSSProperties, portrait: aspect < 1 };
}
