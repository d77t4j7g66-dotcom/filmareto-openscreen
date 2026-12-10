import { describe, expect, it } from "vitest";
import { emphasisDocument, entry } from "./emphasisDocument.testutil";
import { drawnEmphasis, emphasisGlue } from "./resolve";

const transcriptOf = (doc: ReturnType<typeof emphasisDocument>) => doc.transcripts[0];

describe("drawnEmphasis", () => {
	it("holds a kept box with its word ids", () => {
		const doc = emphasisDocument({ entries: [entry("emph_1", "w3", "w4", "box")] });
		const drawn = drawnEmphasis(doc).get("asset_1");
		expect(drawn).toHaveLength(1);
		expect(drawn?.[0]).toMatchObject({ entryId: "emph_1", kind: "box", wordIds: ["w3", "w4"] });
	});

	it("leaves out a suggestion, a kind the look lacks and a kind nobody knows", () => {
		const doc = emphasisDocument({
			entries: [
				entry("emph_1", "w3", "w4", "box", { suggested: true }),
				entry("emph_2", "w5", "w5", "capitals"),
				entry("emph_3", "w10", "w10", "sparkle"),
			],
		});
		expect(drawnEmphasis(doc).size).toBe(0);
	});

	it("draws a kept key-word under Filmareto, the fallback", () => {
		const doc = emphasisDocument({ entries: [entry("emph_1", "w8", "w8", "key-word")] });
		expect(drawnEmphasis(doc).get("asset_1")?.[0].kind).toBe("key-word");
	});

	it("draws nothing with no look, nor with the Plain look", () => {
		const entries = [entry("emph_1", "w3", "w4", "box"), entry("emph_2", "w8", "w8", "key-word")];
		expect(drawnEmphasis(emphasisDocument({ look: null, entries })).size).toBe(0);
		expect(drawnEmphasis(emphasisDocument({ look: "plain", entries })).size).toBe(0);
	});
});

describe("emphasisGlue", () => {
	const draw = (from: string, to: string, extra?: Parameters<typeof emphasisDocument>[0]) => {
		const doc = emphasisDocument({ entries: [entry("emph_1", from, to, "box")], ...extra });
		return emphasisGlue(drawnEmphasis(doc).get("asset_1") ?? [], transcriptOf(doc));
	};

	it("is every word but the last", () => {
		expect([...draw("w3", "w4")]).toEqual(["w3"]);
		expect([...draw("w10", "w11")]).toEqual(["w10"]);
	});

	it("is empty for a single word", () => {
		expect(draw("w3", "w3").size).toBe(0);
	});

	it("counts visible words only: with w4 hidden, w3 is the last", () => {
		const doc = emphasisDocument({
			entries: [entry("emph_1", "w3", "w4", "box")],
			extra: (d) => ({
				...d,
				transcripts: d.transcripts.map((t) => ({
					...t,
					words: t.words.map((w) => (w.id === "w4" ? { ...w, caption: { hidden: true } } : w)),
				})),
			}),
		});
		const glue = emphasisGlue(drawnEmphasis(doc).get("asset_1") ?? [], doc.transcripts[0]);
		expect(glue.size).toBe(0);
	});
});
