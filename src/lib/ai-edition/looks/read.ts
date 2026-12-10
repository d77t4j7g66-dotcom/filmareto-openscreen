// Reading a look off a project, and which shape of frame it is read for. Imports nothing from
// `captions/settings.ts` at runtime, so `settings.ts` can import it (the other way round would be
// a cycle).

import { CAPTION_LANDSCAPE_ASPECT } from "../captions/limits";
import type { AxcutDocument } from "../schema";
import { type Look, readLook } from "./model";

/**
 * The look a project carries, or null when it carries none or what it carries is not a look
 * (garbage, a number that is not finite, another `version`). A new, clamped object each time.
 * Null means the project draws as an old project does; it is never an error.
 */
export function readProjectLook(doc: AxcutDocument | null | undefined): Look | null {
	return readLook(doc?.project?.look);
}

/**
 * The shape of frame a look keeps a position for: landscape from the same aspect the safe column
 * calls landscape (`captionSafeColumn`), portrait below it. So 1:1, 4:3 and 4:5 use the portrait
 * numbers.
 */
export function lookKindForAspect(aspectValue: number): "portrait" | "landscape" {
	return aspectValue >= CAPTION_LANDSCAPE_ASPECT ? "landscape" : "portrait";
}
