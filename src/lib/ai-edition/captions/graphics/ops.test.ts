import { describe, expect, it } from "vitest";
import type { AxcutDocument, AxcutTranscript } from "../../schema";
import { graphic, graphicsDocument } from "./graphicsDocument.testutil";
import { type GraphicEntry, readGraphics } from "./model";
import {
	changeSpeechGraphicKind,
	defaultGraphicFields,
	GraphicError,
	removeSpeechGraphic,
	removeStepsRow,
	setGraphicFields,
	setSpeechGraphic,
	setStepsRowText,
} from "./ops";

const A = "asset_1";
const t = (from: string, to: string) => ({ assetId: A, fromWordId: from, toWordId: to });

function graphicsOf(doc: AxcutDocument) {
	return doc.transcripts[0].graphics as GraphicEntry[] | undefined;
}

function hide(doc: AxcutDocument, ids: string[]): AxcutDocument {
	const words = doc.transcripts[0].words.map((w) =>
		ids.includes(w.id) ? { ...w, caption: { hidden: true as const } } : w,
	);
	const transcript: AxcutTranscript = { ...doc.transcripts[0], words };
	return { ...doc, transcript, transcripts: [transcript] };
}

/** A copy of the fixture whose word `id` starts at `startSec`. */
function moved(doc: AxcutDocument, id: string, startSec: number): AxcutDocument {
	const words = doc.transcripts[0].words.map((w) =>
		w.id === id ? { ...w, startSec, endSec: startSec + 0.4 } : w,
	);
	const transcript: AxcutTranscript = { ...doc.transcripts[0], words };
	return { ...doc, transcript, transcripts: [transcript] };
}

describe("defaultGraphicFields", () => {
	it("gives text or name from the words, nothing for steps", () => {
		expect(defaultGraphicFields("pill", ["a", "b"])).toEqual({ text: "a b" });
		expect(defaultGraphicFields("title", ["a", "b"])).toEqual({ text: "a b" });
		expect(defaultGraphicFields("lower-third", ["a", "b"])).toEqual({ name: "a b" });
		expect(defaultGraphicFields("follow", ["a", "b"])).toEqual({ name: "a b" });
		expect(defaultGraphicFields("steps", ["a", "b"])).toEqual({});
	});
});

