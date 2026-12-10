// The bounds of the caption settings, apart from `settings.ts` so the look model can read them
// without importing it (`settings.ts` will read looks, from the next task on, so the other way
// round would be a cycle). Dependency-free, like `wordsPerLine.ts`. `settings.ts` re-exports the
// ones it always exported, so no importer changes.

/** The most and fewest characters a line may hold. */
export const CAPTION_MAX_CHARS_PER_LINE_MIN = 8;
export const CAPTION_MAX_CHARS_PER_LINE_MAX = 60;

/** The font sizes the Captions pane offers, in px at a 1080-high frame. */
export const CAPTION_FONT_SIZE_MIN = 16;
export const CAPTION_FONT_SIZE_MAX = 140;

/**
 * Plate opacity bounds. The on/off state belongs to the plate choice alone: an opacity
 * that reached 0 was a second way to switch the plate off, and one past 90% hid the plate's
 * edge against a dark frame for no gain in legibility.
 */
export const CAPTION_PLATE_OPACITY_MIN = 0.4;
export const CAPTION_PLATE_OPACITY_MAX = 0.9;

/** Aspect ratio at or above which a frame counts as landscape for the safe column. */
export const CAPTION_LANDSCAPE_ASPECT = 1.5;

/** Upper bound for the vertical inset, in % of the frame. 50 puts the anchored edge
 *  on the midline — past that the anchor would point into the far half of the frame,
 *  which is what the opposite anchor is for. */
export const CAPTION_INSET_Y_MAX = 50;

/** Upper bound for the horizontal inset. A finer adjustment on a narrower axis: the
 *  column is already inset from the frame edge, and pushing much past this eats the
 *  wrap width without moving the caption anywhere useful. */
export const CAPTION_INSET_X_MAX = 25;

/** The lowest a caption goes, % up from the bottom, when no look says otherwise. Below this is the
 *  platforms' own text. A look keeps its own floor for each shape of frame (`LookPlacement`). Lives
 *  here, with the other bounds, so the look catalog can read it without importing the face guard;
 *  `faceSafe.ts` re-exports it. */
export const CAPTION_FLOOR_INSET = 11;
