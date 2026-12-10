// @vitest-environment jsdom
// The Look block of the Captions pane: the five looks and the owner's own as tiles, one click puts
// one on the project (one undo step), the old style a project still has is named and asks for a look,
// a font the machine cannot draw is said next to the tiles, and "Save as my look" keeps the look.
// Mounted through the whole pane, like the other pane tests, on a store whose save lands at once.

import "@testing-library/jest-dom";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { captionStylePatch, getCaptionSettings } from "@/lib/ai-edition/captions";
import { getStoredCaptionSettings } from "@/lib/ai-edition/captions/settings";
import { builtInLook } from "@/lib/ai-edition/looks/catalog";
import { fixtureDocument } from "@/lib/ai-edition/looks/lookDocument.testutil";
import type { Look } from "@/lib/ai-edition/looks/model";
import { withLook } from "@/lib/ai-edition/looks/project";
import { readProjectLook } from "@/lib/ai-edition/looks/read";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { useTranscriptionStore } from "@/lib/ai-edition/store/transcriptionStore";
import { clearHistory } from "@/lib/ai-edition/store/undoStack";
import { resetInstalledFontsForTests } from "@/native/hooks/useInstalledFonts";
import { CaptionsPane } from "../CaptionsPane";
import { resetCaptionEditQueue } from "./captionEdits";

const bridge = vi.hoisted(() => ({
	list: vi.fn(),
	save: vi.fn(),
	delete: vi.fn(),
	queryFontsInstalled: vi.fn(),
}));

