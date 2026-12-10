import { describe, expect, it, vi } from "vitest";
import { fixtureDocument } from "../../src/lib/ai-edition/looks/lookDocument.testutil";
import { documentSchema } from "../../src/lib/ai-edition/schema";
import {
	addGraphicEdit,
	type GraphicsRenderer,
	graphicsContract,
	sampleFrames,
	setGraphicFieldsEdit,
} from "./graphic-tools";

function renderer(): GraphicsRenderer & { render: ReturnType<typeof vi.fn> } {
	const render = vi.fn(async (_id: string, variables: Record<string, string>) => ({
		frames: [
			{ path: `/cache/${variables.title}/0.png`, atMs: 0 },
			{ path: `/cache/${variables.title}/1.png`, atMs: 100 },
		],
		durationMs: 2000,
		holdMs: 1600,
	}));
	return {
		list: () => [
			{
				id: "user:card",
				name: "Card",
				variables: [{ id: "title", label: "Title", default: "Hello" }],
				durationSec: 2,
				holdSec: 1.6,
				fitsFormat: true,
			},
		],
		render,
		saveTemplate: vi.fn(),
		fonts: () => ["Geologica Black", "Inter"],
		folder: () => "/user/graphics",
	};
}

describe("addGraphicEdit", () => {
	it("renders for the project's frame and places the graphic for its length", async () => {
		const graphics = renderer();
		const result = await addGraphicEdit(
			fixtureDocument(),
			{ projectId: "p", templateId: "user:card", startSec: 1, fields: { title: "ΚΑΘΕ 24 ΩΡΕΣ" } },
			graphics,
		);
		expect(result.ok).toBe(true);
		const [, variables, width, height] = graphics.render.mock.calls[0];
		expect(variables).toEqual({ title: "ΚΑΘΕ 24 ΩΡΕΣ" });
		expect(Math.max(width, height)).toBe(1920);
		const region = result.document?.annotations.at(-1) as unknown as {
			startMs: number;
			endMs: number;
			clipId: string;
			graphicData: { templateId: string; frames: unknown[] };
		};
		expect(region).toMatchObject({ startMs: 1000, endMs: 3000, clipId: "clip_1" });
		expect(region.graphicData.templateId).toBe("user:card");
		expect(JSON.parse(result.resultJson)).toMatchObject({ name: "Card", startSec: 1, endSec: 3 });
		expect(() => documentSchema.parse(result.document)).not.toThrow();
	});

	it("stops at endSec, and refuses an unknown template, an unknown field and a spot past the end", async () => {
		const graphics = renderer();
		const short = await addGraphicEdit(
			fixtureDocument(),
			{ projectId: "p", templateId: "user:card", startSec: 1, endSec: 1.5 },
			graphics,
		);
		expect(short.document?.annotations.at(-1)?.endMs).toBe(1500);
		const refused = [
			{ templateId: "user:none", startSec: 1 },
			{ templateId: "user:card", startSec: 1, fields: { subtitle: "x" } },
			{ templateId: "user:card", startSec: 60 },
		];
		for (const args of refused) {
			const result = await addGraphicEdit(fixtureDocument(), { projectId: "p", ...args }, graphics);
			expect(result.ok).toBe(false);
		}
	});
});

describe("setGraphicFieldsEdit", () => {
	it("makes a Filmareto hook that lasts its whole line on the Hooks track", async () => {
		const graphics = renderer();
		const base = graphics.list();
		graphics.list = () => [
			...base,
			{
				id: "builtin:filmareto-hook",
				name: "Filmareto Hook",
				variables: [
					{ id: "style", label: "Style", default: "podcast" },
					{ id: "text", label: "Text", default: "" },
				],
				durationSec: 3,
				holdSec: 2.7,
				fitsFormat: true,
			},
		];
		const result = await addGraphicEdit(
			fixtureDocument(),
			{ projectId: "p", hook: "ads", startSec: 1, endSec: 5.5, fields: { text: "ONE *RULE*" } },
			graphics,
		);
		expect(result.ok).toBe(true);
		expect(graphics.render.mock.calls[0][1]).toEqual({ style: "ads", text: "ONE *RULE*" });
		const region = result.document?.annotations.at(-1) as unknown as {
			endMs: number;
			hook: { family: string };
		};
		expect(region.endMs).toBe(5500);
		expect(region.hook.family).toBe("ads");
		expect(JSON.parse(result.resultJson)).toMatchObject({ hook: "ads" });
		expect(() => documentSchema.parse(result.document)).not.toThrow();
	});

	it("renders the new words and keeps the graphic's place", async () => {
		const graphics = renderer();
		const added = await addGraphicEdit(
			fixtureDocument(),
			{ projectId: "p", templateId: "user:card", startSec: 1 },
			graphics,
		);
		const { graphicId } = JSON.parse(added.resultJson);
		const changed = await setGraphicFieldsEdit(
			added.document ?? fixtureDocument(),
			{ projectId: "p", graphicId, fields: { title: "Νέο" } },
			graphics,
		);
		const region = changed.document?.annotations.at(-1) as unknown as {
			startMs: number;
			graphicData: { fields: { value: string }[]; frames: { path: string }[] };
		};
		expect(region.startMs).toBe(1000);
		expect(region.graphicData.fields[0].value).toBe("Νέο");
		expect(region.graphicData.frames[0].path).toBe("/cache/Νέο/0.png");
		const missing = await setGraphicFieldsEdit(
			fixtureDocument(),
			{ projectId: "p", graphicId: "gfx_none", fields: {} },
			graphics,
		);
		expect(missing.ok).toBe(false);
	});

	it("puts a graphic behind the speaker and back without a new render", async () => {
		const graphics = renderer();
		const added = await addGraphicEdit(
			fixtureDocument(),
			{ projectId: "p", templateId: "user:card", startSec: 1, behind: true },
			graphics,
		);
		expect(added.document?.annotations.at(-1)).toMatchObject({ behind: true });
		expect(() => documentSchema.parse(added.document)).not.toThrow();
		const { graphicId } = JSON.parse(added.resultJson);
		const front = await setGraphicFieldsEdit(
			added.document ?? fixtureDocument(),
			{ projectId: "p", graphicId, behind: false },
			graphics,
		);
		expect(front.ok).toBe(true);
		expect(front.document?.annotations.at(-1)).not.toHaveProperty("behind");
		expect(graphics.render).toHaveBeenCalledTimes(1);
		const nothing = await setGraphicFieldsEdit(
			added.document ?? fixtureDocument(),
			{ projectId: "p", graphicId },
			graphics,
		);
		expect(nothing.ok).toBe(false);
	});
});

describe("the agent's view", () => {
	it("samples the way in, the hold and the way out", () => {
		const frames = Array.from({ length: 10 }, (_u, i) => ({ path: `${i}.png`, atMs: i * 100 }));
		expect(sampleFrames({ frames, durationMs: 1000, holdMs: 800 })).toEqual([
			"0.png",
			"3.png",
			"6.png",
			"9.png",
		]);
	});

	it("names the app's fonts and the folder in the contract", () => {
		const contract = graphicsContract(["Geologica Black"], "/user/graphics");
		expect(contract).toContain('"Geologica Black"');
		expect(contract).toContain("/user/graphics/<folder>/index.html");
	});
});
