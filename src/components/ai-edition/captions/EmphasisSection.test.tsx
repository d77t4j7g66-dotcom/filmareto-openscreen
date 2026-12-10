// @vitest-environment jsdom
// The Emphasis block of the Captions pane: suggest, keep and clear (one undo step each), and the
// look's kinds and color in Customize (one order: the look's own; a kind off leaves its entries).

import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import {
	EMPHASIS_ASSET_ID,
	emphasisDocument,
	entry,
} from "@/lib/ai-edition/captions/emphasis/emphasisDocument.testutil";
import { readEmphasis } from "@/lib/ai-edition/captions/emphasis/model";
import { EMPHASIS_KINDS } from "@/lib/ai-edition/looks/model";
import { readProjectLook } from "@/lib/ai-edition/looks/read";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { clearHistory } from "@/lib/ai-edition/store/undoStack";
import { resetCaptionEditQueue } from "./captionEdits";
import { EmphasisCustomize, EmphasisSection } from "./EmphasisSection";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const realSave = useProjectStore.getState().saveDocument;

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

async function mount(ui: "section" | "customize") {
	render(
		<I18nProvider>{ui === "section" ? <EmphasisSection /> : <EmphasisCustomize />}</I18nProvider>,
	);
	await settle();
}

const stored = () => useProjectStore.getState().document as AxcutDocument;
const entriesOf = () => {
	const transcript = stored().transcripts.find((t) => t.assetId === EMPHASIS_ASSET_ID);
	return transcript ? readEmphasis(transcript) : [];
};
const button = (name: string) => screen.getByRole("button", { name });
const kindsOf = () => readProjectLook(stored())?.emphasis.kinds;
const pressed = (name: string) => button(name).getAttribute("aria-pressed");

beforeEach(() => {
	resetCaptionEditQueue();
	useProjectStore.getState().clear();
	clearHistory();
});

afterEach(() => {
	cleanup();
	resetCaptionEditQueue();
	useProjectStore.setState({ saveDocument: realSave });
	vi.restoreAllMocks();
});

describe("EmphasisSection", () => {
	it("says to choose a look when there is none, with no button", async () => {
		install(emphasisDocument({ look: null }));
		await mount("section");
		expect(screen.getByText("Choose a look to add emphasis.")).toBeInTheDocument();
		expect(screen.queryAllByRole("button")).toHaveLength(0);
	});

	it("says a look with no kinds has no emphasis", async () => {
		install(emphasisDocument({ look: "plain" }));
		await mount("section");
		expect(
			screen.getByText("This look has no emphasis. Turn kinds on in Customize."),
		).toBeInTheDocument();
		expect(screen.queryAllByRole("button")).toHaveLength(0);
	});

	it("suggests, keeps and clears, one undo step each", async () => {
		const saveDocument = install(emphasisDocument());
		await mount("section");
		expect(screen.queryByRole("button", { name: "Keep all" })).not.toBeInTheDocument();

		fireEvent.click(button("Suggest emphasis"));
		await settle();
		expect(saveDocument).toHaveBeenCalledTimes(1);
		expect(saveDocument.mock.calls[0]?.[1]).toMatchObject({ history: true });
		expect(entriesOf().map((e) => [e.fromWordId, e.toWordId, e.suggested])).toEqual([
			["w8", "w8", true],
			["w10", "w11", true],
			["w13", "w13", true],
		]);
		expect(screen.getByText("3 suggestions")).toBeInTheDocument();

		fireEvent.click(button("Keep all"));
		await settle();
		expect(saveDocument).toHaveBeenCalledTimes(2);
		expect(entriesOf().every((e) => !e.suggested)).toBe(true);
		expect(entriesOf()).toHaveLength(3);
		expect(screen.queryByText("3 suggestions")).not.toBeInTheDocument();
	});

	it("clears the suggestions and keeps the kept entries", async () => {
		install(
			emphasisDocument({
				entries: [
					entry("emph_1", "w3", "w3", "wide"),
					entry("emph_2", "w8", "w8", "box", { suggested: true }),
				],
			}),
		);
		await mount("section");
		expect(screen.getByText("1 suggestion")).toBeInTheDocument();
		fireEvent.click(button("Clear suggestions"));
		await settle();
		expect(entriesOf().map((e) => e.id)).toEqual(["emph_1"]);
	});
});

