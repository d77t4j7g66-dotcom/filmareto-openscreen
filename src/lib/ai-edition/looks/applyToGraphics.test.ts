import { describe, expect, it } from "vitest";
import { fitTextBox, type MeasureText } from "../annotations/placement";
import { titleStylePatch } from "../captions/settings";
import { resolveAspectRatioValue } from "../document/outputFormat";
import type { AxcutAnnotationRegion, AxcutDocument } from "../schema";
import { getEditorSettings } from "../store/editorSettings";
import { dressGraphicsWithLook } from "./applyToGraphics";
import { builtInLook } from "./catalog";
import { lookTitleStyle } from "./graphicsStyle";
import { fixtureDocument } from "./lookDocument.testutil";
import { withLook } from "./project";

// Half an em per character, one line.
const measure: MeasureText = (content, style) => ({
	width: content.length * style.fontSize * 0.5,
	height: style.fontSize * 1.2,
});

const text = (id: string, over: Partial<AxcutAnnotationRegion> = {}): AxcutAnnotationRegion => ({
	id,
	startMs: 1000,
	endMs: 3000,
	type: "text",
	content: "Hello there",
	space: "frame",
	position: { x: 30, y: 40 },
	size: { width: 40, height: 20 },
	style: {
		color: "#ffffff",
		backgroundColor: "rgba(0,0,0,0.5)",
		fontSize: 32,
		fontFamily: "Inter",
		fontWeight: "bold",
		fontStyle: "normal",
		textDecoration: "none",
		textAlign: "center",
		textAnimation: "none",
	},
	zIndex: 1,
	...over,
});

const centre = (r: Pick<AxcutAnnotationRegion, "position" | "size">) => ({
	x: r.position.x + r.size.width / 2,
	y: r.position.y + r.size.height / 2,
});

function build(lookId: string | null = "filmareto") {
	const base = fixtureDocument();
	const neon = titleStylePatch("neonPink") as Record<string, unknown>;
	const annotations: AxcutAnnotationRegion[] = [
		text("title1", { zIndex: 2 }),
		text("title2", {
			zIndex: 3,
			style: { ...text("x").style, ...neon, fontStyle: "italic" } as never,
		}),
		{
			...text("pip1"),
			type: "pip",
			content: "",
			pipData: {
				source: { x: 0.1, y: 0.1, width: 0.4, height: 0.4 },
				radius: 0.06,
				borderWidth: 0.004,
				borderColor: "#34B27B",
				shadow: 0.5,
				lockAspect: true,
				animation: "pop",
				animationMs: 300,
			},
		},
		{
			...text("arrow1"),
			type: "figure",
			content: "",
			figureData: { arrowDirection: "right", color: "#34B27B", strokeWidth: 4 },
		},
		{ ...text("blur1"), type: "blur", content: "", blurData: { type: "mosaic" } as never },
		{
			...text("key1"),
			type: "image",
			content: "data:old-1",
			annotationSource: "keycap",
			keycapToken: "⌘",
		},
		{ ...text("key0"), type: "image", content: "data:old-0", annotationSource: "keycap" },
		{ ...text("cap1"), annotationSource: "auto-caption" },
		{ ...text("img1"), type: "image", content: "data:plain" },
	];
	const doc: AxcutDocument = { ...base, annotations } as AxcutDocument;
	const look = lookId ? builtInLook(lookId) : null;
	return look ? withLook(doc, look) : doc;
}

const images = new Map([["key1", "data:new-1"]]);
const byId = (doc: AxcutDocument, id: string) =>
	doc.annotations.find((a) => a.id === id) as AxcutAnnotationRegion;