describe("setSpeechGraphic", () => {
	it("writes a pill with the words as text, mirrors the legacy transcript, does not mutate", () => {
		const doc = graphicsDocument();
		const before = JSON.stringify(doc);
		const next = setSpeechGraphic(doc, t("w1", "w3"), "pill");
		expect(graphicsOf(next)).toEqual([
			{
				id: "sg_1",
				fromWordId: "w1",
				toWordId: "w3",
				kind: "pill",
				fields: { text: "Φταίει το πρώτο" },
			},
		]);
		expect(next.transcript?.graphics).toEqual(graphicsOf(next));
		expect(JSON.stringify(doc)).toBe(before);
	});

	it("returns the same document for the same call, and keeps the id on a replacement", () => {
		const once = setSpeechGraphic(graphicsDocument(), t("w1", "w3"), "pill");
		expect(setSpeechGraphic(once, t("w1", "w3"), "pill")).toBe(once);
		const other = setSpeechGraphic(once, t("w1", "w3"), "pill", { fields: { text: "Άλλο" } });
		expect(graphicsOf(other)).toEqual([
			{ id: "sg_1", fromWordId: "w1", toWordId: "w3", kind: "pill", fields: { text: "Άλλο" } },
		]);
	});

	it("takes name and role for a lower third, and refuses a key the kind lacks", () => {
		const doc = graphicsDocument();
		expect(graphicsOf(setSpeechGraphic(doc, t("w9", "w10"), "lower-third"))?.[0]).toMatchObject({
			fields: { name: "Έχω 10" },
		});
		const both = setSpeechGraphic(doc, t("w9", "w10"), "lower-third", { fields: { role: "CEO" } });
		expect(graphicsOf(both)?.[0]).toMatchObject({ fields: { name: "Έχω 10", role: "CEO" } });
		expect(() => setSpeechGraphic(doc, t("w9", "w10"), "pill", { fields: { tag: "x" } })).toThrow(
			/pill has no tag/,
		);
	});

	it("replaces a same-kind entry that shares a word, keeps a different kind", () => {
		const first = setSpeechGraphic(graphicsDocument(), t("w1", "w3"), "pill");
		const second = setSpeechGraphic(first, t("w2", "w4"), "pill");
		const entries = readGraphics(second.transcripts[0]);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({ id: "sg_1", fromWordId: "w2", toWordId: "w4" });
		const title = setSpeechGraphic(first, t("w1", "w3"), "title");
		expect(
			readGraphics(title.transcripts[0])
				.map((e) => e.kind)
				.sort(),
		).toEqual(["pill", "title"]);
		expect(readGraphics(title.transcripts[0]).find((e) => e.kind === "title")?.id).toBe("sg_2");
	});

	it("takes the range from the first to the last drawn word", () => {
		const doc = hide(graphicsDocument(), ["w3"]);
		const next = setSpeechGraphic(doc, t("w1", "w3"), "pill");
		expect(graphicsOf(next)?.[0]).toMatchObject({ fromWordId: "w1", toWordId: "w2" });
		expect(() =>
			setSpeechGraphic(hide(graphicsDocument(), ["w1", "w2"]), t("w1", "w2"), "pill"),
		).toThrow(/These words have no text to show/);
	});

	it("gives a steps row its own text, and refuses other keys", () => {
		const doc = graphicsDocument();
		const next = setSpeechGraphic(doc, t("w3", "w4"), "steps", {
			fields: { text: "Open Effects" },
		});
		expect(readGraphics(next.transcripts[0])[0].rows).toEqual([
			{ wordId: "w3", text: "Open Effects" },
		]);
		expect(() => setSpeechGraphic(doc, t("w3", "w4"), "steps", { fields: { name: "x" } })).toThrow(
			GraphicError,
		);
	});

	it("refuses a word count outside the kind's range and leaves the document", () => {
		const doc = graphicsDocument();
		const many = ["w1", "w2", "w3", "w4", "w5", "w6", "w7", "w8", "w9"];
		expect(many).toHaveLength(9);
		expect(() => setSpeechGraphic(doc, t("w1", "w9"), "pill")).toThrow(
			"a pill takes 1 to 8 words: this range has 9",
		);
		expect(() => setSpeechGraphic(doc, t("w1", "w13"), "steps")).toThrow(/12 words/);
		const pill = setSpeechGraphic(doc, t("w1", "w7"), "pill");
		expect(() => changeSpeechGraphicKind(pill, A, "sg_1", "follow")).toThrow(/follow takes 1 to 4/);
	});

	it("builds a steps list row by row", () => {
		let doc = setSpeechGraphic(graphicsDocument(), t("w3", "w4"), "steps");
		expect(readGraphics(doc.transcripts[0])).toEqual([
			{
				id: "sg_1",
				kind: "steps",
				fromWordId: "w3",
				toWordId: "w3",
				fields: {},
				rows: [{ wordId: "w3", text: "πρώτο καρέ" }],
			},
		]);
		doc = setSpeechGraphic(doc, t("w9", "w11"), "steps");
		let entries = readGraphics(doc.transcripts[0]);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({ fromWordId: "w3", toWordId: "w9" });
		expect(entries[0].rows?.[1]).toEqual({ wordId: "w9", text: "Έχω 10 πελάτες" });
		doc = setSpeechGraphic(doc, t("w13", "w13"), "steps");
		doc = setSpeechGraphic(doc, t("w16", "w16"), "steps");
		entries = readGraphics(doc.transcripts[0]);
		expect(entries).toHaveLength(1);
		expect(entries[0].rows).toHaveLength(4);
		expect(() => setSpeechGraphic(doc, t("w5", "w5"), "steps")).toThrow(/at most 4 rows/);
		// the same anchor again replaces the row's text
		const again = setSpeechGraphic(doc, t("w3", "w3"), "steps", { fields: { text: "Nova" } });
		expect(readGraphics(again.transcripts[0])[0].rows?.[0]).toEqual({ wordId: "w3", text: "Nova" });
		expect(readGraphics(again.transcripts[0])[0].rows).toHaveLength(4);
	});

	it("keeps rows in word order and starts a new entry past 45 s", () => {
		const base = moved(graphicsDocument(), "w16", 60);
		let doc = setSpeechGraphic(base, t("w9", "w9"), "steps");
		doc = setSpeechGraphic(doc, t("w3", "w3"), "steps");
		expect(readGraphics(doc.transcripts[0])[0].rows?.map((r) => r.wordId)).toEqual(["w3", "w9"]);
		doc = setSpeechGraphic(doc, t("w16", "w16"), "steps");
		const entries = readGraphics(doc.transcripts[0]);
		expect(entries).toHaveLength(2);
		expect(entries[1].id).toBe("sg_2");
	});

	it("refuses with no look, a generated asset, an unknown word, a reversed range", () => {
		const noLook = graphicsDocument({ look: null });
		expect(() => setSpeechGraphic(noLook, t("w1", "w2"), "pill")).toThrow(
			"Choose a look first (look): graphics need one.",
		);
		const doc = graphicsDocument();
		expect(() =>
			setSpeechGraphic(doc, { assetId: "ext:x", fromWordId: "w1", toWordId: "w2" }, "pill"),
		).toThrow(GraphicError);
		expect(() => setSpeechGraphic(doc, t("w1", "nope"), "pill")).toThrow(/unknown word/);
		expect(() => setSpeechGraphic(doc, t("w3", "w1"), "pill")).toThrow(/backwards/);
	});
});

