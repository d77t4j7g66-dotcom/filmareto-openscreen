// @vitest-environment jsdom
// The words the list marks as doubts: the spell check (the macOS Greek dictionary, asked through
// the native bridge, debounced, in chunks, never twice for one spelling), the script's near misses
// and the words he owns, folded through `captionDoubts`.

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planScriptMatch } from "@/lib/ai-edition/captions/scriptMatch";
import type { AxcutDocument, AxcutWord } from "@/lib/ai-edition/schema";
import { createEmptyDocument } from "@/lib/ai-edition/schema";
import { SPELL_CHUNK, SPELL_DEBOUNCE_MS, useCaptionDoubts } from "./useCaptionDoubts";

const { checkSpelling } = vi.hoisted(() => ({ checkSpelling: vi.fn() }));

vi.mock("@/native", () => ({ nativeBridgeClient: { aiEdition: { checkSpelling } } }));
vi.mock("@/native/client", () => ({ nativeBridgeClient: { aiEdition: { checkSpelling } } }));

// The real match, behind a spy, to count how often a transcript is matched.
vi.mock("@/lib/ai-edition/captions/scriptMatch", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/ai-edition/captions/scriptMatch")>();
	return { ...actual, planScriptMatch: vi.fn(actual.planScriptMatch) };
});

type Spec = string | [text: string, patch: Partial<AxcutWord>];

function wordsOf(specs: Spec[], prefix = "w"): AxcutWord[] {
	return specs.map((spec, i) => {
		const [text, patch] = typeof spec === "string" ? [spec, {}] : spec;
		return {
			id: `${prefix}${i + 1}`,
			segmentId: "s1",
			text,
			startSec: i * 0.5,
			endSec: i * 0.5 + 0.4,
			...patch,
		};
	});
}

function transcriptOf(assetId: string, words: AxcutWord[]) {
	return {
		assetId,
		language: "el",
		segments: [
			{
				id: "s1",
				kind: "speech" as const,
				startSec: 0,
				endSec: words.length,
				text: words.map((w) => w.text).join(" "),
				wordIds: words.map((w) => w.id),
			},
		],
		words,
	};
}

/** A project with one transcript "rec" (words w1..wN) and, when given, the caption script box. */
function docOf(specs: Spec[], captionScript?: string, extra: Spec[][] = []): AxcutDocument {
	const base = createEmptyDocument({ projectId: "p1", title: "Doubts" });
	const rec = transcriptOf("rec", wordsOf(specs));
	const others = extra.map((more, i) => transcriptOf(`other${i + 1}`, wordsOf(more, "x")));
	return {
		...base,
		project: { ...base.project, ...(captionScript === undefined ? {} : { captionScript }) },
		transcript: rec,
		transcripts: [rec, ...others],
	} as AxcutDocument;
}

/** Lets the debounce run out and the answers come back. */
const flush = (ms = SPELL_DEBOUNCE_MS) =>
	act(async () => {
		await vi.advanceTimersByTimeAsync(ms);
	});

const asked = (): string[][] => checkSpelling.mock.calls.map((call) => call[0] as string[]);

beforeEach(() => {
	vi.useFakeTimers();
	checkSpelling.mockReset();
	checkSpelling.mockResolvedValue({});
	vi.mocked(planScriptMatch).mockClear();
});

afterEach(() => {
	vi.useRealTimers();
});

function useUnderTest(props: { doc: AxcutDocument | null }) {
	return useCaptionDoubts(props.doc);
}

function useIt(document: AxcutDocument | null) {
	return renderHook(useUnderTest, { initialProps: { doc: document } });
}

/** An answer the test settles when it chooses. */
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

