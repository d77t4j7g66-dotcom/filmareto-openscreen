import { CAPTION_LANDSCAPE_ASPECT } from "@/lib/ai-edition/captions/limits";
import { PORTRAIT_FRAME } from "@/lib/ai-edition/looks/model";
import { usePreviewGuides } from "@/lib/ai-edition/store/previewGuides";

const { width, height, safe } = PORTRAIT_FRAME;

// The spec's safe frame as percentages of the portrait frame.
const SAFE_RECT = {
	left: `${(safe.x[0] / width) * 100}%`,
	top: `${(safe.y[0] / height) * 100}%`,
	width: `${((safe.x[1] - safe.x[0]) / width) * 100}%`,
	height: `${((safe.y[1] - safe.y[0]) / height) * 100}%`,
};

/**
 * The portrait safe frame, drawn over the preview only: the rectangle the platforms' interface
 * leaves free. Nothing in portrait only, nothing in the export, and it never takes a pointer event.
 */
export function SafeFrameOverlay({ aspectValue }: { aspectValue: number }) {
	const on = usePreviewGuides((s) => s.safeFrame);
	if (!on || aspectValue >= CAPTION_LANDSCAPE_ASPECT) return null;
	return (
		<div
			aria-hidden="true"
			data-testid="safe-frame-overlay"
			style={{
				position: "absolute",
				...SAFE_RECT,
				border: "1px dashed var(--meta)",
				pointerEvents: "none",
				boxSizing: "border-box",
			}}
		/>
	);
}