describe("steps row edits", () => {
	function threeRows(): AxcutDocument {
		let doc = graphicsDocument();
		for (const id of ["w3", "w9", "w13"]) doc = setSpeechGraphic(doc, t(id, id), "steps");
		return doc;
	}

	it("sets a row's text", () => {
		const doc = threeRows();
		const next = setStepsRowText(doc, A, "sg_1", "w9", "Ένα");
		expect(readGraphics(next.transcripts[0])[0].rows?.[1].text).toBe("Ένα");
		expect(setStepsRowText(next, A, "sg_1", "w9", "Ένα")).toBe(next);
	});

	it("removes a middle row and fixes the range, and the last row removes the entry", () => {
		const doc = threeRows();
		const next = removeStepsRow(doc, A, "sg_1", "w9");
		const entry = readGraphics(next.transcripts[0])[0];
		expect(entry.rows?.map((r) => r.wordId)).toEqual(["w3", "w13"]);
		expect(entry).toMatchObject({ fromWordId: "w3", toWordId: "w13" });
		const one = removeStepsRow(removeStepsRow(next, A, "sg_1", "w3"), A, "sg_1", "w13");
		expect(graphicsOf(one)).toBeUndefined();
	});
});

describe("setGraphicFields", () => {
	const pill = () => setSpeechGraphic(graphicsDocument(), t("w1", "w3"), "pill");

	it("changes, clears, cuts and validates", () => {
		const doc = pill();
		const next = setGraphicFields(doc, A, "sg_1", { text: "Scale 170 → 100" });
		expect(readGraphics(next.transcripts[0])[0].fields).toEqual({ text: "Scale 170 → 100" });
		const cleared = setGraphicFields(doc, A, "sg_1", { text: null });
		expect(graphicsOf(cleared)?.[0].fields).toEqual({});
		expect(() => setGraphicFields(doc, A, "sg_1", { role: "x" })).toThrow(GraphicError);
		const cut = setGraphicFields(doc, A, "sg_1", { text: "x".repeat(300) });
		expect((graphicsOf(cut)?.[0].fields as Record<string, string>).text).toHaveLength(120);
		const title = setSpeechGraphic(graphicsDocument(), t("w1", "w3"), "title");
		expect(() =>
			setGraphicFields(title, A, "sg_1", { image: `data:image/png;base64,${"A".repeat(200_000)}` }),
		).toThrow(/200000/);
		expect(() => setGraphicFields(title, A, "sg_1", { image: "https://x/y.png" })).toThrow(
			/data:image/,
		);
		const ok = setGraphicFields(title, A, "sg_1", { image: "data:image/png;base64,AAAA" });
		expect(readGraphics(ok.transcripts[0])[0].fields.image).toBe("data:image/png;base64,AAAA");
		expect(setGraphicFields(doc, A, "sg_1", { text: "Φταίει το πρώτο" })).toBe(doc);
	});
});

describe("changeSpeechGraphicKind", () => {
	it("keeps text for a title, turns it into name for a lower third, refuses steps", () => {
		const doc = setSpeechGraphic(graphicsDocument(), t("w1", "w3"), "pill");
		const title = changeSpeechGraphicKind(doc, A, "sg_1", "title");
		expect(graphicsOf(title)?.[0]).toMatchObject({
			kind: "title",
			fields: { text: "Φταίει το πρώτο" },
		});
		const lower = changeSpeechGraphicKind(doc, A, "sg_1", "lower-third");
		expect(graphicsOf(lower)?.[0]).toMatchObject({
			kind: "lower-third",
			fields: { name: "Φταίει το πρώτο" },
		});
		const back = changeSpeechGraphicKind(lower, A, "sg_1", "pill");
		expect(graphicsOf(back)?.[0].fields).toEqual({ text: "Φταίει το πρώτο" });
		const steps = setSpeechGraphic(graphicsDocument(), t("w3", "w3"), "steps");
		expect(() => changeSpeechGraphicKind(steps, A, "sg_1", "pill")).toThrow(GraphicError);
	});
});

describe("removeSpeechGraphic", () => {
	it("removes by id, and returns the same document for an unknown entry or asset", () => {
		const doc = setSpeechGraphic(graphicsDocument(), t("w1", "w3"), "pill");
		expect(graphicsOf(removeSpeechGraphic(doc, A, "sg_1"))).toBeUndefined();
		expect(removeSpeechGraphic(doc, A, "nope")).toBe(doc);
		expect(removeSpeechGraphic(doc, "asset_x", "sg_1")).toBe(doc);
		const extra = graphicsDocument({ graphics: [graphic("sg_1", "w1", "w2", "pill")] });
		expect(removeSpeechGraphic(extra, A, "sg_1").transcript?.graphics).toBeUndefined();
	});
});

