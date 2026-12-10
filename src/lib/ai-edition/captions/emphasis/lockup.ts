// The geometry of a lockup: the stack of small and big lines that takes the subtitle's place,
// laid out bottom up from one edge in app font units. Pure: no canvas, the widths come from the
// font table (`metrics.ts`). Every length is worked out at scale 1 and then multiplied by the
// face guard's `scale`, so a guarded lockup is the same picture, smaller.

import type { Look } from "../../looks/model";
import type { CaptionSettings } from "../settings";
import { type CounterParts, counterParts } from "./counter";
import { bigLines, fontOf, kindFit, showBig, sizeForRoom } from "./fit";
import { type BigKind, EMPHASIS_DESIGN, GAP_UNITS, PX_PER_UNIT, TRACKING_EM } from "./kinds";
import { fontBoxOf, lineWidthUnits } from "./metrics";

export interface LockupContext {
	look: Look;
	/** `limitUnits(look, aspect)`. */
	limit: number;
	settings: Pick<
		CaptionSettings,
		| "fontFamily"
		| "fontFallback"
		| "fontSize"
		| "color"
		| "letterEm"
		| "strokeEm"
		| "strokeColor"
		| "shadow"
		| "fx"
	>;
	/** Default 1: multiplies every font size, the gap and every offset (the face guard's scale). */
	scale?: number;
}

/**
 * `before` and `after` are the words as the subtitle shows them, joined by a space. `core` are the
 * transcript's own words: `showBig` is applied here, because a serif word is not in capitals.
 */
export interface LockupInput {
	kind: BigKind;
	before: string;
	core: readonly string[];
	after: string;
	text?: string;
}

export interface LockupElement {
	role: "above" | "big" | "big2" | "below";
	text: string;
	fontFamily: string;
	fontFallback: string | null;
	fontSize: number;
	color: string;
	trackingEm: number;
	/** 1.4 * fontSize. */
	boxHeight: number;
	/** Units from the block's bottom edge up to the centre of the element's box. */
	centre: number;
	/** Units from the bottom edge up. */
	inkBottom: number;
	inkTop: number;
	plate?: { color: string; radiusEm: number; padXEm: number; padYEm: number };
	/** Which of the subtitle's stroke and shadow it takes: small lines all, invert and box none. */
	effects: "subtitle" | "big" | "none";
	blend?: "difference";
	counter?: CounterParts;
}

export interface Lockup {
	/** Top to bottom: above, big, big2, below (an element with no text is not there). */
	elements: LockupElement[];
	heightUnits: number;
	widthUnits: number;
}

const BOX_HEIGHT_EM = 1.4;
/** The em a Box's plate takes before its padding (the ink's line height). */
const PLATE_BASE_EM = 1.12;
const MIN_PAD_Y_EM = 0.04;
const TINY = 1e-6;

interface Line {
	role: LockupElement["role"];
	text: string;
	family: string;
	fallback: string | null;
	size: number;
	color: string;
	trackingEm: number;
	inkHeight: number;
	width: number;
	plate?: LockupElement["plate"];
	effects: LockupElement["effects"];
	blend?: "difference";
	counter?: CounterParts;
}

/** The widest of a family and its stand-in, so the line fits with either installed. */
export function widestUnits(
	lines: readonly string[],
	families: readonly string[],
	upper: boolean,
	trackingEm: number,
): number {
	let widest = 0;
	for (const line of lines) {
		for (const family of families) {
			const width = lineWidthUnits(line, family, 1, { trackingEm, upper });
			if (width > widest) widest = width;
		}
	}
	return widest;
}

/** Where a text box's centre sits for a line whose ink (capitals) is centred on `inkCentre`. */
export function lineBoxCentre(inkCentre: number, family: string, size: number): number {
	const box = fontBoxOf(family);
	return inkCentre + ((box.ascentEm - box.descentEm - box.capEm) / 2) * size;
}

function isUpper(text: string): boolean {
	return text !== text.toLowerCase() && text === text.toUpperCase();
}

