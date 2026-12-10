import { describe, expect, it } from "vitest";
import { graphic, graphicsDocument } from "./graphicsDocument.testutil";
import { drawnGraphics } from "./resolve";

describe("drawnGraphics", () => {
	it("is empty for a project with no look", () => {
		const doc = graphicsDocument({
			look: null,
			graphics: [graphic("sg_1", "w1", "w3", "pill", { text: "Hi" })],
		});
		expect(drawnGraphics(doc).size).toBe(0);
	});

	it("keeps a pill with its words and fields", () => {
		const doc = graphicsDocument({
			graphics: [graphic("sg_1", "w1", "w3", "pill", { text: "Hi" })],
		});
		expect(drawnGraphics(doc).get("asset_1")).toEqual([
			{
				entryId: "sg_1",
				assetId: "asset_1",
				kind: "pill",
				fromWordId: "w1",
				toWordId: "w3",
				wordIds: ["w1", "w2", "w3"],
				fields: { text: "Hi" },
				rows: [],
			},
		]);
	});

	it("leaves out what has nothing to show, and kinds nobody knows", () => {
		const doc = graphicsDocument({
			graphics: [
				graphic("sg_1", "w1", "w2", "pill"),
				graphic("sg_2", "w3", "w4", "title"),
				graphic("sg_3", "w5", "w6", "lower-third", { role: "CEO" }),
				graphic("sg_4", "w9", "w9", "follow"),
				graphic("sg_5", "w10", "w10", "sparkle", { text: "x" }),
			],
		});
		expect(drawnGraphics(doc).size).toBe(0);
	});

	it("draws a lower third and a follow with a name", () => {
		const doc = graphicsDocument({
			graphics: [
				graphic("sg_1", "w5", "w6", "lower-third", { name: "Maria" }),
				graphic("sg_2", "w9", "w9", "follow", { name: "@maria" }),
			],
		});
		expect(
			drawnGraphics(doc)
				.get("asset_1")
				?.map((g) => g.kind),
		).toEqual(["lower-third", "follow"]);
	});

	it("keeps the rows of a steps list", () => {
		const rows = [
			{ wordId: "w3", text: "One" },
			{ wordId: "w9", text: "Two" },
		];
		const doc = graphicsDocument({ graphics: [graphic("sg_1", "w3", "w9", "steps", {}, rows)] });
		const drawn = drawnGraphics(doc).get("asset_1")?.[0];
		expect(drawn?.rows).toEqual(rows);
		expect(drawn?.wordIds).toHaveLength(7);
	});

	it("leaves out an entry on a generated asset", () => {
		const doc = graphicsDocument({
			graphics: [graphic("sg_1", "w1", "w3", "pill", { text: "Hi" })],
			extra: (d) => ({
				...d,
				transcripts: d.transcripts.map((t) => ({ ...t, assetId: "ext:voice_1" })),
			}),
		});
		expect(drawnGraphics(doc).size).toBe(0);
	});
});
