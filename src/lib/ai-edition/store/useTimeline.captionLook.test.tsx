// @vitest-environment jsdom
// The talking-head edit (`applyYapping`) turns the captions on, and a project that still has the
// default caption style gets the default look with it, where it used to get the old "punch" style.
// A style someone chose stays. Its own file: the harness of `useTimeline.test.ts` is built for
// everything else the hook does.

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { captionStyleOf, captionStylePatch, getCaptionSettings } from "../captions";
import { builtInLook } from "../looks/catalog";
import { fixtureDocument } from "../looks/lookDocument.testutil";
import { withLook } from "../looks/project";
import { readProjectLook } from "../looks/read";
import type { AxcutDocument } from "../schema";
import { useProjectStore } from "./projectStore";
import { useTimeline } from "./useTimeline";

const bridge = vi.hoisted(() => ({ save: vi.fn() }));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), warning: vi.fn() } }));
vi.mock("@/native/client", () => ({
	nativeBridgeClient: {
		cursor: { getRecordingData: vi.fn().mockRejectedValue(new Error("not read yet")) },
		aiEdition: { save: bridge.save },
	},
}));

/** What the edit is handed for the one asset: nothing cut, nothing zoomed, the transcript as it is. */
function yap(doc: AxcutDocument) {
	return [
		{
			assetId: "asset_1",
			plan: { cuts: [], zooms: [], stats: { cutSec: 0, badPieces: 0, pieces: 0 } },
			face: null,
			talkingHeadOnly: false,
			transcript: doc.transcripts[0],
		},
	];
}

function open(doc: AxcutDocument) {
	useProjectStore.setState({
		projectId: doc.project.id,
		document: doc,
		currentTimeSec: 0,
		revision: 1,
		status: "ready",
		error: null,
	});
}

async function applyYapping(doc: AxcutDocument) {
	open(doc);
	const { result } = renderHook(() => useTimeline(), { wrapper: I18nProvider });
	await act(async () => {
		await result.current.applyYapping(yap(doc));
	});
	return useProjectStore.getState().document as AxcutDocument;
}

beforeEach(() => {
	useProjectStore.getState().clear();
	bridge.save.mockReset();
	bridge.save.mockImplementation(async (document: AxcutDocument) => ({
		success: true,
		document,
	}));
});

describe("useTimeline.applyYapping and the caption look", () => {
	it("turns the captions on with the default look when the project has the default style", async () => {
		const after = await applyYapping(fixtureDocument());
		expect(readProjectLook(after)?.id).toBe("filmareto");
		expect(getCaptionSettings(after).enabled).toBe(true);
	});

	it("leaves a project with another old style as it is, and turns the captions on", async () => {
		const after = await applyYapping(
			fixtureDocument({ captions: { enabled: false, ...captionStylePatch("tiktok", 16 / 9) } }),
		);
		expect(readProjectLook(after)).toBeNull();
		expect(getCaptionSettings(after).enabled).toBe(true);
		expect(captionStyleOf(getCaptionSettings(after))).toBe("tiktok");
	});

	it("leaves the look a project already has, and turns the captions on", async () => {
		const neon = builtInLook("neon");
		if (!neon) throw new Error("no built-in look neon");
		const after = await applyYapping(
			withLook(fixtureDocument({ captions: { enabled: false } }), neon),
		);
		expect(readProjectLook(after)?.id).toBe("neon");
		expect(getCaptionSettings(after).enabled).toBe(true);
	});
});
