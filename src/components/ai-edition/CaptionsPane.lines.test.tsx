// @vitest-environment jsdom
// The caption line list and the script box, wired into the pane: the rows come from the document,
// every edit is ONE save with `{ history: true }` applied to the LATEST document, and the new line
// rules (letters per line, punctuation) move a project onto the plugin rules.

import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { getCaptionSettings } from "@/lib/ai-edition/captions";
import { captionRows } from "@/lib/ai-edition/captions/rows";
import { fixCaptionWords } from "@/lib/ai-edition/captions/wordEdits";
import { builtInLook } from "@/lib/ai-edition/looks/catalog";
import { withLook } from "@/lib/ai-edition/looks/project";
import { type AxcutDocument, createEmptyDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { useTranscriptionStore } from "@/lib/ai-edition/store/transcriptionStore";
import { clearHistory, future, past } from "@/lib/ai-edition/store/undoStack";
import { CaptionsPane } from "./CaptionsPane";
import { resetCaptionEditQueue } from "./captions/captionEdits";

// The IPC save the REAL `saveDocument` calls: it echoes the document, as the main process does.
const native = vi.hoisted(() => ({
	save: vi.fn(
		async (
			document: unknown,
		): Promise<{ success: boolean; document?: unknown; error?: string }> => ({
			success: true,
			document,
		}),
	),
}));
vi.mock("@/native", () => ({
	nativeBridgeClient: { aiEdition: { checkSpelling: vi.fn(async () => ({})) } },
}));
vi.mock("@/native/client", () => ({
	nativeBridgeClient: { aiEdition: { checkSpelling: vi.fn(async () => ({})), save: native.save } },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const realSave = useProjectStore.getState().saveDocument;
const realSet = useProjectStore.getState().setDocument;

type Timed = [text: string, startSec: number, endSec: number];

/** Three lines of two words, a long breath between each: rows at 0:00, 0:02 and 0:04. */
const GREEK: Timed[] = [
	["Καλημέρα", 0, 0.4],
	["σας", 0.4, 0.8],
	["στην", 2, 2.4],
	["Θεσαλονίκη", 2.4, 2.8],
	["και", 4, 4.4],
	["τέλος", 4.4, 4.8],
];
const OTHER: Timed[] = [
	["άλλος", 0, 0.4],
	["πελάτης", 0.4, 0.8],
];

const PLUGIN = { lineRules: "plugin" };
/** A stored caption blob with no `lineRules`: the project was made before the choice existed. */
const LEGACY = {};

function transcriptOf(assetId: string, timed: Timed[]) {
	const words = timed.map(([text, startSec, endSec], i) => ({
		id: `${assetId}w${i + 1}`,
		segmentId: `${assetId}s`,
		text,
		startSec,
		endSec,
	}));
	return {
		assetId,
		language: "el",
		segments: [
			{
				id: `${assetId}s`,
				kind: "speech" as const,
				startSec: 0,
				endSec: words[words.length - 1]?.endSec ?? 0,
				text: words.map((w) => w.text).join(" "),
				wordIds: words.map((w) => w.id),
			},
		],
		words,
	};
}

/** The assets of a project, each with a six second clip, one after the other. */
function docOf(
	opts: {
		assets?: Record<string, Timed[]>;
		captions?: Record<string, unknown>;
		extra?: Record<string, unknown>;
	} = {},
): AxcutDocument {
	const assets = opts.assets ?? { recA: GREEK };
	const base = createEmptyDocument({ projectId: "p1", title: "Lines" });
	const ids = Object.keys(assets);
	return {
		...base,
		transcripts: ids.map((id) => transcriptOf(id, assets[id])),
		timeline: {
			...base.timeline,
			clips: ids.map((id, i) => ({
				id: `clip_${id}`,
				assetId: id,
				sourceStartSec: 0,
				sourceEndSec: 6,
				timelineStartSec: i * 6,
				timelineEndSec: i * 6 + 6,
				wordRefs: [],
				origin: "user" as const,
				reason: "",
			})),
		},
		legacyEditor: { captions: { enabled: true, ...(opts.captions ?? PLUGIN) } },
		...(opts.extra ?? {}),
	} as unknown as AxcutDocument;
}

/** A store whose save lands at once, as the real one does after its IPC call. */
function install(document: AxcutDocument | null) {
	const saveDocument = vi.fn(async (next: AxcutDocument, _opts: unknown) => {
		useProjectStore.setState({ document: next });
		return true;
	});
	useProjectStore.setState({
		projectId: document?.project.id ?? null,
		document,
		status: "ready",
		saveDocument,
	});
	return saveDocument;
}

function mount(props: Parameters<typeof CaptionsPane>[0] = {}) {
	return render(
		<I18nProvider>
			<CaptionsPane {...props} />
		</I18nProvider>,
	);
}

const stored = (): AxcutDocument => useProjectStore.getState().document as AxcutDocument;
const settingsOf = (doc: AxcutDocument = stored()) => getCaptionSettings(doc);
const textsOf = (doc: AxcutDocument, assetId = "recA") =>
	doc.transcripts.find((t) => t.assetId === assetId)?.words.map((w) => w.text) ?? [];
const savedDoc = (save: { mock: { calls: unknown[][] } }, n = 0): AxcutDocument =>
	save.mock.calls[n][0] as AxcutDocument;

const word = (name: string) => screen.getByRole("button", { name });
const fieldOf = () => screen.getByRole("textbox", { name: "Fix word" });

/** Click a word, type, Enter: one gesture on the list. */
function fix(name: string, typed: string) {
	fireEvent.click(word(name));
	fireEvent.change(fieldOf(), { target: { value: typed } });
	fireEvent.keyDown(fieldOf(), { key: "Enter" });
}

beforeEach(() => {
	// The pane's edit queue is the module's: a save that never landed must not hold up the next test.
	resetCaptionEditQueue();
	useTranscriptionStore.getState().reset();
	useProjectStore.getState().clear();
	clearHistory();
	native.save.mockClear();
});

afterEach(() => {
	cleanup();
	resetCaptionEditQueue();
	useProjectStore.setState({ saveDocument: realSave, setDocument: realSet });
	vi.restoreAllMocks();
});

describe("the rows in the pane", () => {
	it("shows the caption lines of a Greek transcript, one row each, with their words", () => {
		install(docOf());
		mount();
		const expected = captionRows(stored(), settingsOf(), new Set());
		expect(expected.length).toBe(3);
		const rows = screen.getAllByRole("listitem");
		expect(rows).toHaveLength(3);
		expect(within(rows[1]).getByRole("button", { name: "0:02" })).toBeInTheDocument();
		expect(within(rows[1]).getByRole("button", { name: "στην" })).toBeInTheDocument();
		expect(within(rows[1]).getByRole("button", { name: "Θεσαλονίκη" })).toBeInTheDocument();
		expect(screen.getByText("Captions", { selector: "span" })).toBeInTheDocument();
	});

	it("puts the list above everything else in the pane body, and the script box right under it", () => {
		install(docOf());
		mount();
		const list = screen.getByRole("list");
		const scriptRow = screen.getByRole("button", { name: "Script or key words" });
		const show = screen.getByText("Show captions");
		const look = screen.getByText("Look");
		expect(list.compareDocumentPosition(scriptRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(scriptRow.compareDocumentPosition(show) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(show.compareDocumentPosition(look) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it("keeps the list out of the way with no project, and with no transcript", () => {
		install(null);
		mount();
		expect(screen.queryByRole("list")).not.toBeInTheDocument();
		expect(screen.queryByText("No caption lines yet")).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Script or key words" })).not.toBeInTheDocument();
		cleanup();

		install(docOf({ assets: {} }));
		mount();
		expect(screen.queryByRole("list")).not.toBeInTheDocument();
		expect(screen.queryByText("No caption lines yet")).not.toBeInTheDocument();
	});

	it("says there are no lines when the transcript has none that play", () => {
		install(docOf({ assets: { recA: [["Καλημέρα", 7, 7.4]] } }));
		mount();
		expect(screen.getByText("No caption lines yet")).toBeInTheDocument();
	});

	it("shows one note instead of the rows while a translation is showing, and keeps the script box", () => {
		install(
			docOf({
				extra: {
					legacyEditor: {
						captions: { enabled: true, ...PLUGIN, language: "fr" },
						captionTranslations: { fr: { label: "Français", byAsset: {} } },
					},
				},
			}),
		);
		mount();
		expect(
			screen.getByText(
				"This video still shows an old translation. Choose a look to edit the lines.",
			),
		).toBeInTheDocument();
		expect(screen.queryByRole("list")).not.toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "στην" })).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Script or key words" })).toBeInTheDocument();
	});

	it("builds the rows of a legacy project from its legacy lines", () => {
		install(docOf({ captions: LEGACY }));
		mount();
		expect(settingsOf().lineRules).toBe("legacy");
		const rows = screen.getAllByRole("listitem");
		expect(rows.length).toBeGreaterThan(0);
		expect(word("Θεσαλονίκη")).toBeInTheDocument();
	});
});

describe("seeking and read-only rows", () => {
	it("seeks to a row's start, in seconds, when its time is clicked", () => {
		install(docOf());
		const onSeek = vi.fn();
		mount({ onSeek });
		fireEvent.click(screen.getByRole("button", { name: "0:02" }));
		expect(onSeek).toHaveBeenCalledTimes(1);
		expect(onSeek).toHaveBeenCalledWith(2);
	});

	it("does not fail to render when there is nowhere to seek", () => {
		install(docOf());
		mount();
		expect(() => fireEvent.click(screen.getByRole("button", { name: "0:02" }))).not.toThrow();
	});

	it("shows the rows of an asset that is being transcribed as plain text", () => {
		install(docOf({ assets: { recA: GREEK, recB: OTHER } }));
		mount({ busyAssetIds: ["recB"] });
		expect(screen.getByRole("button", { name: "Θεσαλονίκη" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "άλλος" })).not.toBeInTheDocument();
		expect(screen.getByText("άλλος")).toBeInTheDocument();
		expect(screen.getAllByText("Transcribing…")).toHaveLength(1);
	});

	it("reads the busy assets from the prop, and none by default", () => {
		install(docOf({ assets: { recA: GREEK, recB: OTHER } }));
		mount();
		expect(screen.getByRole("button", { name: "άλλος" })).toBeInTheDocument();
		expect(screen.queryByText("Transcribing…")).not.toBeInTheDocument();
	});
});

describe("following the playhead", () => {
	/** jsdom has no layout: the list is a 60 px window onto three 40 px rows. */
	function layout() {
		const list = screen.getByRole("list");
		let scrollTop = 0;
		Object.defineProperty(list, "scrollTop", {
			configurable: true,
			get: () => scrollTop,
			set: (value: number) => {
				scrollTop = value;
			},
		});
		Object.defineProperty(list, "clientHeight", { configurable: true, value: 60 });
		const box = (top: number, height: number) =>
			({ top, bottom: top + height, height, left: 0, right: 100, width: 100 }) as DOMRect;
		list.getBoundingClientRect = () => box(0, 60);
		screen.getAllByRole("listitem").forEach((row, i) => {
			row.getBoundingClientRect = () => box(i * 40 - scrollTop, 40);
		});
		return list;
	}

	it("scrolls the list, not the page, to the current row while the film plays", () => {
		install(docOf());
		mount();
		const list = layout();
		const scrollIntoView = vi.fn();
		Element.prototype.scrollIntoView = scrollIntoView;
		act(() => useProjectStore.setState({ currentTimeSec: 4.2, playing: true }));
		expect(screen.getAllByRole("listitem")[2]).toHaveAttribute("aria-current", "true");
		expect(list.scrollTop).toBe(60);
		expect(scrollIntoView).not.toHaveBeenCalled();
	});

	it("leaves the scroll alone while the film is stopped, and for a row that is in view", () => {
		install(docOf());
		mount();
		const list = layout();
		act(() => useProjectStore.setState({ currentTimeSec: 4.2, playing: false }));
		expect(list.scrollTop).toBe(0);
		act(() => useProjectStore.setState({ currentTimeSec: 0.2, playing: true }));
		expect(list.scrollTop).toBe(0);
	});
});

describe("editing a word", () => {
	it("saves once, with history, the document with the word fixed", async () => {
		const save = install(docOf());
		mount();
		const before = stored();
		fix("σας", "σου");
		await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		expect(save.mock.calls[0][1]).toMatchObject({ history: true, historyBase: before });
		expect(textsOf(savedDoc(save))).toEqual(textsOf(before).map((w) => (w === "σας" ? "σου" : w)));
		// The undo step: what was saved is not the document it came from.
		expect(savedDoc(save)).not.toBe(before);
		expect(textsOf(before)).toContain("σας");
		await waitFor(() => expect(screen.getByRole("button", { name: "σου" })).toBeInTheDocument());
	});

	it("saves one step for a fix that makes several words", async () => {
		const save = install(docOf());
		mount();
		fix("σας", "σου λέει");
		await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		expect(save.mock.calls[0][1]).toMatchObject({ history: true });
	});

	it("saves nothing when the word is retyped as it was", async () => {
		const save = install(docOf());
		mount();
		fix("σας", "σας");
		await act(async () => {
			await Promise.resolve();
		});
		expect(save).not.toHaveBeenCalled();
	});

	it("saves nothing when the edit changes nothing in the latest document", async () => {
		const save = install(docOf());
		mount();
		fireEvent.click(word("σας"));
		fireEvent.change(fieldOf(), { target: { value: "σου" } });
		// Meanwhile the very same fix lands from somewhere else: the field's text is no change now.
		act(() => {
			useProjectStore.setState({
				document: fixCaptionWords(stored(), "recA", ["recAw2"], "σου"),
			});
		});
		fireEvent.keyDown(fieldOf(), { key: "Enter" });
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(save).not.toHaveBeenCalled();
	});

	it("moves a legacy project onto the plugin rules with its first edit", async () => {
		const save = install(docOf({ captions: LEGACY }));
		mount();
		expect(settingsOf().lineRules).toBe("legacy");
		fix("σας", "σου");
		await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		expect(settingsOf(savedDoc(save)).lineRules).toBe("plugin");
		expect(textsOf(savedDoc(save))).toContain("σου");
	});
});

/** A save that only answers when the test says so, as the IPC round trip does. */
function deferredStore(document: AxcutDocument) {
	const answers: Array<(ok?: boolean) => void> = [];
	const saveDocument = vi.fn(
		(next: AxcutDocument, _opts: unknown) =>
			new Promise<boolean>((resolve) => {
				answers.push((ok = true) => {
					if (ok) useProjectStore.setState({ document: next });
					resolve(ok);
				});
			}),
	);
	useProjectStore.setState({
		projectId: document.project.id,
		document,
		status: "ready",
		saveDocument,
	});
	return { saveDocument, lands: answers };
}

describe("the fix is on the screen at once", () => {
	const flush = () =>
		act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});

	it("holds the fixed text in the store, and shows it, before the save has landed", async () => {
		const { saveDocument, lands } = deferredStore(docOf());
		mount();
		fix("σας", "σου");
		await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(1));
		// The save has not answered: nothing has come back from the main process yet.
		expect(textsOf(stored())).toContain("σου");
		expect(screen.getByRole("button", { name: "σου" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "σας" })).not.toBeInTheDocument();
		await act(async () => lands[0]());
		expect(screen.getByRole("button", { name: "σου" })).toBeInTheDocument();
	});

	it("writes it once with the document it came from as the base of the undo", async () => {
		const { saveDocument, lands } = deferredStore(docOf());
		mount();
		const before = stored();
		fix("σας", "σου");
		await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(1));
		// What Ctrl+Z returns to is the document before the edit, not the one the store holds now.
		expect(saveDocument.mock.calls[0][1]).toEqual({ history: true, historyBase: before });
		await act(async () => lands[0]());
		expect(saveDocument).toHaveBeenCalledTimes(1);
	});

	it("leaves exactly one history entry, once the save has landed", async () => {
		let land: () => void = () => undefined;
		native.save.mockImplementationOnce(
			(document) =>
				new Promise((resolve) => {
					land = () => resolve({ success: true, document });
				}),
		);
		useProjectStore.setState({ projectId: "p1", document: docOf(), status: "ready" });
		mount();
		fix("σας", "σου");
		await waitFor(() => expect(native.save).toHaveBeenCalledTimes(1));
		// On screen already, and not on the undo stack until the write is known to have landed.
		expect(textsOf(stored())).toContain("σου");
		expect(past.length).toBe(0);
		await act(async () => land());
		await waitFor(() => expect(past.length).toBe(1));
		expect(future.length).toBe(0);
		expect(textsOf(past[0].doc as AxcutDocument)).toContain("σας");
		expect(textsOf(stored())).toContain("σου");
	});

	describe("the list and the script box share one queue", () => {
		const SCRIPT_TEXT = "Κοσμοντάτα, Φίλιππος";
		const openBox = () => {
			fireEvent.click(screen.getByRole("button", { name: "Script or key words" }));
			return screen.getByPlaceholderText("Paste the script, or key words separated by commas");
		};

		it("runs the script commit after a word fix that is still being saved, on what the fix left", async () => {
			const { saveDocument, lands } = deferredStore(docOf());
			mount();
			fix("σας", "σου");
			await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(1));
			const box = openBox();
			fireEvent.change(box, { target: { value: SCRIPT_TEXT } });
			fireEvent.blur(box);
			await flush();
			// Behind the fix: it does not start from the document the fix started from.
			expect(saveDocument).toHaveBeenCalledTimes(1);
			await act(async () => lands[0]());
			await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(2));
			const second = savedDoc(saveDocument, 1);
			expect(textsOf(second)).toContain("σου");
			expect(second.project.captionScript).toBe(SCRIPT_TEXT);
			await act(async () => lands[1]());
			expect(textsOf(stored())).toContain("σου");
			expect(stored().project.captionScript).toBe(SCRIPT_TEXT);
		});

		it("runs a word fix made while the script is being saved after it, and keeps both", async () => {
			const { saveDocument, lands } = deferredStore(docOf());
			mount();
			const box = openBox();
			fireEvent.change(box, { target: { value: SCRIPT_TEXT } });
			fireEvent.blur(box);
			await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(1));
			fix("σας", "σου");
			await flush();
			expect(saveDocument).toHaveBeenCalledTimes(1);
			await act(async () => lands[0]());
			await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(2));
			const second = savedDoc(saveDocument, 1);
			expect(textsOf(second)).toContain("σου");
			expect(second.project.captionScript).toBe(SCRIPT_TEXT);
			await act(async () => lands[1]());
			expect(textsOf(stored())).toContain("σου");
			expect(stored().project.captionScript).toBe(SCRIPT_TEXT);
		});
	});

	it("leaves one history entry for each of two quick edits, both applied", async () => {
		useProjectStore.setState({ projectId: "p1", document: docOf(), status: "ready" });
		mount();
		fix("σας", "σου");
		fix("Θεσαλονίκη", "Αθήνα");
		await waitFor(() => expect(native.save).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(past.length).toBe(2));
		expect(textsOf(stored())).toEqual(["Καλημέρα", "σου", "στην", "Αθήνα", "και", "τέλος"]);
		// The first undo step returns to the document with only the first edit.
		expect(textsOf(past[1].doc as AxcutDocument)).toEqual([
			"Καλημέρα",
			"σου",
			"στην",
			"Θεσαλονίκη",
			"και",
			"τέλος",
		]);
	});

	it("puts the previous document back when the save does not land, and says so once", async () => {
		const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
		const { saveDocument, lands } = deferredStore(docOf());
		mount();
		const before = stored();
		useProjectStore.setState({ dirty: false });
		fix("σας", "σου");
		await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(1));
		expect(textsOf(stored())).toContain("σου");
		await act(async () => lands[0](false));
		expect(stored()).toBe(before);
		expect(useProjectStore.getState().dirty).toBe(false);
		expect(screen.getByRole("button", { name: "σας" })).toBeInTheDocument();
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("records no history for a save that does not land, with the real store", async () => {
		vi.spyOn(console, "warn").mockReturnValue(undefined);
		vi.spyOn(console, "error").mockReturnValue(undefined);
		native.save.mockResolvedValueOnce({ success: false, error: "disk full" });
		const original = docOf();
		useProjectStore.setState({ projectId: "p1", document: original, status: "ready" });
		mount();
		fix("σας", "σου");
		await waitFor(() => expect(native.save).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(stored()).toBe(original));
		expect(past.length).toBe(0);
	});

	it("does not put the previous document over one that has replaced the fix since", async () => {
		vi.spyOn(console, "warn").mockReturnValue(undefined);
		const { saveDocument, lands } = deferredStore(docOf());
		mount();
		fix("σας", "σου");
		await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(1));
		// An undo (or another project) took the screen while the save was on its way.
		const elsewhere = docOf({ assets: { recA: OTHER } });
		act(() => {
			useProjectStore.setState({ document: elsewhere });
		});
		await act(async () => lands[0](false));
		expect(stored()).toBe(elsewhere);
	});

	it("goes on with the next edit from the restored document after a save that did not land", async () => {
		vi.spyOn(console, "warn").mockReturnValue(undefined);
		const { saveDocument, lands } = deferredStore(docOf());
		mount();
		fix("σας", "σου");
		fix("Θεσαλονίκη", "Αθήνα");
		await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(1));
		await act(async () => lands[0](false));
		await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(2));
		// Built on the document the failed edit was taken off, so it does not carry the first fix.
		expect(textsOf(savedDoc(saveDocument, 1))).toEqual([
			"Καλημέρα",
			"σας",
			"στην",
			"Αθήνα",
			"και",
			"τέλος",
		]);
		await act(async () => lands[1]());
	});

	it("writes nothing at all for an edit that changes nothing: no store write, no save, no history", async () => {
		const save = install(docOf({ captions: PLUGIN }));
		const writes = vi.fn(useProjectStore.getState().setDocument);
		useProjectStore.setState({ setDocument: writes });
		mount();
		fireEvent.click(word("σας"));
		fireEvent.change(fieldOf(), { target: { value: "σου" } });
		// Meanwhile the very same fix lands from somewhere else: the field's text is no change now.
		act(() => {
			useProjectStore.setState({
				document: fixCaptionWords(stored(), "recA", ["recAw2"], "σου"),
			});
		});
		const there = stored();
		const revision = useProjectStore.getState().revision;
		fireEvent.keyDown(fieldOf(), { key: "Enter" });
		await flush();
		expect(writes).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
		expect(stored()).toBe(there);
		expect(useProjectStore.getState().revision).toBe(revision);
		expect(past.length).toBe(0);
	});
});

