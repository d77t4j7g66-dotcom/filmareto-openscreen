// @vitest-environment jsdom
// The caption line list: a pure view of `captionRows`. Every edit it offers goes out as ONE
// `onEdit(next)` call, where `next` maps the current document to the next one, so the owner can
// save it once (one Ctrl+Z). The tests run the `next` they are given on the real document and
// compare it with the operation the gesture stands for.

import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { setCaptionsUp } from "@/lib/ai-edition/captions/captionsUp";
import type { EmphasisFit } from "@/lib/ai-edition/captions/emphasis/choices";
import {
	EMPHASIS_ASSET_ID,
	emphasisDocument,
	entry,
} from "@/lib/ai-edition/captions/emphasis/emphasisDocument.testutil";
import { limitUnits } from "@/lib/ai-edition/captions/emphasis/fit";
import {
	changeCaptionEmphasisKind,
	keepCaptionEmphasis,
	removeCaptionEmphasis,
	setCaptionEmphasis,
} from "@/lib/ai-edition/captions/emphasis/ops";
import {
	graphic,
	graphicsDocument,
} from "@/lib/ai-edition/captions/graphics/graphicsDocument.testutil";
import {
	changeSpeechGraphicKind,
	removeSpeechGraphic,
	removeStepsRow,
	setSpeechGraphic,
} from "@/lib/ai-edition/captions/graphics/ops";
import { type CaptionRow, captionRows } from "@/lib/ai-edition/captions/rows";
import { DEFAULT_CAPTION_SETTINGS, getCaptionSettings } from "@/lib/ai-edition/captions/settings";
import {
	cutCaptionLineAfter,
	fixCaptionWords,
	joinCaptionGap,
	keepCaptionWordsOnOneLine,
	setCaptionWordsHidden,
} from "@/lib/ai-edition/captions/wordEdits";
import type { EmphasisKind } from "@/lib/ai-edition/looks/model";
import { readProjectLook } from "@/lib/ai-edition/looks/read";
import { type AxcutDocument, createEmptyDocument } from "@/lib/ai-edition/schema";
import { CaptionLinesList } from "./CaptionLinesList";

const ASSET = "rec";

type Timed = [text: string, startSec: number, endSec: number];

/** Three lines of two words, a long breath between each (rows at 0:00, 0:02 and 0:04). */
const THREE_LINES: Timed[] = [
	["Hello", 0, 0.4],
	["there", 0.4, 0.8],
	["second", 2, 2.4],
	["line", 2.4, 2.8],
	["third", 4, 4.4],
	["one", 4.4, 4.8],
];

const PLUGIN = { ...DEFAULT_CAPTION_SETTINGS, enabled: true, lineRules: "plugin" } as const;

/** A project with one recording, whose words are w1..wN, on the plugin line rules. */
function docOf(timed: Timed[] = THREE_LINES, patch: Record<string, object> = {}): AxcutDocument {
	const base = createEmptyDocument({ projectId: "p1", title: "Lines" });
	const words = timed.map(([text, startSec, endSec], i) => ({
		id: `w${i + 1}`,
		segmentId: "s1",
		text,
		startSec,
		endSec,
		...patch[`w${i + 1}`],
	}));
	const transcript = {
		assetId: ASSET,
		language: "en",
		segments: [
			{
				id: "s1",
				kind: "speech" as const,
				startSec: words[0]?.startSec ?? 0,
				endSec: words[words.length - 1]?.endSec ?? 0,
				text: words.map((w) => w.text).join(" "),
				wordIds: words.map((w) => w.id),
			},
		],
		words,
	};
	return {
		...base,
		project: { ...base.project, primaryAssetId: ASSET },
		transcript,
		transcripts: [transcript],
		timeline: {
			...base.timeline,
			clips: [
				{
					id: "c1",
					assetId: ASSET,
					sourceStartSec: 0,
					sourceEndSec: 6,
					timelineStartSec: 0,
					timelineEndSec: 6,
					wordRefs: [],
					origin: "user",
					reason: "",
				},
			],
		},
		legacyEditor: { captions: { enabled: true, lineRules: "plugin" } },
	} as AxcutDocument;
}

const rowsOf = (doc: AxcutDocument, doubts: string[] = []): CaptionRow[] =>
	captionRows(doc, PLUGIN, new Set(doubts));

/** A row written by hand, for what does not depend on the transcript. */
function rowOf(over: Partial<CaptionRow> & { id: string }): CaptionRow {
	return {
		assetId: ASSET,
		startMs: 0,
		endMs: 1000,
		words: [],
		hiddenWords: [],
		readOnly: false,
		...over,
	};
}

function wordOf(wordId: string, text: string, over: Partial<CaptionRow["words"][number]> = {}) {
	return {
		wordId,
		text,
		startMs: 0,
		endMs: 100,
		hidden: false,
		endsLineByHisCut: false,
		doubt: false,
		...over,
	};
}

interface View {
	doc: AxcutDocument;
	rows: CaptionRow[];
	currentMs: number;
	readOnlyAssets: ReadonlySet<string>;
	emphasisKinds: EmphasisKind[];
	emphasisFit: EmphasisFit | undefined;
	graphicsOn: boolean;
}

function show(over: Partial<View> = {}) {
	const doc = over.doc ?? docOf();
	const props = {
		rows: over.rows ?? rowsOf(doc),
		currentMs: over.currentMs ?? 0,
		readOnlyAssets: over.readOnlyAssets ?? new Set<string>(),
		emphasisKinds: over.emphasisKinds ?? [],
		emphasisFit: over.emphasisFit,
		graphicsOn: over.graphicsOn ?? false,
	};
	const onSeek = vi.fn();
	const onEdit = vi.fn();
	const wordText = (assetId: string, wordId: string) =>
		doc.transcripts.find((t) => t.assetId === assetId)?.words.find((w) => w.id === wordId)?.text;
	const ui = (next: typeof props) => (
		<I18nProvider>
			<CaptionLinesList
				rows={next.rows}
				currentMs={next.currentMs}
				readOnlyAssets={next.readOnlyAssets}
				emphasisKinds={next.emphasisKinds}
				emphasisFit={next.emphasisFit}
				graphicsOn={next.graphicsOn}
				wordText={wordText}
				onSeek={onSeek}
				onEdit={onEdit}
			/>
		</I18nProvider>
	);
	const view = render(ui(props));
	return {
		...view,
		doc,
		onSeek,
		onEdit,
		/** The same list with other props, as the pane re-renders it. */
		update: (next: Partial<typeof props>) => view.rerender(ui({ ...props, ...next })),
		/** The `next` function of the n-th `onEdit` call, run on the document. */
		produced: (n = 0): AxcutDocument => {
			const call = onEdit.mock.calls[n];
			if (!call) throw new Error(`onEdit was not called ${n + 1} times`);
			return (call[0] as (d: AxcutDocument) => AxcutDocument)(doc);
		},
	};
}

/** A drag from one word to another: the pointer travels far past the 4 px that make a click. */
const drag = (from: HTMLElement, to: HTMLElement) => {
	fireEvent.mouseDown(from, { clientX: 10, clientY: 10 });
	fireEvent.mouseUp(to, { clientX: 90, clientY: 10 });
};

const rowEls = () => screen.getAllByRole("listitem");
const field = () => screen.queryByRole("textbox");

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

afterEach(cleanup);

describe("the rows", () => {
	it("shows each row's time as m:ss and its words", () => {
		show();
		const rows = rowEls();
		expect(rows).toHaveLength(3);
		expect(within(rows[0]).getByRole("button", { name: "0:00" })).toBeInTheDocument();
		expect(within(rows[1]).getByRole("button", { name: "0:02" })).toBeInTheDocument();
		expect(within(rows[2]).getByRole("button", { name: "0:04" })).toBeInTheDocument();
		expect(within(rows[1]).getByText("second")).toBeInTheDocument();
		expect(within(rows[1]).getByText("line")).toBeInTheDocument();
	});

	it("writes minutes without a limit and pads the seconds", () => {
		show({
			rows: [
				rowOf({ id: "a:w1", startMs: 65_000, endMs: 66_000, words: [wordOf("w1", "late")] }),
				rowOf({ id: "a:w2", startMs: 3_605_000, endMs: 3_606_000, words: [wordOf("w2", "later")] }),
			],
		});
		expect(screen.getByRole("button", { name: "1:05" })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "60:05" })).toBeInTheDocument();
	});

	it("seeks to the row's start, in seconds, when its time is clicked", () => {
		const view = show();
		fireEvent.click(screen.getByRole("button", { name: "0:02" }));
		expect(view.onSeek).toHaveBeenCalledTimes(1);
		expect(view.onSeek).toHaveBeenCalledWith(2);
	});

	it("shows one muted hint, and no header, when there are no rows", () => {
		show({ rows: [] });
		expect(screen.getByText("No caption lines yet")).toBeInTheDocument();
		expect(screen.queryByRole("list")).not.toBeInTheDocument();
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
		expect(screen.queryByText("No doubts left")).not.toBeInTheDocument();
	});
});

