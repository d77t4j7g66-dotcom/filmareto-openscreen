// What a look gives a graphic: font, colours, plate, stroke. Pure data; nothing here draws.

import type { AnnotationTextStyle } from "@/components/video-editor/types";
import { keycapThemeOf, type Look } from "./model";

/** The size of a new title under a look, in app font units. */
export const TITLE_SIZE_UNITS = 40;
/** One look pixel of the 1080 by 1920 reference, in app font units. */
const FONT_UNITS_PER_LOOK_PX = 0.5625;
/** 22 px (the look's corner) is the PiP's default radius 0.06 of its shorter side. */
export const PIP_REFERENCE_SIDE_PX = 366.7;
const PIP_BORDER_WIDTH_DEFAULT = 0.004;
const PIP_BORDER_WIDTH_MAX = 0.05;
const REFERENCE_FRAME_WIDTH_PX = 1080;

export interface LookGraphicsStyle {
	font: { family: string; fallback: string | null; bold: boolean };
	text: string;
	/** graphics.fill at fillOpacity, as "rgba(r, g, b, a)". */
	plate: string;
	stroke: { color: string; widthPx: number } | null;
	radiusPx: number;
	theme: "dark" | "light";
}

/** "#RGB" or "#RRGGBB" to "rgba(r, g, b, a)"; anything else comes back unchanged. */
export function rgbaOf(color: string, alpha: number): string {
	const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(color);
	if (!match) return color;
	let hex = match[1];
	if (hex.length === 3) hex = [...hex].map((c) => c + c).join("");
	const n = Number.parseInt(hex, 16);
	return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

export function lookGraphicsStyle(look: Look): LookGraphicsStyle {
	const { graphics } = look;
	const { family, fallback } = graphics.titleFont;
	return {
		font: {
			family,
			fallback: fallback && fallback !== family ? fallback : null,
			bold: family === "Inter",
		},
		text: graphics.text,
		plate: rgbaOf(graphics.fill, graphics.fillOpacity),
		stroke: graphics.stroke ? { ...graphics.stroke } : null,
		radiusPx: graphics.radiusPx,
		theme: keycapThemeOf(look),
	};
}

/** What this look gives a new title: font, colours and the plate behind the words. */
export function lookTitleStyle(look: Look): {
	style: Pick<
		AnnotationTextStyle,
		"color" | "backgroundColor" | "fontSize" | "fontFamily" | "fontWeight" | "fx"
	>;
	fontFallback?: string;
} {
	const g = lookGraphicsStyle(look);
	const emOf = (px: number) => (px * FONT_UNITS_PER_LOOK_PX) / TITLE_SIZE_UNITS;
	const plate: Record<string, unknown> = {
		color: g.plate,
		radiusEm: emOf(g.radiusPx),
		padXEm: 0.5,
		padYEm: 0.25,
		block: true,
		...(g.stroke ? { stroke: { color: g.stroke.color, em: emOf(g.stroke.widthPx) } } : {}),
	};
	return {
		style: {
			color: g.text,
			backgroundColor: "transparent",
			fontSize: TITLE_SIZE_UNITS,
			fontFamily: g.font.family,
			fontWeight: g.font.bold ? "bold" : "normal",
			fx: { linePlate: plate },
		},
		...(g.font.fallback ? { fontFallback: g.font.fallback } : {}),
	};
}

/** What this look gives a new picture-in-picture: its corner and its border. */
export function lookPipStyle(look: Look): {
	radius: number;
	borderWidth: number;
	borderColor: string;
} {
	const g = lookGraphicsStyle(look);
	const radius = Math.min(0.5, Math.max(0, g.radiusPx / PIP_REFERENCE_SIDE_PX));
	const accent = look.graphics.fill;
	if (g.stroke) {
		return {
			radius,
			borderColor: g.stroke.color,
			borderWidth: Math.min(
				PIP_BORDER_WIDTH_MAX,
				Math.max(0, g.stroke.widthPx / REFERENCE_FRAME_WIDTH_PX),
			),
		};
	}
	return { radius, borderColor: accent, borderWidth: PIP_BORDER_WIDTH_DEFAULT };
}

/** What this look gives a new arrow: the stroke colour, else the fill. */
export function lookArrowStyle(look: Look): { color: string } {
	return { color: look.graphics.stroke?.color ?? look.graphics.fill };
}
