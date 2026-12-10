import { useMemo } from "react";
import {
	deriveCaptionAndGraphicLayers,
	getCaptionSettings,
	getCaptionTranslations,
} from "@/lib/ai-edition/captions";
import {
	emphasisBoxes,
	findCollisions,
	freeBoxes,
	type GraphicBox,
	graphicBoxes,
} from "@/lib/ai-edition/captions/graphics/boxes";
import { readProjectLook } from "@/lib/ai-edition/looks/read";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";

/**
 * The paused preview's warning: an outline in the warn colour round every graphic that sits on
 * another at the playhead. DOM over the preview only: never in the scene the export draws from,
 * and it never takes a pointer event. The boxes of the whole project depend on the document and
 * the aspect, not on time; the playhead only picks which pairs are live.
 */
export function GraphicCollisionOverlay({
	aspectValue,
	playing,
}: {
	aspectValue: number;
	playing: boolean;
}) {
	const document = useProjectStore((state) => state.document);
	const currentTimeSec = useProjectStore((state) => state.currentTimeSec);

	const boxes = useMemo<GraphicBox[]>(() => {
		const look = document ? readProjectLook(document) : null;
		if (!document || !look) return [];
		const settings = getCaptionSettings(document, aspectValue);
		const layers = deriveCaptionAndGraphicLayers(
			document,
			settings,
			getCaptionTranslations(document),
		);
		return [
			...graphicBoxes({ pieces: layers.graphics.pieces, look, aspectValue, settings }),
			...emphasisBoxes({ pieces: layers.pieces, look, aspectValue, settings }),
			...freeBoxes(document),
		];
	}, [document, aspectValue]);

	if (playing || boxes.length === 0) return null;
	const live = new Set<GraphicBox>();
	for (const { a, b } of findCollisions(boxes, Math.round(currentTimeSec * 1000))) {
		live.add(a);
		live.add(b);
	}
	return (
		<>
			{[...live].map((box) => (
				<div
					key={`${box.id}-${box.startMs}`}
					aria-hidden="true"
					data-testid="graphic-collision"
					style={{
						position: "absolute",
						left: `${box.rect.x}%`,
						top: `${box.rect.y}%`,
						width: `${box.rect.w}%`,
						height: `${box.rect.h}%`,
						border: "2px solid var(--warn)",
						pointerEvents: "none",
						boxSizing: "border-box",
					}}
				/>
			))}
		</>
	);
}