vi.mock("@/native", () => ({ nativeBridgeClient: { aiEdition: {}, looks: bridge } }));
vi.mock("@/native/client", () => ({ nativeBridgeClient: { aiEdition: {}, looks: bridge } }));
vi.mock("@/native/compositorViewClient", () => ({
	queryFontsInstalled: bridge.queryFontsInstalled,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const realSave = useProjectStore.getState().saveDocument;

function look(id: string): Look {
	const found = builtInLook(id);
	if (!found) throw new Error(`no built-in look ${id}`);
	return found;
}

/** The own looks file, in memory: what the bridge answers. */
function fakeFile(initial: Look[] = []) {
	let looks = initial;
	bridge.list.mockImplementation(async () => structuredClone(looks));
	bridge.save.mockImplementation(async (saved: Look) => {
		looks = looks.some((other) => other.id === saved.id)
			? looks.map((other) => (other.id === saved.id ? saved : other))
			: [...looks, saved];
		return structuredClone(looks);
	});
	bridge.delete.mockImplementation(async (id: string) => {
		looks = looks.filter((other) => other.id !== id);
		return structuredClone(looks);
	});
}

/** A project on a 9:16 frame. `captions` is the stored blob. */
function project(
	captions: Record<string, unknown> = {},
	extra: Record<string, unknown> = {},
	aspectRatio = "9:16",
): AxcutDocument {
	return fixtureDocument({ captions: { enabled: true, ...captions }, aspectRatio, ...extra });
}

/** The project in the store, and a save that lands at once, as the real one does after its IPC call. */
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

/** Lets every promise the pane is waiting on settle, inside act so React sees the update. */
async function settle() {
	await act(async () => {
		await new Promise((done) => setTimeout(done, 0));
	});
}

async function mount() {
	render(
		<I18nProvider>
			<CaptionsPane />
		</I18nProvider>,
	);
	await settle();
}

const stored = (): AxcutDocument => useProjectStore.getState().document as AxcutDocument;
const tile = (name: string) => screen.getByRole("button", { name });

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	for (const mock of Object.values(bridge)) mock.mockReset();
	fakeFile();
	// The machine answers every font installed unless a test says otherwise.
	bridge.queryFontsInstalled.mockImplementation(async (names: string[]) =>
		Object.fromEntries(names.map((name) => [name, true])),
	);
	resetInstalledFontsForTests();
	resetCaptionEditQueue();
	useTranscriptionStore.getState().reset();
	useProjectStore.getState().clear();
	clearHistory();
	// React reports an update that escaped act() here, and the runner hides the output of a passing
	// test, so the test has to look for it.
	consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	cleanup();
	resetCaptionEditQueue();
	useProjectStore.setState({ saveDocument: realSave });
	expect(consoleError).not.toHaveBeenCalled();
	vi.restoreAllMocks();
});

describe("the tiles", () => {
	it("are the five looks, none pressed on a new project, which is asked to choose one", async () => {
		install(project());
		await mount();
		const names = ["Filmareto", "Plain", "Editorial", "Neon", "Tutorial"];
		for (const name of names) {
			expect(tile(name)).toHaveAttribute("aria-pressed", "false");
		}
		// In the order the catalog lists them.
		const buttons = within(screen.getByRole("group", { name: "Choose a look" })).getAllByRole(
			"button",
		);
		expect(buttons).toHaveLength(names.length);
		buttons.forEach((button, i) => {
			expect(button).toHaveAccessibleName(names[i]);
		});
		expect(screen.getByText("Choose a look")).toBeVisible();
		// A project that never chose a style has no old style to name.
		expect(screen.queryByText(/^Old style/)).not.toBeInTheDocument();
	});

	it("name the old style of a project that was restyled, and still ask for a look", async () => {
		install(project({ ...captionStylePatch("tiktok", 9 / 16) }));
		await mount();
		expect(screen.getByText("Old style: Text box")).toBeVisible();
		expect(screen.getByText("Choose a look")).toBeVisible();
	});

	it("draw a specimen in the look's own font, colour and case, not a picture", async () => {
		install(project());
		await mount();
		const filmareto = tile("Filmareto");
		expect(filmareto.querySelector("img")).toBeNull();
		const specimen = within(filmareto).getByText("your next video");
		expect(specimen).toHaveStyle({ textTransform: "uppercase", color: "#FFFFFF" });
		expect(specimen.style.fontFamily).toContain("Geologica Black");
		// Plain is black letters on a white plate hugging the line.
		const plain = within(tile("Plain")).getByText("your next video");
		expect(plain).toHaveStyle({ color: "#000000", backgroundColor: "#FFFFFF" });
	});

	it("press the look the project has", async () => {
		install(withLook(project(), look("neon")));
		await mount();
		expect(tile("Neon")).toHaveAttribute("aria-pressed", "true");
		expect(tile("Filmareto")).toHaveAttribute("aria-pressed", "false");
		// A project with a look is not asked to choose one.
		expect(screen.queryByText("Choose a look")).not.toBeInTheDocument();
		expect(screen.queryByText(/^Old style/)).not.toBeInTheDocument();
	});
});

// jsdom does no layout, so what keeps the tiles two equal columns is pinned where it is written: the
// grid rule, and the size a specimen is drawn at. `1fr` alone is `minmax(auto, 1fr)`: a nowrap
// specimen wider than its column then widens it (Filmareto's 131 px of "YOUR NEXT VIDEO" in a 121 px
// tile), and the right tile ends past the pane's edge, where its outline is clipped.
describe("the tile layout", () => {
	const css = readFileSync(join(import.meta.dirname, "LooksSection.module.css"), "utf8");
	const ruleOf = (selector: string): string =>
		css.match(new RegExp(`${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

	it("makes two equal columns that a wide specimen cannot widen", () => {
		expect(ruleOf(".group")).toMatch(
			/grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)\s*;/,
		);
	});

	it("keeps a specimen inside its tile: shrinkable, clipped with an ellipsis", () => {
		expect(ruleOf(".specimen")).toMatch(/max-width:\s*100%/);
		expect(ruleOf(".specimen")).toMatch(/text-overflow:\s*ellipsis/);
		expect(ruleOf(".ground")).toMatch(/overflow:\s*hidden/);
	});

	it("draws a specimen at 0.30 of the look's size, so every look fits a tile of a 300 px pane", async () => {
		install(project());
		await mount();
		const size = (name: string) =>
			Number.parseFloat(within(tile(name)).getByText("your next video").style.fontSize);
		// The look's px on a 1080-high frame: 39, 30, 30, 30 and 36.
		expect(size("Filmareto")).toBeCloseTo(11.7, 5);
		expect(size("Plain")).toBeCloseTo(9, 5);
		expect(size("Editorial")).toBeCloseTo(9, 5);
		expect(size("Neon")).toBeCloseTo(9, 5);
		expect(size("Tutorial")).toBeCloseTo(10.8, 5);
	});
});

describe("choosing a look", () => {
	it("puts it on the project, as one save that names the document before as its undo base", async () => {
		const before = project();
		const save = install(before);
		await mount();
		fireEvent.click(tile("Filmareto"));
		await settle();

		expect(readProjectLook(stored())?.id).toBe("filmareto");
		expect(save).toHaveBeenCalledTimes(1);
		const [saved, options] = save.mock.calls[0] as [
			AxcutDocument,
			{ history: boolean; historyBase: AxcutDocument },
		];
		expect(options.history).toBe(true);
		expect(options.historyBase).toBe(before);
		expect("look" in options.historyBase.project).toBe(false);
		expect(readProjectLook(saved)?.id).toBe("filmareto");
		expect(tile("Filmareto")).toHaveAttribute("aria-pressed", "true");
	});

	it("leaves an old project's translation to one undo: the base still has it", async () => {
		// Review Focus 1: an old project showing a French translation.
		const before = project(
			{ ...captionStylePatch("tiktok", 9 / 16), language: "fr" },
			{ captionTranslations: { fr: { label: "Français", byAsset: {} } } },
		);
		const save = install(before);
		await mount();

		expect(screen.getByText("Old style: Text box")).toBeVisible();
		expect(screen.getByText("Choose a look")).toBeVisible();
		expect(screen.getByText(/This video still shows an old translation/)).toBeInTheDocument();

		fireEvent.click(tile("Neon"));
		await settle();

		expect(getCaptionSettings(stored()).language).toBeNull();
		expect(screen.queryByText(/This video still shows an old translation/)).not.toBeInTheDocument();
		expect(screen.queryByText(/^Old style/)).not.toBeInTheDocument();
		// One Cmd+Z puts the old document back: it still has the translation and no look.
		expect(save).toHaveBeenCalledTimes(1);
		const options = save.mock.calls[0][1] as { historyBase: AxcutDocument };
		expect(options.historyBase).toBe(before);
		expect(getStoredCaptionSettings(options.historyBase).language).toBe("fr");
		expect(readProjectLook(options.historyBase)).toBeNull();
	});

	it("names an old style the pane has no name for as customized", async () => {
		install(project({ fontSize: 77 }));
		await mount();
		expect(screen.getByText("Old style (customized)")).toBeVisible();
	});
});

describe("my looks", () => {
	it("saves the look of the project under the name typed, and shows it as a tile", async () => {
		install(withLook(project(), look("filmareto")));
		await mount();
		fireEvent.change(screen.getByRole("textbox", { name: "Name this look" }), {
			target: { value: "  My caption " },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save as my look" }));
		await settle();

		expect(bridge.save).toHaveBeenCalledTimes(1);
		const saved = bridge.save.mock.calls[0][0] as Look;
		expect(saved).toMatchObject({ name: "My caption", source: "mine" });
		expect(saved.subtitle).toEqual(look("filmareto").subtitle);
		expect(screen.getByText("My looks")).toBeVisible();
		expect(tile("My caption")).toHaveAttribute("aria-pressed", "false");
		// The field is empty again, ready for the next name.
		expect(screen.getByRole("textbox", { name: "Name this look" })).toHaveValue("");
	});

	it("lists the owner's looks after the five, each with a delete button that removes it", async () => {
		const mine = { ...look("neon"), id: "mine_00000001", name: "Mine", source: "mine" as const };
		fakeFile([mine]);
		install(withLook(project(), look("filmareto")));
		await mount();

		expect(tile("Mine")).toBeVisible();
		// The group is named by the label above it, so a screen reader says what the tiles are.
		const group = screen.getByRole("group", { name: "My looks" });
		expect(within(group).getByRole("button", { name: "Mine" })).toBeVisible();
		fireEvent.click(screen.getByRole("button", { name: "Delete Mine" }));
		await settle();
		expect(bridge.delete).toHaveBeenCalledWith("mine_00000001");
		expect(screen.queryByRole("button", { name: "Mine" })).not.toBeInTheDocument();
		expect(screen.queryByText("My looks")).not.toBeInTheDocument();
	});

	it("chooses one of the owner's looks like any other", async () => {
		const mine = { ...look("neon"), id: "mine_00000001", name: "Mine", source: "mine" as const };
		fakeFile([mine]);
		install(project());
		await mount();
		fireEvent.click(tile("Mine"));
		await settle();
		expect(readProjectLook(stored())).toMatchObject({ id: "mine_00000001", source: "mine" });
		expect(tile("Mine")).toHaveAttribute("aria-pressed", "true");
	});

	it("cannot save from an old project: the button is off and says to choose a look first", async () => {
		install(project());
		await mount();
		const button = screen.getByRole("button", { name: "Save as my look" });
		expect(button).toBeDisabled();
		expect(button).toHaveAttribute("title", "Choose a look first");
		fireEvent.change(screen.getByRole("textbox", { name: "Name this look" }), {
			target: { value: "Anything" },
		});
		expect(button).toBeDisabled();
		fireEvent.click(button);
		expect(bridge.save).not.toHaveBeenCalled();
	});

	it("waits for a name", async () => {
		install(withLook(project(), look("filmareto")));
		await mount();
		const button = screen.getByRole("button", { name: "Save as my look" });
		expect(button).toBeDisabled();
		expect(button).not.toHaveAttribute("title");
		fireEvent.change(screen.getByRole("textbox", { name: "Name this look" }), {
			target: { value: "A" },
		});
		expect(button).toBeEnabled();
		fireEvent.change(screen.getByRole("textbox", { name: "Name this look" }), {
			target: { value: "   " },
		});
		expect(button).toBeDisabled();
	});

	it("says so when the save fails", async () => {
		bridge.save.mockRejectedValue(new Error("disk full"));
		install(withLook(project(), look("filmareto")));
		await mount();
		expect(screen.queryByText("Could not save the look.")).not.toBeInTheDocument();
		fireEvent.change(screen.getByRole("textbox", { name: "Name this look" }), {
			target: { value: "Mine" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save as my look" }));
		await settle();
		expect(screen.getByText("Could not save the look.")).toBeVisible();
	});

	it("never saves under the name of a look that ships: it adds a number", async () => {
		install(withLook(project(), look("plain")));
		await mount();
		fireEvent.change(screen.getByRole("textbox", { name: "Name this look" }), {
			target: { value: "Filmareto" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save as my look" }));
		await settle();
		expect((bridge.save.mock.calls[0][0] as Look).name).toBe("Filmareto 2");
		expect(tile("Filmareto 2")).toBeVisible();
		// And the five are still five, by name.
		expect(screen.getAllByRole("button", { name: "Filmareto" })).toHaveLength(1);
	});
});

describe("a font the machine cannot draw (Review Focus 4)", () => {
	const mac = (): Look => {
		const own = look("filmareto");
		return {
			...own,
			id: "mine_00000002",
			name: "Asty",
			source: "mine",
			subtitle: { ...own.subtitle, fontFamily: "CF Asty Std Black" },
		};
	};

	it("is said beside the tiles, with the Customize section closed, and the fallback named", async () => {
		bridge.queryFontsInstalled.mockImplementation(async (names: string[]) =>
			Object.fromEntries(names.map((name) => [name, name !== "CF Asty Std Black"])),
		);
		install(withLook(project(), mac()));
		await mount();
		const note = await screen.findByText(
			"CF Asty Std Black isn't available here. Geologica Black is used instead. Restart the app to check again.",
		);
		// `toBeVisible` is false for anything inside a closed <details>.
		expect(note).toBeVisible();
		expect(note.closest("details")).toBeNull();
		// Asked once, through the machine's question, and only for that name.
		expect(bridge.queryFontsInstalled).toHaveBeenCalledTimes(1);
		expect(bridge.queryFontsInstalled).toHaveBeenCalledWith(["CF Asty Std Black"]);
	});

	it("is not said when the machine has the font", async () => {
		install(withLook(project(), mac()));
		await mount();
		await waitFor(() => expect(bridge.queryFontsInstalled).toHaveBeenCalledTimes(1));
		await settle();
		expect(screen.queryByText(/isn't available here/)).not.toBeInTheDocument();
	});

	it("is not said for a look that ships, and the machine is never asked about its fonts", async () => {
		install(withLook(project(), look("neon")));
		await mount();
		await settle();
		expect(screen.queryByText(/isn't available here/)).not.toBeInTheDocument();
		expect(bridge.queryFontsInstalled).not.toHaveBeenCalled();
	});

	it("is not said on an old project, which has no look to name a font", async () => {
		install(project({ fontFamily: "Lora" }));
		await mount();
		await settle();
		expect(screen.queryByText(/isn't available here/)).not.toBeInTheDocument();
		expect(bridge.queryFontsInstalled).not.toHaveBeenCalled();
	});
});

describe("the Position controls read the look as stored, not as the renderer is told", () => {
	/** Plain at 9:16 with its Position at the least a portrait Position may be. */
	const lowPlain = (anchorH: "center" | "left" = "center", insetX = 3): Look => {
		const plain = look("plain");
		return {
			...plain,
			positions: {
				...plain.positions,
				portrait: { ...plain.positions.portrait, insetY: 25, anchorH, insetX },
			},
		};
	};

	const sliderFor = (label: string): HTMLInputElement => {
		const cell = screen.getByText(label).closest("div")?.parentElement;
		const input = cell?.querySelector("input[type=range]");
		if (!(input instanceof HTMLInputElement)) throw new Error(`no slider for "${label}"`);
		return input;
	};

	it("shows 25 where the renderer draws 26.06, and a portrait range of 25 to 50", async () => {
		install(withLook(project(), lowPlain()));
		// What the renderer is told is raised to keep the pill inside the frame: not what is stored.
		expect(getCaptionSettings(stored(), 9 / 16).insetY).toBeCloseTo(26.06, 2);
		await mount();
		const slider = sliderFor("Distance from bottom");
		expect(slider).toHaveValue("25");
		expect(slider).toHaveAttribute("min", "25");
		expect(slider).toHaveAttribute("max", "50");
	});

	it("shows a left margin of 3 where the renderer draws 6.02", async () => {
		install(withLook(project(), lowPlain("left", 3)));
		expect(getCaptionSettings(stored(), 9 / 16).insetX).toBeCloseTo(6.02, 2);
		await mount();
		expect(sliderFor("Distance from left")).toHaveValue("3");
	});

	it("has a landscape range of 0 to 50", async () => {
		install(withLook(project({}, {}, "16:9"), look("plain")));
		await mount();
		const slider = sliderFor("Distance from bottom");
		expect(slider).toHaveValue("1.5");
		expect(slider).toHaveAttribute("min", "0");
		expect(slider).toHaveAttribute("max", "50");
	});

	it("resets a Position to the look's own place, not to the edge of a tall frame", async () => {
		const plain = look("plain");
		install(
			withLook(project(), {
				...plain,
				positions: {
					...plain.positions,
					portrait: { ...plain.positions.portrait, insetY: 30 },
				},
			}),
		);
		await mount();
		fireEvent.click(screen.getByRole("button", { name: "Reset to default: Distance from bottom" }));
		await settle();
		expect(readProjectLook(stored())?.positions.portrait.insetY).toBe(37.5);
	});

	it("has no reset for the Position of an own look, which has no place to go back to", async () => {
		const mine = { ...look("plain"), id: "mine_00000003", name: "Mine", source: "mine" as const };
		install(withLook(project(), mine));
		await mount();
		expect(
			screen.queryByRole("button", { name: /^Reset to default: Distance from bottom/ }),
		).not.toBeInTheDocument();
	});

	it("keeps the old range and values for a project with no look", async () => {
		install(project({ insetY: 12 }));
		await mount();
		const slider = sliderFor("Distance from bottom");
		expect(slider).toHaveValue("12");
		expect(slider).toHaveAttribute("min", "0");
	});
});

describe("the rest of the pane", () => {
	it("has no group tabs, no template name field and no picture of an old style", async () => {
		install(project());
		await mount();
		expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
		expect(screen.queryAllByRole("tab")).toHaveLength(0);
		expect(screen.queryByText("Metal")).not.toBeInTheDocument();
		expect(screen.queryByText("Word jumps")).not.toBeInTheDocument();
		// The only text field of the block is the look's name.
		expect(screen.getAllByRole("textbox", { name: "Name this look" })).toHaveLength(1);
		expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
		expect(document.querySelector('img[src*="caption-styles"]')).toBeNull();
	});

	it("keeps the Claude read button and the emoji and avoid-face toggles under the looks", async () => {
		install(withLook(project(), look("filmareto")));
		await mount();
		const read = screen.getByRole("button", { name: "Let Claude read the captions" });
		const emoji = screen.getByRole("button", { name: "Emoji Claude picked" });
		const face = screen.getByRole("button", { name: "Stay off the mouth when zoomed" });
		const save = screen.getByRole("button", { name: "Save as my look" });
		for (const later of [read, emoji, face]) {
			expect(save.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		}
	});

	it("labels the block Look", async () => {
		install(project());
		await mount();
		expect(screen.getByText("Look")).toBeVisible();
	});
});

describe("apply look to graphics", () => {
	const annotation = (id: string, over: Record<string, unknown> = {}) => ({
		id,
		startMs: 0,
		endMs: 2000,
		type: "text",
		content: "Hello",
		space: "frame",
		position: { x: 40, y: 45 },
		size: { width: 20, height: 10 },
		style: {
			color: "#ffffff",
			backgroundColor: "transparent",
			fontSize: 32,
			fontFamily: "Inter",
			fontWeight: "bold",
			fontStyle: "normal",
			textDecoration: "none",
			textAlign: "center",
			textAnimation: "none",
		},
		zIndex: 1,
		...over,
	});
	const withGraphics = (...annotations: Record<string, unknown>[]) => {
		const doc = withLook(project(), look("filmareto"));
		return { ...doc, annotations } as unknown as AxcutDocument;
	};

	it("is a button when the project has a look, and absent without one", async () => {
		install(project());
		await mount();
		expect(
			screen.queryByRole("button", { name: "Apply look to graphics" }),
		).not.toBeInTheDocument();
		cleanup();
		install(withLook(project(), look("filmareto")));
		await mount();
		expect(screen.getByRole("button", { name: "Apply look to graphics" })).toBeVisible();
		expect(
			screen.getByText(
				"Dress the titles, PiPs, arrows and keycaps already on the timeline with this look.",
			),
		).toBeVisible();
	});

	it("reaches the editor, saves once and says how many graphics took the look", async () => {
		const saveDocument = install(withGraphics(annotation("t1"), annotation("t2")));
		await mount();
		fireEvent.click(screen.getByRole("button", { name: "Apply look to graphics" }));
		await settle();
		expect(saveDocument).toHaveBeenCalledTimes(1);
		expect(toast.success).toHaveBeenCalledWith("Applied the look to 2 graphics", undefined);
	});

	it("uses the singular for one graphic and names the older keycaps it left", async () => {
		install(
			withGraphics(
				annotation("t1"),
				annotation("k0", { type: "image", content: "data:old", annotationSource: "keycap" }),
				annotation("k00", { type: "image", content: "data:old", annotationSource: "keycap" }),
			),
		);
		await mount();
		fireEvent.click(screen.getByRole("button", { name: "Apply look to graphics" }));
		await settle();
		expect(toast.success).toHaveBeenCalledWith("Applied the look to 1 graphic", {
			description: "2 older keycaps were left as they are",
		});
	});
});
