// @vitest-environment jsdom
// The Graphics section of the Captions pane: the fields of each graphic where the owner already
// works. Every edit is ONE `applyEdit` (one undo step) and equals the op it calls; a refusal is
// said under the input, never thrown.

import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { EMPHASIS_ASSET_ID } from "@/lib/ai-edition/captions/emphasis/emphasisDocument.testutil";
import {
	graphic,
	graphicsDocument,
} from "@/lib/ai-edition/captions/graphics/graphicsDocument.testutil";
import { readGraphics } from "@/lib/ai-edition/captions/graphics/model";
import {
	GraphicError,
	removeSpeechGraphic,
	removeStepsRow,
	setGraphicFields,
	setStepsRowText,
} from "@/lib/ai-edition/captions/graphics/ops";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { clearHistory } from "@/lib/ai-edition/store/undoStack";
import { resetCaptionEditQueue } from "./captionEdits";
import { GraphicsSection } from "./GraphicsSection";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
// The real ops, spied on, so one test can make an op refuse.
vi.mock("@/lib/ai-edition/captions/graphics/ops", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/ai-edition/captions/graphics/ops")>();
	return { ...actual, setGraphicFields: vi.fn(actual.setGraphicFields) };
});

const realSave = useProjectStore.getState().saveDocument;

const PILL = graphic("sg_1", "w1", "w3", "pill", { text: "Scale" });
const STEPS = graphic("sg_2", "w3", "w9", "steps", {}, [
	{ wordId: "w3", text: "A" },
	{ wordId: "w9", text: "B" },
]);
const TITLE = graphic("sg_3", "w4", "w5", "title", { text: "Big idea" });

function install(document: AxcutDocument) {
	const saveDocument = vi.fn(async (next: AxcutDocument, _options: unknown) => {
		useProjectStore.setState({ document: next });
		return true;
	});
	useProjectStore.setState({
		projectId: document.project.id,
		document,
		status: "ready",
		saveDocument,
	});
	return saveDocument;
}

async function settle() {
	await act(async () => {
		await new Promise((done) => setTimeout(done, 0));
	});
}

async function mount(onSeek?: (sec: number) => void) {
	render(
		<I18nProvider>
			<GraphicsSection onSeek={onSeek} />
		</I18nProvider>,
	);
	await settle();
}

const stored = () => useProjectStore.getState().document as AxcutDocument;
const entries = () => readGraphics(stored().transcripts[0]);
/** The pill (or the one graphic) by its text field: "Text (Pill)". */
const FIELD_NAMES: Record<string, string> = { Text: "Text (Pill)" };
const field = (name: string) =>
	screen.getByRole("textbox", { name: FIELD_NAMES[name] ?? name }) as HTMLInputElement;

/** Type into an input and leave it. */
function typeAndBlur(input: HTMLElement, value: string) {
	fireEvent.change(input, { target: { value } });
	fireEvent.blur(input);
}

beforeEach(() => {
	resetCaptionEditQueue();
	useProjectStore.getState().clear();
	clearHistory();
});

afterEach(() => {
	cleanup();
	resetCaptionEditQueue();
	useProjectStore.setState({ saveDocument: realSave });
	vi.clearAllMocks();
});

describe("GraphicsSection: the states", () => {
	it("says to choose a look when there is none, and nothing else", async () => {
		install(graphicsDocument({ look: null, graphics: [PILL] }));
		await mount();
		expect(screen.getByText("Choose a look to add graphics")).toBeInTheDocument();
		expect(screen.queryAllByRole("textbox")).toHaveLength(0);
		expect(screen.queryAllByRole("button")).toHaveLength(0);
	});

	it("shows the hint when the look has no graphics yet", async () => {
		install(graphicsDocument());
		await mount();
		expect(screen.getByText("Select words in the list, then choose Graphic")).toBeInTheDocument();
	});

	it("lists the entries in time order, each with its inputs", async () => {
		install(graphicsDocument({ graphics: [TITLE, STEPS, PILL] }));
		await mount();
		const rows = screen.getAllByRole("listitem").filter((el) => el.hasAttribute("data-graphic"));
		expect(rows.map((row) => row.getAttribute("data-graphic"))).toEqual(["pill", "steps", "title"]);
		expect(screen.getAllByRole("textbox").map((el) => (el as HTMLInputElement).value)).toEqual([
			"Scale",
			"A",
			"B",
			"Big idea",
		]);
		expect(screen.getByRole("textbox", { name: "Step 1 (Steps list)" })).toBeInTheDocument();
		expect(screen.getByRole("textbox", { name: "Step 2 (Steps list)" })).toBeInTheDocument();
	});

	it("dims an entry of a kind this version does not know, with no inputs", async () => {
		install(graphicsDocument({ graphics: [graphic("sg_9", "w1", "w2", "sparkle")] }));
		await mount();
		const row = screen.getByText("Not shown by this version").closest("li") as HTMLElement;
		expect(row).toHaveAttribute("data-unknown", "true");
		expect(within(row).queryAllByRole("textbox")).toHaveLength(0);
		expect(
			within(row).getByRole("button", { name: /^Remove (Pill|Title|sparkle)$/ }),
		).toBeInTheDocument();
	});
});

