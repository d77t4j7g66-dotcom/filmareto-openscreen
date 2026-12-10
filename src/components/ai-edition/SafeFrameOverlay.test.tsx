// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import type { AxcutDocument } from "@/lib/ai-edition/schema";
import { usePreviewGuides } from "@/lib/ai-edition/store/previewGuides";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { useTranscriptionStore } from "@/lib/ai-edition/store/transcriptionStore";
import { buildSceneDescription } from "@/native/sceneDescription";
import { CaptionsPane } from "./CaptionsPane";
import { SafeFrameOverlay } from "./SafeFrameOverlay";

vi.mock("@/native", () => ({ nativeBridgeClient: { aiEdition: {} } }));
vi.mock("@/native/client", () => ({ nativeBridgeClient: { aiEdition: {} } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function documentWith(aspectRatio: string): AxcutDocument {
	return {
		schemaVersion: 8,
		project: {
			id: "proj_1",
			title: "Test",
			createdAt: "2026-06-25T10:00:00.000Z",
			updatedAt: "2026-06-25T10:00:00.000Z",
			primaryAssetId: "asset_1",
		},
		assets: [
			{
				id: "asset_1",
				kind: "video",
				label: "recording.mp4",
				originalPath: "/rec.mp4",
				durationSec: 12,
				cameraTrack: null,
			},
		],
		transcript: null,
		transcripts: [],
		timeline: {
			clips: [
				{
					id: "clip_1",
					assetId: "asset_1",
					sourceStartSec: 0,
					sourceEndSec: 12,
					timelineStartSec: 0,
					timelineEndSec: 12,
					wordRefs: [],
					origin: "user",
					reason: "",
				},
			],
			gaps: [],
			trimRanges: [],
			muteRanges: [],
			speedRanges: [],
			captionRanges: [],
		},
		annotations: [],
		zoomRanges: [],
		audioTracks: [],
		legacyEditor: { captions: { enabled: true }, aspectRatio },
	} as unknown as AxcutDocument;
}

function load(aspectRatio: string) {
	const document = documentWith(aspectRatio);
	useProjectStore.setState({
		projectId: document.project.id,
		document,
		status: "ready",
		error: null,
		dirty: false,
	});
	return document;
}

beforeEach(() => {
	usePreviewGuides.setState({ safeFrame: false });
	useTranscriptionStore.getState().reset();
	useProjectStore.getState().clear();
});
afterEach(cleanup);

describe("SafeFrameOverlay", () => {
	it("draws nothing while off", () => {
		render(<SafeFrameOverlay aspectValue={9 / 16} />);
		expect(screen.queryByTestId("safe-frame-overlay")).toBeNull();
	});

	it("draws nothing on a landscape frame", () => {
		usePreviewGuides.setState({ safeFrame: true });
		render(<SafeFrameOverlay aspectValue={16 / 9} />);
		expect(screen.queryByTestId("safe-frame-overlay")).toBeNull();
	});

	it("draws the spec's rectangle on a portrait frame, without taking pointer events", () => {
		usePreviewGuides.setState({ safeFrame: true });
		render(<SafeFrameOverlay aspectValue={9 / 16} />);
		const el = screen.getByTestId("safe-frame-overlay");
		expect(parseFloat(el.style.left)).toBeCloseTo(6.0185, 3);
		expect(parseFloat(el.style.top)).toBeCloseTo(14.0625, 3);
		expect(parseFloat(el.style.width)).toBeCloseTo(80.0926, 3);
		expect(parseFloat(el.style.height)).toBeCloseTo(60.9375, 3);
		expect(el.style.pointerEvents).toBe("none");
	});
});

describe("the safe frame toggle in the captions pane", () => {
	const toggle = () => screen.getByRole("button", { name: "Show safe frame" });

	it("is disabled in 16:9", () => {
		load("16:9");
		render(
			<I18nProvider>
				<CaptionsPane />
			</I18nProvider>,
		);
		expect(toggle()).toBeDisabled();
	});

	it("writes the store and not the document in 9:16", () => {
		const document = load("9:16");
		const saveDocument = vi.fn();
		useProjectStore.setState({ saveDocument } as never);
		render(
			<I18nProvider>
				<CaptionsPane />
			</I18nProvider>,
		);
		expect(toggle()).toBeEnabled();
		expect(toggle()).toHaveAttribute("aria-pressed", "false");
		fireEvent.click(toggle());
		expect(usePreviewGuides.getState().safeFrame).toBe(true);
		expect(toggle()).toHaveAttribute("aria-pressed", "true");
		expect(saveDocument).not.toHaveBeenCalled();
		expect(useProjectStore.getState().document).toBe(document);
	});
});

describe("the scene", () => {
	it("is identical with the toggle on or off (the builder never reads the store)", () => {
		const document = load("9:16");
		const build = () => JSON.stringify(buildSceneDescription(document as never));
		const off = build();
		usePreviewGuides.setState({ safeFrame: true });
		expect(build()).toBe(off);
	});
});
