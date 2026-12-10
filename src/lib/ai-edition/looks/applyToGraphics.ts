// "Apply look to graphics": the titles, PiPs, arrows and keycaps already on the timeline take the
// project's look. Pure: the document in, the document out, and the counts of what changed. The
// keycap pictures are drawn by the caller (they need a canvas) and passed in by annotation id.
//
// Only this button restyles what exists. A blur, a plain picture, an auto-caption line and a keycap
// from before part 4 (no `keycapToken`: its key is lost, only its picture is left) are never touched.

import {
	type AnnotationRegion,
	type AnnotationTextStyle,
	DEFAULT_FIGURE_DATA,
	DEFAULT_PIP_DATA,
} from "@/components/video-editor/types";
import { fitTextInFrame, type MeasureText } from "../annotations/placement";
import { TITLE_STYLE_IDS, titleStylePatch } from "../captions/settings";
import { resolveAspectRatioValue } from "../document/outputFormat";
import type { AxcutDocument } from "../schema";
import { getEditorSettings } from "../store/editorSettings";
import { lookArrowStyle, lookPipStyle, lookTitleStyle } from "./graphicsStyle";
import { readProjectLook } from "./read";

export interface ApplyLookCounts {
	titles: number;
	pips: number;
	arrows: number;
	keycapsRedrawn: number;
	keycapsLeft: number;
}

/** What a new title starts from (`addAnnotation`), before the look's font, colours and plate. */
const TITLE_DEFAULTS: AnnotationTextStyle = {
	color: "#ffffff",
	backgroundColor: "transparent",
	fontSize: 32,
	fontFamily: "Inter",
	fontWeight: "bold",
	fontStyle: "normal",
	textDecoration: "none",
	textAlign: "center",
	textAnimation: "none",
};

/** The keys of a style that a hand can set and a style pack may also set. */
const KEPT_KEYS = ["textAnimation", "fontStyle", "textDecoration", "textAlign"] as const;

/** Whether one of the 25 style packs sets `key` to `value`: then it left with the pack. */
function packSets(key: string, value: unknown): boolean {
	return TITLE_STYLE_IDS.some((id) => {
		const patch = titleStylePatch(id);
		return key in patch && patch[key] === value;
	});
}

/** The new style of a title: the look's, over today's defaults, never over the old one. */
function dressedStyle(old: AnnotationTextStyle, look: AnnotationTextStyle): AnnotationTextStyle {
	const style: AnnotationTextStyle = { ...TITLE_DEFAULTS, ...look };
	const target = style as unknown as Record<string, unknown>;
	for (const key of KEPT_KEYS) {
		const value = old[key];
		if (value !== undefined && !packSets(key, value)) target[key] = value;
	}
	return style;
}

const EPSILON = 1e-6;

/** Structural equality, numbers within a millionth: a refit centre drifts by rounding only. */
function same(a: unknown, b: unknown): boolean {
	if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) <= EPSILON;
	if (a === b) return true;
	if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const left = a as Record<string, unknown>;
	const right = b as Record<string, unknown>;
	const keys = Object.keys(left).filter((key) => left[key] !== undefined);
	const others = Object.keys(right).filter((key) => right[key] !== undefined);
	if (keys.length !== others.length) return false;
	return keys.every((key) => same(left[key], right[key]));
}

export function dressGraphicsWithLook(
	document: AxcutDocument,
	options: { measure: MeasureText; keycapImages?: ReadonlyMap<string, string> },
): { document: AxcutDocument; counts: ApplyLookCounts } {
	const counts: ApplyLookCounts = {
		titles: 0,
		pips: 0,
		arrows: 0,
		keycapsRedrawn: 0,
		keycapsLeft: 0,
	};
	const look = readProjectLook(document);
	if (!look) return { document, counts };

	const frameAspect = resolveAspectRatioValue(document, getEditorSettings(document).aspectRatio);
	const titleLook = lookTitleStyle(look);

	const dress = (region: AnnotationRegion): AnnotationRegion => {
		if (region.type === "image" && region.annotationSource === "keycap") {
			const image = region.keycapToken ? options.keycapImages?.get(region.id) : undefined;
			if (image === undefined) {
				counts.keycapsLeft += 1;
				return region;
			}
			if (image === region.content) return region;
			counts.keycapsRedrawn += 1;
			return { ...region, content: image };
		}
		if (region.type === "text") {
			// A hook keeps its family's dress: the Hooks section redraws it, not this button.
			if (
				region.annotationSource === "auto-caption" ||
				region.annotationSource === "keycap" ||
				region.hook
			) {
				return region;
			}
			const { fontFallback: _old, ...rest } = region;
			const restyled: AnnotationRegion = {
				...rest,
				style: dressedStyle(region.style, titleLook.style as AnnotationTextStyle),
				...(titleLook.fontFallback ? { fontFallback: titleLook.fontFallback } : {}),
			};
			const fitted = fitTextInFrame(restyled, frameAspect, options.measure);
			if (same(fitted, region)) return region;
			counts.titles += 1;
			return fitted;
		}
		if (region.type === "pip") {
			const pipData = { ...(region.pipData ?? DEFAULT_PIP_DATA), ...lookPipStyle(look) };
			if (same(pipData, region.pipData)) return region;
			counts.pips += 1;
			return { ...region, pipData };
		}
		if (region.type === "figure") {
			const figureData = { ...(region.figureData ?? DEFAULT_FIGURE_DATA), ...lookArrowStyle(look) };
			if (same(figureData, region.figureData)) return region;
			counts.arrows += 1;
			return { ...region, figureData };
		}
		return region;
	};

	let changed = false;
	const annotations = document.annotations.map((region) => {
		const next = dress(region as AnnotationRegion) as unknown as typeof region;
		if (next !== region) changed = true;
		return next;
	});
	return { document: changed ? { ...document, annotations } : document, counts };
}
