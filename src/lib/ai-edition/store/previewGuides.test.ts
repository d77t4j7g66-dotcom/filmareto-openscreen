import { beforeEach, describe, expect, it } from "vitest";
import { usePreviewGuides } from "./previewGuides";
import { useProjectStore } from "./projectStore";

beforeEach(() => usePreviewGuides.setState({ safeFrame: false }));

describe("usePreviewGuides", () => {
	it("starts off and turns on", () => {
		expect(usePreviewGuides.getState().safeFrame).toBe(false);
		usePreviewGuides.getState().setSafeFrame(true);
		expect(usePreviewGuides.getState().safeFrame).toBe(true);
	});

	it("leaves the document alone", () => {
		const before = useProjectStore.getState().document;
		usePreviewGuides.getState().setSafeFrame(true);
		expect(useProjectStore.getState().document).toBe(before);
	});
});
