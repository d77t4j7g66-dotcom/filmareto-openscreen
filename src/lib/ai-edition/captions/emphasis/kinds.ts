// The seven emphasis kinds: how many words each takes, what each draws, and the packs the
// Customize pane offers. The numbers are the spec's (sizes in app font units: 1080 / 1920 of a
// pixel of the 1080 by 1920 reference).

import { EMPHASIS_KINDS, type EmphasisKind, emphasisKindsOf, type Look } from "../../looks/model";

export type BigKind = Exclude<EmphasisKind, "key-word">;

/** The fewest and most words each kind takes. */
export const EMPHASIS_WORDS: Record<EmphasisKind, readonly [number, number]> = {
	wide: [1, 3],
	capitals: [1, 2],
	"serif-word": [1, 1],
	box: [2, 6],
	"key-word": [1, 1],
	counter: [1, 2],
	invert: [1, 1],
};

export const BIG_KINDS: readonly BigKind[] = [
	"wide",
	"capitals",
	"serif-word",
	"box",
	"counter",
	"invert",
];

export function isBigKind(kind: EmphasisKind): kind is BigKind {
	return kind !== "key-word";
}

/**
 * The kinds the look draws: the ones it lists, and Key word in line besides when it lists any
 * (the fallback of the picker, whatever the look says). A look with no kinds draws none.
 */
export function drawnKindsOf(look: Look): EmphasisKind[] {
	const kinds = emphasisKindsOf(look);
	if (kinds.length === 0 || kinds.includes("key-word")) return kinds;
	return [...kinds, "key-word"];
}

export interface KindDesign {
	font: "big" | "serif" | "wide";
	upper: boolean;
	sizeUnits: number;
	color: "emphasis" | "white";
}

/** A Box draws its text in `look.emphasis.box.text`; the rest are the colors named here. */
export const EMPHASIS_DESIGN: Record<BigKind, KindDesign> = {
	wide: { font: "wide", upper: true, sizeUnits: 79, color: "emphasis" },
	capitals: { font: "big", upper: true, sizeUnits: 67, color: "emphasis" },
	"serif-word": { font: "serif", upper: false, sizeUnits: 101, color: "emphasis" },
	box: { font: "big", upper: true, sizeUnits: 43, color: "emphasis" },
	counter: { font: "big", upper: true, sizeUnits: 67, color: "emphasis" },
	invert: { font: "big", upper: true, sizeUnits: 102, color: "white" },
};

/** Every big kind is set tight. */
export const TRACKING_EM = -0.03;
/** A kind is picked on its own only when it keeps this much of its designed size. */
export const FIT_MIN = 0.8;
/** The inline mark is this much bigger than the subtitle. */
export const INLINE_SIZE_MUL = 1.18;
/** App font units per pixel of the 1080 by 1920 reference (1080 / 1920). */
export const PX_PER_UNIT = 0.5625;
/** The widest a portrait lockup gets: 780 px. */
export const WIDTH_PORTRAIT_UNITS = 438.75;
/** The gap between two lines of a lockup: 10 px. */
export const GAP_UNITS = 5.625;

/** Each pack keeps its own order, and nothing reorders it. */
export const EMPHASIS_PACKS: Record<"calm" | "strong" | "all", readonly EmphasisKind[]> = {
	calm: ["key-word", "serif-word", "counter"],
	strong: ["wide", "capitals", "box", "counter", "invert"],
	all: [...EMPHASIS_KINDS],
};