describe("review fixes", () => {
	it("a kind change applies Decision 4 and keeps the changed entry's id", () => {
		let doc = setSpeechGraphic(graphicsDocument(), t("w1", "w3"), "pill");
		doc = setSpeechGraphic(doc, t("w2", "w4"), "title");
		const next = changeSpeechGraphicKind(doc, A, "sg_1", "title");
		const entries = readGraphics(next.transcripts[0]);
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			id: "sg_1",
			kind: "title",
			fromWordId: "w1",
			toWordId: "w3",
		});
	});

	it("a kind change keeps entries of other kinds", () => {
		let doc = setSpeechGraphic(graphicsDocument(), t("w1", "w3"), "pill");
		doc = setSpeechGraphic(doc, t("w2", "w4"), "follow");
		const next = changeSpeechGraphicKind(doc, A, "sg_1", "title");
		expect(
			readGraphics(next.transcripts[0])
				.map((e) => e.kind)
				.sort(),
		).toEqual(["follow", "title"]);
	});

	it("an unknown kind or a change to steps throws a GraphicError", () => {
		const doc = setSpeechGraphic(graphicsDocument(), t("w1", "w3"), "pill");
		expect(() => setSpeechGraphic(doc, t("w1", "w2"), "nope" as never)).toThrow(GraphicError);
		expect(() => changeSpeechGraphicKind(doc, A, "sg_1", "nope" as never)).toThrow(GraphicError);
		expect(() => changeSpeechGraphicKind(doc, A, "sg_1", "steps" as never)).toThrow(GraphicError);
	});

	it("hidden words do not count toward the cap", () => {
		const doc = hide(graphicsDocument(), ["w2"]);
		const next = setSpeechGraphic(doc, t("w1", "w9"), "pill");
		expect(graphicsOf(next)?.[0]).toMatchObject({ fromWordId: "w1", toWordId: "w9" });
	});

	it("a steps row anchors on the first drawn word", () => {
		const doc = hide(graphicsDocument(), ["w3"]);
		const next = setSpeechGraphic(doc, t("w3", "w4"), "steps");
		expect(readGraphics(next.transcripts[0])[0].rows).toEqual([{ wordId: "w4", text: "καρέ" }]);
	});

	it("two replaced entries: the first one's id wins", () => {
		const doc = graphicsDocument({
			graphics: [graphic("sg_4", "w1", "w2", "pill"), graphic("sg_2", "w3", "w4", "pill")],
		});
		const next = setSpeechGraphic(doc, t("w2", "w3"), "pill");
		const entries = readGraphics(next.transcripts[0]);
		expect(entries).toHaveLength(1);
		expect(entries[0].id).toBe("sg_4");
	});

	it("re-setting a pill that ties with a title on the same word is a no-op", () => {
		const doc = graphicsDocument({
			graphics: [
				graphic("sg_1", "w1", "w1", "pill", { text: "Α" }),
				graphic("sg_2", "w1", "w1", "title", { text: "Β" }),
			],
		});
		const again = setSpeechGraphic(doc, t("w1", "w1"), "pill", { fields: { text: "Α" } });
		expect(again).toBe(doc);
		const changed = setSpeechGraphic(doc, t("w1", "w1"), "pill", { fields: { text: "Γ" } });
		expect(readGraphics(changed.transcripts[0]).map((e) => e.id)).toEqual(["sg_1", "sg_2"]);
	});

	it("refusals leave the very same document", () => {
		const doc = setSpeechGraphic(graphicsDocument(), t("w1", "w3"), "pill");
		const before = JSON.stringify(doc);
		const attempts: Array<() => unknown> = [
			() => setSpeechGraphic(doc, t("w1", "w9"), "pill"),
			() => setSpeechGraphic(doc, t("w1", "nope"), "pill"),
			() => setSpeechGraphic(doc, t("w3", "w1"), "pill"),
			() => setSpeechGraphic(doc, t("w1", "w2"), "pill", { fields: { tag: "x" } }),
			() => setSpeechGraphic(hide(doc, ["w1", "w2"]), t("w1", "w2"), "pill"),
			() => setGraphicFields(doc, A, "sg_1", { role: "x" }),
			() => changeSpeechGraphicKind(doc, A, "sg_1", "steps" as never),
		];
		for (const attempt of attempts) expect(attempt).toThrow(GraphicError);
		expect(JSON.stringify(doc)).toBe(before);
	});
});