describe("asking the spell checker", () => {
	it("waits 500 ms after the transcript, then asks once, with the words as written", async () => {
		useIt(docOf(["Θεσαλονίκι,", "πρώτο", "Καλημέρα"]));
		await flush(SPELL_DEBOUNCE_MS - 1);
		expect(checkSpelling).not.toHaveBeenCalled();
		await flush(1);
		// Punctuation off; case and tonos kept.
		expect(asked()).toEqual([["Θεσαλονίκι", "πρώτο", "Καλημέρα"]]);
	});

	it("does not ask about an elision: the dictionary rejects «σ'αγαπώ» and «απ’» whatever they are", async () => {
		useIt(docOf(["σ'αγαπώ", "απ’", "πρώτο", "όλ'"]));
		await flush();
		expect(asked()).toEqual([["πρώτο"]]);
	});

	it("starts the wait again at every change of the transcript, and asks once for the last one", async () => {
		const view = useIt(docOf(["Θεσαλονίκι"]));
		await flush(300);
		view.rerender({ doc: docOf(["Θεσαλονίκι", "πρώτο"]) });
		await flush(300);
		expect(checkSpelling).not.toHaveBeenCalled();
		await flush(200);
		expect(asked()).toEqual([["Θεσαλονίκι", "πρώτο"]]);
	});

	it("sends each spelling once, even when it is in the text several times", async () => {
		useIt(docOf(["πρώτο", "πρώτο.", "Πρώτο", "πρώτο"], undefined, [["πρώτο"]]));
		await flush();
		// «Πρώτο» is another spelling for the dictionary (the case is kept).
		expect(asked()).toEqual([["πρώτο", "Πρώτο"]]);
	});

	it("sends in chunks of at most 300", async () => {
		expect(SPELL_CHUNK).toBe(300);
		const many = Array.from({ length: 650 }, (_, i) => `λέξη${"α".repeat(i % 7)}${i}`);
		useIt(docOf(many));
		await flush();
		expect(asked().map((chunk) => chunk.length)).toEqual([300, 300, 50]);
		expect(asked().flat()).toEqual(many);
	});

	it("never asks again for a spelling it already asked, and asks only for the new ones", async () => {
		const view = useIt(docOf(["Θεσαλονίκι", "πρώτο"]));
		await flush();
		expect(asked()).toHaveLength(1);
		view.rerender({ doc: docOf(["Θεσαλονίκι", "πρώτο", "δεύτερο"]) });
		await flush();
		expect(asked()).toEqual([["Θεσαλονίκι", "πρώτο"], ["δεύτερο"]]);
		// The same words again, and the document replaced by a copy (a save parses it anew).
		view.rerender({ doc: docOf(["δεύτερο", "πρώτο", "Θεσαλονίκι"]) });
		await flush(5000);
		expect(asked()).toHaveLength(2);
	});

	it("keeps a right and a wrong spelling of one word apart", async () => {
		const view = useIt(docOf(["πρώτο"]));
		await flush();
		view.rerender({ doc: docOf(["πρώτο", "πρωτο"]) });
		await flush();
		// «πρωτο» reads like «πρώτο» to `flat`, and is still asked about.
		expect(asked()).toEqual([["πρώτο"], ["πρωτο"]]);
	});

	it("does not send words without a Greek letter: Latin words and numbers", async () => {
		useIt(docOf(["Premiere", "2024", "Filmareto,", "€", "καλημέρα", "Κ2", "v1.5"]));
		await flush();
		expect(asked()).toEqual([["καλημέρα", "Κ2"]]);
	});

	it("does not send a word he hid from the captions, or one that was fixed by hand or by the script", async () => {
		useIt(
			docOf([
				["κρυφή", { caption: { hidden: true } }],
				["διορθωμένη", { source: "user" }],
				["από σενάριο", { source: "user", fix: "script" }],
				"κανονική",
			]),
		);
		await flush();
		expect(asked()).toEqual([["κανονική"]]);
	});

	it("asks nothing for no document, or a document with nothing Greek in it", async () => {
		useIt(null);
		useIt(docOf(["hello", "world"]));
		await flush(5000);
		expect(checkSpelling).not.toHaveBeenCalled();
	});

	it("is not held back by changes elsewhere in the document: a dragged slider must not reset the wait", async () => {
		const first = docOf(["Θεσαλονίκι"]);
		const view = useIt(first);
		await flush(300);
		view.rerender({ doc: { ...first, project: { ...first.project, title: "Drag 1" } } });
		await flush(300);
		expect(asked()).toEqual([["Θεσαλονίκι"]]);
	});

	it("does not ask again when only something else in the document changed", async () => {
		const first = docOf(["Θεσαλονίκι"]);
		const view = useIt(first);
		await flush();
		// Same transcripts, a new document: a slider was dragged, a title renamed.
		view.rerender({ doc: { ...first, project: { ...first.project, title: "Renamed" } } });
		await flush(5000);
		expect(asked()).toHaveLength(1);
	});
});