describe("the current row", () => {
	const current = () =>
		rowEls()
			.filter((row) => row.getAttribute("aria-current") === "true")
			.map((row) => within(row).getAllByRole("button")[0].textContent);

	it("is the row the playhead is in", () => {
		show({ currentMs: 2500 });
		expect(current()).toEqual(["0:02"]);
	});

	it("stays the row for 500 ms after its end, as a cue does", () => {
		const rows = [
			rowOf({ id: "rec:w1", startMs: 0, endMs: 1000, words: [wordOf("w1", "one")] }),
			rowOf({ id: "rec:w2", startMs: 3000, endMs: 4000, words: [wordOf("w2", "two")] }),
		];
		show({ rows, currentMs: 1499 });
		expect(current()).toEqual(["0:00"]);
		cleanup();
		show({ rows, currentMs: 1500 });
		expect(current()).toEqual([]);
		cleanup();
		show({ rows, currentMs: 3000 });
		expect(current()).toEqual(["0:03"]);
	});

	it("is none before the first row starts", () => {
		show({ currentMs: -10 });
		expect(current()).toEqual([]);
	});

	it("is the LAST row that has started while the playhead is still in its reach", () => {
		// Two assets overlap: the second row starts later and is still the one in play.
		show({
			rows: [
				rowOf({ id: "a:w1", startMs: 0, endMs: 5000, words: [wordOf("w1", "long")] }),
				rowOf({
					id: "b:w1",
					assetId: "b",
					startMs: 1000,
					endMs: 2000,
					words: [wordOf("w1", "short")],
				}),
			],
			currentMs: 1500,
		});
		expect(current()).toEqual(["0:01"]);
	});

	it("falls back to an earlier row that is still in play when the last one has ended", () => {
		show({
			rows: [
				rowOf({ id: "a:w1", startMs: 0, endMs: 5000, words: [wordOf("w1", "long")] }),
				rowOf({
					id: "b:w1",
					assetId: "b",
					startMs: 1000,
					endMs: 2000,
					words: [wordOf("w1", "short")],
				}),
			],
			currentMs: 3000,
		});
		expect(current()).toEqual(["0:00"]);
	});
});

describe("fixing a word", () => {
	it("turns a clicked word into a text field holding it", () => {
		show();
		expect(field()).toBeNull();
		fireEvent.click(screen.getByText("there"));
		expect(field()).toHaveValue("there");
		expect(field()).toHaveFocus();
	});

	it("saves on Enter with ONE onEdit, and the edit is the fix of that word", () => {
		const view = show();
		fireEvent.click(screen.getByText("there"));
		fireEvent.change(field() as HTMLElement, { target: { value: "world" } });
		fireEvent.keyDown(field() as HTMLElement, { key: "Enter" });
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		expect(view.produced()).toEqual(fixCaptionWords(view.doc, ASSET, ["w2"], "world"));
		expect(field()).toBeNull();
	});

	it("does not save on the Enter that confirms an IME composition, and saves on the next one", () => {
		const view = show();
		fireEvent.click(screen.getByText("there"));
		fireEvent.change(field() as HTMLElement, { target: { value: "κόσμος" } });
		fireEvent.keyDown(field() as HTMLElement, { key: "Enter", isComposing: true });
		expect(view.onEdit).not.toHaveBeenCalled();
		expect(field()).toHaveValue("κόσμος");
		fireEvent.keyDown(field() as HTMLElement, { key: "Enter" });
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		expect(field()).toBeNull();
	});

	it("calls nothing on Esc, and keeps the word as it was", () => {
		const view = show();
		fireEvent.click(screen.getByText("there"));
		fireEvent.change(field() as HTMLElement, { target: { value: "world" } });
		fireEvent.keyDown(field() as HTMLElement, { key: "Escape" });
		expect(view.onEdit).not.toHaveBeenCalled();
		expect(field()).toBeNull();
		expect(screen.getByText("there")).toBeInTheDocument();
	});

	it("saves on blur like Enter", () => {
		const view = show();
		fireEvent.click(screen.getByText("Hello"));
		fireEvent.change(field() as HTMLElement, { target: { value: "Howdy" } });
		fireEvent.blur(field() as HTMLElement);
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		expect(view.produced()).toEqual(fixCaptionWords(view.doc, ASSET, ["w1"], "Howdy"));
	});

	it("saves once when Enter is followed by a blur, and not at all when Esc is", () => {
		// A browser may fire a blur as the field leaves the page. Both events are sent inside one
		// `act`, so the field is still mounted when the blur arrives, as it is for a browser.
		const view = show();
		fireEvent.click(screen.getByText("Hello"));
		const first = field() as HTMLElement;
		fireEvent.change(first, { target: { value: "Howdy" } });
		act(() => {
			fireEvent.keyDown(first, { key: "Enter" });
			fireEvent.blur(first);
		});
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByText("there"));
		const second = field() as HTMLElement;
		fireEvent.change(second, { target: { value: "world" } });
		act(() => {
			fireEvent.keyDown(second, { key: "Escape" });
			fireEvent.blur(second);
		});
		expect(view.onEdit).toHaveBeenCalledTimes(1);
	});

	it("does not call onEdit when the text was not changed (a click-away is not an undo step)", () => {
		const view = show();
		fireEvent.click(screen.getByText("there"));
		fireEvent.blur(field() as HTMLElement);
		fireEvent.click(screen.getByText("there"));
		fireEvent.change(field() as HTMLElement, { target: { value: "  there " } });
		fireEvent.keyDown(field() as HTMLElement, { key: "Enter" });
		expect(view.onEdit).not.toHaveBeenCalled();
	});

	it("can fix a doubt that is only a tonos or a case: «πρώτο» over «πρωτο» changes the document", () => {
		// The spell check marks the spelling it was asked about, tonos and case kept; the fix has to be
		// one it can make.
		const doc = docOf([
			["πρωτο", 0, 0.4],
			["λεπτό", 0.4, 0.8],
		]);
		const view = show({ doc, rows: rowsOf(doc, ["rec:w1"]) });
		fireEvent.click(screen.getByText("πρωτο"));
		fireEvent.change(field() as HTMLElement, { target: { value: "πρώτο" } });
		fireEvent.keyDown(field() as HTMLElement, { key: "Enter" });
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		const next = view.produced();
		expect(next).not.toBe(doc);
		expect(next.transcripts[0].words[0]).toMatchObject({
			text: "πρώτο",
			source: "user",
			originalText: "πρωτο",
		});
	});

	it("hides the word when the field is emptied: that is what fixCaptionWords does", () => {
		const view = show();
		fireEvent.click(screen.getByText("there"));
		fireEvent.change(field() as HTMLElement, { target: { value: "" } });
		fireEvent.keyDown(field() as HTMLElement, { key: "Enter" });
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		expect(view.produced()).toEqual(fixCaptionWords(view.doc, ASSET, ["w2"], ""));
	});

	describe("a word that ends a sentence keeps its mark", () => {
		/** «στη <text>» and a second sentence: the word under test is w2. */
		const ending = (text: string) =>
			docOf([
				["στη", 0, 0.4],
				[text, 0.4, 0.8],
				["Δοκιμάζουμε", 2, 2.4],
				["τώρα", 2.4, 2.8],
			]);
		const textOfW2 = (doc: AxcutDocument) => doc.transcripts[0].words[1].text;

		/** Click the word, type, Enter. */
		const retype = (name: string, typed: string) => {
			fireEvent.click(screen.getByText(name));
			fireEvent.change(field() as HTMLElement, { target: { value: typed } });
			fireEvent.keyDown(field() as HTMLElement, { key: "Enter" });
		};

		it("puts the full stop back when «Αλλονίκη.» is retyped as «Θεσσαλονίκη»", () => {
			const view = show({ doc: ending("Αλλονίκη.") });
			fireEvent.click(screen.getByText("Αλλονίκη."));
			expect(field()).toHaveValue("Αλλονίκη.");
			fireEvent.change(field() as HTMLElement, { target: { value: "Θεσσαλονίκη" } });
			fireEvent.keyDown(field() as HTMLElement, { key: "Enter" });
			expect(view.onEdit).toHaveBeenCalledTimes(1);
			expect(textOfW2(view.produced())).toBe("Θεσσαλονίκη.");
			expect(view.produced()).toEqual(fixCaptionWords(view.doc, ASSET, ["w2"], "Θεσσαλονίκη."));
		});

		it("appends to the text without the white space around it, not after it", () => {
			const view = show({ doc: ending("Αλλονίκη.") });
			retype("Αλλονίκη.", "  Θεσσαλονίκη  ");
			expect(textOfW2(view.produced())).toBe("Θεσσαλονίκη.");
		});

		it("uses a typed text that ends in a mark as it was typed, whichever mark it is", () => {
			for (const typed of [
				"Θεσσαλονίκη.",
				"Θεσσαλονίκη!",
				"Θεσσαλονίκη,",
				"Θεσσαλονίκη…",
				"Θεσσαλονίκη?",
			]) {
				const view = show({ doc: ending("Αλλονίκη.") });
				retype("Αλλονίκη.", typed);
				expect(textOfW2(view.produced()), typed).toBe(typed);
				cleanup();
			}
		});

		it("lets the user replace the mark with another one", () => {
			const view = show({ doc: ending("Αλλονίκη.") });
			retype("Αλλονίκη.", "Θεσσαλονίκη;");
			expect(textOfW2(view.produced())).toBe("Θεσσαλονίκη;");
		});

		it("adds nothing to a word that ended in no mark", () => {
			const view = show({ doc: ending("Αλλονίκη") });
			retype("Αλλονίκη", "Θεσσαλονίκη");
			expect(textOfW2(view.produced())).toBe("Θεσσαλονίκη");
			expect(view.produced()).toEqual(fixCaptionWords(view.doc, ASSET, ["w2"], "Θεσσαλονίκη"));
		});

		it("adds nothing for a mark inside the word or in front of it", () => {
			const inside = show({ doc: ending("Αλλ.ονίκη") });
			retype("Αλλ.ονίκη", "Θεσσαλονίκη");
			expect(textOfW2(inside.produced())).toBe("Θεσσαλονίκη");
			cleanup();
			const before = show({ doc: ending("...Αλλονίκη") });
			retype("...Αλλονίκη", "Θεσσαλονίκη");
			expect(textOfW2(before.produced())).toBe("Θεσσαλονίκη");
		});

		it("leaves the punctuation in front as it was typed", () => {
			const view = show({ doc: ending("«Αλλονίκη.") });
			retype("«Αλλονίκη.", "Θεσσαλονίκη");
			expect(textOfW2(view.produced())).toBe("Θεσσαλονίκη.");
			cleanup();
			const typedLead = show({ doc: ending("Αλλονίκη.") });
			retype("Αλλονίκη.", "(Θεσσαλονίκη");
			expect(textOfW2(typedLead.produced())).toBe("(Θεσσαλονίκη.");
		});

		it("keeps the whole run of marks: «;», «...» and «…» come back as they were", () => {
			for (const [was, typed, now] of [
				["Αλλονίκη;", "Θεσσαλονίκη", "Θεσσαλονίκη;"],
				["Αλλονίκη...", "Θεσσαλονίκη", "Θεσσαλονίκη..."],
				["Αλλονίκη…", "Θεσσαλονίκη", "Θεσσαλονίκη…"],
				["Αλλονίκη?!", "Θεσσαλονίκη", "Θεσσαλονίκη?!"],
			]) {
				const view = show({ doc: ending(was) });
				retype(was, typed);
				expect(textOfW2(view.produced()), was).toBe(now);
				cleanup();
			}
		});

		it("does not count a closing quote or bracket as a mark, on either side", () => {
			// «Αλλονίκη.» ends in a closing guillemet, so there is no trailing run to keep...
			const quoted = show({ doc: ending("«Αλλονίκη.»") });
			retype("«Αλλονίκη.»", "Θεσσαλονίκη");
			expect(textOfW2(quoted.produced())).toBe("Θεσσαλονίκη");
			cleanup();
			// ...and a typed text that ends in one still gets the run of the word it replaces.
			const typedQuote = show({ doc: ending("Αλλονίκη.") });
			retype("Αλλονίκη.", "Θεσσαλονίκη»");
			expect(textOfW2(typedQuote.produced())).toBe("Θεσσαλονίκη».");
		});

		it("hides the word when the field is emptied, and appends nothing to nothing", () => {
			const view = show({ doc: ending("Αλλονίκη.") });
			retype("Αλλονίκη.", "");
			expect(view.onEdit).toHaveBeenCalledTimes(1);
			const next = view.produced();
			expect(next).toEqual(fixCaptionWords(view.doc, ASSET, ["w2"], ""));
			expect(textOfW2(next)).toBe("Αλλονίκη.");
			expect(next.transcripts[0].words[1].caption?.hidden).toBe(true);
			cleanup();
			const blank = show({ doc: ending("Αλλονίκη.") });
			retype("Αλλονίκη.", "   ");
			expect(blank.produced()).toEqual(fixCaptionWords(blank.doc, ASSET, ["w2"], ""));
		});

		it("does the same for a word the transcript says as several: the END of the whole text counts", () => {
			const doc = fixCaptionWords(ending("Αλλονίκη."), ASSET, ["w2"], "στη Αλλονίκη.");
			const view = show({ doc, rows: rowsOf(doc) });
			// The row shows two pieces of the one transcript word w2; either opens the whole text.
			fireEvent.click(screen.getByText("Αλλονίκη."));
			expect(field()).toHaveValue("στη Αλλονίκη.");
			fireEvent.change(field() as HTMLElement, { target: { value: "στη Θεσσαλονίκη" } });
			fireEvent.keyDown(field() as HTMLElement, { key: "Enter" });
			expect(view.onEdit).toHaveBeenCalledTimes(1);
			expect(textOfW2(view.produced())).toBe("στη Θεσσαλονίκη.");
			expect(view.produced()).toEqual(fixCaptionWords(doc, ASSET, ["w2"], "στη Θεσσαλονίκη."));
		});

		it("does not call onEdit when the identical raw text is retyped", () => {
			const view = show({ doc: ending("Αλλονίκη.") });
			retype("Αλλονίκη.", "Αλλονίκη.");
			expect(view.onEdit).not.toHaveBeenCalled();
		});

		it("does not call onEdit when only the mark is missing from what was retyped", () => {
			// «Αλλονίκη» over «Αλλονίκη.» gets its stop back, which is the text it already has.
			const view = show({ doc: ending("Αλλονίκη.") });
			retype("Αλλονίκη.", "Αλλονίκη");
			expect(view.onEdit).not.toHaveBeenCalled();
		});
	});

	describe("a word the transcript says as several", () => {
		const fixed = () => fixCaptionWords(docOf(), ASSET, ["w2"], "στη Θεσσαλονίκη");

		it("opens whichever piece is clicked with the WHOLE text, and saves that for the one word", () => {
			const doc = fixed();
			const view = show({ doc, rows: rowsOf(doc) });
			// The row shows two pieces of the one transcript word w2.
			fireEvent.click(screen.getByText("Θεσσαλονίκη"));
			expect(field()).toHaveValue("στη Θεσσαλονίκη");
			fireEvent.change(field() as HTMLElement, { target: { value: "στη Θεσαλονίκη" } });
			fireEvent.keyDown(field() as HTMLElement, { key: "Enter" });
			expect(view.onEdit).toHaveBeenCalledTimes(1);
			expect(view.produced()).toEqual(fixCaptionWords(doc, ASSET, ["w2"], "στη Θεσαλονίκη"));
		});

		it("does so for a piece alone in its row, when the transcript text has several tokens", () => {
			const doc = fixed();
			const whole = docOf();
			const view = show({
				doc,
				rows: [
					rowOf({ id: "rec:w2", words: [wordOf("w2", "Θεσσαλονίκη")] }),
					rowOf({ id: "rec:w3", startMs: 2000, endMs: 3000, words: [wordOf("w3", "second")] }),
				],
			});
			fireEvent.click(screen.getByText("Θεσσαλονίκη"));
			expect(field()).toHaveValue("στη Θεσσαλονίκη");
			expect(whole).toBeDefined();
			expect(view.onEdit).not.toHaveBeenCalled();
		});

		it("puts a space between the pieces of one word, where there is no gap button", () => {
			const doc = fixed();
			show({ doc, rows: rowsOf(doc) });
			expect(rowEls()[0]).toHaveTextContent("στη Θεσσαλονίκη");
		});

		it("offers no gap between two pieces of one word: a cut there cannot be expressed", () => {
			const doc = fixed();
			show({ doc, rows: rowsOf(doc) });
			const first = rowEls()[0];
			// Hello | στη Θεσσαλονίκη: a gap after Hello, none between the pieces, one at the end.
			expect(within(first).getAllByRole("button", { name: "Cut the line here" })).toHaveLength(1);
		});
	});
});

