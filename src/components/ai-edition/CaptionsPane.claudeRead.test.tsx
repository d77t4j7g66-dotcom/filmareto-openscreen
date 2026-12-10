// @vitest-environment jsdom
// "Let Claude read the captions" feeds the emphasis suggestions of a project with a look, in the same
// save: suggestions only (nothing kept, nothing drawn), and none for a project with no look.

import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { emphasisDocument } from "@/lib/ai-edition/captions/emphasis/emphasisDocument.testutil";
import { readEmphasis } from "@/lib/ai-edition/captions/emphasis/model";
import { suggestCaptionEmphasis } from "@/lib/ai-edition/captions/emphasis/ops";
import { drawnEmphasis } from "@/lib/ai-edition/captions/emphasis/resolve";
import { getCaptionInsights } from "@/lib/ai-edition/captions/insights";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { useTranscriptionStore } from "@/lib/ai-edition/store/transcriptionStore";
import { clearHistory } from "@/lib/ai-edition/store/undoStack";
import { CaptionsPane } from "./CaptionsPane";
import { resetCaptionEditQueue } from "./captions/captionEdits";

const bridge = vi.hoisted(() => ({
	readCaptions: vi.fn(),
	checkSpelling: vi.fn(),
}));

vi.mock("@/native", () => ({ nativeBridgeClient: { aiEdition: bridge } }));
vi.mock("@/native/client", () => ({ nativeBridgeClient: { aiEdition: bridge } }));
vi.mock("@/lib/ai-edition/captions/emphasis/ops", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/ai-edition/captions/emphasis/ops")>();
	return { ...actual, suggestCaptionEmphasis: vi.fn(actual.suggestCaptionEmphasis) };
});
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

async function read() {
	render(
		<I18nProvider>
			<CaptionsPane />
		</I18nProvider>,
	);
	await settle();
	fireEvent.click(screen.getByRole("button", { name: "Let Claude read the captions" }));
	await settle();
}

const stored = () => useProjectStore.getState().document as AxcutDocument;
const allEntries = () => stored().transcripts.flatMap((transcript) => readEmphasis(transcript));

beforeEach(() => {
	bridge.readCaptions.mockReset();
	bridge.checkSpelling.mockReset();
	bridge.checkSpelling.mockResolvedValue({});
	bridge.readCaptions.mockResolvedValue({ success: true, keys: [800], emoji: {}, fixes: [] });
	resetCaptionEditQueue();
	useTranscriptionStore.getState().reset();
	useProjectStore.getState().clear();
	clearHistory();
});

afterEach(() => {
	cleanup();
	resetCaptionEditQueue();
	useProjectStore.setState({ saveDocument: realSave });
	vi.restoreAllMocks();
});

describe("Let Claude read the captions", () => {
	it("stores suggestions on a project with a look, none kept and none drawn", async () => {
		const saveDocument = install(emphasisDocument());
		await read();
		expect(bridge.readCaptions).toHaveBeenCalled();
		expect(saveDocument).toHaveBeenCalledTimes(1);
		expect(saveDocument.mock.calls[0]?.[1]).toMatchObject({ history: true });
		const entries = allEntries();
		expect(entries.length).toBeGreaterThan(0);
		expect(entries.every((entry) => entry.suggested)).toBe(true);
		expect(drawnEmphasis(stored()).size).toBe(0);
		// The key at 800 ms is w3 ("πρώτο"): it is suggested, with the number and the closing word.
		expect(entries.map((e) => [e.fromWordId, e.toWordId, e.kind])).toEqual([
			["w3", "w3", "wide"],
			["w10", "w11", "counter"],
			["w13", "w13", "wide"],
		]);
		expect(getCaptionInsights(stored()).asset_1?.keys).toEqual([800]);
	});

	it("stores none on a project with no look", async () => {
		install(emphasisDocument({ look: null }));
		await read();
		expect(bridge.readCaptions).toHaveBeenCalled();
		expect(allEntries()).toEqual([]);
	});

	it("still saves what Claude read when the suggestions throw", async () => {
		vi.mocked(suggestCaptionEmphasis).mockImplementationOnce(() => {
			throw new Error("boom");
		});
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const saveDocument = install(emphasisDocument());
		await read();
		expect(saveDocument).toHaveBeenCalledTimes(1);
		expect(allEntries()).toEqual([]);
		expect(JSON.stringify(getCaptionInsights(stored()))).toContain("800");
		expect(warn).toHaveBeenCalled();
	});
});

describe("Claude signed out", () => {
	it("says so, offers the sign-in, and clears once signed in", async () => {
		const claudeSignIn = vi.fn();
		const claudeStatus = vi.fn(async () => ({ installed: true, signedIn: true, plan: "max" }));
		const api = window as unknown as { electronAPI?: Record<string, unknown> };
		const before = api.electronAPI;
		api.electronAPI = { ...before, claudeSignIn, claudeStatus };
		try {
			bridge.readCaptions.mockResolvedValue({
				success: false,
				keys: [],
				emoji: {},
				fixes: [],
				error: "Claude is not signed in on this Mac, or its sign-in expired.",
				signedOut: true,
			});
			const saveDocument = install(emphasisDocument());
			await read();
			expect(saveDocument).not.toHaveBeenCalled();
			fireEvent.click(screen.getByRole("button", { name: "Sign in to Claude" }));
			expect(claudeSignIn).toHaveBeenCalledTimes(1);
			// Back from the browser, signed in: the note and the button go.
			await act(async () => {
				window.dispatchEvent(new Event("focus"));
				await new Promise((done) => setTimeout(done, 0));
			});
			expect(claudeStatus).toHaveBeenCalled();
			expect(screen.queryByRole("button", { name: "Sign in to Claude" })).toBeNull();
		} finally {
			api.electronAPI = before;
		}
	});

	it("offers no sign-in for any other failure", async () => {
		bridge.readCaptions.mockResolvedValue({
			success: false,
			keys: [],
			emoji: {},
			fixes: [],
			error: "Claude is busy right now. Try again in a moment.",
		});
		install(emphasisDocument());
		await read();
		expect(
			screen.getByText("Claude is busy right now. Try again in a moment."),
		).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Sign in to Claude" })).toBeNull();
	});
});
