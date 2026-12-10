// @vitest-environment jsdom
// The larger Whisper model switch inside the captions pane: right under the script box, above the
// "Show captions" row, reading the stored choice through the bridge, and absent where the pane has
// no project to caption.

import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { type AxcutDocument, createEmptyDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { useTranscriptionStore } from "@/lib/ai-edition/store/transcriptionStore";
import { clearHistory } from "@/lib/ai-edition/store/undoStack";
import { CaptionsPane } from "./CaptionsPane";

vi.mock("@/native", () => ({
	nativeBridgeClient: { aiEdition: { checkSpelling: vi.fn(async () => ({})) } },
}));
vi.mock("@/native/client", () => ({
	nativeBridgeClient: { aiEdition: { checkSpelling: vi.fn(async () => ({})) } },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

type Size = "small" | "medium";
type Api = Partial<{
	getTranscriptionModel: () => Promise<Size>;
	setTranscriptionModel: (size: Size) => Promise<Size>;
}>;
const install = (api: Api | undefined) => {
	(window as unknown as { electronAPI?: Api }).electronAPI = api;
};

const LABEL = "Larger model (540 MB, slower)";

function docOf(): AxcutDocument {
	const base = createEmptyDocument({ projectId: "p1", title: "Model" });
	const words = ["Καλημέρα", "σας"].map((text, i) => ({
		id: `w${i + 1}`,
		segmentId: "s1",
		text,
		startSec: i * 0.4,
		endSec: i * 0.4 + 0.4,
	}));
	return {
		...base,
		transcripts: [
			{
				assetId: "recA",
				language: "el",
				segments: [
					{
						id: "s1",
						kind: "speech" as const,
						startSec: 0,
						endSec: 0.8,
						text: "Καλημέρα σας",
						wordIds: words.map((w) => w.id),
					},
				],
				words,
			},
		],
		timeline: {
			...base.timeline,
			clips: [
				{
					id: "clip_recA",
					assetId: "recA",
					sourceStartSec: 0,
					sourceEndSec: 6,
					timelineStartSec: 0,
					timelineEndSec: 6,
					wordRefs: [],
					origin: "user" as const,
					reason: "",
				},
			],
		},
		legacyEditor: { captions: { enabled: true, lineRules: "plugin" } },
	} as unknown as AxcutDocument;
}

function mount() {
	useProjectStore.setState({
		projectId: "p1",
		document: docOf(),
		status: "ready",
	});
	return render(
		<I18nProvider>
			<CaptionsPane />
		</I18nProvider>,
	);
}

beforeEach(() => {
	useTranscriptionStore.getState().reset();
	useProjectStore.getState().clear();
	clearHistory();
});

afterEach(() => {
	cleanup();
	install(undefined);
	vi.restoreAllMocks();
});

describe("the larger model switch in the captions pane", () => {
	it("sits right under the script box, above the Show captions row", () => {
		install({ getTranscriptionModel: async () => "small" });
		mount();
		const script = screen.getByRole("button", { name: "Script or key words" });
		const model = screen.getByRole("button", { name: LABEL });
		const show = screen.getByText("Show captions");
		expect(script.compareDocumentPosition(model) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(model.compareDocumentPosition(show) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(screen.getAllByRole("button", { name: LABEL })).toHaveLength(1);
	});

	it("shows the stored choice and writes the new one on click", async () => {
		const set = vi.fn(async (size: Size) => size);
		install({ getTranscriptionModel: async () => "medium", setTranscriptionModel: set });
		mount();
		await act(async () => undefined);
		const model = screen.getByRole("button", { name: LABEL });
		expect(model).toHaveAttribute("aria-pressed", "true");

		fireEvent.click(model);
		await act(async () => undefined);
		expect(set).toHaveBeenCalledWith("small");
		expect(screen.getByRole("button", { name: LABEL })).toHaveAttribute("aria-pressed", "false");
	});

	it("stays off without a bridge", async () => {
		install(undefined);
		mount();
		await act(async () => undefined);
		expect(screen.getByRole("button", { name: LABEL })).toHaveAttribute("aria-pressed", "false");
	});

	it("does not appear in a pane with no project", () => {
		install({ getTranscriptionModel: async () => "medium" });
		render(
			<I18nProvider>
				<CaptionsPane />
			</I18nProvider>,
		);
		expect(screen.queryByRole("button", { name: LABEL })).not.toBeInTheDocument();
		expect(
			screen.queryByText("Hears Greek much better. Applies the next time you transcribe."),
		).not.toBeInTheDocument();
	});
});