describe("two edits in one tick", () => {
	it("saves twice, the second built on the first", async () => {
		const { saveDocument, lands } = deferredStore(docOf());
		mount();
		// No awaiting in between: both edits are asked for in the same tick.
		fix("σας", "σου");
		fix("Θεσαλονίκη", "Αθήνα");
		await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(1));
		// The second edit waits for the first save to land, so it can start from what that saved.
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(saveDocument).toHaveBeenCalledTimes(1);
		expect(textsOf(savedDoc(saveDocument, 0))).toContain("σου");
		expect(textsOf(savedDoc(saveDocument, 0))).toContain("Θεσαλονίκη");

		await act(async () => {
			lands[0]();
		});
		await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(2));
		const second = textsOf(savedDoc(saveDocument, 1));
		expect(second).toContain("σου");
		expect(second).toContain("Αθήνα");
		expect(second).not.toContain("Θεσαλονίκη");
		expect(saveDocument.mock.calls[1][1]).toMatchObject({ history: true });
		await act(async () => {
			lands[1]();
		});
		expect(textsOf(stored())).toEqual(["Καλημέρα", "σου", "στην", "Αθήνα", "και", "τέλος"]);
	});

	it("goes on with the next edit when a save fails, and says so once in the log", async () => {
		const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
		const saveDocument = vi
			.fn()
			.mockResolvedValueOnce(false)
			.mockImplementation(async (next: AxcutDocument) => {
				useProjectStore.setState({ document: next });
				return true;
			});
		useProjectStore.setState({ document: docOf(), projectId: "p1", status: "ready", saveDocument });
		mount();
		// No awaiting in between: both edits are asked for in the same tick.
		fix("σας", "σου");
		fix("Θεσαλονίκη", "Αθήνα");
		await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(2));
		expect(warn).toHaveBeenCalledTimes(1);
		// The first edit never landed, the second is built on what the store holds.
		expect(textsOf(savedDoc(saveDocument, 1))).toContain("Αθήνα");
	});

	it("goes on with the next edit when a save throws", async () => {
		vi.spyOn(console, "warn").mockReturnValue(undefined);
		const saveDocument = vi
			.fn()
			.mockRejectedValueOnce(new Error("disk"))
			.mockImplementation(async (next: AxcutDocument) => {
				useProjectStore.setState({ document: next });
				return true;
			});
		useProjectStore.setState({ document: docOf(), projectId: "p1", status: "ready", saveDocument });
		mount();
		// No awaiting in between: both edits are asked for in the same tick.
		fix("σας", "σου");
		fix("Θεσαλονίκη", "Αθήνα");
		await waitFor(() => expect(saveDocument).toHaveBeenCalledTimes(2));
		// The first fix was taken off the screen again, and the second does not carry it.
		expect(textsOf(savedDoc(saveDocument, 1))).not.toContain("σου");
		expect(textsOf(savedDoc(saveDocument, 1))).toContain("Αθήνα");
	});
});

