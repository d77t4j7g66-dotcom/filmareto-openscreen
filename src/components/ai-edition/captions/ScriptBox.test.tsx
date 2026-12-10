// @vitest-environment jsdom
// The script box under the caption line list: a collapsed row that holds the script and the key
// words. The text goes to the project when the field LOSES FOCUS (one save, one Ctrl+Z), never per
// keystroke, and "Match the script" spells the transcripts of the timeline from it in one save.

import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { fixCaptionWords } from "@/lib/ai-edition/captions/wordEdits";
import { type AxcutDocument, createEmptyDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { applyEdit, resetCaptionEditQueue } from "./captionEdits";
import { ScriptBox, scriptMatchedKey } from "./ScriptBox";

vi.mock("@/native", () => ({ nativeBridgeClient: { aiEdition: {} } }));
vi.mock("@/native/client", () => ({ nativeBridgeClient: { aiEdition: {} } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const realSave = useProjectStore.getState().saveDocument;

type Heard = string[];

function transcriptOf(assetId: string, heard: Heard) {
	const words = heard.map((text, i) => ({
		id: `${assetId}${i + 1}`,
		segmentId: `${assetId}s`,
		text,
		startSec: i * 0.5,
		endSec: i * 0.5 + 0.4,
	}));
	return {
		assetId,
		language: "el",
		segments: [
			{
				id: `${assetId}s`,
				kind: "speech" as const,
				startSec: 0,
				endSec: heard.length,
				text: heard.join(" "),
				wordIds: words.map((w) => w.id),
			},
		],
		words,
	};
}

const clipOf = (assetId: string) => ({
	id: `clip_${assetId}`,
	assetId,
	sourceStartSec: 0,
	sourceEndSec: 6,
	timelineStartSec: 0,
	timelineEndSec: 6,
	wordRefs: [],
	origin: "user" as const,
	reason: "",
});

const VOICEOVER = {
	id: "vo",
	trackId: "vo",
	assetId: "voice",
	kind: "voiceover",
	startMs: 0,
	endMs: 6000,
	durationSec: 6,
	offsetMs: 0,
	gainDb: 0,
	loop: false,
	fadeInMs: 0,
	fadeOutMs: 0,
	muted: false,
	label: "",
	origin: "user",
};

interface Setup {
	script?: string;
	/** Assets with a clip on the timeline, and what was heard in each. */
	onTimeline?: Record<string, Heard>;
	/** A transcript whose asset has no clip. */
	offTimeline?: Record<string, Heard>;
	/** A voiceover take on the timeline, and the captions read from it. */
	voiceover?: Heard;
}

function docOf(setup: Setup = {}): AxcutDocument {
	const base = createEmptyDocument({ projectId: "p1", title: "Script" });
	const onTimeline = setup.onTimeline ?? {};
	const transcripts = [
		...Object.entries(onTimeline).map(([id, heard]) => transcriptOf(id, heard)),
		...Object.entries(setup.offTimeline ?? {}).map(([id, heard]) => transcriptOf(id, heard)),
		...(setup.voiceover ? [transcriptOf("voice", setup.voiceover)] : []),
	];
	return {
		...base,
		project: {
			...base.project,
			...(setup.script === undefined ? {} : { captionScript: setup.script }),
		},
		transcripts,
		timeline: { ...base.timeline, clips: Object.keys(onTimeline).map(clipOf) },
		audioTracks: setup.voiceover ? [VOICEOVER] : [],
		legacyEditor: {
			captions: { enabled: true, ...(setup.voiceover ? { captionLane: "voiceover" } : {}) },
		},
	} as unknown as AxcutDocument;
}

// What he said, and the script that spells it: «Θεσαλονίκη» and «πάτα» are the words to fix. A line
// of the box is script from six words on: shorter ones are read as key words.
const SAID_A = ["Καλημέρα", "σας", "στην", "Θεσαλονίκη", "και", "τέλος."];
const SAID_B = ["πάτα", "το", "κουμπί", "αποθήκευση", "τώρα", "και", "τελείωσες."];
const SCRIPT =
	"Καλημέρα σας στην Θεσσαλονίκη και τέλος.\nΠάτα το κουμπί αποθήκευση τώρα και τελείωσες.";

/** A store whose save lands at once, as the real one does after its IPC call. */
function installStore(document: AxcutDocument | null) {
	const saveDocument = vi.fn(async (next: AxcutDocument, _opts: unknown) => {
		useProjectStore.setState({ document: next });
		return true;
	});
	useProjectStore.setState({ document, saveDocument });
	return saveDocument;
}

const textOf = (doc: AxcutDocument, assetId: string): string[] =>
	doc.transcripts.find((t) => t.assetId === assetId)?.words.map((w) => w.text) ?? [];

const stored = (): AxcutDocument => useProjectStore.getState().document as AxcutDocument;

function show() {
	return render(
		<I18nProvider>
			<ScriptBox />
		</I18nProvider>,
	);
}

const toggle = () => screen.getByRole("button", { name: "Script or key words" });
const open = () => fireEvent.click(toggle());
const box = () => screen.getByPlaceholderText("Paste the script, or key words separated by commas");
const matchButton = () => screen.getByRole("button", { name: "Match the script" });
const type = (value: string) => fireEvent.change(box(), { target: { value } });

beforeEach(() => {
	// The pane's edit queue is the module's: a save that never landed must not hold up the next test.
	resetCaptionEditQueue();
	useProjectStore.getState().clear();
});

afterEach(() => {
	cleanup();
	resetCaptionEditQueue();
	useProjectStore.setState({ saveDocument: realSave });
});

describe("the disclosure", () => {
	it("is collapsed to one row, and opens on a click", () => {
		installStore(docOf());
		show();
		expect(toggle()).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByPlaceholderText(/Paste the script/)).toBeNull();
		expect(screen.queryByRole("button", { name: "Match the script" })).toBeNull();
		open();
		expect(toggle()).toHaveAttribute("aria-expanded", "true");
		expect(box()).toBeInTheDocument();
		open();
		expect(screen.queryByPlaceholderText(/Paste the script/)).toBeNull();
	});

	it("shows the script that is stored in the project", () => {
		installStore(docOf({ script: "Φίλιππος, Κοσμοντάτα" }));
		show();
		open();
		expect(box()).toHaveValue("Φίλιππος, Κοσμοντάτα");
	});

	it("keeps what was typed when it is closed and opened again", () => {
		installStore(docOf());
		show();
		open();
		type("μισό κείμενο");
		open();
		open();
		expect(box()).toHaveValue("μισό κείμενο");
	});
});

describe("the hint under the field", () => {
	const HINT =
		"A line with more than 5 words between commas counts as script; shorter lines count as key words.";

	it("says where a line stops being key words, in small text under the field, once it is open", () => {
		installStore(docOf());
		show();
		expect(screen.queryByText(HINT)).toBeNull();
		open();
		const hint = screen.getByText(HINT);
		expect(hint).toBeInTheDocument();
		expect(box().compareDocumentPosition(hint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(hint.tagName).toBe("P");
		open();
		expect(screen.queryByText(HINT)).toBeNull();
	});
});

describe("saving the text", () => {
	it("saves nothing while it is typed", () => {
		const save = installStore(docOf());
		show();
		open();
		for (const value of ["Κ", "Κο", "Κοσ", "Κοσμ"]) type(value);
		expect(save).not.toHaveBeenCalled();
	});

	it("saves once when the field loses focus, as one undo step", async () => {
		const before = docOf();
		const save = installStore(before);
		show();
		open();
		type("Κοσμοντάτα, Φίλιππος");
		fireEvent.blur(box());
		await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		// Through the pane's edit queue: on screen first, and the save is the one that records, with
		// the document the edit came from as the history base.
		expect(save.mock.calls[0][1]).toEqual({ history: true, historyBase: before });
		expect((save.mock.calls[0][0] as AxcutDocument).project.captionScript).toBe(
			"Κοσμοντάτα, Φίλιππος",
		);
		expect(stored().project.captionScript).toBe("Κοσμοντάτα, Φίλιππος");
	});

	it("skips the save when the text is the one stored", () => {
		const save = installStore(docOf({ script: "ίδιο" }));
		show();
		open();
		fireEvent.blur(box());
		type("άλλο");
		type("ίδιο");
		fireEvent.blur(box());
		expect(save).not.toHaveBeenCalled();
	});

	it("takes the script out of the project when the field is emptied", async () => {
		const save = installStore(docOf({ script: "κάτι" }));
		show();
		open();
		type("");
		fireEvent.blur(box());
		await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		expect("captionScript" in stored().project).toBe(false);
	});

	it("shows the stored text again after an undo, and does not save the undone text on the next blur", async () => {
		const save = installStore(docOf({ script: "παλιό" }));
		show();
		open();
		type("νέο");
		fireEvent.blur(box());
		await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		// Ctrl+Z: the store goes back to the document before.
		act(() => {
			useProjectStore.setState({ document: docOf({ script: "παλιό" }) });
		});
		expect(box()).toHaveValue("παλιό");
		fireEvent.focus(box());
		fireEvent.blur(box());
		expect(save).toHaveBeenCalledTimes(1);
	});

	it("shows another project's text when the project is switched", () => {
		installStore(docOf({ script: "πρώτο" }));
		show();
		open();
		act(() => {
			useProjectStore.setState({ document: docOf({ script: "δεύτερο" }) });
		});
		expect(box()).toHaveValue("δεύτερο");
	});

	it("does not take the text away from someone typing when his own save lands", async () => {
		const landings: Array<() => void> = [];
		const save = vi.fn(
			(next: AxcutDocument, _opts: unknown) =>
				new Promise<boolean>((resolve) => {
					landings.push(() => {
						useProjectStore.setState({ document: next });
						resolve(true);
					});
				}),
		);
		useProjectStore.setState({ document: docOf(), saveDocument: save });
		show();
		open();
		type("πρώτο");
		fireEvent.blur(box());
		await waitFor(() => expect(landings).toHaveLength(1));
		// He goes on typing before the project has taken the text.
		fireEvent.focus(box());
		type("πρώτο και κάτι");
		await act(async () => {
			landings[0]();
		});
		expect(stored().project.captionScript).toBe("πρώτο");
		expect(box()).toHaveValue("πρώτο και κάτι");
	});
});

describe("sharing the pane's edit queue with the line list", () => {
	/** A store whose saves wait until the test lets them land. */
	function deferredStore(document: AxcutDocument) {
		const landings: Array<(saved?: boolean) => void> = [];
		const save = vi.fn(
			(next: AxcutDocument, _opts: unknown) =>
				new Promise<boolean>((resolve) => {
					landings.push((saved = true) => {
						if (saved) useProjectStore.setState({ document: next });
						resolve(saved);
					});
				}),
		);
		useProjectStore.setState({ document, saveDocument: save });
		return { save, landings };
	}

	const fixFirstWord = (doc: AxcutDocument) => fixCaptionWords(doc, "a", ["a1"], "Καλησπέρα");

	it("runs a script commit after a line edit that is still being saved, on what that edit left", async () => {
		const { save, landings } = deferredStore(docOf({ onTimeline: { a: SAID_A } }));
		show();
		open();
		// The list's edit is being saved when the field is left.
		void applyEdit(fixFirstWord);
		await waitFor(() => expect(landings).toHaveLength(1));
		type("Κοσμοντάτα, Φίλιππος");
		fireEvent.blur(box());
		await act(async () => {
			await Promise.resolve();
		});
		// The commit waits its turn: it does not start from the document the edit started from.
		expect(save).toHaveBeenCalledTimes(1);
		await act(async () => {
			landings[0]();
		});
		await waitFor(() => expect(landings).toHaveLength(2));
		const second = save.mock.calls[1][0] as AxcutDocument;
		expect(textOf(second, "a")[0]).toBe("Καλησπέρα");
		expect(second.project.captionScript).toBe("Κοσμοντάτα, Φίλιππος");
		await act(async () => {
			landings[1]();
		});
		expect(textOf(stored(), "a")[0]).toBe("Καλησπέρα");
		expect(stored().project.captionScript).toBe("Κοσμοντάτα, Φίλιππος");
	});

	it("runs a line edit made while the script is being saved after it, and keeps both", async () => {
		const { save, landings } = deferredStore(docOf({ onTimeline: { a: SAID_A } }));
		show();
		open();
		type("Κοσμοντάτα, Φίλιππος");
		fireEvent.blur(box());
		await waitFor(() => expect(landings).toHaveLength(1));
		void applyEdit(fixFirstWord);
		await act(async () => {
			await Promise.resolve();
		});
		expect(save).toHaveBeenCalledTimes(1);
		await act(async () => {
			landings[0]();
		});
		await waitFor(() => expect(landings).toHaveLength(2));
		await act(async () => {
			landings[1]();
		});
		expect(textOf(stored(), "a")[0]).toBe("Καλησπέρα");
		expect(stored().project.captionScript).toBe("Κοσμοντάτα, Φίλιππος");
	});

	it("takes back only its own save when it does not land: the line edit before it stays", async () => {
		const { landings } = deferredStore(docOf({ onTimeline: { a: SAID_A } }));
		show();
		open();
		void applyEdit(fixFirstWord);
		await waitFor(() => expect(landings).toHaveLength(1));
		type("Κοσμοντάτα, Φίλιππος");
		fireEvent.blur(box());
		await act(async () => {
			landings[0]();
		});
		await waitFor(() => expect(landings).toHaveLength(2));
		await act(async () => {
			landings[1](false);
		});
		await waitFor(() => expect("captionScript" in stored().project).toBe(false));
		expect(textOf(stored(), "a")[0]).toBe("Καλησπέρα");
	});

	it("keeps what was typed in the field when its save does not land, and saves it again on the next blur", async () => {
		const save = installStore(docOf());
		save.mockImplementationOnce(async () => false);
		show();
		open();
		type("Κοσμοντάτα, Φίλιππος");
		fireEvent.blur(box());
		await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		// The project has not taken the text (the save was refused and the edit taken off the screen)...
		await waitFor(() => expect("captionScript" in stored().project).toBe(false));
		// ...and the field does not follow it back: what he typed is still there.
		expect(box()).toHaveValue("Κοσμοντάτα, Φίλιππος");
		fireEvent.focus(box());
		fireEvent.blur(box());
		await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
		expect(stored().project.captionScript).toBe("Κοσμοντάτα, Φίλιππος");
	});
});

describe("the Match the script button", () => {
	const enabled = () => expect(matchButton()).toBeEnabled();
	const disabled = () => expect(matchButton()).toBeDisabled();

	it("is off when there is no script, or only key words", () => {
		installStore(docOf({ onTimeline: { a: SAID_A } }));
		show();
		open();
		disabled();
		type("Κοσμοντάτα, Φίλιππος");
		disabled();
	});

	it("is off when no asset on the timeline has a transcript", () => {
		installStore(docOf({ script: SCRIPT, offTimeline: { a: SAID_A } }));
		show();
		open();
		disabled();
	});

	it("is on with a script and a transcript, and as soon as a script is pasted, before the field is left", () => {
		installStore(docOf({ onTimeline: { a: SAID_A } }));
		show();
		open();
		disabled();
		type(SCRIPT);
		enabled();
	});

	it("is on for a script of the teleprompter's scenes", () => {
		const doc = {
			...docOf({ onTimeline: { a: SAID_A } }),
			script: { scenes: [{ id: "s1", name: "Intro", text: SCRIPT }] },
		} as unknown as AxcutDocument;
		installStore(doc);
		show();
		open();
		enabled();
	});

	it("spells the transcript of every asset on the timeline in ONE save, and says how many words", async () => {
		const save = installStore(docOf({ script: SCRIPT, onTimeline: { a: SAID_A, b: SAID_B } }));
		show();
		open();
		fireEvent.click(matchButton());
		expect(await screen.findByText("2 words corrected from the script")).toBeInTheDocument();
		expect(save).toHaveBeenCalledTimes(1);
		expect(save.mock.calls[0][1]).toMatchObject({ history: true });
		expect(textOf(stored(), "a")).toEqual([
			"Καλημέρα",
			"σας",
			"στην",
			"Θεσσαλονίκη",
			"και",
			"τέλος.",
		]);
		expect(textOf(stored(), "b")).toEqual(["Πάτα", ...SAID_B.slice(1)]);
	});

	it("leaves a transcript whose asset is not on the timeline as it is", async () => {
		const save = installStore(
			docOf({ script: SCRIPT, onTimeline: { a: SAID_A }, offTimeline: { b: SAID_B } }),
		);
		show();
		open();
		fireEvent.click(matchButton());
		expect(await screen.findByText("1 word corrected from the script")).toBeInTheDocument();
		expect(save).toHaveBeenCalledTimes(1);
		expect(textOf(stored(), "b")).toEqual(SAID_B);
	});

	it("reads the voiceover take when the captions come from it", async () => {
		installStore(docOf({ script: SCRIPT, voiceover: SAID_B }));
		show();
		open();
		enabled();
		fireEvent.click(matchButton());
		expect(await screen.findByText("1 word corrected from the script")).toBeInTheDocument();
		expect(textOf(stored(), "voice")).toEqual(["Πάτα", ...SAID_B.slice(1)]);
	});

	it("does not count the words it leaves out of the captions", async () => {
		// «εεε» is not in the script: it is hidden (an edit with no text), and the one fix is counted.
		const save = installStore(
			docOf({
				script: "Ανοίγω το πρόγραμμα τώρα και μετά κλείνω.",
				onTimeline: { a: ["ανοίγω", "το", "εεε", "πρόγραμμα", "τώρα", "και", "μετά", "κλείνω."] },
			}),
		);
		show();
		open();
		fireEvent.click(matchButton());
		expect(await screen.findByText("1 word corrected from the script")).toBeInTheDocument();
		expect(save).toHaveBeenCalledTimes(1);
		const words = stored().transcripts[0].words;
		expect(words[2].caption).toEqual({ hidden: true });
	});

	it("saves nothing, and says 0, when the script has nothing to correct", async () => {
		const save = installStore(
			docOf({
				script: "Καλημέρα σας στην Θεσσαλονίκη και τέλος.",
				onTimeline: { a: ["Καλημέρα", "σας", "στην", "Θεσσαλονίκη", "και", "τέλος."] },
			}),
		);
		show();
		open();
		fireEvent.click(matchButton());
		expect(await screen.findByText("0 words corrected from the script")).toBeInTheDocument();
		expect(save).not.toHaveBeenCalled();
	});

	it("says nothing when the save failed", async () => {
		const save = installStore(docOf({ script: SCRIPT, onTimeline: { a: SAID_A } }));
		save.mockResolvedValue(false);
		show();
		open();
		fireEvent.click(matchButton());
		await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		await waitFor(() => expect(matchButton()).toBeEnabled());
		expect(screen.queryByText(/words corrected/)).toBeNull();
		// The words are as they were: the match was taken off the screen again.
		expect(textOf(stored(), "a")).toEqual(SAID_A);
	});

	it("matches the script he just typed, even when the save of it has not landed yet", async () => {
		// The store's document is replaced only after the save's round trip. A click right after the
		// field is left must wait for it, or it would match the script from before.
		const landings: Array<() => void> = [];
		const save = vi.fn(
			(next: AxcutDocument, _opts: unknown) =>
				new Promise<boolean>((resolve) => {
					landings.push(() => {
						useProjectStore.setState({ document: next });
						resolve(true);
					});
				}),
		);
		useProjectStore.setState({
			document: docOf({ onTimeline: { a: SAID_A } }),
			saveDocument: save,
		});
		show();
		open();
		type(SCRIPT);
		fireEvent.blur(box());
		fireEvent.click(matchButton());
		// Nothing has landed: the match has not run.
		await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
		await act(async () => {
			await Promise.resolve();
		});
		expect(save).toHaveBeenCalledTimes(1);
		await act(async () => {
			landings[0]();
		});
		expect(save).toHaveBeenCalledTimes(2);
		expect((save.mock.calls[1][0] as AxcutDocument).project.captionScript).toBe(SCRIPT);
		await act(async () => {
			landings[1]();
		});
		expect(textOf(stored(), "a")[3]).toBe("Θεσσαλονίκη");
		expect(await screen.findByText("1 word corrected from the script")).toBeInTheDocument();
	});
});

describe("the note of how many words were corrected", () => {
	it("goes when the document changes, as it does on an undo", async () => {
		const before = docOf({ script: SCRIPT, onTimeline: { a: SAID_A, b: SAID_B } });
		installStore(before);
		show();
		open();
		fireEvent.click(matchButton());
		expect(await screen.findByText("2 words corrected from the script")).toBeInTheDocument();
		// Ctrl+Z: the store goes back to the document before the match.
		act(() => {
			useProjectStore.setState({ document: before });
		});
		expect(screen.queryByText(/words corrected/)).toBeNull();
	});

	it("goes when any other write replaces the document", async () => {
		installStore(docOf({ script: SCRIPT, onTimeline: { a: SAID_A } }));
		show();
		open();
		fireEvent.click(matchButton());
		expect(await screen.findByText("1 word corrected from the script")).toBeInTheDocument();
		act(() => {
			const current = stored();
			useProjectStore.setState({ document: { ...current, project: { ...current.project } } });
		});
		expect(screen.queryByText(/word corrected/)).toBeNull();
	});

	it("stays when the save of the match brings the document back as a new object", async () => {
		// The real store installs what the main process echoes, parsed anew.
		const save = vi.fn(async (next: AxcutDocument, _opts: unknown) => {
			useProjectStore.setState({ document: structuredClone(next) });
			return true;
		});
		useProjectStore.setState({
			document: docOf({ script: SCRIPT, onTimeline: { a: SAID_A } }),
			saveDocument: save,
		});
		show();
		open();
		fireEvent.click(matchButton());
		expect(await screen.findByText("1 word corrected from the script")).toBeInTheDocument();
		await act(async () => {
			await Promise.resolve();
		});
		expect(screen.getByText("1 word corrected from the script")).toBeInTheDocument();
	});

	it("stays while nothing is written", async () => {
		installStore(docOf({ script: SCRIPT, onTimeline: { a: SAID_A } }));
		show();
		open();
		fireEvent.click(matchButton());
		expect(await screen.findByText("1 word corrected from the script")).toBeInTheDocument();
		// Opening and closing the box, typing nothing: the project is not touched.
		open();
		open();
		expect(screen.getByText("1 word corrected from the script")).toBeInTheDocument();
	});
});

describe("the field", () => {
	it("takes at most as much as the setCaptionScript tool does", () => {
		installStore(docOf());
		show();
		open();
		expect(box()).toHaveAttribute("maxlength", "30000");
	});
});

describe("how many words were corrected", () => {
	it("is written with a form of its own for one word and for the rest, as the repo's counts are", async () => {
		installStore(docOf({ script: SCRIPT, onTimeline: { a: SAID_A, b: SAID_B } }));
		show();
		open();
		fireEvent.click(matchButton());
		expect(await screen.findByText("2 words corrected from the script")).toBeInTheDocument();
	});

	it("picks the form by the plural category of the language, not by count === 1", () => {
		expect(scriptMatchedKey("en", 1)).toBe("captions.script.matchedOne");
		expect(scriptMatchedKey("en", 0)).toBe("captions.script.matchedMany");
		expect(scriptMatchedKey("en", 2)).toBe("captions.script.matchedMany");
		expect(scriptMatchedKey("en", 12)).toBe("captions.script.matchedMany");
		// French counts 0 as one, Russian 21.
		expect(scriptMatchedKey("fr", 0)).toBe("captions.script.matchedOne");
		expect(scriptMatchedKey("ru", 21)).toBe("captions.script.matchedOne");
		expect(scriptMatchedKey("ru", 5)).toBe("captions.script.matchedMany");
	});
});