describe("the answers", () => {
	it("marks a word whose spelling is a key of the answer, and no other", async () => {
		checkSpelling.mockResolvedValue({ Θεσαλονίκι: ["Θεσσαλονίκη"] });
		const view = useIt(docOf(["Θεσαλονίκι", "Θεσσαλονίκη"]));
		expect(view.result.current.size).toBe(0);
		await flush();
		expect([...view.result.current]).toEqual(["rec:w1"]);
	});

	it("matches the spelling as it was asked: «πρωτο» is a doubt, «πρώτο» is not", async () => {
		checkSpelling.mockResolvedValue({ πρωτο: [] });
		const view = useIt(docOf(["πρώτο", "πρωτο"]));
		await flush();
		expect([...view.result.current]).toEqual(["rec:w2"]);
	});

	it("marks the words of every asset", async () => {
		checkSpelling.mockResolvedValue({ λαθος: [] });
		const view = useIt(docOf(["λαθος"], undefined, [["καλό", "λαθος"]]));
		await flush();
		expect([...view.result.current].sort()).toEqual(["other1:x2", "rec:w1"]);
	});

	it("adds nothing for an empty answer, and does not ask for those spellings again", async () => {
		const view = useIt(docOf(["Θεσαλονίκι"]));
		await flush();
		expect(view.result.current.size).toBe(0);
		view.rerender({ doc: docOf(["Θεσαλονίκι", "άλλο"]) });
		await flush();
		expect(asked()).toEqual([["Θεσαλονίκι"], ["άλλο"]]);
	});

	it("adds nothing for a failed answer, does not retry on a timer, and asks again after the next change", async () => {
		checkSpelling.mockRejectedValueOnce(new Error("no helper"));
		const view = useIt(docOf(["Θεσαλονίκι"]));
		await flush();
		expect(view.result.current.size).toBe(0);
		await flush(30_000);
		expect(asked()).toHaveLength(1);
		// The transcript changes: what was never answered goes out again.
		checkSpelling.mockResolvedValue({ Θεσαλονίκι: [] });
		view.rerender({ doc: docOf(["Θεσαλονίκι", "άλλο"]) });
		await flush();
		expect(asked()).toEqual([["Θεσαλονίκι"], ["Θεσαλονίκι", "άλλο"]]);
		expect([...view.result.current]).toEqual(["rec:w1"]);
	});

	it("goes on with the next chunk after one failed", async () => {
		const many = Array.from({ length: 400 }, (_, i) => `λέξη${i}`);
		checkSpelling.mockRejectedValueOnce(new Error("slow"));
		checkSpelling.mockResolvedValueOnce({ λέξη399: [] });
		const view = useIt(docOf(many));
		await flush();
		expect(asked().map((chunk) => chunk.length)).toEqual([300, 100]);
		expect([...view.result.current]).toEqual(["rec:w400"]);
	});

	it("lets a late answer count when the transcript changed while it was out", async () => {
		const late = deferred<Record<string, string[]>>();
		checkSpelling.mockImplementationOnce(() => late.promise);
		const view = useIt(docOf(["Θεσαλονίκι"]));
		await flush();
		view.rerender({ doc: docOf(["Θεσαλονίκι", "άλλο"]) });
		await flush();
		// «Θεσαλονίκι» is already asked: only the new word goes out meanwhile.
		expect(asked()).toEqual([["Θεσαλονίκι"], ["άλλο"]]);
		await act(async () => {
			late.resolve({ Θεσαλονίκι: [] });
		});
		expect([...view.result.current]).toEqual(["rec:w1"]);
	});

	it("keeps the same set while nothing changes, and a new one when an answer adds a doubt", async () => {
		checkSpelling.mockResolvedValue({ Θεσαλονίκι: [] });
		const view = useIt(docOf(["Θεσαλονίκι", "καλό"]));
		const before = view.result.current;
		await flush();
		const after = view.result.current;
		expect(after).not.toBe(before);
		// The document replaced by an equal one, as a save does.
		view.rerender({ doc: docOf(["Θεσαλονίκι", "καλό"]) });
		await flush(5000);
		expect(view.result.current).toBe(after);
	});

	it("is the same set when the document changes in no way that matters", async () => {
		const first = docOf(["καλό"]);
		const view = useIt(first);
		const empty = view.result.current;
		view.rerender({ doc: { ...first, project: { ...first.project, title: "Renamed" } } });
		expect(view.result.current).toBe(empty);
	});
});