export function layOutLockup(input: LockupInput, context: LockupContext): Lockup {
	const { look, limit, settings } = context;
	const scale = context.scale ?? 1;
	const { kind } = input;
	const design = EMPHASIS_DESIGN[kind];
	const lines: Line[] = [];

	const small = (role: "above" | "below", text: string): void => {
		if (text.trim() === "") return;
		const family = settings.fontFamily;
		const trackingEm = settings.fx?.trackingEm ?? 0;
		const options = { trackingEm, letterEm: settings.letterEm, upper: isUpper(text) };
		const width = lineWidthUnits(text, family, settings.fontSize, options);
		// The inset of the compositor's box counts (`sizeForRoom`).
		const size = Math.min(settings.fontSize, sizeForRoom(limit, width / settings.fontSize));
		lines.push({
			role,
			text,
			family,
			fallback: settings.fontFallback,
			size,
			color: settings.color,
			trackingEm,
			inkHeight: fontBoxOf(family).capEm * size,
			width: lineWidthUnits(text, family, size, options),
			effects: "subtitle",
		});
	};

	// The big lines.
	const rawWords = input.text !== undefined ? input.text.split(/\s+/).filter(Boolean) : input.core;
	const shown = rawWords.map((word) => showBig(kind, word));
	let bigTexts: string[];
	let counter: CounterParts | undefined;
	if (kind === "counter") {
		const parts = counterParts(shown);
		if (parts) {
			counter = parts;
			bigTexts = [`${parts.prefix}${parts.value}${parts.suffix}`];
		} else {
			bigTexts = [shown.join(" ")];
		}
	} else {
		bigTexts = bigLines(kind, shown);
	}
	bigTexts = bigTexts.filter((text) => text.trim() !== "");

	const bigLinesOut: Line[] = [];
	if (bigTexts.length > 0) {
		const { family, fallback } = fontOf(look, kind);
		const families = fallback ? [family, fallback] : [family];
		const box = look.emphasis.box;
		const isBox = kind === "box";
		const padX = isBox ? Math.min(Math.max(0, box.padPx[0]) * PX_PER_UNIT, 0.375 * limit) : 0;
		const available = limit - 2 * padX;
		const perUnit = widestUnits(bigTexts, families, design.upper, TRACKING_EM);
		let fit = input.text === undefined ? kindFit(kind, input.core, look, limit) : 0;
		if (fit <= 0) fit = perUnit > 0 ? Math.min(1, available / perUnit) : 1;
		fit = Math.max(fit, TINY);
		let size = Math.max(settings.fontSize, design.sizeUnits * Math.min(1, fit));
		if (perUnit > 0) size = Math.min(size, sizeForRoom(available, perUnit));

		const cap = fontBoxOf(family).capEm;
		const color = isBox ? box.text : kind === "invert" ? "#FFFFFF" : look.emphasis.color;
		let plate: LockupElement["plate"];
		let inkHeight = cap * size;
		if (isBox) {
			const padYEm = Math.max(
				MIN_PAD_Y_EM,
				(cap + (2 * Math.max(0, box.padPx[1]) * PX_PER_UNIT) / size - PLATE_BASE_EM) / 2,
			);
			plate = {
				color: box.fill,
				radiusEm: (Math.max(0, box.radiusPx) * PX_PER_UNIT) / size,
				padXEm: padX / size,
				padYEm,
			};
			inkHeight = (PLATE_BASE_EM + 2 * padYEm) * size;
		}
		bigTexts.forEach((text, index) => {
			bigLinesOut.push({
				role: index === 0 ? "big" : "big2",
				text,
				family,
				fallback,
				size,
				color,
				trackingEm: TRACKING_EM,
				inkHeight,
				width: widestUnits([text], families, design.upper, TRACKING_EM) * size + 2 * padX,
				plate,
				effects: kind === "invert" || isBox ? "none" : "big",
				...(kind === "invert" ? { blend: "difference" as const } : {}),
				...(counter ? { counter } : {}),
			});
		});
	}

	small("above", input.before);
	lines.push(...bigLinesOut);
	small("below", input.after);

	// Bottom up: below, big2, big, above.
	const order: LockupElement["role"][] = ["below", "big2", "big", "above"];
	const byRole = new Map(lines.map((line) => [line.role, line]));
	const placed = new Map<LockupElement["role"], LockupElement>();
	let cursor = 0;
	let widest = 0;
	for (const role of order) {
		const line = byRole.get(role);
		if (!line) continue;
		const inkBottom = cursor;
		const inkTop = inkBottom + line.inkHeight;
		const inkCentre = (inkBottom + inkTop) / 2;
		const centre = lineBoxCentre(inkCentre, line.family, line.size);
		placed.set(role, {
			role,
			text: line.text,
			fontFamily: line.family,
			fontFallback: line.fallback,
			fontSize: line.size * scale,
			color: line.color,
			trackingEm: line.trackingEm,
			boxHeight: BOX_HEIGHT_EM * line.size * scale,
			centre: centre * scale,
			inkBottom: inkBottom * scale,
			inkTop: inkTop * scale,
			...(line.plate ? { plate: line.plate } : {}),
			effects: line.effects,
			...(line.blend ? { blend: line.blend } : {}),
			...(line.counter ? { counter: line.counter } : {}),
		});
		cursor = inkTop + GAP_UNITS;
		widest = Math.max(widest, line.width);
	}
	const elements = (["above", "big", "big2", "below"] as const).flatMap((role) => {
		const element = placed.get(role);
		return element ? [element] : [];
	});
	const heightUnits = elements.reduce((top, element) => Math.max(top, element.inkTop), 0);
	return { elements, heightUnits, widthUnits: widest * scale };
}