describe("the line rules in Customize", () => {
	it("patches the letters per line, and moves a legacy project to the plugin rules", () => {
		install(docOf({ captions: LEGACY }));
		mount();
		fireEvent.change(screen.getByRole("slider", { name: "Letters per line" }), {
			target: { value: "30" },
		});
		expect(settingsOf()).toMatchObject({ maxCharsPerLine: 30, lineRules: "plugin" });
	});

	it("takes a drag of the letters slider as one undo step", () => {
		const save = install(docOf({ captions: LEGACY }));
		mount();
		const slider = screen.getByRole("slider", { name: "Letters per line" });
		expect(slider).toHaveAttribute("min", "8");
		expect(slider).toHaveAttribute("max", "60");
		for (const value of ["24", "26", "30"]) fireEvent.change(slider, { target: { value } });
		expect(save).not.toHaveBeenCalled();
		fireEvent.mouseUp(slider);
		expect(save).toHaveBeenCalledTimes(1);
		expect(save.mock.calls[0][1]).toMatchObject({ history: true });
		expect(settingsOf(savedDoc(save))).toMatchObject({ maxCharsPerLine: 30, lineRules: "plugin" });
	});

	it("shows the letters per line the project has", () => {
		install(docOf({ captions: { ...PLUGIN, maxCharsPerLine: 31 } }));
		mount();
		expect(screen.getByRole("slider", { name: "Letters per line" })).toHaveValue("31");
	});

	it("patches the punctuation kept on blur, trimmed, with the plugin rules", () => {
		const save = install(docOf({ captions: LEGACY }));
		mount();
		const field = screen.getByRole("textbox", { name: "Punctuation kept" });
		expect(field).toHaveValue("?!;");
		fireEvent.change(field, { target: { value: "  ?!  " } });
		expect(save).not.toHaveBeenCalled();
		fireEvent.blur(field);
		expect(settingsOf()).toMatchObject({ keepPunctuation: "?!", lineRules: "plugin" });
		expect(save).toHaveBeenCalledTimes(1);
	});

	it("applies the punctuation on Enter, and once when a blur follows", () => {
		const save = install(docOf({ captions: LEGACY }));
		mount();
		const field = screen.getByRole("textbox", { name: "Punctuation kept" });
		fireEvent.change(field, { target: { value: "!" } });
		fireEvent.keyDown(field, { key: "Enter" });
		fireEvent.blur(field);
		expect(settingsOf()).toMatchObject({ keepPunctuation: "!", lineRules: "plugin" });
		expect(save).toHaveBeenCalledTimes(1);
	});

	it("applies the punctuation once even while the project has not taken it yet", () => {
		install(docOf({ captions: LEGACY }));
		const save = vi.fn(() => new Promise<boolean>(() => undefined));
		// Neither the optimistic write nor the save has come back when the blur follows Enter.
		useProjectStore.setState({ setDocument: vi.fn(), saveDocument: save });
		mount();
		const field = screen.getByRole("textbox", { name: "Punctuation kept" });
		fireEvent.change(field, { target: { value: "!" } });
		fireEvent.keyDown(field, { key: "Enter" });
		fireEvent.blur(field);
		expect(save).toHaveBeenCalledTimes(1);
	});

	it("writes nothing when the punctuation field is left as it was", () => {
		const save = install(docOf({ captions: LEGACY }));
		mount();
		const field = screen.getByRole("textbox", { name: "Punctuation kept" });
		fireEvent.focus(field);
		fireEvent.blur(field);
		fireEvent.change(field, { target: { value: " ?!; " } });
		fireEvent.blur(field);
		expect(save).not.toHaveBeenCalled();
		expect(settingsOf().lineRules).toBe("legacy");
	});

	it("lets the punctuation be emptied", () => {
		install(docOf());
		mount();
		const field = screen.getByRole("textbox", { name: "Punctuation kept" });
		fireEvent.change(field, { target: { value: "" } });
		fireEvent.blur(field);
		expect(settingsOf().keepPunctuation).toBe("");
	});

	it("follows the stored punctuation when it changes underneath, as an undo does", () => {
		install(docOf());
		mount();
		const field = screen.getByRole("textbox", { name: "Punctuation kept" });
		fireEvent.change(field, { target: { value: "xyz" } });
		act(() => {
			useProjectStore.setState({
				document: {
					...stored(),
					legacyEditor: { captions: { enabled: true, ...PLUGIN, keepPunctuation: ".," } },
				} as unknown as AxcutDocument,
			});
		});
		expect(field).toHaveValue(".,");
	});

	it("names the Show captions switch, so a screen reader announces what it turns", () => {
		install(docOf());
		mount();
		const toggle = screen.getByRole("button", { name: "Show captions" });
		expect(toggle).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(toggle);
		expect(settingsOf().enabled).toBe(false);
		expect(screen.getByRole("button", { name: "Show captions" })).toHaveAttribute(
			"aria-pressed",
			"false",
		);
	});

	it("patches the line break at punctuation, and moves a legacy project to the plugin rules", () => {
		install(docOf({ captions: LEGACY }));
		mount();
		const toggle = screen.getByRole("button", { name: "New line at punctuation" });
		expect(toggle).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(toggle);
		expect(settingsOf()).toMatchObject({ breakAtPunctuation: false, lineRules: "plugin" });
		expect(screen.getByRole("button", { name: "New line at punctuation" })).toHaveAttribute(
			"aria-pressed",
			"false",
		);
	});

	it("leaves a legacy project on its rules when the words per line are changed", () => {
		install(docOf({ captions: { minWordsPerLine: 2, maxWordsPerLine: 5 } }));
		mount();
		fireEvent.change(screen.getByRole("slider", { name: "Max words per line" }), {
			target: { value: "7" },
		});
		expect(settingsOf()).toMatchObject({ maxWordsPerLine: 7, lineRules: "legacy" });
		fireEvent.change(screen.getByRole("slider", { name: "Min words per line" }), {
			target: { value: "3" },
		});
		expect(settingsOf()).toMatchObject({ minWordsPerLine: 3, lineRules: "legacy" });
	});

	it("keeps the maximum words per line on the plugin rules", () => {
		install(docOf());
		mount();
		expect(screen.getByRole("slider", { name: "Max words per line" })).toBeInTheDocument();
	});

	describe("the maximum words per line", () => {
		/** What the document stores for the captions, as it is written (not as it is read). */
		const blob = (): Record<string, unknown> =>
			(stored().legacyEditor as { captions: Record<string, unknown> }).captions;
		const moveMax = (value: string) =>
			fireEvent.change(screen.getByRole("slider", { name: "Max words per line" }), {
				target: { value },
			});

		it("can go down to 1 on the plugin rules, whatever minimum the project stores", () => {
			install(docOf({ captions: { ...PLUGIN, minWordsPerLine: 2, maxWordsPerLine: 7 } }));
			mount();
			moveMax("1");
			expect(blob().maxWordsPerLine).toBe(1);
			expect(settingsOf().maxWordsPerLine).toBe(1);
		});

		it("leaves the stored minimum alone on the plugin rules", () => {
			// The slider for it is not offered there: the change is the maximum's alone.
			install(docOf({ captions: { ...PLUGIN, minWordsPerLine: 3, maxWordsPerLine: 7 } }));
			mount();
			moveMax("1");
			expect(blob()).toMatchObject({ minWordsPerLine: 3, maxWordsPerLine: 1, lineRules: "plugin" });
		});

		it("gives one word per row on the plugin rules when it is 1", () => {
			// Four words that lean on nothing and are no names (the engine keeps «στην Θεσαλονίκη»,
			// «Καλημέρα σας» and two capitals in a row together, whatever the limit), half a second
			// apart.
			install(
				docOf({
					assets: {
						recA: [
							["ήλιος", 0, 0.4],
							["βροχή", 0.5, 0.9],
							["θάλασσα", 1, 1.4],
							["βουνό", 1.5, 1.9],
						],
					},
				}),
			);
			mount();
			expect(screen.getAllByRole("listitem").length).toBeLessThan(4);
			moveMax("1");
			expect(screen.getAllByRole("listitem")).toHaveLength(4);
		});

		it("stores exactly the value picked on the plugin rules, up and down", () => {
			install(docOf({ captions: { ...PLUGIN, minWordsPerLine: 2, maxWordsPerLine: 7 } }));
			mount();
			for (const value of [1, 2, 5, 12]) {
				moveMax(String(value));
				expect(blob().maxWordsPerLine, String(value)).toBe(value);
				expect(settingsOf().maxWordsPerLine, String(value)).toBe(value);
			}
		});

		it("still stops at the stored minimum on the legacy rules", () => {
			install(docOf({ captions: { minWordsPerLine: 2, maxWordsPerLine: 5 } }));
			mount();
			moveMax("1");
			expect(blob()).toMatchObject({ minWordsPerLine: 2, maxWordsPerLine: 2 });
			expect(settingsOf()).toMatchObject({ maxWordsPerLine: 2, lineRules: "legacy" });
		});

		it("stops at the minimum while a translation is shown: the old grouping reads it then", () => {
			// The Min slider is offered again, and the Max one keeps the rule it is next to.
			install(
				docOf({ captions: { ...PLUGIN, language: "fr", minWordsPerLine: 3, maxWordsPerLine: 7 } }),
			);
			mount();
			expect(screen.getByRole("slider", { name: "Min words per line" })).toBeInTheDocument();
			moveMax("1");
			expect(blob()).toMatchObject({ minWordsPerLine: 3, maxWordsPerLine: 3 });
		});
	});

	it("hides the minimum words per line under the plugin rules, and shows it under the legacy ones", () => {
		install(docOf({ captions: PLUGIN }));
		mount();
		expect(screen.queryByRole("slider", { name: "Min words per line" })).not.toBeInTheDocument();
		cleanup();
		install(docOf({ captions: LEGACY }));
		mount();
		expect(screen.getByRole("slider", { name: "Min words per line" })).toBeInTheDocument();
	});

	it("shows the minimum again once the letters per line have moved a legacy project to the plugin rules", () => {
		install(docOf({ captions: LEGACY }));
		mount();
		fireEvent.change(screen.getByRole("slider", { name: "Letters per line" }), {
			target: { value: "30" },
		});
		expect(screen.queryByRole("slider", { name: "Min words per line" })).not.toBeInTheDocument();
	});
});

