// @vitest-environment jsdom
// Toasts fired outside React: the text in the user's language, and, for a count, the One or the Many
// form of it by the plural category of that language.

import { afterEach, describe, expect, it } from "vitest";
import { LOCALE_STORAGE_KEY } from "../config";
import { toastCountText, toastText } from "../toastText";

afterEach(() => {
	localStorage.removeItem(LOCALE_STORAGE_KEY);
});

describe("toastCountText", () => {
	it("uses the One form for one and the Many form for the rest, with the count filled in", () => {
		expect(toastCountText("editor", "mediaStage.editsNotCarried", 1)).toBe(
			"1 caption edit could not be kept after transcribing again",
		);
		expect(toastCountText("editor", "mediaStage.editsNotCarried", 3)).toBe(
			"3 caption edits could not be kept after transcribing again",
		);
		expect(toastCountText("editor", "mediaStage.editsNotCarried", 0)).toBe(
			"0 caption edits could not be kept after transcribing again",
		);
	});

	it("picks the form by the language's plural category, as French counts 0 as one", () => {
		localStorage.setItem(LOCALE_STORAGE_KEY, "fr");
		expect(toastCountText("editor", "mediaStage.editsNotCarried", 0)).toContain("0 caption edit ");
		expect(toastCountText("editor", "mediaStage.editsNotCarried", 2)).toContain("2 caption edits ");
	});

	it("leaves a plain toast as it was", () => {
		expect(toastText("editor", "mediaStage.transcriptReady")).toBe("Transcript ready");
	});
});
