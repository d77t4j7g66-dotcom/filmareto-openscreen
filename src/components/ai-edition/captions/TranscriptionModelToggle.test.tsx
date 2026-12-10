// @vitest-environment jsdom
// The switch for the larger Whisper model, under the script box. It shows the choice the main
// process stores (`transcriptionModel`), writes a new one when clicked, and goes on working (off)
// where there is no main process to ask: the browser build, and the tests.

import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { TranscriptionModelToggle } from "./TranscriptionModelToggle";

type Size = "small" | "medium";
type Api = Partial<{
	getTranscriptionModel: () => Promise<Size>;
	setTranscriptionModel: (size: Size) => Promise<Size>;
}>;

const LABEL = "Larger model (540 MB, slower)";
const HINT = "Hears Greek much better. Applies the next time you transcribe.";

function install(api: Api | undefined) {
	(window as unknown as { electronAPI?: Api }).electronAPI = api;
}

function mount() {
	return render(
		<I18nProvider>
			<TranscriptionModelToggle />
		</I18nProvider>,
	);
}

const toggle = () => screen.getByRole("button", { name: LABEL });

/** Lets the stored value come back from the (fake) main process. */
const settle = () => act(async () => undefined);

afterEach(() => {
	cleanup();
	install(undefined);
	vi.restoreAllMocks();
});

describe("the larger model switch", () => {
	it("names the switch and says when the choice applies", () => {
		install({ getTranscriptionModel: async () => "small" });
		mount();
		expect(toggle()).toBeInTheDocument();
		expect(screen.getByText(LABEL)).toBeInTheDocument();
		expect(screen.getByText(HINT)).toBeInTheDocument();
	});

	it("shows the stored choice: on for medium, off for small", async () => {
		install({ getTranscriptionModel: async () => "medium" });
		mount();
		await settle();
		expect(toggle()).toHaveAttribute("aria-pressed", "true");
		cleanup();

		install({ getTranscriptionModel: async () => "small" });
		mount();
		await settle();
		expect(toggle()).toHaveAttribute("aria-pressed", "false");
	});

	it("writes medium when turned on and small when turned off, and shows what was stored", async () => {
		const set = vi.fn(async (size: Size) => size);
		install({ getTranscriptionModel: async () => "small", setTranscriptionModel: set });
		mount();
		await settle();

		fireEvent.click(toggle());
		await settle();
		expect(set).toHaveBeenLastCalledWith("medium");
		expect(toggle()).toHaveAttribute("aria-pressed", "true");

		fireEvent.click(toggle());
		await settle();
		expect(set).toHaveBeenLastCalledWith("small");
		expect(toggle()).toHaveAttribute("aria-pressed", "false");
		expect(set).toHaveBeenCalledTimes(2);
	});

	it("shows the value the main process answers with, not the one that was asked for", async () => {
		install({
			getTranscriptionModel: async () => "small",
			setTranscriptionModel: async () => "small",
		});
		mount();
		await settle();
		fireEvent.click(toggle());
		await settle();
		expect(toggle()).toHaveAttribute("aria-pressed", "false");
	});

	it("keeps the stored choice on screen when the write fails", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => undefined);
		install({
			getTranscriptionModel: async () => "medium",
			setTranscriptionModel: async () => {
				throw new Error("disk full");
			},
		});
		mount();
		await settle();
		fireEvent.click(toggle());
		await settle();
		expect(toggle()).toHaveAttribute("aria-pressed", "true");
	});

	it("stays off when the stored value cannot be read", async () => {
		install({
			getTranscriptionModel: async () => {
				throw new Error("no handler");
			},
			setTranscriptionModel: async (size) => size,
		});
		mount();
		await settle();
		expect(toggle()).toHaveAttribute("aria-pressed", "false");
	});

	it.each([
		["no main process (the browser build, the tests)", undefined],
		["a bridge that does not carry the choice", {}],
	])("stays off, and cannot be turned on, with %s", async (_label, api) => {
		install(api);
		mount();
		await settle();
		expect(toggle()).toHaveAttribute("aria-pressed", "false");
		expect(toggle()).toBeDisabled();
		fireEvent.click(toggle());
		await settle();
		expect(toggle()).toHaveAttribute("aria-pressed", "false");
	});
});