describe("CaptionsPane: the emphasis star", () => {
	const looked = (id: string | null): AxcutDocument => {
		const doc = docOf();
		if (id === null) return doc;
		const look = builtInLook(id);
		if (!look) throw new Error(`no look ${id}`);
		return withLook(doc, look);
	};
	const stars = () => screen.queryAllByRole("button", { name: "Emphasis for this line" });

	it("is on every row in a project with the Filmareto look", () => {
		install(looked("filmareto"));
		mount();
		expect(stars()).toHaveLength(3);
	});

	it("is not there in a project with no look", () => {
		install(looked(null));
		mount();
		expect(stars()).toHaveLength(0);
	});

	it("is not there with the Plain look", () => {
		install(looked("plain"));
		mount();
		expect(stars()).toHaveLength(0);
	});
});

describe("CaptionsPane: choosing a graphic", () => {
	const looked = (id: string | null): AxcutDocument => {
		const doc = docOf();
		if (id === null) return doc;
		const look = builtInLook(id);
		if (!look) throw new Error(`no look ${id}`);
		return withLook(doc, look);
	};
	/** A drag from one word to another: the pointer travels far past a click. */
	const dragWords = (from: string, to: string) => {
		fireEvent.mouseDown(word(from), { clientX: 10, clientY: 10 });
		fireEvent.mouseUp(word(to), { clientX: 90, clientY: 10 });
	};
	const menuItems = () => screen.queryAllByRole("menuitem").map((el) => el.textContent);

	it("offers the Graphic group in the menu of a range with the Filmareto look", () => {
		install(looked("filmareto"));
		mount();
		dragWords("Καλημέρα", "σας");
		expect(menuItems()).toEqual(
			expect.arrayContaining([
				"Pill",
				"Steps list",
				"Title",
				"Lower third",
				"Follow",
				"Captions up here",
			]),
		);
		expect(screen.getByRole("menu")).toHaveTextContent(/^Graphic/);
	});

	it("offers it with the Plain look too", () => {
		install(looked("plain"));
		mount();
		dragWords("Καλημέρα", "σας");
		expect(menuItems()).toContain("Pill");
	});

	it("does not offer it with no look", () => {
		install(looked(null));
		mount();
		dragWords("Καλημέρα", "σας");
		expect(menuItems()).toEqual(["Keep on one line", "Hide from captions"]);
	});
});
