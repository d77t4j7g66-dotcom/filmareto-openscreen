// The tables every graphic reads: which fields a kind has, its designed sizes, how many drawn
// words it takes and how long it stays. Nothing here draws.

import {
	GRAPHIC_FIELD_KEYS,
	GRAPHIC_IMAGE_MAX,
	GRAPHIC_NAME_MAX,
	GRAPHIC_TEXT_MAX,
	type GraphicKind,
} from "./model";

type FieldKey = (typeof GRAPHIC_FIELD_KEYS)[number];

/** The fields a kind has, with the longest each takes. A Steps list has none: it has rows. */
export const GRAPHIC_FIELDS: Record<GraphicKind, readonly { key: FieldKey; max: number }[]> = {
	pill: [{ key: "text", max: GRAPHIC_TEXT_MAX }],
	steps: [],
	title: [
		{ key: "text", max: GRAPHIC_TEXT_MAX },
		{ key: "image", max: GRAPHIC_IMAGE_MAX },
	],
	"lower-third": [
		{ key: "name", max: GRAPHIC_NAME_MAX },
		{ key: "role", max: GRAPHIC_NAME_MAX },
		{ key: "image", max: GRAPHIC_IMAGE_MAX },
	],
	follow: [
		{ key: "name", max: GRAPHIC_NAME_MAX },
		{ key: "tag", max: GRAPHIC_NAME_MAX },
	],
};

/**
 * The field a graphic kind cannot be without: a blank one would draw nothing. The pane's inputs and
 * Claude's `setCaptionGraphic` both refuse a blank one, from this one table (a Steps list's is its
 * row text).
 */
export const REQUIRED_GRAPHIC_FIELD = {
	pill: "text",
	title: "text",
	steps: "text",
	"lower-third": "name",
	follow: "name",
} as const satisfies Record<GraphicKind, string>;

/** The kinds the subtitle steps aside for (spec). */
export const STEP_ASIDE_KINDS: readonly GraphicKind[] = ["title", "lower-third", "follow"];

/** Designed sizes in app font units; paddings and pitch in em of the kind's own size (spec). */
export const DESIGN = {
	pill: { sizeUnits: 30, padXEm: 0.6, padYEm: 0.3 },
	row: { sizeUnits: 26, pitchEm: 1.3, padXEm: 0.7, padYEm: 0.45 },
	title: { sizeUnits: 44, padXEm: 0.7, padYEm: 0.4 },
	lowerName: 30,
	lowerRole: 22,
	followName: 30,
	followTag: 22,
	inkEm: 1.12,
} as const;

/** The drawn-word count a kind takes, [min, max] (spec). Read by setSpeechGraphic, the menu and the tools. */
export const GRAPHIC_WORDS: Record<GraphicKind, readonly [number, number]> = {
	pill: [1, 8],
	steps: [1, 12],
	title: [1, 8],
	"lower-third": [1, 6],
	follow: [1, 4],
};

/** A Steps list shrinks to this share of its size at most (spec). */
export const STEPS_SCALE_MIN = 0.8;
/** The longest a Steps list spans, seconds (spec). */
export const STEPS_SPAN_MAX_S = 45;
/** The gap under the subtitle, px of the 1080 by 1920 reference (spec). */
export const STEPS_GAP_PX = 16;

/** How long a graphic stays, in ms (spec). */
export const TIMING = {
	pill: { minMs: 1200, maxMs: 6000 },
	title: { afterMs: 1200, minMs: 1500, maxMs: 4000 },
	lowerThird: { minMs: 3000, maxMs: 6000 },
	follow: { minMs: 3000, maxMs: 4000 },
	steps: { afterMs: 1500 },
} as const;

/** Above emphasis (`EMPHASIS_Z_INDEX_BASE`, 150 000), below nothing the app draws. */
export const SPEECH_GRAPHIC_Z_INDEX_BASE = 160_000;

const LABEL_KEYS: ReadonlyMap<string, string> = new Map([
	["pill", "pill"],
	["steps", "steps"],
	["title", "title"],
	["lower-third", "lowerThird"],
	["follow", "follow"],
]);

/** The i18n suffix of a kind, or null for a kind this build does not know. */
export function graphicLabelKey(kind: string): string | null {
	return LABEL_KEYS.get(kind) ?? null;
}