describe("GraphicsSection: text fields", () => {
	it("saves the text on blur with one edit equal to setGraphicFields", async () => {
		const before = graphicsDocument({ graphics: [PILL] });
		const saveDocument = install(before);
		await mount();
		typeAndBlur(field("Text"), "Scale 170");
		await settle();
		expect(saveDocument).toHaveBeenCalledTimes(1);
		expect(saveDocument.mock.calls[0]?.[1]).toMatchObject({ history: true });
		expect(stored()).toEqual(
			setGraphicFields(before, EMPHASIS_ASSET_ID, "sg_1", { text: "Scale 170" }),
		);
		expect(entries()[0].fields.text).toBe("Scale 170");
	});

	it("saves on Enter", async () => {
		const saveDocument = install(graphicsDocument({ graphics: [PILL] }));
		await mount();
		fireEvent.change(field("Text"), { target: { value: "Fast" } });
		fireEvent.keyDown(field("Text"), { key: "Enter" });
		await settle();
		expect(saveDocument).toHaveBeenCalledTimes(1);
		expect(entries()[0].fields.text).toBe("Fast");
	});

	it("restores the old text on Esc, with no edit", async () => {
		const saveDocument = install(graphicsDocument({ graphics: [PILL] }));
		await mount();
		fireEvent.change(field("Text"), { target: { value: "Nope" } });
		fireEvent.keyDown(field("Text"), { key: "Escape" });
		fireEvent.blur(field("Text"));
		await settle();
		expect(field("Text").value).toBe("Scale");
		expect(saveDocument).not.toHaveBeenCalled();
	});

	it("makes no edit when the text did not change", async () => {
		const saveDocument = install(graphicsDocument({ graphics: [PILL] }));
		await mount();
		fireEvent.blur(field("Text"));
		await settle();
		expect(saveDocument).not.toHaveBeenCalled();
	});

	it("shows the cut text after saving an over-long one", async () => {
		install(graphicsDocument({ graphics: [PILL] }));
		await mount();
		typeAndBlur(field("Text"), "x".repeat(150));
		await settle();
		expect(entries()[0].fields.text).toHaveLength(120);
		expect(field("Text").value).toHaveLength(120);
	});

	it("names the fields of a lower third and a follow card", async () => {
		install(
			graphicsDocument({
				graphics: [
					graphic("sg_1", "w1", "w2", "lower-third", { name: "Ana", role: "Chef" }),
					graphic("sg_2", "w9", "w10", "follow", { name: "Kostas", tag: "@k" }),
				],
			}),
		);
		await mount();
		expect(screen.getAllByRole("textbox", { name: /^Name \(/ })).toHaveLength(2);
		expect(screen.getByRole("textbox", { name: "Role (Lower third)" })).toHaveValue("Chef");
		expect(screen.getByRole("textbox", { name: "Tag (Follow)" })).toHaveValue("@k");
	});
});

describe("GraphicsSection: steps rows", () => {
	it("saves a row's text with one edit equal to setStepsRowText", async () => {
		const before = graphicsDocument({ graphics: [STEPS] });
		const saveDocument = install(before);
		await mount();
		typeAndBlur(field("Step 2 (Steps list)"), "Second");
		await settle();
		expect(saveDocument).toHaveBeenCalledTimes(1);
		expect(stored()).toEqual(setStepsRowText(before, EMPHASIS_ASSET_ID, "sg_2", "w9", "Second"));
	});

	it("removes a row with removeStepsRow, and the last row removes the entry", async () => {
		const before = graphicsDocument({ graphics: [STEPS] });
		install(before);
		await mount();
		fireEvent.click(screen.getByRole("button", { name: "Remove step 2" }));
		await settle();
		expect(stored()).toEqual(removeStepsRow(before, EMPHASIS_ASSET_ID, "sg_2", "w9"));
		expect(entries()[0].rows).toEqual([{ wordId: "w3", text: "A" }]);
		fireEvent.click(screen.getByRole("button", { name: "Remove step 1" }));
		await settle();
		expect(entries()).toEqual([]);
	});
});

describe("GraphicsSection: remove, seek, image", () => {
	it("removes the graphic with removeSpeechGraphic", async () => {
		const before = graphicsDocument({ graphics: [PILL, TITLE] });
		const saveDocument = install(before);
		await mount();
		fireEvent.click(screen.getAllByRole("button", { name: /^Remove (Pill|Title|sparkle)$/ })[0]);
		await settle();
		expect(saveDocument).toHaveBeenCalledTimes(1);
		expect(stored()).toEqual(removeSpeechGraphic(before, EMPHASIS_ASSET_ID, "sg_1"));
	});

	it("seeks to the graphic's time when the time is clicked", async () => {
		install(graphicsDocument({ graphics: [PILL, TITLE] }));
		const onSeek = vi.fn();
		await mount(onSeek);
		fireEvent.click(screen.getByRole("button", { name: "Go to Title at 0:01" }));
		expect(onSeek).toHaveBeenCalledTimes(1);
		expect(onSeek.mock.calls[0][0]).toBeCloseTo(1.2, 3);
	});

	it("offers Add image on a Title and Remove image once it has one", async () => {
		install(graphicsDocument({ graphics: [TITLE] }));
		await mount();
		expect(screen.getByRole("button", { name: "Add image" })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Remove image" })).not.toBeInTheDocument();
		cleanup();
		install(
			graphicsDocument({
				graphics: [
					graphic("sg_3", "w4", "w5", "title", {
						text: "Big",
						image: "data:image/png;base64,AAAA",
					}),
				],
			}),
		);
		await mount();
		expect(screen.queryByRole("button", { name: "Add image" })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Remove image" }));
		await settle();
		expect(entries()[0].fields.image).toBeUndefined();
	});

	it("has no image button on a Pill", async () => {
		install(graphicsDocument({ graphics: [PILL] }));
		await mount();
		expect(screen.queryByRole("button", { name: "Add image" })).not.toBeInTheDocument();
	});

	it("says why a file that is not an image was refused, under the row", async () => {
		const saveDocument = install(graphicsDocument({ graphics: [TITLE] }));
		await mount();
		const input = document.querySelector('input[type="file"]') as HTMLInputElement;
		const file = new File(["hello"], "note.txt", { type: "text/plain" });
		await act(async () => {
			fireEvent.change(input, { target: { files: [file] } });
		});
		await settle();
		expect(saveDocument).not.toHaveBeenCalled();
		expect(screen.getByRole("alert")).toHaveTextContent("The file is not an image");
		expect(toast.error).toHaveBeenCalledTimes(1);
	});
});

describe("GraphicsSection: empty text", () => {
	it("refuses an emptied Pill text: document untouched, message under the input, input reverted", async () => {
		const saveDocument = install(graphicsDocument({ graphics: [PILL] }));
		await mount();
		typeAndBlur(field("Text"), "   ");
		await settle();
		expect(saveDocument).not.toHaveBeenCalled();
		expect(entries()[0].fields.text).toBe("Scale");
		expect(screen.getByRole("alert")).toHaveTextContent("Text can't be empty");
		expect(toast.error).toHaveBeenCalledTimes(1);
		expect(field("Text").value).toBe("Scale");
	});

	it("refuses an emptied Title text the same way", async () => {
		const saveDocument = install(graphicsDocument({ graphics: [TITLE] }));
		await mount();
		typeAndBlur(screen.getByRole("textbox", { name: "Text (Title)" }), "");
		await settle();
		expect(saveDocument).not.toHaveBeenCalled();
		expect(screen.getByRole("alert")).toHaveTextContent("Text can't be empty");
	});

	it("refuses an emptied Steps row and reverts the input", async () => {
		const saveDocument = install(graphicsDocument({ graphics: [STEPS] }));
		await mount();
		typeAndBlur(field("Step 2 (Steps list)"), "");
		await settle();
		expect(saveDocument).not.toHaveBeenCalled();
		expect(screen.getByRole("alert")).toHaveTextContent("Text can't be empty");
		expect(field("Step 2 (Steps list)").value).toBe("B");
	});

	it("refuses an emptied Lower third and Follow name, and keeps the name", async () => {
		const saveDocument = install(
			graphicsDocument({
				graphics: [
					graphic("sg_1", "w1", "w2", "lower-third", { name: "Ana", role: "Chef" }),
					graphic("sg_2", "w9", "w10", "follow", { name: "Kostas", tag: "@k" }),
				],
			}),
		);
		await mount();
		for (const [label, value] of [
			["Name (Lower third)", "Ana"],
			["Name (Follow)", "Kostas"],
		]) {
			typeAndBlur(screen.getByRole("textbox", { name: label }), "  ");
			await settle();
			expect(saveDocument).not.toHaveBeenCalled();
			expect((screen.getByRole("textbox", { name: label }) as HTMLInputElement).value).toBe(value);
		}
		expect(screen.getAllByRole("alert").map((el) => el.textContent)).toEqual([
			"Name can't be empty",
			"Name can't be empty",
		]);
		expect(entries().map((e) => e.fields.name)).toEqual(["Ana", "Kostas"]);
	});

	it("still lets a Lower third role be cleared", async () => {
		install(
			graphicsDocument({
				graphics: [graphic("sg_1", "w1", "w2", "lower-third", { name: "Ana", role: "Chef" })],
			}),
		);
		await mount();
		typeAndBlur(screen.getByRole("textbox", { name: "Role (Lower third)" }), "");
		await settle();
		expect(entries()[0].fields.role).toBeUndefined();
	});
});

describe("GraphicsSection: an entry with no time on the ruler", () => {
	it("shows no time button, only the label, and lists it last", async () => {
		// The Title starts at 1.2 s of the source and the clip stops at 1 s: it has no place on the ruler.
		const doc = graphicsDocument({ graphics: [TITLE, PILL] });
		const onlyPillPlays = {
			...doc,
			timeline: {
				...doc.timeline,
				clips: doc.timeline.clips.map((clip) => ({ ...clip, sourceEndSec: 1 })),
			},
		};
		install(onlyPillPlays);
		await mount();
		const rows = screen.getAllByRole("listitem").filter((el) => el.hasAttribute("data-graphic"));
		expect(rows.map((row) => row.getAttribute("data-graphic"))).toEqual(["pill", "title"]);
		expect(within(rows[0]).getByRole("button", { name: /^Go to Pill at / })).toBeInTheDocument();
		expect(within(rows[1]).queryByRole("button", { name: /^Go to / })).toBeNull();
		expect(within(rows[1]).getByText("Title")).toBeInTheDocument();
	});
});

describe("GraphicsSection: refusals and overlaps", () => {
	it("shows a refusal under the input and in a toast, and saves nothing", async () => {
		const saveDocument = install(graphicsDocument({ graphics: [PILL] }));
		await mount();
		vi.mocked(setGraphicFields).mockImplementationOnce(() => {
			throw new GraphicError("The text is not allowed.");
		});
		typeAndBlur(field("Text"), "Other");
		await settle();
		expect(saveDocument).not.toHaveBeenCalled();
		expect(screen.getByRole("alert")).toHaveTextContent("The text is not allowed.");
		expect(toast.error).toHaveBeenCalledTimes(1);
		expect(field("Text").value).toBe("Scale");
	});

	it("notes one overlap for a Pill and a Steps list that sit on one another", async () => {
		const overlapping = graphic("sg_2", "w1", "w5", "steps", {}, [
			{ wordId: "w1", text: "One" },
			{ wordId: "w3", text: "Two" },
		]);
		install(
			graphicsDocument({
				graphics: [graphic("sg_1", "w1", "w2", "pill", { text: "P" }), overlapping],
			}),
		);
		await mount();
		const onSeek = vi.fn();
		cleanup();
		await mount(onSeek);
		const notes = screen.getAllByRole("button", { name: "Go to overlap at 0:00" });
		expect(notes).toHaveLength(1);
		expect(notes[0]).toHaveTextContent("Overlaps another graphic at 0:00");
		fireEvent.click(notes[0]);
		expect(onSeek).toHaveBeenCalledTimes(1);
		expect(onSeek.mock.calls[0][0]).toBeLessThan(1);
	});

	it("shows no overlap note for graphics that do not overlap", async () => {
		install(graphicsDocument({ graphics: [PILL] }));
		await mount();
		expect(screen.queryByText(/^Overlaps another graphic/)).not.toBeInTheDocument();
	});
});
