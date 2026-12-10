// @vitest-environment jsdom
// Customize on a project with a look: every control writes to the look's copy (through the seam),
// the font picker lists only families with Greek, a text field takes a font from this Mac, and a
// slider's reset goes back to the catalog look's value. A project with no look keeps its controls.
// Mounted through the whole pane, like the other pane tests, on a store whose save lands at once.

import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { captionStylePatch, getCaptionSettings } from "@/lib/ai-edition/captions";
import { getStoredCaptionSettings } from "@/lib/ai-edition/captions/settings";
import { builtInLook } from "@/lib/ai-edition/looks/catalog";
import { fixtureDocument } from "@/lib/ai-edition/looks/lookDocument.testutil";
import { FONTS_WITHOUT_GREEK, type Look } from "@/lib/ai-edition/looks/model";
import { withLook } from "@/lib/ai-edition/looks/project";
import { readProjectLook } from "@/lib/ai-edition/looks/read";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { useTranscriptionStore } from "@/lib/ai-edition/store/transcriptionStore";
import { clearHistory } from "@/lib/ai-edition/store/undoStack";
import { contrastRatio, MIN_TEXT_CONTRAST, TEXT_PALETTE } from "@/lib/ai-edition/textContrast";
import { TEXT_FONT_FAMILIES } from "@/lib/textFonts";
import { resetInstalledFontsForTests } from "@/native/hooks/useInstalledFonts";
import { CaptionsPane } from "./CaptionsPane";
import { resetCaptionEditQueue } from "./captions/captionEdits";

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
const PORTRAIT = 9 / 16;

function look(id: string): Look {
	const found = builtInLook(id);
	if (!found) throw new Error(`no built-in look ${id}`);
	return found;
}

/** An own look: a copy of a built-in, under an id of the owner's file. */
const mine = (id = "neon"): Look => ({
	...look(id),
	id: "mine_00000001",
	name: "Mine",
	source: "mine",
});

/** A project on a 9:16 frame, its captions on. */
function project(captions: Record<string, unknown> = {}, aspectRatio = "9:16"): AxcutDocument {
	return fixtureDocument({ captions: { enabled: true, ...captions }, aspectRatio });
}

const looked = (id = "filmareto", aspectRatio = "9:16"): AxcutDocument =>
	withLook(project({}, aspectRatio), look(id));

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

/** Mounts the pane with Customize open: its controls are the subject of every test here. */
async function mount() {
	render(
		<I18nProvider>
			<CaptionsPane />
		</I18nProvider>,
	);
	const details = screen.getByText("Customize").closest("details");
	if (!details) throw new Error("no Customize section");
	details.open = true;
	await settle();
}

const stored = (): AxcutDocument => useProjectStore.getState().document as AxcutDocument;
const lookOfStored = (): Look => {
	const found = readProjectLook(stored());
	if (!found) throw new Error("the project carries no look");
	return found;
};

const macField = (): HTMLInputElement =>
	screen.getByRole("textbox", { name: "Font on this Mac" }) as HTMLInputElement;

/** Types a name into the field of the font on this Mac and presses Enter. */
function typeMacFont(name: string) {
	fireEvent.change(macField(), { target: { value: name } });
	fireEvent.keyDown(macField(), { key: "Enter" });
}

const specimens = (): string[] =>
	within(screen.getByRole("group", { name: "Font" }))
		.getAllByRole("button")
		.map((button) => button.getAttribute("aria-label") ?? "");

const sliderFor = (label: string): HTMLInputElement => {
	const cell = screen.getByText(label).closest("div")?.parentElement;
	const input = cell?.querySelector("input[type=range]");
	if (!(input instanceof HTMLInputElement)) throw new Error(`no slider for "${label}"`);
	return input;
};

const resetButton = (label: string) =>
	screen.queryByRole("button", { name: `Reset to default: ${label}` });

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	for (const mock of Object.values(bridge)) mock.mockReset();
	bridge.list.mockResolvedValue([]);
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

