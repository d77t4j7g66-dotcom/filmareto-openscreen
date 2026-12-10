import { describe, expect, it } from "vitest";
import { deriveCaptionCues } from "../captions/cues";
import { getCaptionSettings, patchCaptionSettings } from "../captions/settings";
import { getCaptionTranslations } from "../captions/translations";
import { builtInLook } from "../looks/catalog";
import { fixtureDocument } from "../looks/lookDocument.testutil";
import { withLook } from "../looks/project";
import { documentSchema } from "../schema";
import {
	hookAside,
	hookAt,
	hookCase,
	hookFamilyOf,
	hookRegions,
	listHooks,
	type TextHookFamily,
	withHook,
	withHookFamily,
	withoutHook,
} from "./model";

const PORTRAIT = 9 / 16;
let n = 0;
const makeId = () => `ann_${++n}`;

function hooked(family: TextHookFamily, text = "So today we", startMs = 0, endMs = 1200) {
	const doc = withLook(fixtureDocument(), builtInLook("filmareto") ?? (null as never));
	const regions = hookRegions({
		hookId: "hook_1",
		text,
		startMs,
		endMs,
		family,
		look: null,
		centre: { x: 50, y: 60 },
		zIndex: 1,
		makeId,
		fit: (r) => ({ ...r, size: { width: 40, height: 8 } }),
	});
	return withHook(doc, regions, makeId);
}

describe("hookCase", () => {
	it("sets Greek in capitals without tonos", () => {
		expect(hookCase("πάω  στην τουαλέτα")).toBe("ΠΑΩ ΣΤΗΝ ΤΟΥΑΛΕΤΑ");
		expect(hookCase("Άλλο")).toBe("ΑΛΛΟ");
	});
});

describe("hookRegions", () => {
	it.each(["shine", "inverted", "box"] as const)("%s is one region with its family", (family) => {
		const doc = hooked(family);
		const hooks = doc.annotations.filter((a) => a.hook);
		expect(hooks).toHaveLength(1);
		expect(hookFamilyOf(hooks[0])).toBe(family);
		expect(hooks[0].textContent).toBe("SO TODAY WE");
		expect(hooks[0].clipId).toBe("clip_1");
	});

	it("draws Inverted dark on a white plate and Shine with a glint", () => {
		const inverted = hooked("inverted").annotations[0];
		expect(inverted.style.color).toBe("#111111");
		expect((inverted.style.fx as { linePlate: { color: string } }).linePlate.color).toBe("#ffffff");
		expect(hooked("shine").annotations[0].style.fx).toHaveProperty("shine");
	});

	it("builds Stop Motion word by word on hard cuts, the last word holding the line", () => {
		const regions = hooked("stop-motion").annotations;
		expect(regions.map((r) => r.textContent)).toEqual(["SO", "SO TODAY", "SO TODAY WE"]);
		expect(regions.every((r) => r.style.textAnimation === "none")).toBe(true);
		expect(regions[2].endMs).toBe(1200);
		expect(regions[2].endMs - regions[2].startMs).toBeGreaterThanOrEqual(600);
		expect(listHooks({ ...fixtureDocument(), annotations: regions })).toEqual([
			{ id: "hook_1", family: "stop-motion", text: "SO TODAY WE", startMs: 0, endMs: 1200 },
		]);
	});

	it("survives the schema, and an unknown family reads as a box", () => {
		const doc = documentSchema.parse(hooked("shine"));
		expect(doc.annotations[0].hook).toEqual({ id: "hook_1", family: "shine" });
		expect(hookFamilyOf({ hook: { id: "x", family: "neon" } })).toBe("box");
		expect(hookFamilyOf({})).toBeNull();
	});
});

describe("the subtitle steps aside", () => {
	it("gives the hook's source seconds to its asset", () => {
		expect(hookAside(hooked("box", "So today", 0, 800)).get("asset_1")).toEqual([
			{ startSec: 0, endSec: 0.8 },
		]);
	});

	it("gives a motion graphic with words its seconds too, and none to one without", () => {
		const doc = fixtureDocument();
		const graphic = (value: string) =>
			({
				...doc,
				annotations: [
					{
						id: "g1",
						startMs: 400,
						endMs: 1200,
						clipId: "clip_1",
						sourceStartSec: 0.4,
						sourceEndSec: 1.2,
						type: "image",
						content: "",
						position: { x: 0, y: 0 },
						size: { width: 100, height: 100 },
						style: hooked("box").annotations[0].style,
						zIndex: 1,
						graphicData: {
							graphicId: "gfx_1",
							templateId: "user:card",
							name: "Card",
							fields: [{ id: "title", label: "Title", value }],
							frames: [],
							durationMs: 800,
							holdMs: 600,
						},
					},
				],
			}) as unknown as Parameters<typeof hookAside>[0];
		expect(hookAside(graphic("ΚΑΘΕ 24 ΩΡΕΣ")).get("asset_1")).toEqual([
			{ startSec: 0.4, endSec: 1.2 },
		]);
		expect(hookAside(graphic("  ")).size).toBe(0);
	});

	it("drops the words under the hook and keeps the rest", () => {
		const doc = patchCaptionSettings(
			hooked("box", "So today", 0, 800),
			{ enabled: true },
			PORTRAIT,
		);
		const settings = getCaptionSettings(doc, PORTRAIT);
		const text = deriveCaptionCues(doc, settings, getCaptionTranslations(doc))
			.map((c) => c.text)
			.join(" ")
			.toLowerCase();
		expect(text).not.toMatch(/\bso\b|today/);
		expect(text).toMatch(/record/);
	});
});

describe("editing a hook", () => {
	const options = {
		look: null,
		fit: (r: Parameters<typeof withHook>[1][number]) => ({ ...r, size: { width: 40, height: 8 } }),
		makeId,
	};

	it("rebuilds Stop Motion as one Box line, and back word by word", () => {
		const boxed = withHookFamily(hooked("stop-motion"), "hook_1", "box", options);
		const hooks = boxed.annotations.filter((a) => a.hook);
		expect(hooks.map((a) => a.textContent)).toEqual(["SO TODAY WE"]);
		expect(hooks[0]).toMatchObject({ startMs: 0, endMs: 1200, hook: { family: "box" } });
		const back = withHookFamily(boxed, "hook_1", "stop-motion", options);
		expect(back.annotations.map((a) => a.textContent)).toEqual(["SO", "SO TODAY", "SO TODAY WE"]);
	});

	it("removes every region of a hook as one", () => {
		const doc = hooked("stop-motion");
		expect(withoutHook(doc, "hook_1").annotations).toHaveLength(0);
		expect(withoutHook(doc, "nope")).toBe(doc);
		expect(withHookFamily(doc, "hook_1", "stop-motion", options)).toBe(doc);
	});

	it("finds the hook playing at a time", () => {
		const doc = hooked("box", "So today", 0, 800);
		expect(hookAt(doc, 400)?.id).toBe("hook_1");
		expect(hookAt(doc, 900)).toBeUndefined();
	});
});
