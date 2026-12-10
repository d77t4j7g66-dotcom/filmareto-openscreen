import { RotateCcw, RotateCw } from "lucide-react";
import { useScopedT } from "@/contexts/I18nContext";
import {
	type CameraPicture,
	type QuarterTurns,
	rotationOfPicture,
	turnablePicture,
} from "@/lib/ai-edition/document/cameraRotation";
import { clipUnderPlayhead } from "@/lib/ai-edition/store/editorSettings";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { turnCamRotation } from "@/lib/camRotation";
import { canRotateCamera } from "@/utils/platformUtils";
import panes from "../NewEditorShell.module.css";
import styles from "./EditorShellV4.module.css";

interface CameraRotateControlProps {
	/** `useTimeline`'s action: one document patch, so one undo step for the turn and what follows it. */
	setCameraRotation: (
		assetId: string,
		picture: CameraPicture,
		rotation: QuarterTurns,
	) => Promise<boolean> | boolean | void;
	/**
	 * The editor's shared timeline write queue (`useSequentialTimelineOps`). A turn is a
	 * read-modify-write of the whole document like every other timeline edit, so two quick clicks
	 * must not both start from the document before the first: each turn reads the turn the file
	 * has when its place in the queue comes, so two clicks make two quarter turns and two undo
	 * steps. Without it the turn runs at once.
	 */
	enqueueWrite?: <T>(task: () => Promise<T> | T) => Promise<T>;
}

/**
 * "Rotate camera", for a camera that was filmed on its side: turn left, turn right, and the angle
 * the picture is turned by now.
 *
 * It acts on the asset of the clip under the playhead, the same clip the pane's other camera
 * controls name (`SegmentScoped`), and on the picture of it that is a camera: the camera file of a
 * screen take (`"camera"`), or, for a take that is itself the camera, its own picture (`"main"`).
 * The picture of a screen take is never offered (`turnablePicture`). The turn is a fact about that
 * one file, so every clip of the asset follows it.
 *
 * Where a turned camera cannot be drawn yet (`canRotateCamera`: only macOS turns the picture where
 * it is decoded), the control is replaced by a notice rather than storing a turn the preview and
 * the export would not show.
 */
export function CameraRotateControl({ setCameraRotation, enqueueWrite }: CameraRotateControlProps) {
	const t = useScopedT("editor");
	// Primitives only: a selector that returned a new object would re-render on every store change.
	const asset = useProjectStore((s) => {
		const clip = clipUnderPlayhead(s.document, s.currentTimeSec);
		return s.document?.assets.find((candidate) => candidate.id === clip?.assetId);
	});
	const picture = turnablePicture(asset);
	if (!asset || !picture) return null;
	const target = { assetId: asset.id, picture, rotation: rotationOfPicture(asset, picture) };

	if (!canRotateCamera()) {
		return (
			<div className={panes.paneRow}>
				<span className={panes.label}>{t("studio.cameraRotate")}</span>
				<span className={styles.recRowMuted}>{t("studio.cameraRotationUnsupported")}</span>
			</div>
		);
	}

	const turn = (direction: "left" | "right") => {
		const { assetId, picture: turned } = target;
		const run = async () => {
			// The turn the file has NOW: a turn queued before this one has been saved by then.
			const live = useProjectStore.getState().document?.assets.find((a) => a.id === assetId);
			if (!live) return;
			await setCameraRotation(
				assetId,
				turned,
				turnCamRotation(rotationOfPicture(live, turned), direction),
			);
		};
		void (enqueueWrite ? enqueueWrite(run) : run());
	};

	return (
		<div className={panes.paneRow}>
			<span className={panes.label}>{t("studio.cameraRotate")}</span>
			<div className={styles.recRotate} role="group" aria-label={t("studio.cameraRotate")}>
				<button
					type="button"
					aria-label={t("studio.cameraRotateLeft")}
					title={t("studio.cameraRotateLeft")}
					data-testid="camera-rotate-left"
					onClick={() => turn("left")}
				>
					<RotateCcw size={14} />
				</button>
				<span data-testid="camera-rotation-angle">{target.rotation}°</span>
				<button
					type="button"
					aria-label={t("studio.cameraRotateRight")}
					title={t("studio.cameraRotateRight")}
					data-testid="camera-rotate-right"
					onClick={() => turn("right")}
				>
					<RotateCw size={14} />
				</button>
			</div>
		</div>
	);
}
