// What the caption list offers for a range of words: the five graphic kinds, each with the words it
// would take, or the reason it cannot. The list only draws it; the writes are `ops.ts`, which
// enforces the same table (`GRAPHIC_WORDS`) and counts the same DRAWN words.

import { Heading1, ListOrdered, type LucideIcon, PanelBottom, Tag, UserPlus } from "lucide-react";
import { GRAPHIC_WORDS } from "./kinds";
import { GRAPHIC_KINDS, GRAPHIC_ROWS_MAX, type GraphicKind } from "./model";

export interface GraphicChoice {
	kind: GraphicKind;
	/** Why the kind cannot be chosen: the count (`min`, `max`) is the kind's own, rows or words. */
	disabled: null | { reason: "words" | "rows"; min: number; max: number };
}

/**
 * The five kinds in the order pill, steps, title, lower third, follow. A kind is disabled with
 * `"words"` when the drawn words (shown, with text) are outside its range, and Steps list with
 * `"rows"` when the list it would join already holds `GRAPHIC_ROWS_MAX` rows.
 */
export function graphicChoices(
	words: readonly { text: string; hidden?: boolean }[],
	stepsRows: number,
): GraphicChoice[] {
	const drawn = words.filter((word) => !word.hidden && word.text.trim() !== "").length;
	return GRAPHIC_KINDS.map((kind): GraphicChoice => {
		const [min, max] = GRAPHIC_WORDS[kind];
		if (drawn < min || drawn > max) return { kind, disabled: { reason: "words", min, max } };
		if (kind === "steps" && stepsRows >= GRAPHIC_ROWS_MAX) {
			return { kind, disabled: { reason: "rows", min: 1, max: GRAPHIC_ROWS_MAX } };
		}
		return { kind, disabled: null };
	});
}

const ICONS: Record<GraphicKind, LucideIcon> = {
	pill: Tag,
	steps: ListOrdered,
	title: Heading1,
	"lower-third": PanelBottom,
	follow: UserPlus,
};

/** The small icon of a kind (the list's rows, and the graphics lane); none for a kind this build lacks. */
export function graphicIcon(kind: string): LucideIcon | null {
	return (ICONS as Record<string, LucideIcon | undefined>)[kind] ?? null;
}
