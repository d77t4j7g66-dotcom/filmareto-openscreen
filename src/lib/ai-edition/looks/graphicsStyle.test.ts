import { describe, expect, it } from "vitest";
import { builtInLook } from "./catalog";
import {
	lookArrowStyle,
	lookGraphicsStyle,
	lookPipStyle,
	lookTitleStyle,
	PIP_REFERENCE_SIDE_PX,
	rgbaOf,
	TITLE_SIZE_UNITS,
} from "./graphicsStyle";
import type { Look } from "./model";

const look = (id: string) => builtInLook(id) as Look;

describe("lookGraphicsStyle", () => {
	it("reads Filmareto", () => {
		const s = lookGraphicsStyle(look("filmareto"));
		expect(s.plate).toBe("rgba(255, 122, 26, 1)");
		expect(s.text).toBe("#FFFFFF");
		expect(s.stroke).toBeNull();
		expect(s.radiusPx).toBe(22);
		expect(s.font).toEqual({ family: "Geologica Black", fallback: null, bold: false });
		expect(s.theme).toBe("dark");
	});
	it("reads Plain, Editorial, Neon and Tutorial", () => {
		const plain = lookGraphicsStyle(look("plain"));
		expect(plain.plate).toBe("rgba(255, 255, 255, 1)");
		expect(plain.text).toBe("#000000");
		expect(plain.theme).toBe("light");
		const ed = lookGraphicsStyle(look("editorial"));
		expect(ed.plate).toBe("rgba(0, 0, 0, 0.35)");
		expect(ed.stroke).toEqual({ color: "#FFFFFF", widthPx: 2 });
		expect(ed.font.family).toBe("Inter");
		expect(ed.font.bold).toBe(true);
		const neon = lookGraphicsStyle(look("neon"));
		expect(neon.stroke).toEqual({ color: "#40D9FF", widthPx: 3 });
		expect(neon.font.family).toBe("Syne ExtraBold");
		const tut = lookGraphicsStyle(look("tutorial"));
		expect(tut.plate).toBe("rgba(20, 22, 27, 1)");
		expect(tut.stroke).toEqual({ color: "#FFFFFF", widthPx: 3 });
	});
	it("gives a fallback only for a font the Mac may lack", () => {
		const base = look("filmareto");
		const mac: Look = {
			...base,
			graphics: {
				...base.graphics,
				titleFont: { family: "CF Asty Std Black", fallback: "Geologica Black" },
			},
		};
		expect(lookGraphicsStyle(mac).font.fallback).toBe("Geologica Black");
	});
});

describe("rgbaOf", () => {
	it("converts hex", () => {
		expect(rgbaOf("#abc", 0.5)).toBe("rgba(170, 187, 204, 0.5)");
		expect(rgbaOf("#FF7A1A", 1)).toBe("rgba(255, 122, 26, 1)");
	});
	it("returns anything else unchanged", () => {
		expect(rgbaOf("rgba(1, 2, 3, 1)", 0.5)).toBe("rgba(1, 2, 3, 1)");
		expect(rgbaOf("blue", 1)).toBe("blue");
	});
});

describe("lookTitleStyle", () => {
	it("dresses a title in Filmareto: a block plate in the accent, white text, no stroke", () => {
		const { style, fontFallback } = lookTitleStyle(look("filmareto"));
		expect(TITLE_SIZE_UNITS).toBe(40);
		expect(style).toMatchObject({
			fontFamily: "Geologica Black",
			fontWeight: "normal",
			fontSize: 40,
			color: "#FFFFFF",
			backgroundColor: "transparent",
		});
		const plate = (style.fx as { linePlate: Record<string, unknown> }).linePlate;
		expect(plate.color).toBe("rgba(255, 122, 26, 1)");
		expect(plate.radiusEm as number).toBeCloseTo((22 * 0.5625) / 40, 3);
		expect(plate.padXEm).toBe(0.5);
		expect(plate.padYEm).toBe(0.25);
		expect(plate.block).toBe(true);
		expect("stroke" in plate).toBe(false);
		expect(fontFallback).toBeUndefined();
	});
	it("keeps Inter bold and outlines the plate for Editorial", () => {
		const { style } = lookTitleStyle(look("editorial"));
		expect(style.fontFamily).toBe("Inter");
		expect(style.fontWeight).toBe("bold");
		const plate = (style.fx as { linePlate: { stroke: { color: string; em: number } } }).linePlate;
		expect(plate.stroke.color).toBe("#FFFFFF");
		expect(plate.stroke.em).toBeCloseTo((2 * 0.5625) / 40, 3);
	});
	it("carries the fallback of a font the Mac may lack", () => {
		const base = look("filmareto");
		const mac: Look = {
			...base,
			graphics: {
				...base.graphics,
				titleFont: { family: "CF Asty Std Black", fallback: "Geologica Black" },
			},
		};
		expect(lookTitleStyle(mac).fontFallback).toBe("Geologica Black");
	});
});

describe("lookPipStyle", () => {
	it("reads the corner and the border", () => {
		expect(PIP_REFERENCE_SIDE_PX).toBe(366.7);
		const filmareto = lookPipStyle(look("filmareto"));
		expect(filmareto.radius).toBeCloseTo(0.06, 3);
		expect(filmareto.borderColor).toBe("#FF7A1A");
		expect(filmareto.borderWidth).toBe(0.004);
		const tutorial = lookPipStyle(look("tutorial"));
		expect(tutorial.borderColor).toBe("#FFFFFF");
		expect(tutorial.borderWidth).toBeCloseTo(3 / 1080, 4);
	});
	it("clamps a huge corner to a half", () => {
		const base = look("filmareto");
		const round: Look = { ...base, graphics: { ...base.graphics, radiusPx: 400 } };
		expect(lookPipStyle(round).radius).toBe(0.5);
	});
});

describe("lookArrowStyle", () => {
	it("is the stroke colour, else the fill", () => {
		expect(lookArrowStyle(look("filmareto")).color).toBe("#FF7A1A");
		expect(lookArrowStyle(look("neon")).color).toBe("#40D9FF");
	});
});
