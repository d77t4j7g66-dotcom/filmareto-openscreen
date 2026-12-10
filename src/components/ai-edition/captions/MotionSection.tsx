// How the subtitles move, under the looks: the Captioneer-style choice of what animates (the whole
// line, or word by word) and how it comes in. Both write the look's copy on this project, each one
// undo step through `applyEdit`. Only what the compositor already plays is offered.

import { useScopedT } from "@/contexts/I18nContext";
import {
	type Look,
	SUBTITLE_ENTRANCES,
	type SubtitleEntrance,
	subtitleEntranceOf,
} from "@/lib/ai-edition/looks/model";
import { withLookMotion } from "@/lib/ai-edition/looks/project";
import { readProjectLook } from "@/lib/ai-edition/looks/read";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import shell from "../NewEditorShell.module.css";
import { applyEdit } from "./captionEdits";
import styles from "./MotionSection.module.css";

const ENTRANCE_KEY: Record<SubtitleEntrance, string> = {
	none: "none",
	fade: "fade",
	rise: "rise",
	"slide-left": "slide",
	pop: "pop",
	typewriter: "typewriter",
};

/**
 * Typing reveals the drawn block from the left, plate and both lines at once. On a one-line caption
 * with no plate that reads as typing; on anything else it cuts the plate and the second line, so it
 * is not offered there.
 */
export function typewriterFits(look: Look): boolean {
	const { subtitle } = look;
	return (
		!subtitle.twoLines &&
		!subtitle.fx?.linePlate &&
		!subtitle.backgroundEnabled &&
		subtitle.activeWordPill === null
	);
}

export function MotionSection() {
	const t = useScopedT("settings");
	const document = useProjectStore((s) => s.document);
	const look = document ? readProjectLook(document) : null;
	if (!look) return null;
	const entrance = subtitleEntranceOf(look);
	const typeFits = typewriterFits(look);

	return (
		<>
			<div className={shell.sectionLabel}>{t("captions.motion.title")}</div>
			<div className={styles.section}>
				<div className={styles.subLabel} id="captions-motion-by">
					{t("captions.motion.by")}
				</div>
				<div role="group" aria-labelledby="captions-motion-by" className={styles.row2}>
					{([false, true] as const).map((build) => (
						<button
							key={String(build)}
							type="button"
							className={`${shell.btn} ${shell.btnSecondary} ${styles.choice}`}
							aria-pressed={look.subtitle.build === build}
							onClick={() => void applyEdit((doc) => withLookMotion(doc, { build }))}
						>
							{t(build ? "captions.motion.byWord" : "captions.motion.byLine")}
						</button>
					))}
				</div>

				<div className={styles.subLabel} id="captions-motion-entrance">
					{t("captions.motion.entrance")}
				</div>
				<div role="group" aria-labelledby="captions-motion-entrance" className={styles.row3}>
					{SUBTITLE_ENTRANCES.map((id) => {
						const off = id === "typewriter" && !typeFits;
						return (
							<button
								key={id}
								type="button"
								className={`${shell.btn} ${shell.btnSecondary} ${styles.choice}`}
								aria-pressed={entrance === id}
								disabled={off}
								title={off ? t("captions.motion.typewriterOff") : undefined}
								onClick={() => void applyEdit((doc) => withLookMotion(doc, { entrance: id }))}
							>
								{t(`captions.motion.${ENTRANCE_KEY[id]}`)}
							</button>
						);
					})}
				</div>
				{!typeFits ? <p className={styles.note}>{t("captions.motion.typewriterOff")}</p> : null}
			</div>
		</>
	);
}
