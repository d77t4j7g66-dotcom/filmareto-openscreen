import { describe, expect, it } from "vitest";
import type { CaptionCue } from "../captions/cues";
import { fixtureDocument } from "../looks/lookDocument.testutil";
import {
	FILMARETO_HOOK_TEMPLATE_ID,
	faceField,
	freeHookSpan,
	graphicHookRegion,
	hookLineAt,
	hookVariables,
	MIN_HOOK_MS,
} from "./graphicHooks";
import { hookAside, hookFamilyOf, isGraphicHookFamily, listHooks, withHook } from "./model";

const cue = (
	id: string,
	startMs: number,
	endMs: number,
	words: [string, number][],
	key?: number,
): CaptionCue => ({
	id,
	startMs,
	endMs,
	text: words.map(([w]) => w).join(" "),
	words: words.map(([text, at], i) => ({
		text,
		startMs: at,
		endMs: at + 200,
		...(i === key ? { key: true } : {}),
	})),
});

describe("hookLineAt", () => {
	const cues = [
		cue("a", 0, 900, [
			["every", 0],
			["decision", 300],
		]),
		cue(
			"b",
			950,
			2100,
			[
				["has", 950],
				["one", 1300],
				["criterion", 1700],
			],
			2,
		),
		cue("c", 3000, 4000, [["later", 3000]]),
	];

	it("joins the lines that follow without a pause until the hook can be read", () => {
		const line = hookLineAt(cues, 100);
		expect(line?.text).toBe("every decision has one criterion");
		expect(line?.startMs).toBe(0);
		expect(line?.endMs).toBe(2100);
		expect(line?.keyIndex).toBe(4);
		expect(line?.words.map((w) => w.startMs)).toEqual([0, 300, 950, 1300, 1700]);
	});

	it("keeps a lone short line up long enough to read", () => {
		const line = hookLineAt(cues, 3500);
		expect(line?.text).toBe("later");
		expect(line?.endMs).toBe(3000 + MIN_HOOK_MS);
	});

	it("takes the next line after the playhead, and none past the last", () => {
		expect(hookLineAt(cues, 2500)?.startMs).toBe(3000);
		expect(hookLineAt(cues, 5000)).toBeNull();
	});
});

describe("hookVariables", () => {
	it("marks the key word and gives each word's time from the start", () => {
		const v = hookVariables(
			{
				text: "every decision has one criterion",
				startMs: 1000,
				endMs: 3000,
				words: [0, 300, 950, 1300, 1700].map((at, i) => ({ text: `w${i}`, startMs: 1000 + at })),
				keyIndex: 4,
			},
			"podcast",
		);
		expect(v.text).toBe("every decision has one *criterion*");
		expect(v.beats).toBe("0.00,0.30,0.95,1.30,1.70");
		expect(v.style).toBe("podcast");
	});

	it("leaves the key word to the graphic and the timing to its stagger when unknown", () => {
		const v = hookVariables({ text: "a b", startMs: 0, endMs: 2000, words: [] }, "pill");
		expect(v.text).toBe("a b");
		expect(v.beats).toBe("");
	});
});

describe("graphicHookRegion", () => {
	it("is a hook on the Hooks track that lasts its line and hides the subtitle", () => {
		const template = {
			id: FILMARETO_HOOK_TEMPLATE_ID,
			name: "Filmareto Hook",
			variables: [
				{ id: "style", label: "Style" },
				{ id: "text", label: "Text" },
			],
		};
		let n = 0;
		const region = graphicHookRegion({
			hookId: "hook_9",
			family: "ads",
			startMs: 0,
			endMs: 4500,
			template,
			variables: { style: "ads", text: "ONE *RULE*" },
			rendered: { frames: [{ path: "/f/0.png", atMs: 0 }], durationMs: 3000, holdMs: 2700 },
			zIndex: 1,
			makeId: () => `id_${++n}`,
		});
		expect(region.endMs).toBe(4500);
		expect(hookFamilyOf(region)).toBe("ads");
		expect(isGraphicHookFamily("ads")).toBe(true);
		const doc = withHook(fixtureDocument(), [region], () => `id_${++n}`);
		const [hook] = listHooks(doc);
		expect(hook).toMatchObject({ id: "hook_9", family: "ads", text: "ONE RULE" });
		expect([...hookAside(doc).values()].flat().length).toBeGreaterThan(0);
	});
});

describe("one message at a time", () => {
	const title = (id: string, startMs: number, endMs: number) =>
		({
			id,
			startMs,
			endMs,
			type: "text",
			content: "TITLE",
			textContent: "TITLE",
			position: { x: 0, y: 0 },
			size: { width: 10, height: 10 },
			style: {},
			zIndex: 1,
		}) as never;

	it("stops a hook where the next thing with words starts, and refuses one on top", () => {
		const doc = { ...fixtureDocument(), annotations: [title("t1", 3000, 5000)] };
		expect(freeHookSpan(doc, 0, 4000)).toEqual({ startMs: 0, endMs: 3000 });
		expect(freeHookSpan(doc, 3500, 6000)).toBeNull();
		expect(freeHookSpan(doc, 2000, 6000)).toBeNull(); // 1 s left: too short to read
		expect(freeHookSpan(doc, 5000, 7000)).toEqual({ startMs: 5000, endMs: 7000 });
	});
});

describe("faceField", () => {
	it("hands the graphic the head, eyes, mouth and chin, or nothing", () => {
		expect(faceField({ top: 14.2, eyes: 28.8, mouth: 42.7, chin: 47.44 })).toBe(
			"14.2,28.8,42.7,47.4",
		);
		expect(faceField(null)).toBe("");
	});
});
