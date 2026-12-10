// @vitest-environment jsdom
// The raw video of a take, shown small (the Media tab, a scene's take): a take that is its own
// camera may be turned, and its thumbnail is the turned picture.

import "@testing-library/jest-dom";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/contexts/I18nContext", () => ({
	useI18n: () => ({ locale: "en", setLocale: vi.fn() }),
	useScopedT: () => (key: string, vars?: Record<string, unknown>) =>
		vars ? `${key} ${JSON.stringify(vars)}` : key,
}));
vi.mock("sonner", () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { TooltipProvider } from "@/components/ui/tooltip";
import { assetSchema, clipSchema, createEmptyDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { MediaStage } from "./MediaStage";
import { SceneCards } from "./SceneCards";

class StubResizeObserver {
	observe = vi.fn();
	unobserve = vi.fn();
	disconnect = vi.fn();
}

const SCREEN = {
	id: "screen",
	label: "screen take",
	originalPath: "/rec/recording-1.mp4",
	cameraTrack: { sourcePath: "/rec/cam.mov", startMs: 0, offsetMs: 0, visible: true, rotation: 90 },
	video: { codec: "hevc", width: 1440, height: 2560, fps: 30 },
};
const HEAD = {
	id: "head",
	label: "head take",
	originalPath: "/rec/recording-2.mov",
	video: { codec: "hevc", width: 1080, height: 1920, fps: 30, rotation: 270 },
};

function seed(assets: Array<Record<string, unknown>>, clips: Array<Record<string, unknown>> = []) {
	const base = createEmptyDocument({ projectId: "p", title: "t" });
	useProjectStore.setState({
		projectId: "p",
		document: {
			...base,
			assets: assets.map((a) => assetSchema.parse(a)),
			script: { scenes: [{ id: "s1", name: "Intro", text: "hello" }] },
			timeline: {
				...base.timeline,
				clips: clips.map((c) =>
					clipSchema.parse({
						sourceStartSec: 0,
						sourceEndSec: 5,
						timelineStartSec: 0,
						timelineEndSec: 5,
						origin: "user",
						...c,
					}),
				),
			},
		} as unknown as typeof base,
	});
}

beforeEach(() => vi.stubGlobal("ResizeObserver", StubResizeObserver));
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	useProjectStore.setState({ document: null });
});

describe("the Media tab's thumbnails", () => {
	it("turns the thumbnail of a take that is its own camera, and leaves a screen take as it is", () => {
		seed([SCREEN, HEAD]);
		const { container } = render(
			<TooltipProvider>
				<MediaStage onAddToTimeline={vi.fn(async () => undefined)} />
			</TooltipProvider>,
		);
		const videos = Array.from(container.querySelectorAll("video"));
		const byPath = (path: string) =>
			videos.find((video) => video.getAttribute("src")?.includes(path)) as HTMLVideoElement;
		expect(byPath("recording-2.mov").style.transform).toContain("rotate(270deg)");
		// The screen take's own picture is never turned; only its camera file is.
		expect(byPath("recording-1.mp4").style.transform).toBe("");
	});
});

describe("a scene's take thumbnail", () => {
	it("turns the thumbnail of a take that is its own camera", () => {
		seed([HEAD], [{ id: "c1", assetId: "head", sceneId: "s1" }]);
		const { container } = render(<SceneCards onRecord={vi.fn()} onShowTake={vi.fn()} />);
		const video = container.querySelector("video") as HTMLVideoElement;
		expect(video).toBeTruthy();
		expect(screen.getByText(/Take 1/)).toBeInTheDocument();
		expect(video.style.transform).toContain("rotate(270deg)");
	});

	it("leaves the thumbnail of a screen take alone", () => {
		seed([SCREEN], [{ id: "c1", assetId: "screen", sceneId: "s1" }]);
		const { container } = render(<SceneCards onRecord={vi.fn()} onShowTake={vi.fn()} />);
		expect((container.querySelector("video") as HTMLVideoElement).style.transform).toBe("");
	});
});
