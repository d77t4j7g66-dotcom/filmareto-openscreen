// @vitest-environment jsdom
// "Apply look to graphics" says what it did, also when there was nothing to do.

import "@testing-library/jest-dom";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { builtInLook } from "@/lib/ai-edition/looks/catalog";
import { fixtureDocument } from "@/lib/ai-edition/looks/lookDocument.testutil";
import { withLook } from "@/lib/ai-edition/looks/project";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { useTranscriptionStore } from "@/lib/ai-edition/store/transcriptionStore";
import { CaptionsPane } from "./CaptionsPane";

vi.mock("@/native", () => ({ nativeBridgeClient: { aiEdition: {} } }));
vi.mock("@/native/client", () => ({ nativeBridgeClient: { aiEdition: {} } }));
vi.mock("sonner", () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { toast } from "sonner";

beforeEach(() => {
	useTranscriptionStore.getState().reset();
	useProjectStore.getState().clear();
	vi.clearAllMocks();
});
afterEach(() => cleanup());

describe("Apply look to graphics", () => {
	it("says so when the project has no graphic to dress", async () => {
		const look = builtInLook("filmareto");
		if (!look) throw new Error("filmareto");
		const document = withLook({ ...fixtureDocument(), annotations: [] }, look);
		useProjectStore.setState({ projectId: document.project.id, document });
		render(
			<I18nProvider>
				<CaptionsPane />
			</I18nProvider>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Apply look to graphics" }));
		await waitFor(() =>
			expect(toast.info).toHaveBeenCalledWith(
				"Nothing to change: the graphics already have the look.",
			),
		);
		expect(toast.success).not.toHaveBeenCalled();
	});
});