describe("dressGraphicsWithLook", () => {
	it("dresses the titles with the look's font, size and plate, over fresh defaults", () => {
		const input = build();
		const { document } = dressGraphicsWithLook(input, { measure, keycapImages: images });
		for (const id of ["title1", "title2"]) {
			const r = byId(document, id);
			expect(r.style.fontFamily).toBe("Geologica Black");
			expect(r.style.fontSize).toBe(40);
			expect(r.style.backgroundColor).toBe("transparent");
			expect(r.style.fx?.linePlate).toBeTruthy();
		}
		const neon = byId(document, "title2").style;
		expect(neon.strokeEm).toBeUndefined();
		expect(neon.strokeColor).toBeUndefined();
		expect(neon.shadow).toBeUndefined();
		// A hand-set italic stays.
		expect(neon.fontStyle).toBe("italic");
	});

	it("keeps content, timing, z order and the centre; the box is the plate-aware fit", () => {
		const input = build();
		const before = byId(input, "title1");
		const { document } = dressGraphicsWithLook(input, { measure, keycapImages: images });
		const after = byId(document, "title1");
		expect(after.content).toBe(before.content);
		expect(after.startMs).toBe(1000);
		expect(after.endMs).toBe(3000);
		expect(after.zIndex).toBe(2);
		expect(centre(after).x).toBeCloseTo(centre(before).x, 2);
		expect(centre(after).y).toBeCloseTo(centre(before).y, 2);
		const aspect = resolveAspectRatioValue(input, getEditorSettings(input).aspectRatio);
		const expected = fitTextBox(after, aspect, measure);
		expect(after.size.width).toBeCloseTo(expected.size.width, 2);
	});

	it("takes the Editorial look's Inter bold and its plate stroke", () => {
		const { document } = dressGraphicsWithLook(build("editorial"), { measure });
		const style = byId(document, "title1").style;
		const wanted = lookTitleStyle(builtInLook("editorial") as never).style;
		expect(style.fontFamily).toBe("Inter");
		expect(style.fontWeight).toBe("bold");
		expect(style.fx).toEqual(wanted.fx);
	});

	it("dresses the PiP and the arrow, leaves a blur, a plain image and an auto-caption alone", () => {
		const input = build();
		const { document } = dressGraphicsWithLook(input, { measure, keycapImages: images });
		const pip = byId(document, "pip1");
		expect(pip.pipData?.borderColor).toBe("#FF7A1A");
		expect(pip.pipData?.source).toEqual(byId(input, "pip1").pipData?.source);
		expect(pip.pipData?.animation).toBe("pop");
		expect(byId(document, "arrow1").figureData?.color).toBe("#FF7A1A");
		for (const id of ["blur1", "cap1", "img1"]) expect(byId(document, id)).toBe(byId(input, id));
	});

	it("redraws a keycap that has a token and an image, and leaves the others", () => {
		const input = build();
		const { document, counts } = dressGraphicsWithLook(input, { measure, keycapImages: images });
		expect(byId(document, "key1").content).toBe("data:new-1");
		expect(byId(document, "key0")).toBe(byId(input, "key0"));
		expect(counts).toEqual({ titles: 2, pips: 1, arrows: 1, keycapsRedrawn: 1, keycapsLeft: 1 });
	});

	it("counts a tokened keycap with no image as left", () => {
		const { counts, document } = dressGraphicsWithLook(build(), { measure });
		expect(counts.keycapsRedrawn).toBe(0);
		expect(counts.keycapsLeft).toBe(2);
		expect(byId(document, "key1").content).toBe("data:old-1");
	});

	it("is idempotent: the second time it is the same document and counts no change", () => {
		const once = dressGraphicsWithLook(build(), { measure, keycapImages: images });
		const twice = dressGraphicsWithLook(once.document, { measure, keycapImages: images });
		expect(twice.document).toBe(once.document);
		expect(twice.counts).toMatchObject({ titles: 0, pips: 0, arrows: 0, keycapsRedrawn: 0 });
	});

	it("does not mutate the input", () => {
		const input = build();
		const snapshot = JSON.stringify(input);
		dressGraphicsWithLook(input, { measure, keycapImages: images });
		expect(JSON.stringify(input)).toBe(snapshot);
	});

	it("returns a project with no look unchanged", () => {
		const input = build(null);
		const { document, counts } = dressGraphicsWithLook(input, { measure, keycapImages: images });
		expect(document).toBe(input);
		expect(counts).toEqual({ titles: 0, pips: 0, arrows: 0, keycapsRedrawn: 0, keycapsLeft: 0 });
	});
});