describe("the words he owns", () => {
	it("never marks a word that is in the script, whatever its case and tonos", async () => {
		checkSpelling.mockResolvedValue({ Θεσσαλονικη: [], λαθος: [] });
		const view = useIt(docOf(["Θεσσαλονικη", "λαθος"], "Πάμε στη Θεσσαλονίκη."));
		await flush();
		expect([...view.result.current]).toEqual(["rec:w2"]);
	});

	it("never marks a key word, or a word of a key word of several words", async () => {
		checkSpelling.mockResolvedValue({ Κοσμοντατα: [], "Κοσμο ντατα": [], ντατα: [], λαθος: [] });
		const view = useIt(
			docOf(["Κοσμοντατα", ["Κοσμο ντατα", {}], "ντατα", "λαθος"], "Κοσμοντάτα, Κοσμο ντάτα"),
		);
		await flush();
		expect([...view.result.current]).toEqual(["rec:w4"]);
	});

	it("reads the teleprompter's scenes as script too", async () => {
		checkSpelling.mockResolvedValue({ Θεσσαλονικη: [] });
		const doc = {
			...docOf(["Θεσσαλονικη"]),
			script: { scenes: [{ id: "s1", name: "Intro", text: "Μένω στη Θεσσαλονίκη." }] },
		} as AxcutDocument;
		const view = useIt(doc);
		await flush();
		expect(view.result.current.size).toBe(0);
	});
});

describe("the script's near misses", () => {
	const SCRIPT = "Πάτα το κουμπί για να ξεκινήσεις την εγγραφή.";
	const HEARD = ["πατάμε", "το", "πλήκτρο", "για", "να", "αρχίσουμε", "την", "καταγραφή"];

	it("marks the words of a phrase that almost matched, but not those that are the script's own", () => {
		const view = useIt(docOf(HEARD, SCRIPT));
		// No spell check needed: the near miss is known at once. «το», «για», «να» and «την» are
		// words of the script.
		expect([...view.result.current].sort()).toEqual(["rec:w1", "rec:w3", "rec:w6", "rec:w8"]);
	});

	it("marks none when there is no script", () => {
		const view = useIt(docOf(HEARD));
		expect(view.result.current.size).toBe(0);
	});

	it("reads the COMMITTED script: a new one is matched, and only then", () => {
		const view = useIt(docOf(HEARD));
		expect(planScriptMatch).not.toHaveBeenCalled();
		view.rerender({ doc: docOf(HEARD, SCRIPT) });
		expect(planScriptMatch).toHaveBeenCalledTimes(1);
		expect(view.result.current.size).toBe(4);
		view.rerender({ doc: docOf(HEARD, undefined) });
		expect(view.result.current.size).toBe(0);
	});

	it("matches a transcript once per script, however often the document is replaced by a copy", () => {
		const first = docOf(HEARD, SCRIPT);
		const view = useIt(first);
		expect(planScriptMatch).toHaveBeenCalledTimes(1);
		view.rerender({ doc: structuredClone(first) });
		view.rerender({ doc: { ...first, project: { ...first.project, title: "Renamed" } } });
		expect(planScriptMatch).toHaveBeenCalledTimes(1);
	});

	it("matches again only the transcript that changed", () => {
		const first = docOf(HEARD, SCRIPT, [["άλλο", "κείμενο"]]);
		const view = useIt(first);
		expect(planScriptMatch).toHaveBeenCalledTimes(2);
		const [rec, other] = first.transcripts;
		const edited = {
			...first,
			transcripts: [
				{ ...rec, words: rec.words.map((w, i) => (i === 0 ? { ...w, text: "πατάμε!" } : w)) },
				other,
			],
		} as AxcutDocument;
		view.rerender({ doc: edited });
		expect(planScriptMatch).toHaveBeenCalledTimes(3);
		expect(vi.mocked(planScriptMatch).mock.calls[2][0]).toBe(edited.transcripts[0].words);
	});
});