describe("the gaps between words", () => {
	it("cut the line at a gap inside a row, naming the word before it", () => {
		const view = show();
		const first = rowEls()[0];
		fireEvent.click(within(first).getByRole("button", { name: "Cut the line here" }));
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		expect(view.produced()).toEqual(cutCaptionLineAfter(view.doc, ASSET, "w1"));
	});

	it("join the line at the end of a row when another row of the asset follows", () => {
		const view = show();
		const first = rowEls()[0];
		fireEvent.click(within(first).getByRole("button", { name: "Join with the next line" }));
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		expect(view.produced()).toEqual(joinCaptionGap(view.doc, ASSET, "w2"));
	});

	it("are not at the end of the last row of an asset", () => {
		show();
		const last = rowEls()[2];
		expect(within(last).queryByRole("button", { name: "Join with the next line" })).toBeNull();
		expect(within(last).getAllByRole("button", { name: "Cut the line here" })).toHaveLength(1);
	});

	it("are not at the end of a row that no later row of its asset follows, whoever is after it", () => {
		show({
			rows: [
				rowOf({ id: "rec:w1", words: [wordOf("w1", "one")] }),
				rowOf({
					id: "b:w1",
					assetId: "b",
					startMs: 2000,
					endMs: 3000,
					words: [wordOf("w1", "two")],
				}),
			],
		});
		expect(screen.queryByRole("button", { name: "Join with the next line" })).toBeNull();
	});

	it("read as a join where the word before them ends its line by his cut", () => {
		const view = show({
			rows: [
				rowOf({
					id: "rec:w1",
					words: [wordOf("w1", "one", { endsLineByHisCut: true }), wordOf("w2", "two")],
				}),
			],
		});
		expect(screen.queryByRole("button", { name: "Cut the line here" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Join with the next line" }));
		expect(view.produced()).toEqual(joinCaptionGap(view.doc, ASSET, "w1"));
	});

	it("follow the words that show: a hidden word in between does not get one", () => {
		const doc = docOf(THREE_LINES, { w2: { caption: { hidden: true } } });
		show({ doc, rows: rowsOf(doc) });
		const first = rowEls()[0];
		// Only "Hello" is shown in the first row: no gap inside it, one at its end.
		expect(within(first).queryByRole("button", { name: "Cut the line here" })).toBeNull();
		expect(within(first).getAllByRole("button", { name: "Join with the next line" })).toHaveLength(
			1,
		);
	});

	it("can be reached by keyboard: they are buttons in the tab order", () => {
		show();
		const gap = within(rowEls()[0]).getByRole("button", { name: "Cut the line here" });
		expect(gap.tagName).toBe("BUTTON");
		expect(gap).not.toHaveAttribute("tabindex", "-1");
	});
});

describe("selecting several words", () => {
	const menuItems = () => screen.queryAllByRole("menuitem").map((item) => item.textContent);

	it("opens a menu after a drag from one word to another in the row", () => {
		show();
		drag(screen.getByText("Hello"), screen.getByText("there"));
		expect(screen.getByRole("menu")).toBeInTheDocument();
		expect(menuItems()).toEqual(["Keep on one line", "Hide from captions"]);
		expect(screen.getByText("Hello")).toHaveAttribute("data-selected", "true");
		expect(screen.getByText("there")).toHaveAttribute("data-selected", "true");
		expect(screen.getByText("second")).not.toHaveAttribute("data-selected");
	});

	it("opens it on Shift+click too, after a word was clicked, and the field is not saved", () => {
		const view = show();
		fireEvent.click(screen.getByText("Hello"));
		expect(field()).not.toBeNull();
		fireEvent.click(screen.getByText("there"), { shiftKey: true });
		expect(field()).toBeNull();
		expect(menuItems()).toEqual(["Keep on one line", "Hide from captions"]);
		expect(view.onEdit).not.toHaveBeenCalled();
	});

	it("does not open it for a mouse-down and up on one word: that is a click", () => {
		show();
		const word = screen.getByText("Hello");
		fireEvent.mouseDown(word);
		fireEvent.mouseUp(word);
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("ignores the right and the middle button: a drag with either selects nothing", () => {
		show();
		for (const button of [1, 2]) {
			fireEvent.mouseDown(screen.getByText("Hello"), { button, clientX: 10, clientY: 10 });
			fireEvent.mouseUp(screen.getByText("there"), { button, clientX: 90, clientY: 10 });
			expect(screen.queryByRole("menu")).toBeNull();
		}
	});

	it("does not start a drag with the right button, whatever the left does next", () => {
		show();
		fireEvent.mouseDown(screen.getByText("Hello"), { button: 2, clientX: 10, clientY: 10 });
		fireEvent.mouseUp(screen.getByText("there"), { button: 0, clientX: 90, clientY: 10 });
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("keeps a left press when another button goes up elsewhere meanwhile", () => {
		show();
		fireEvent.mouseDown(screen.getByText("Hello"), { button: 0, clientX: 10, clientY: 10 });
		fireEvent.mouseUp(document.body, { button: 2, clientX: 200, clientY: 10 });
		fireEvent.mouseUp(screen.getByText("there"), { button: 0, clientX: 90, clientY: 10 });
		expect(screen.getByRole("menu")).toBeInTheDocument();
	});

	it("forgets a press that ended outside a word, so a later release on a word is no drag", () => {
		show();
		fireEvent.mouseDown(screen.getByText("Hello"), { clientX: 10, clientY: 10 });
		fireEvent.mouseUp(document.body, { clientX: 200, clientY: 10 });
		fireEvent.mouseUp(screen.getByText("there"), { clientX: 10, clientY: 10 });
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("does not select across rows", () => {
		show();
		drag(screen.getByText("Hello"), screen.getByText("second"));
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("keeps the selected words on one line with ONE onEdit, and closes", () => {
		const view = show();
		drag(screen.getByText("Hello"), screen.getByText("there"));
		fireEvent.click(screen.getByRole("menuitem", { name: "Keep on one line" }));
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		expect(view.produced()).toEqual(keepCaptionWordsOnOneLine(view.doc, ASSET, ["w1", "w2"]));
		expect(screen.queryByRole("menu")).toBeNull();
		expect(screen.getByText("Hello")).not.toHaveAttribute("data-selected");
	});

	it("hides them with ONE onEdit, and closes", () => {
		const view = show();
		// Dragged backwards: the range is the same.
		drag(screen.getByText("there"), screen.getByText("Hello"));
		fireEvent.click(screen.getByRole("menuitem", { name: "Hide from captions" }));
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		expect(view.produced()).toEqual(setCaptionWordsHidden(view.doc, ASSET, ["w1", "w2"], true));
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("takes a word of several pieces whole when the range holds one of its pieces", () => {
		const doc = fixCaptionWords(docOf(), ASSET, ["w2"], "στη Θεσσαλονίκη");
		const view = show({ doc, rows: rowsOf(doc) });
		drag(screen.getByText("Hello"), screen.getByText("Θεσσαλονίκη"));
		fireEvent.click(screen.getByRole("menuitem", { name: "Hide from captions" }));
		expect(view.produced()).toEqual(setCaptionWordsHidden(doc, ASSET, ["w1", "w2"], true));
	});

	it("closes on Esc without calling anything", () => {
		const view = show();
		drag(screen.getByText("Hello"), screen.getByText("there"));
		fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
		expect(screen.queryByRole("menu")).toBeNull();
		expect(view.onEdit).not.toHaveBeenCalled();
		expect(screen.getByText("Hello")).not.toHaveAttribute("data-selected");
	});

	it("closes on a click outside it without calling anything", () => {
		const view = show();
		drag(screen.getByText("Hello"), screen.getByText("there"));
		fireEvent.mouseDown(document.body);
		expect(screen.queryByRole("menu")).toBeNull();
		expect(view.onEdit).not.toHaveBeenCalled();
	});

	it("stays open on a mouse-down inside it", () => {
		show();
		drag(screen.getByText("Hello"), screen.getByText("there"));
		fireEvent.mouseDown(screen.getByRole("menuitem", { name: "Hide from captions" }));
		expect(screen.getByRole("menu")).toBeInTheDocument();
	});
});

describe("a press on a word while a field is open", () => {
	// One line of three words. In a browser the press blurs the open field, which saves and gives its
	// place back to the word, narrower than the field was: the words to its right move left, under a
	// pointer that has not moved, before the button goes up. The release lands on a neighbour.
	const ONE_LINE: Timed[] = [
		["one", 0, 0.4],
		["two", 0.4, 0.8],
		["three", 0.8, 1.2],
	];
	const at = (x: number) => ({ clientX: x, clientY: 10 });
	const menus = () => screen.queryAllByRole("menu");
	const menuNames = () => screen.queryAllByRole("menuitem").map((item) => item.textContent);

	/** The field on "one" is open and holds a change; "two" is pressed at x = 100. */
	function pressTwoWhileFieldIsOpen(init: { shiftKey?: boolean } = {}) {
		const doc = docOf(ONE_LINE);
		const view = show({ doc, rows: rowsOf(doc) });
		fireEvent.click(screen.getByText("one"));
		const open = field() as HTMLElement;
		fireEvent.change(open, { target: { value: "uno" } });
		fireEvent.mouseDown(screen.getByText("two"), { ...at(100), ...init });
		// The press moved the focus: the field saves and goes.
		fireEvent.blur(open);
		return { ...view, doc };
	}

	it("opens the pressed word, after saving the field, when the release lands on the word next to it", () => {
		const view = pressTwoWhileFieldIsOpen();
		expect(field()).toBeNull();
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		expect(view.produced()).toEqual(fixCaptionWords(view.doc, ASSET, ["w1"], "uno"));
		// The words moved left: the pointer is now over "three", 2 px from where it went down.
		fireEvent.mouseUp(screen.getByText("three"), { ...at(102) });
		expect(menus()).toHaveLength(0);
		expect(field()).toHaveValue("two");
		expect(view.onEdit).toHaveBeenCalledTimes(1);
	});

	it("does the same when the release lands on a gap button", () => {
		const view = pressTwoWhileFieldIsOpen();
		const gap = within(rowEls()[0]).getAllByRole("button", { name: "Cut the line here" })[0];
		fireEvent.mouseUp(gap, { ...at(101) });
		expect(menus()).toHaveLength(0);
		expect(field()).toHaveValue("two");
		expect(view.onEdit).toHaveBeenCalledTimes(1);
	});

	it("does the same when the release lands on nothing in the row, and 4 px away is still a click", () => {
		const view = pressTwoWhileFieldIsOpen();
		fireEvent.mouseUp(rowEls()[0], { ...at(104) });
		expect(menus()).toHaveLength(0);
		expect(field()).toHaveValue("two");
		expect(view.onEdit).toHaveBeenCalledTimes(1);
	});

	it("opens it once when the release is on the word itself and the click follows", () => {
		const view = pressTwoWhileFieldIsOpen();
		fireEvent.mouseUp(screen.getByText("two"), { ...at(100) });
		fireEvent.click(screen.getByText("two"));
		expect(menus()).toHaveLength(0);
		expect(field()).toHaveValue("two");
		expect(view.onEdit).toHaveBeenCalledTimes(1);
	});

	it("Shift+click opens the range from the word that was open to the pressed one, once", () => {
		const view = pressTwoWhileFieldIsOpen({ shiftKey: true });
		fireEvent.mouseUp(screen.getByText("three"), { ...at(102), shiftKey: true });
		expect(menus()).toHaveLength(1);
		expect(menuNames()).toEqual(["Keep on one line", "Hide from captions"]);
		expect(field()).toBeNull();
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		// The range is one..two, not one..three.
		fireEvent.click(screen.getByRole("menuitem", { name: "Hide from captions" }));
		expect(view.onEdit).toHaveBeenCalledTimes(2);
		const hide = (view.onEdit.mock.calls[1][0] as (d: AxcutDocument) => AxcutDocument)(view.doc);
		expect(hide).toEqual(setCaptionWordsHidden(view.doc, ASSET, ["w1", "w2"], true));
	});

	it("Shift+click as the browser sends it, with the release on the word and a click after it", () => {
		const view = pressTwoWhileFieldIsOpen({ shiftKey: true });
		fireEvent.mouseUp(screen.getByText("two"), { ...at(100), shiftKey: true });
		fireEvent.click(screen.getByText("two"), { shiftKey: true });
		expect(menus()).toHaveLength(1);
		expect(field()).toBeNull();
		expect(view.onEdit).toHaveBeenCalledTimes(1);
	});

	it("still takes a drag of more than 4 px for a selection", () => {
		show({ doc: docOf(ONE_LINE), rows: rowsOf(docOf(ONE_LINE)) });
		fireEvent.mouseDown(screen.getByText("one"), { ...at(100) });
		fireEvent.mouseUp(screen.getByText("three"), { ...at(105) });
		expect(menus()).toHaveLength(1);
		expect(field()).toBeNull();
	});

	it("takes a movement of 4 px for a click on the word that was pressed", () => {
		show({ doc: docOf(ONE_LINE), rows: rowsOf(docOf(ONE_LINE)) });
		fireEvent.mouseDown(screen.getByText("one"), { ...at(100) });
		fireEvent.mouseUp(screen.getByText("three"), { ...at(104) });
		expect(menus()).toHaveLength(0);
		expect(field()).toHaveValue("one");
	});

	it("measures from both axes", () => {
		show({ doc: docOf(ONE_LINE), rows: rowsOf(docOf(ONE_LINE)) });
		fireEvent.mouseDown(screen.getByText("one"), { clientX: 100, clientY: 100 });
		fireEvent.mouseUp(screen.getByText("two"), { clientX: 103, clientY: 104 });
		expect(menus()).toHaveLength(1);
	});

	it("opens a hidden word's menu for a click that landed on a neighbour", () => {
		const doc = docOf(ONE_LINE, { w2: { caption: { hidden: true } } });
		show({ doc, rows: rowsOf(doc) });
		fireEvent.mouseDown(screen.getByText("two"), { ...at(100) });
		fireEvent.mouseUp(screen.getByText("three"), { ...at(102) });
		expect(menuNames()).toEqual(["Show in captions"]);
	});
});

describe("the field keeps the width of the word it replaces", () => {
	const widthOf = (el: HTMLElement, width: number) => {
		el.getBoundingClientRect = () => ({
			width,
			height: 20,
			top: 0,
			left: 0,
			right: width,
			bottom: 20,
			x: 0,
			y: 0,
			toJSON: () => ({}),
		});
	};

	it("is as wide as the button was, so the words beside it do not move", () => {
		show();
		const word = screen.getByText("there");
		widthOf(word, 57);
		fireEvent.click(word);
		expect(field()).toHaveStyle({ width: "57px", minWidth: "57px" });
	});

	it("is never narrower than a sensible minimum", () => {
		show();
		const word = screen.getByText("there");
		widthOf(word, 9);
		fireEvent.click(word);
		expect(field()).toHaveStyle({ minWidth: "24px" });
	});

	it("grows when the text typed is longer than the word was", () => {
		show();
		const word = screen.getByText("there");
		widthOf(word, 40);
		fireEvent.click(word);
		fireEvent.change(field() as HTMLElement, { target: { value: "thereafter" } });
		expect(field()).toHaveStyle({ minWidth: "40px", width: "12ch" });
	});

	it("is measured when Next doubt opens a word too", () => {
		const doc = docOf();
		show({ doc, rows: rowsOf(doc, ["rec:w4"]), currentMs: 100 });
		widthOf(screen.getByText("line"), 33);
		fireEvent.click(screen.getByRole("button", { name: "Next doubt" }));
		expect(field()).toHaveStyle({ width: "33px" });
	});
});

describe("hidden words", () => {
	const hidden = () => docOf(THREE_LINES, { w2: { caption: { hidden: true } } });

	it("show dimmed and struck through, in time order among the words of their row", () => {
		const doc = hidden();
		show({ doc, rows: rowsOf(doc) });
		const first = rowEls()[0];
		const there = within(first).getByText("there");
		expect(there).toHaveAttribute("data-hidden", "true");
		expect(within(first).getByText("Hello")).not.toHaveAttribute("data-hidden");
		const order = Array.from(first.querySelectorAll("[data-word-id]")).map((el) => el.textContent);
		expect(order).toEqual(["Hello", "there"]);
	});

	it("open a menu with only Show in captions when clicked", () => {
		const doc = hidden();
		const view = show({ doc, rows: rowsOf(doc) });
		fireEvent.click(screen.getByText("there"));
		expect(field()).toBeNull();
		expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
			"Show in captions",
		]);
		fireEvent.click(screen.getByRole("menuitem", { name: "Show in captions" }));
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		expect(view.produced()).toEqual(setCaptionWordsHidden(doc, ASSET, ["w2"], false));
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("make a range of only hidden words offer only Show in captions", () => {
		const doc = docOf(THREE_LINES, {
			w1: { caption: { hidden: true } },
			w2: { caption: { hidden: true } },
		});
		// Both words of the first line are hidden: it has no row of its own, the next line takes them.
		const view = show({
			doc,
			rows: [
				rowOf({
					id: "rec:w3",
					words: [wordOf("w3", "second", { startMs: 2000 })],
					hiddenWords: [
						wordOf("w1", "Hello", { hidden: true }),
						wordOf("w2", "there", { hidden: true, startMs: 100 }),
					],
				}),
			],
		});
		drag(screen.getByText("Hello"), screen.getByText("there"));
		expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
			"Show in captions",
		]);
		fireEvent.click(screen.getByRole("menuitem", { name: "Show in captions" }));
		expect(view.produced()).toEqual(setCaptionWordsHidden(doc, ASSET, ["w1", "w2"], false));
	});

	it("offer Keep and Hide for a range that mixes hidden and shown words", () => {
		const doc = hidden();
		show({ doc, rows: rowsOf(doc) });
		drag(screen.getByText("Hello"), screen.getByText("there"));
		expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
			"Keep on one line",
			"Hide from captions",
		]);
	});
});

describe("doubts", () => {
	// w1 in row 1, w4 in row 2, w5 in row 3.
	const doubts = ["rec:w1", "rec:w4", "rec:w5"];
	const marked = () =>
		Array.from(document.querySelectorAll("[data-doubt='true']")).map((el) => el.textContent);

	it("mark the doubtful words with data-doubt, and no other", () => {
		const doc = docOf();
		show({ doc, rows: rowsOf(doc, doubts) });
		expect(marked()).toEqual(["Hello", "line", "third"]);
	});

	it("goes to the next doubt after the current row, seeks to its row and opens the word", () => {
		const doc = docOf();
		const view = show({ doc, rows: rowsOf(doc, doubts), currentMs: 100 });
		fireEvent.click(screen.getByRole("button", { name: "Next doubt" }));
		expect(view.onSeek).toHaveBeenCalledTimes(1);
		expect(view.onSeek).toHaveBeenCalledWith(2);
		expect(field()).toHaveValue("line");
		expect(field()).toHaveFocus();
		expect(view.onEdit).not.toHaveBeenCalled();
	});

	it("wraps to the first doubt after the last one", () => {
		const doc = docOf();
		const view = show({ doc, rows: rowsOf(doc, doubts), currentMs: 4500 });
		fireEvent.click(screen.getByRole("button", { name: "Next doubt" }));
		expect(view.onSeek).toHaveBeenCalledWith(0);
		expect(field()).toHaveValue("Hello");
	});

	it("goes to the next doubt of the same row once the playhead is there", () => {
		const doc = docOf(THREE_LINES);
		const twoInOne = ["rec:w3", "rec:w4"];
		const view = show({ doc, rows: rowsOf(doc, twoInOne), currentMs: 100 });
		fireEvent.click(screen.getByRole("button", { name: "Next doubt" }));
		expect(field()).toHaveValue("second");
		fireEvent.keyDown(field() as HTMLElement, { key: "Escape" });
		// The pane has moved the playhead to that row.
		view.update({ currentMs: 2000 });
		fireEvent.click(screen.getByRole("button", { name: "Next doubt" }));
		expect(field()).toHaveValue("line");
	});

	it("still reaches the second doubt of a row after the first was fixed and is a doubt no more", () => {
		const doc = docOf(THREE_LINES);
		// w3 and w4 are in row 2, w5 in row 3.
		const view = show({ doc, rows: rowsOf(doc, ["rec:w3", "rec:w4", "rec:w5"]), currentMs: 100 });
		fireEvent.click(screen.getByRole("button", { name: "Next doubt" }));
		expect(field()).toHaveValue("second");
		fireEvent.keyDown(field() as HTMLElement, { key: "Escape" });
		// He fixed it (it is no doubt now) and the playhead is in that row.
		view.update({ rows: rowsOf(doc, ["rec:w4", "rec:w5"]), currentMs: 2000 });
		fireEvent.click(screen.getByRole("button", { name: "Next doubt" }));
		expect(field()).toHaveValue("line");
	});

	it("shows No doubts left, and no button, when no row has one", () => {
		show();
		expect(screen.getByText("No doubts left")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Next doubt" })).toBeNull();
	});

	it("counts only the doubts a user can still act on", () => {
		const doc = docOf();
		show({ doc, rows: rowsOf(doc, doubts), readOnlyAssets: new Set([ASSET]) });
		expect(screen.getByText("No doubts left")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Next doubt" })).toBeNull();
	});
});

describe("rows that cannot be edited", () => {
	it("render plain text with no field, gaps or menu while their asset is transcribing", () => {
		const doc = docOf();
		const view = show({ doc, rows: rowsOf(doc), readOnlyAssets: new Set([ASSET]) });
		expect(screen.getAllByText("Transcribing…")).toHaveLength(3);
		fireEvent.click(screen.getByText("Hello"));
		drag(screen.getByText("Hello"), screen.getByText("there"));
		expect(field()).toBeNull();
		expect(screen.queryByRole("menu")).toBeNull();
		expect(screen.queryByRole("button", { name: "Cut the line here" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Join with the next line" })).toBeNull();
		expect(screen.getByText("Hello").tagName).not.toBe("BUTTON");
		// They can still be sought to.
		fireEvent.click(screen.getByRole("button", { name: "0:02" }));
		expect(view.onSeek).toHaveBeenCalledWith(2);
		expect(view.onEdit).not.toHaveBeenCalled();
	});

	it("render plain text for a row the rows module marked read-only, without the Transcribing note", () => {
		show({
			rows: [rowOf({ id: "gen:w1", readOnly: true, words: [wordOf("w1", "inserted")] })],
		});
		expect(screen.queryByText("Transcribing…")).toBeNull();
		fireEvent.click(screen.getByText("inserted"));
		expect(field()).toBeNull();
	});

	it("drops a field that is open, without saving it, when its asset starts transcribing", () => {
		const view = show();
		fireEvent.click(screen.getByText("there"));
		fireEvent.change(field() as HTMLElement, { target: { value: "world" } });
		view.update({ readOnlyAssets: new Set([ASSET]) });
		expect(field()).toBeNull();
		expect(view.onEdit).not.toHaveBeenCalled();
		// ...and it does not come back when the asset is editable again.
		view.update({ readOnlyAssets: new Set() });
		expect(field()).toBeNull();
	});

	it("drops a field whose word is no longer in the rows", () => {
		const doc = docOf();
		const view = show({ doc });
		fireEvent.click(screen.getByText("there"));
		const hidden = docOf(THREE_LINES, { w2: { caption: { hidden: true } } });
		view.update({ rows: rowsOf(hidden) });
		expect(field()).toBeNull();
		expect(view.onEdit).not.toHaveBeenCalled();
	});

	it("drops an open menu whose row has gone", () => {
		const view = show();
		drag(screen.getByText("Hello"), screen.getByText("there"));
		view.update({ rows: rowsOf(docOf()).slice(1) });
		expect(screen.queryByRole("menu")).toBeNull();
	});
});

describe("CaptionLinesList: emphasis", () => {
	const emphasisRows = (doc: AxcutDocument) =>
		captionRows(doc, getCaptionSettings(doc, 9 / 16), new Set());
	const wordEl = (text: string) => screen.getByText(new RegExp(text, "i"));

	it("marks the words of a kept entry and tags the row", () => {
		const doc = emphasisDocument({ entries: [entry("e1", "w3", "w4", "box")] });
		show({ doc, rows: emphasisRows(doc) });
		const first = wordEl("πρώτο");
		const last = wordEl("καρέ");
		expect(first).toHaveAttribute("data-emphasis", "box");
		expect(first).toHaveAttribute("data-emphasis-first", "true");
		expect(first).not.toHaveAttribute("data-emphasis-last");
		expect(last).toHaveAttribute("data-emphasis", "box");
		expect(last).toHaveAttribute("data-emphasis-last", "true");
		expect(first).not.toHaveAttribute("data-emphasis-suggested");
		expect(first).not.toHaveAttribute("data-emphasis-off");
		expect(screen.getByText("Box")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Keep emphasis" })).toBeNull();
	});

	it("keeps or removes a suggestion in one edit each", () => {
		const doc = emphasisDocument({
			entries: [entry("e1", "w3", "w4", "box", { suggested: true })],
		});
		const view = show({ doc, rows: emphasisRows(doc) });
		expect(wordEl("πρώτο")).toHaveAttribute("data-emphasis-suggested", "true");
		// A suggestion may span two lines: each row carries its own tag and buttons.
		fireEvent.click(screen.getAllByRole("button", { name: "Keep emphasis: Box" })[0]);
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		expect(view.onEdit.mock.calls[0][0](doc)).toEqual(
			keepCaptionEmphasis(doc, EMPHASIS_ASSET_ID, ["e1"]),
		);
		fireEvent.click(screen.getAllByRole("button", { name: "Remove emphasis: Box" })[0]);
		expect(view.onEdit).toHaveBeenCalledTimes(2);
		expect(view.onEdit.mock.calls[1][0](doc)).toEqual(
			removeCaptionEmphasis(doc, EMPHASIS_ASSET_ID, "e1"),
		);
	});

	it("says why an entry is not shown", () => {
		const doc = emphasisDocument({ entries: [entry("e1", "w3", "w4", "capitals")] });
		show({ doc, rows: emphasisRows(doc) });
		for (const tag of screen.getAllByText("Capitals")) {
			expect(tag).toHaveAttribute("title", "Not shown in this look");
		}
		expect(wordEl("πρώτο")).toHaveAttribute("data-emphasis-off", "look");
	});

	it("says when another emphasis takes the line", () => {
		const doc = emphasisDocument({ entries: [entry("e1", "w3", "w4", "box")] });
		const rows = emphasisRows(doc).map((row) => ({
			...row,
			emphasis: row.emphasis?.map((e) => ({ ...e, off: "covered" as const })),
			words: row.words.map((w) =>
				w.emphasis ? { ...w, emphasis: { ...w.emphasis, off: "covered" as const } } : w,
			),
		}));
		show({ doc, rows });
		expect(screen.getByText("Box")).toHaveAttribute(
			"title",
			"Another emphasis in this line is shown instead",
		);
		expect(wordEl("πρώτο")).toHaveAttribute("data-emphasis-off", "covered");
	});

	it("shows the raw id of a kind this build does not know", () => {
		const doc = emphasisDocument({ entries: [entry("e1", "w3", "w4", "box")] });
		const rows = emphasisRows(doc).map((row) => ({
			...row,
			emphasis: row.emphasis?.map((e) => ({ ...e, kind: "sparkle" })),
		}));
		show({ doc, rows });
		expect(screen.getByText("sparkle")).toBeInTheDocument();
	});

	it("renders rows without emphasis as before", () => {
		show();
		expect(document.querySelector("[data-emphasis]")).toBeNull();
		expect(document.querySelector("[title]")).toBeNull();
	});
});

describe("CaptionLinesList: choosing emphasis", () => {
	const KINDS: EmphasisKind[] = ["wide", "box", "counter"];
	const rowsFor = (doc: AxcutDocument) =>
		captionRows(doc, getCaptionSettings(doc, 9 / 16), new Set());
	const rowOfWord = (text: string) => {
		const row = screen.getByText(new RegExp(text, "i")).closest("li");
		if (!row) throw new Error(`no row for ${text}`);
		return row;
	};
	const star = (word: string) =>
		within(rowOfWord(word)).getByRole("button", { name: "Emphasis for this line" });
	const items = () => screen.getAllByRole("menuitem").map((el) => el.textContent);
	const item = (name: string | RegExp) => screen.getByRole("menuitem", { name });
	const open = (doc: AxcutDocument, word: string, over: Partial<View> = {}) => {
		const view = show({ doc, rows: rowsFor(doc), emphasisKinds: KINDS, ...over });
		fireEvent.click(star(word));
		return view;
	};

	it("opens a menu of the look's kinds from the star of a row", () => {
		open(emphasisDocument(), "Φταίει");
		expect(items()).toEqual(["Emphasis", "Wide", "Box", "Counter"]);
		expect(screen.queryByRole("menuitem", { name: "Remove emphasis" })).toBeNull();
	});

	it("says why a kind is greyed, in a title and in text a screen reader reads", () => {
		open(emphasisDocument(), "Φταίει");
		const counter = item("Counter");
		expect(counter).toHaveAttribute("aria-disabled", "true");
		expect(counter).toHaveAttribute("title", "Needs a number");
		expect(counter).toHaveAccessibleDescription("Needs a number");
		fireEvent.click(counter);
		expect(screen.getByRole("menu")).toBeInTheDocument();
	});

	it("enables Counter on a line with a number", () => {
		const doc = emphasisDocument();
		show({ doc, rows: rowsFor(doc), emphasisKinds: KINDS });
		fireEvent.click(star("Έχω"));
		expect(item("Counter")).not.toHaveAttribute("aria-disabled");
	});

	it("greys Box on a one-word line with the count it needs", () => {
		open(emphasisDocument(), "Ποτέ");
		expect(item("Box")).toHaveAttribute("title", "Needs 2 to 6 words");
		expect(item("Box")).toHaveAttribute("aria-disabled", "true");
	});

	it("greys a kind the words would not fit, and says so", () => {
		const doc = emphasisDocument();
		const look = readProjectLook(doc);
		if (!look) throw new Error("no look");
		show({
			doc,
			rows: rowsFor(doc),
			emphasisKinds: ["wide"],
			emphasisFit: { look, limit: limitUnits(look, 9 / 16) },
		});
		// The best word of w5-w8 is `αλγόριθμος.`, which keeps under 0.8 of Wide's size.
		fireEvent.click(star("αλγόριθμος"));
		expect(item("Wide")).toHaveAttribute("title", "Too long for this kind");
		expect(item("Wide")).toHaveAttribute("aria-disabled", "true");
	});

	it("sets the kind chosen on the row, in one edit", () => {
		const doc = emphasisDocument();
		const view = open(doc, "Φταίει");
		fireEvent.click(item("Box"));
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		expect(view.produced()).toEqual(
			setCaptionEmphasis(
				doc,
				{ assetId: EMPHASIS_ASSET_ID, fromWordId: "w1", toWordId: "w3" },
				"box",
			),
		);
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("puts Emphasis on the number and its label, and Wide on one word", () => {
		const doc = emphasisDocument();
		const view = show({ doc, rows: rowsFor(doc), emphasisKinds: KINDS });
		fireEvent.click(star("Έχω"));
		fireEvent.click(item("Emphasis"));
		expect(view.produced(0)).toEqual(
			setCaptionEmphasis(
				doc,
				{ assetId: EMPHASIS_ASSET_ID, fromWordId: "w10", toWordId: "w11" },
				"auto",
			),
		);
		fireEvent.click(star("Φταίει"));
		fireEvent.click(item("Wide"));
		expect(view.produced(1)).toEqual(
			setCaptionEmphasis(
				doc,
				{ assetId: EMPHASIS_ASSET_ID, fromWordId: "w3", toWordId: "w3" },
				"wide",
			),
		);
	});

	it("removes every entry that touches the row, in one edit", () => {
		const doc = emphasisDocument({
			entries: [entry("e1", "w3", "w4", "box"), entry("e2", "w1", "w1", "wide")],
		});
		const view = open(doc, "Φταίει");
		expect(items().at(-1)).toBe("Remove emphasis");
		fireEvent.click(item("Remove emphasis"));
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		expect(view.produced()).toEqual(
			removeCaptionEmphasis(
				removeCaptionEmphasis(doc, EMPHASIS_ASSET_ID, "e1"),
				EMPHASIS_ASSET_ID,
				"e2",
			),
		);
	});

	it("keeps the document as it was when the edit is refused", () => {
		const doc = emphasisDocument();
		const view = open(doc, "Φταίει");
		fireEvent.click(item("Box"));
		const lookless = emphasisDocument({ look: null });
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const edit = view.onEdit.mock.calls[0][0] as (d: AxcutDocument) => AxcutDocument;
		expect(edit(lookless)).toBe(lookless);
		warn.mockRestore();
	});

	it("has a star on every editable row, and none on a read-only row", () => {
		const doc = emphasisDocument();
		show({
			doc,
			rows: rowsFor(doc),
			emphasisKinds: KINDS,
			readOnlyAssets: new Set([EMPHASIS_ASSET_ID]),
		});
		expect(screen.queryByRole("button", { name: "Emphasis for this line" })).toBeNull();
	});

	it("offers the kinds first in the menu of a range", () => {
		const doc = emphasisDocument();
		const view = show({ doc, rows: rowsFor(doc), emphasisKinds: KINDS });
		drag(screen.getByText("Φταίει"), screen.getByText("πρώτο"));
		expect(items()).toEqual([
			"Emphasis",
			"Wide",
			"Box",
			"Counter",
			"Keep on one line",
			"Hide from captions",
		]);
		expect(item("Counter")).toHaveAttribute("title", "Needs 1 to 2 words");
		fireEvent.click(item("Box"));
		expect(view.produced()).toEqual(
			setCaptionEmphasis(
				doc,
				{ assetId: EMPHASIS_ASSET_ID, fromWordId: "w1", toWordId: "w3" },
				"box",
			),
		);
	});

	it("offers Remove and Keep in the menu of a range over a suggestion", () => {
		const doc = emphasisDocument({
			entries: [entry("e1", "w3", "w4", "box", { suggested: true })],
		});
		const view = show({ doc, rows: rowsFor(doc), emphasisKinds: KINDS });
		drag(screen.getByText("Φταίει"), screen.getByText("πρώτο"));
		expect(items().slice(-4)).toEqual([
			"Remove emphasis",
			"Keep emphasis",
			"Keep on one line",
			"Hide from captions",
		]);
		fireEvent.click(item("Keep emphasis"));
		expect(view.produced()).toEqual(keepCaptionEmphasis(doc, EMPHASIS_ASSET_ID, ["e1"]));
	});

	it("changes the kind of a whole entry on a right-click, and Esc closes the menu", () => {
		const doc = emphasisDocument({
			entries: [entry("e1", "w3", "w4", "box", { suggested: true })],
		});
		const view = show({ doc, rows: rowsFor(doc), emphasisKinds: KINDS });
		fireEvent.contextMenu(screen.getByText("πρώτο"));
		expect(items()).toEqual(["Wide", "Box", "Counter", "Keep emphasis", "Remove emphasis"]);
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.queryByRole("menu")).toBeNull();
		expect(view.onEdit).not.toHaveBeenCalled();
		fireEvent.contextMenu(screen.getByText("πρώτο"));
		fireEvent.click(item("Wide"));
		expect(view.onEdit).toHaveBeenCalledTimes(1);
		expect(view.produced()).toEqual(
			changeCaptionEmphasisKind(doc, EMPHASIS_ASSET_ID, "e1", "wide"),
		);
	});

	it("computes a right-click's availability on the whole entry, across two rows", () => {
		// w3-w4 is one entry on two rows: each row alone has one word of it.
		const doc = emphasisDocument({ entries: [entry("e1", "w3", "w4", "capitals")] });
		const rows = rowsFor(doc);
		expect(rows.filter((row) => row.emphasis?.some((e) => e.entryId === "e1"))).toHaveLength(2);
		const view = show({ doc, rows, emphasisKinds: KINDS });
		fireEvent.contextMenu(screen.getByText("πρώτο"));
		// Two words: Box takes them (the one word of this row would not), Counter has no number.
		expect(item("Box")).not.toHaveAttribute("aria-disabled");
		expect(item("Counter")).toHaveAttribute("title", "Needs a number");
		fireEvent.click(item("Box"));
		expect(view.produced()).toEqual(changeCaptionEmphasisKind(doc, EMPHASIS_ASSET_ID, "e1", "box"));
		expect(view.produced()).not.toBe(doc);
	});

	it("opens a menu for a single word on a right-click outside any entry", () => {
		const doc = emphasisDocument();
		const view = show({ doc, rows: rowsFor(doc), emphasisKinds: KINDS });
		fireEvent.contextMenu(screen.getByText("πρώτο"));
		expect(items()).toEqual(["Emphasis", "Wide", "Box", "Counter"]);
		fireEvent.click(item("Wide"));
		expect(view.produced()).toEqual(
			setCaptionEmphasis(
				doc,
				{ assetId: EMPHASIS_ASSET_ID, fromWordId: "w3", toWordId: "w3" },
				"wide",
			),
		);
	});

	it("names the kind in the Keep and Remove buttons of a suggestion", () => {
		const doc = emphasisDocument({
			entries: [entry("e1", "w3", "w4", "box", { suggested: true })],
		});
		show({ doc, rows: rowsFor(doc), emphasisKinds: KINDS });
		expect(screen.getAllByRole("button", { name: "Keep emphasis: Box" }).length).toBeGreaterThan(0);
	});

	it("has no star and the usual range menu without kinds", () => {
		const doc = emphasisDocument();
		show({ doc, rows: rowsFor(doc), emphasisKinds: [] });
		expect(screen.queryByRole("button", { name: "Emphasis for this line" })).toBeNull();
		drag(screen.getByText("Φταίει"), screen.getByText("πρώτο"));
		expect(items()).toEqual(["Keep on one line", "Hide from captions"]);
	});
});

describe("CaptionLinesList: choosing a graphic", () => {
	const rowsFor = (doc: AxcutDocument) =>
		captionRows(doc, getCaptionSettings(doc, 9 / 16), new Set());
	const items = () => screen.getAllByRole("menuitem").map((el) => el.textContent);
	const item = (name: string | RegExp) => screen.getByRole("menuitem", { name });
	const KINDS_NAMES = ["Pill", "Steps list", "Title", "Lower third", "Follow"];
	const ASSET_ID = EMPHASIS_ASSET_ID;
	const view = (doc: AxcutDocument, over: Partial<View> = {}) =>
		show({ doc, rows: rowsFor(doc), graphicsOn: true, ...over });
	const pill = (id = "g1") => graphic(id, "w3", "w4", "pill", { text: "P" });

	it("offers the Graphic group in the menu of a range, then Captions up here", () => {
		const doc = graphicsDocument();
		view(doc);
		drag(screen.getByText("Φταίει"), screen.getByText("πρώτο"));
		expect(screen.getByRole("menu").textContent?.startsWith("Graphic")).toBe(true);
		expect(items()).toEqual([
			...KINDS_NAMES,
			"Captions up here",
			"Keep on one line",
			"Hide from captions",
		]);
	});

	it("does not offer the heading as an item", () => {
		const doc = graphicsDocument();
		view(doc);
		drag(screen.getByText("Φταίει"), screen.getByText("πρώτο"));
		expect(screen.queryByRole("menuitem", { name: "Graphic" })).toBeNull();
	});

	it("names the heading as a separator, and the arrow keys still walk the items", () => {
		const doc = graphicsDocument();
		view(doc);
		drag(screen.getByText("Φταίει"), screen.getByText("πρώτο"));
		expect(screen.getByRole("separator", { name: "Graphic" })).toBeInTheDocument();
		expect(screen.queryByRole("presentation")).toBeNull();
		const first = item("Pill");
		expect(first).toHaveFocus();
		fireEvent.keyDown(first, { key: "ArrowDown" });
		expect(item("Steps list")).toHaveFocus();
		fireEvent.keyDown(item("Steps list"), { key: "ArrowUp" });
		expect(first).toHaveFocus();
	});

	it("sets a Pill over the range in ONE edit", () => {
		const doc = graphicsDocument();
		const v = view(doc);
		drag(screen.getByText("Φταίει"), screen.getByText("πρώτο"));
		fireEvent.click(item("Pill"));
		expect(v.onEdit).toHaveBeenCalledTimes(1);
		expect(v.produced()).toEqual(
			setSpeechGraphic(doc, { assetId: ASSET_ID, fromWordId: "w1", toWordId: "w3" }, "pill"),
		);
		expect(screen.queryByRole("menu")).toBeNull();
	});

	it("puts the captions of the whole row up, from its first word to its last", () => {
		const doc = graphicsDocument();
		const v = view(doc);
		// A drag over the last two words of the row w1-w3: the flag still goes on the whole row.
		drag(screen.getAllByText("το")[0], screen.getByText("πρώτο"));
		fireEvent.click(item("Captions up here"));
		expect(v.onEdit).toHaveBeenCalledTimes(1);
		expect(v.produced()).toEqual(setCaptionsUp(doc, ASSET_ID, "w1", "w3", true));
		expect(v.produced()).not.toBe(doc);
	});

	it("says Captions back down on a row that is up, and clears the whole row", () => {
		const doc = graphicsDocument();
		const up = setCaptionsUp(doc, ASSET_ID, "w1", "w3", true);
		const rows = rowsFor(up);
		expect(rows[0].up).toBe(true);
		const v = show({ doc: up, rows, graphicsOn: true });
		drag(screen.getByText("Φταίει"), screen.getAllByText("το")[0]);
		expect(items()).toContain("Captions back down");
		expect(items()).not.toContain("Captions up here");
		fireEvent.click(item("Captions back down"));
		expect(v.produced()).toEqual(setCaptionsUp(up, ASSET_ID, "w1", "w3", false));
	});

	it("greys the kinds a long selection cannot take, with the count, and does nothing on click", () => {
		// One row of nine words, written by hand: no look breaks a line that long.
		const nine = Array.from({ length: 9 }, (_, i) => wordOf(`w${i + 1}`, `x${i + 1}`));
		const v = show({
			rows: [rowOf({ id: "rec:w1", assetId: ASSET, words: nine })],
			graphicsOn: true,
		});
		drag(screen.getByText("x1"), screen.getByText("x9"));
		expect(item("Pill")).toHaveAttribute("aria-disabled", "true");
		expect(item("Pill")).toHaveAttribute("title", "Needs 1 to 8 words");
		expect(item("Pill")).toHaveAccessibleDescription("Needs 1 to 8 words");
		expect(item("Steps list")).not.toHaveAttribute("aria-disabled");
		fireEvent.click(item("Pill"));
		expect(v.onEdit).not.toHaveBeenCalled();
		expect(screen.getByRole("menu")).toBeInTheDocument();
	});

	it("keeps the document and shows the refusal when the op throws", () => {
		const doc = graphicsDocument();
		const v = view(doc);
		drag(screen.getByText("Φταίει"), screen.getByText("πρώτο"));
		fireEvent.click(item("Pill"));
		const lookless = graphicsDocument({ look: null });
		const edit = v.onEdit.mock.calls[0][0] as (d: AxcutDocument) => AxcutDocument;
		expect(edit(lookless)).toBe(lookless);
		expect(toast.error).toHaveBeenCalledWith(
			"The graphic was not changed",
			expect.objectContaining({ description: expect.stringContaining("look") }),
		);
	});

	it("has no graphic entries without a look (graphicsOn false)", () => {
		const doc = graphicsDocument({ graphics: [pill()] });
		show({ doc, rows: rowsFor(doc), emphasisKinds: ["wide"] });
		drag(screen.getByText("Φταίει"), screen.getByText("πρώτο"));
		expect(items()).toEqual(["Emphasis", "Wide", "Keep on one line", "Hide from captions"]);
		expect(document.querySelector("[data-graphic]")).toBeNull();
	});

	describe("right-click on a graphic", () => {
		const pillDoc = () => graphicsDocument({ graphics: [pill()] });

		it("offers the other kinds and Remove graphic, not the kind it has", () => {
			const doc = pillDoc();
			const v = view(doc);
			fireEvent.contextMenu(screen.getByText("πρώτο"));
			expect(items()).toEqual(["Title", "Lower third", "Follow", "Remove graphic"]);
			fireEvent.click(item("Title"));
			expect(v.onEdit).toHaveBeenCalledTimes(1);
			expect(v.produced()).toEqual(changeSpeechGraphicKind(doc, ASSET_ID, "g1", "title"));
			expect(v.produced()).not.toBe(doc);
		});

		it("removes the graphic", () => {
			const doc = pillDoc();
			const v = view(doc);
			fireEvent.contextMenu(screen.getByText("πρώτο"));
			fireEvent.click(item("Remove graphic"));
			expect(v.produced()).toEqual(removeSpeechGraphic(doc, ASSET_ID, "g1"));
			expect(v.produced()).not.toBe(doc);
		});

		it("offers Remove row and Remove graphic on a Steps list word", () => {
			const doc = graphicsDocument({
				graphics: [
					graphic("g1", "w3", "w9", "steps", {}, [
						{ wordId: "w3", text: "one" },
						{ wordId: "w9", text: "two" },
					]),
				],
			});
			const v = view(doc);
			fireEvent.contextMenu(screen.getByText("πρώτο"));
			expect(items()).toEqual(["Remove row", "Remove graphic"]);
			fireEvent.click(item("Remove row"));
			expect(v.produced()).toEqual(removeStepsRow(doc, ASSET_ID, "g1", "w3"));
			expect(v.produced()).not.toBe(doc);
		});

		it("opens nothing on a word with no graphic and no kinds", () => {
			const doc = pillDoc();
			view(doc, { emphasisKinds: [] });
			fireEvent.contextMenu(screen.getByText("Φταίει"));
			expect(screen.queryByRole("menu")).toBeNull();
		});

		it("is part 3's menu on a word with no graphic", () => {
			const doc = pillDoc();
			view(doc, { emphasisKinds: ["wide", "box", "counter"] });
			fireEvent.contextMenu(screen.getByText("Φταίει"));
			expect(items()).toEqual(["Emphasis", "Wide", "Box", "Counter"]);
		});

		it("opens on the Plain look (no emphasis kinds), and Esc closes it", () => {
			const doc = pillDoc();
			view(doc, { emphasisKinds: [] });
			fireEvent.contextMenu(screen.getByText("πρώτο"));
			expect(items()).toContain("Remove graphic");
			expect(items()).toContain("Title");
			fireEvent.keyDown(document, { key: "Escape" });
			expect(screen.queryByRole("menu")).toBeNull();
		});

		it("is not there with graphicsOn false", () => {
			const doc = pillDoc();
			show({ doc, rows: rowsFor(doc), emphasisKinds: [] });
			fireEvent.contextMenu(screen.getByText("πρώτο"));
			expect(screen.queryByRole("menu")).toBeNull();
		});
	});

	describe("marks", () => {
		it("marks the words of a Pill and gives its row the kind's icon", () => {
			const doc = graphicsDocument({ graphics: [pill()] });
			show({ doc, rows: rowsFor(doc), graphicsOn: true });
			expect(screen.getByText("πρώτο")).toHaveAttribute("data-graphic", "pill");
			expect(screen.getByText("Φταίει")).not.toHaveAttribute("data-graphic");
			const row = screen.getByText("πρώτο").closest("li") as HTMLElement;
			expect(row.querySelector("svg.lucide-tag")).not.toBeNull();
			expect(row.querySelector("svg.lucide-tag")).toHaveAttribute("aria-hidden", "true");
		});

		it("shows an icon for a row that is up, with its label", () => {
			const doc = setCaptionsUp(graphicsDocument(), ASSET_ID, "w1", "w3", true);
			show({ doc, rows: rowsFor(doc), graphicsOn: true });
			expect(screen.getAllByRole("img", { name: "Captions up here" })).toHaveLength(1);
		});

		it("shows none of it without graphicsOn", () => {
			const doc = setCaptionsUp(
				graphicsDocument({ graphics: [pill()] }),
				ASSET_ID,
				"w1",
				"w3",
				true,
			);
			show({ doc, rows: rowsFor(doc), graphicsOn: false });
			expect(document.querySelector("[data-graphic]")).toBeNull();
			expect(screen.queryByRole("img", { name: "Captions up here" })).toBeNull();
		});
	});
});