describe("the font on this Mac", () => {
	it("is not offered on a project with no look", async () => {
		install(project());
		await mount();
		expect(screen.queryByRole("textbox", { name: "Font on this Mac" })).not.toBeInTheDocument();
		expect(screen.queryByText("Font on this Mac")).not.toBeInTheDocument();
	});

	it("writes the name typed into the look when Enter is pressed, trimmed, as one undoable save", async () => {
		const before = looked();
		const save = install(before);
		await mount();

		typeMacFont("  CF Asty Std Black  ");
		// The blur that follows Enter finds the name already in the look: no second save.
		fireEvent.blur(macField());
		await settle();

		expect(lookOfStored().subtitle).toMatchObject({
			fontFamily: "CF Asty Std Black",
			// The stand-in and the width travel with the name (a patch cannot carry them).
			fontFallback: "Geologica Black",
			letterEm: 0.7,
		});
		// What the renderer is told is the name as typed, not clamped to a family that ships.
		expect(getCaptionSettings(stored(), PORTRAIT).fontFamily).toBe("CF Asty Std Black");
		// The stored blob keeps its own font: the look is not copied into it.
		expect(getStoredCaptionSettings(stored(), PORTRAIT).fontFamily).not.toBe("CF Asty Std Black");
		expect(macField()).toHaveValue("CF Asty Std Black");
		expect(save).toHaveBeenCalledTimes(1);
		const options = save.mock.calls[0][1] as { history: boolean; historyBase: AxcutDocument };
		expect(options.history).toBe(true);
		expect(options.historyBase).toBe(before);
	});

	it("writes it when the field is left, too", async () => {
		install(looked());
		await mount();
		fireEvent.change(macField(), { target: { value: "CF Asty Std Black" } });
		fireEvent.blur(macField());
		await settle();
		expect(lookOfStored().subtitle.fontFamily).toBe("CF Asty Std Black");
	});

	it("shows the note of the Look block for a name the machine does not have (Review Focus 4)", async () => {
		bridge.queryFontsInstalled.mockImplementation(async (names: string[]) =>
			Object.fromEntries(names.map((name) => [name, name !== "Nope Font"])),
		);
		const save = install(looked());
		await mount();
		expect(screen.queryByText(/isn't available here/)).not.toBeInTheDocument();

		typeMacFont("  Nope Font ");
		const note = await screen.findByText(
			"Nope Font isn't available here. Geologica Black is used instead. Restart the app to check again.",
		);
		// With Customize open the note is in the Look block, above it and outside it.
		expect(note).toBeVisible();
		expect(note.closest("details")).toBeNull();
		// The machine is asked once, with the name as it was written into the look: trimmed.
		expect(bridge.queryFontsInstalled).toHaveBeenCalledTimes(1);
		expect(bridge.queryFontsInstalled).toHaveBeenCalledWith(["Nope Font"]);

		// The same name again, by Enter and by leaving the field, adds no undo step.
		fireEvent.keyDown(macField(), { key: "Enter" });
		fireEvent.blur(macField());
		await settle();
		expect(save).toHaveBeenCalledTimes(1);
		expect(bridge.queryFontsInstalled).toHaveBeenCalledTimes(1);

		// A family that ships ends it: that font is always there.
		fireEvent.click(
			within(screen.getByRole("group", { name: "Font" })).getByRole("button", { name: "Inter" }),
		);
		await settle();
		expect(screen.queryByText(/isn't available here/)).not.toBeInTheDocument();
	});

	it("does nothing for a name that is not a change: the look's own font, or nothing at all", async () => {
		const save = install(looked("filmareto"));
		await mount();
		// A look that ships has no font on this Mac to show.
		expect(macField()).toHaveValue("");

		typeMacFont("Geologica Black");
		typeMacFont("   ");
		fireEvent.blur(macField());
		await settle();
		expect(save).not.toHaveBeenCalled();
		// An empty field says what the look has again.
		expect(macField()).toHaveValue("");
	});

	it("empties the field again when the look's own shipped font is typed, in any case", async () => {
		const save = install(looked("filmareto"));
		await mount();

		typeMacFont("geologica black");
		await settle();
		// The look already has it: nothing is saved, and the field (meant to show a font from the Mac,
		// so empty for a shipped one) does not keep the text.
		expect(save).not.toHaveBeenCalled();
		expect(macField()).toHaveValue("");

		fireEvent.change(macField(), { target: { value: "  GEOLOGICA BLACK " } });
		fireEvent.blur(macField());
		await settle();
		expect(save).not.toHaveBeenCalled();
		expect(macField()).toHaveValue("");
	});

	it("carries no border or fill of its own: the app's one field look and its focus border apply", async () => {
		install(looked());
		await mount();

		// An inline border beats `.field input:focus`, and an inline fill is the one the stylesheet
		// replaced because it cannot be seen against the pane.
		expect(macField().getAttribute("style")).toBeNull();
		expect(macField()).toHaveAttribute("maxlength", "80");
	});

	it("shows the font an own look takes from the Mac, and puts a blank back to it", async () => {
		const own = mine();
		own.subtitle = { ...own.subtitle, fontFamily: "CF Asty Std Black" };
		const save = install(withLook(project(), own));
		await mount();
		expect(macField()).toHaveValue("CF Asty Std Black");

		fireEvent.change(macField(), { target: { value: "  " } });
		fireEvent.blur(macField());
		await settle();
		expect(macField()).toHaveValue("CF Asty Std Black");
		expect(save).not.toHaveBeenCalled();
	});

	it("takes no more than 80 characters", async () => {
		install(looked());
		await mount();
		expect(macField()).toHaveAttribute("maxlength", "80");
	});

	it.each(
		FONTS_WITHOUT_GREEK.flatMap((name) => [
			[name, name] as const,
			[name.toLowerCase(), name] as const,
		]),
	)("refuses %s, which has no Greek letters, and says why", async (typed, family) => {
		const save = install(looked());
		await mount();
		typeMacFont(typed);
		await settle();

		expect(save).not.toHaveBeenCalled();
		expect(lookOfStored().subtitle.fontFamily).toBe("Geologica Black");
		expect(
			screen.getByText(`${family} has no Greek letters, so a look cannot use it.`),
		).toBeVisible();
		// The field goes back to what the look has.
		expect(macField()).toHaveValue("");
	});

	it("writes a family the app ships as the app spells it, whatever the case typed", async () => {
		install(looked("filmareto"));
		await mount();
		typeMacFont("  open sans condensed ");
		await settle();

		// A shipped family: no stand-in to ask the machine about, no width of a font from the Mac.
		expect(lookOfStored().subtitle.fontFamily).toBe("Open Sans Condensed");
		expect(lookOfStored().subtitle).not.toHaveProperty("letterEm");
		expect(bridge.queryFontsInstalled).not.toHaveBeenCalled();
		expect(macField()).toHaveValue("");
	});

	it("takes the refusal away when a name is accepted", async () => {
		install(looked());
		await mount();
		typeMacFont("Lora");
		expect(screen.getByText(/has no Greek letters/)).toBeVisible();
		typeMacFont("CF Asty Std Black");
		await settle();
		expect(screen.queryByText(/has no Greek letters/)).not.toBeInTheDocument();
	});
});

describe("the font specimens", () => {
	it("are the families with Greek on a project with a look, and none of the four without", async () => {
		install(looked());
		await mount();
		const names = specimens();
		expect(names).toContain("Open Sans Condensed");
		for (const family of FONTS_WITHOUT_GREEK) expect(names).not.toContain(family);
		expect(names).toHaveLength(TEXT_FONT_FAMILIES.length - FONTS_WITHOUT_GREEK.length);
	});

	it("are all the families on a project with no look: the four are still there", async () => {
		install(project());
		await mount();
		const names = specimens();
		for (const family of FONTS_WITHOUT_GREEK) expect(names).toContain(family);
		expect(names).toHaveLength(TEXT_FONT_FAMILIES.length);
	});

	it("write the look's font when one is clicked, with no stored font and no stand-in", async () => {
		const save = install(looked());
		await mount();
		fireEvent.click(
			within(screen.getByRole("group", { name: "Font" })).getByRole("button", {
				name: "Open Sans Condensed",
			}),
		);
		await settle();

		expect(lookOfStored().subtitle).toMatchObject({
			fontFamily: "Open Sans Condensed",
			fontFallback: "Geologica Black",
		});
		expect(lookOfStored().subtitle).not.toHaveProperty("letterEm");
		expect(save).toHaveBeenCalledTimes(1);
	});

	it("take the width of a font from the Mac away when one that ships is chosen after it", async () => {
		install(looked());
		await mount();
		typeMacFont("CF Asty Std Black");
		await settle();
		expect(lookOfStored().subtitle.letterEm).toBe(0.7);

		fireEvent.click(
			within(screen.getByRole("group", { name: "Font" })).getByRole("button", { name: "Inter" }),
		);
		await settle();
		expect(lookOfStored().subtitle.fontFamily).toBe("Inter");
		expect(lookOfStored().subtitle).not.toHaveProperty("letterEm");
		expect(getCaptionSettings(stored(), PORTRAIT).letterEm).toBeNull();
	});

	it("add no undo step when the font the look has is clicked again", async () => {
		const save = install(looked("filmareto"));
		await mount();
		fireEvent.click(
			within(screen.getByRole("group", { name: "Font" })).getByRole("button", {
				name: "Geologica Black",
			}),
		);
		await settle();
		expect(save).not.toHaveBeenCalled();
	});
});

describe("the other controls write to the look", () => {
	it("moves the size into subtitle.fontSize, and not into the stored settings", async () => {
		install(looked());
		await mount();
		fireEvent.change(sliderFor("Size"), { target: { value: "60" } });

		expect(lookOfStored().subtitle.fontSize).toBe(60);
		expect(getStoredCaptionSettings(stored(), PORTRAIT).fontSize).not.toBe(60);
		expect(getCaptionSettings(stored(), PORTRAIT).fontSize).toBe(60);
	});

	it("moves Letters per line into lines.maxCharsPerLine and Max words per line into lines.maxWordsPerLine", async () => {
		install(looked());
		await mount();
		fireEvent.change(sliderFor("Letters per line"), { target: { value: "30" } });
		fireEvent.change(sliderFor("Max words per line"), { target: { value: "5" } });

		expect(lookOfStored().lines).toMatchObject({ maxCharsPerLine: 30, maxWordsPerLine: 5 });
	});

	it("moves Distance from bottom at 9:16 into the portrait place, and leaves the landscape one", async () => {
		const before = look("filmareto");
		install(looked());
		await mount();
		fireEvent.change(sliderFor("Distance from bottom"), { target: { value: "40" } });

		const after = lookOfStored();
		expect(after.positions.portrait.insetY).toBe(40);
		expect(after.positions.landscape).toEqual(before.positions.landscape);
	});

	it("moves the plate's opacity into the look once a plate is chosen", async () => {
		install(looked());
		await mount();
		fireEvent.click(screen.getByRole("button", { name: "Dark" }));
		expect(lookOfStored().subtitle.backgroundEnabled).toBe(true);
		fireEvent.change(sliderFor("Opacity"), { target: { value: "80" } });
		expect(lookOfStored().subtitle.backgroundOpacity).toBe(0.8);
	});
});

describe("what a slider's reset returns to", () => {
	/** Moves a slider off its value, then clicks its reset. */
	async function moveThenReset(label: string, to: string) {
		fireEvent.change(sliderFor(label), { target: { value: to } });
		const reset = resetButton(label);
		expect(reset).toBeInTheDocument();
		fireEvent.click(reset as HTMLElement);
		await settle();
	}

	it("is the catalog look's size, not the old default of 48", async () => {
		install(looked("filmareto"));
		await mount();
		await moveThenReset("Size", "60");
		expect(lookOfStored().subtitle.fontSize).toBe(39);
	});

	it("is the catalog look's words per line, not the old default of 7", async () => {
		install(looked("filmareto"));
		await mount();
		await moveThenReset("Max words per line", "5");
		expect(lookOfStored().lines.maxWordsPerLine).toBe(3);
	});

	it("is the catalog look's letters per line", async () => {
		install(looked("filmareto"));
		await mount();
		await moveThenReset("Letters per line", "30");
		expect(lookOfStored().lines.maxCharsPerLine).toBe(22);
	});

	it("is the catalog look's plate opacity", async () => {
		install(looked("filmareto"));
		await mount();
		fireEvent.click(screen.getByRole("button", { name: "Dark" }));
		await moveThenReset("Opacity", "80");
		expect(lookOfStored().subtitle.backgroundOpacity).toBe(0.55);
	});

	it("follows the look the project has: Tutorial's size, not Filmareto's", async () => {
		install(looked("tutorial"));
		await mount();
		await moveThenReset("Size", "60");
		expect(lookOfStored().subtitle.fontSize).toBe(36);
	});

	it("is none for an own look, which has no catalog look to go back to", async () => {
		install(withLook(project(), mine()));
		await mount();
		// The plate's opacity only has a slider once a plate is chosen.
		fireEvent.click(screen.getByRole("button", { name: "Dark" }));
		for (const [label, to] of [
			["Size", "60"],
			["Letters per line", "30"],
			["Max words per line", "5"],
			["Opacity", "80"],
		] as const) {
			fireEvent.change(sliderFor(label), { target: { value: to } });
			expect(resetButton(label)).not.toBeInTheDocument();
		}
	});

	it("is still the old defaults for a project with no look", async () => {
		install(project());
		await mount();
		await moveThenReset("Size", "60");
		expect(getCaptionSettings(stored(), PORTRAIT).fontSize).toBe(48);
		await moveThenReset("Max words per line", "3");
		expect(getCaptionSettings(stored(), PORTRAIT).maxWordsPerLine).toBe(7);
	});
});

describe("the Text color of a look that draws a pill (Plain)", () => {
	/** The colours the Text color row offers, from the aria-label of each swatch. */
	const textColors = (): string[] =>
		within(screen.getByRole("group", { name: "Text color" }))
			.getAllByRole("button")
			.map((button) => /#[0-9a-f]{6}/i.exec(button.getAttribute("aria-label") ?? "")?.[0] ?? "")
			.filter(Boolean);

	it("never offers a colour that does not read on the white pill", async () => {
		install(looked("plain"));
		await mount();
		const offered = textColors();

		expect(offered.length).toBeGreaterThan(0);
		for (const color of offered) {
			expect(contrastRatio(color, "#ffffff"), color).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
		}
		expect(offered).not.toContain("#ffffff");
		expect(offered).toContain("#111111");
	});

	it("keeps an old style's Text color row as it was: the pill of its style is not read", async () => {
		// An old project (no look) whose style draws a pill: its row judges against the block plate
		// alone, so nothing about an old project changes.
		install(project(captionStylePatch("tiktok", PORTRAIT)));
		await mount();
		const drawn = getCaptionSettings(stored(), PORTRAIT);
		expect(drawn.fx?.linePlate).toBeDefined();
		expect(drawn.backgroundEnabled).toBe(false);

		expect(textColors()).toHaveLength(TEXT_PALETTE.length);
	});

	it("still offers the whole palette on a look with no plate and no pill", async () => {
		install(looked("filmareto"));
		await mount();

		expect(textColors()).toHaveLength(TEXT_PALETTE.length);
	});

	it("choosing Dark replaces the pill with a dark block and turns the text white, in one save", async () => {
		const save = install(looked("plain"));
		await mount();
		fireEvent.click(screen.getByRole("button", { name: "Dark" }));
		await settle();

		const drawn = getCaptionSettings(stored(), PORTRAIT);
		expect(drawn.fx?.linePlate).toBeUndefined();
		expect(drawn.backgroundEnabled).toBe(true);
		expect(contrastRatio(drawn.color, drawn.backgroundColor)).toBeGreaterThanOrEqual(
			MIN_TEXT_CONTRAST,
		);
		expect(save).toHaveBeenCalledTimes(1);
		// The row now offers what reads on the dark block, and white is among it.
		for (const color of textColors()) {
			expect(contrastRatio(color, "#000000"), color).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
		}
		expect(textColors()).toContain("#ffffff");
	});

	it("choosing None while the pill is drawn changes nothing", async () => {
		const save = install(looked("plain"));
		await mount();
		fireEvent.click(screen.getByRole("button", { name: "None" }));
		await settle();

		expect(getCaptionSettings(stored(), PORTRAIT).fx?.linePlate).toBeDefined();
		expect(lookOfStored()).toEqual(look("plain"));
		expect(save).not.toHaveBeenCalled();
	});
});