describe("EmphasisCustomize", () => {
	it("renders nothing for a project with no look", async () => {
		install(emphasisDocument({ look: null }));
		await mount("customize");
		expect(screen.queryAllByRole("button")).toHaveLength(0);
	});

	it("shows the look's kinds on and the others off", async () => {
		install(emphasisDocument());
		await mount("customize");
		for (const name of ["Wide", "Box", "Counter"]) expect(pressed(name)).toBe("true");
		for (const name of ["Capitals", "Serif word", "Key word in line", "Invert"])
			expect(pressed(name)).toBe("false");
	});

	it("appends a kind that is turned on and removes one turned off, with no reordering", async () => {
		install(emphasisDocument());
		await mount("customize");
		fireEvent.click(button("Capitals"));
		await settle();
		expect(kindsOf()).toEqual(["wide", "box", "counter", "capitals"]);
		fireEvent.click(button("Box"));
		await settle();
		expect(kindsOf()).toEqual(["wide", "counter", "capitals"]);
	});

	it("keeps Editorial's own order after a toggle", async () => {
		install(emphasisDocument({ look: "editorial" }));
		await mount("customize");
		fireEvent.click(button("Wide"));
		await settle();
		expect(kindsOf()).toEqual(["key-word", "serif-word", "counter", "wide"]);
		fireEvent.click(button("Wide"));
		await settle();
		expect(kindsOf()).toEqual(["key-word", "serif-word", "counter"]);
	});

	it("writes a pack in the pack's own order", async () => {
		install(emphasisDocument());
		await mount("customize");
		expect(pressed("Calm")).toBe("false");
		fireEvent.click(button("Calm"));
		await settle();
		expect(pressed("Calm")).toBe("true");
		expect(pressed("Strong")).toBe("false");
		expect(kindsOf()).toEqual(["key-word", "serif-word", "counter"]);
		fireEvent.click(button("All kinds"));
		await settle();
		expect(kindsOf()).toEqual([...EMPHASIS_KINDS]);
		fireEvent.click(button("Strong"));
		await settle();
		expect(kindsOf()).toEqual(["wide", "capitals", "box", "counter", "invert"]);
	});

	it("keeps a kept entry in the transcript when its kind is closed", async () => {
		install(emphasisDocument({ entries: [entry("emph_1", "w3", "w4", "box")] }));
		await mount("customize");
		fireEvent.click(button("Box"));
		await settle();
		expect(kindsOf()).not.toContain("box");
		expect(entriesOf().map((e) => [e.id, e.kind])).toEqual([["emph_1", "box"]]);
	});

	it("writes the color and the box fill once, on commit", async () => {
		const saveDocument = install(emphasisDocument());
		await mount("customize");
		const before = readProjectLook(stored());
		expect(before?.emphasis.box.fill.toLowerCase()).toBe(before?.emphasis.color.toLowerCase());
		const swatches = screen
			.getAllByRole("button")
			.filter((b) => b.getAttribute("aria-label")?.startsWith("Set color"));
		const target = swatches.find((b) => b.getAttribute("aria-pressed") === "false");
		expect(target).toBeDefined();
		fireEvent.click(target as HTMLElement);
		await settle();
		const after = readProjectLook(stored());
		expect(saveDocument).toHaveBeenCalledTimes(1);
		expect(after?.emphasis.color).not.toBe(before?.emphasis.color);
		expect(after?.emphasis.box.fill).toBe(after?.emphasis.color);
	});
});
