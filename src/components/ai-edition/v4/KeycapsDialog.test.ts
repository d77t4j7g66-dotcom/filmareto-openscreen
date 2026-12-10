// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { builtInLook } from "@/lib/ai-edition/looks/catalog";
import type { Look } from "@/lib/ai-edition/looks/model";
import { KeycapsDialog, parseCombination } from "./KeycapsDialog";

vi.mock("@/contexts/I18nContext", () => ({
	useScopedT: () => (key: string) => key,
	useI18n: () => ({ locale: "en", setLocale: () => undefined }),
}));
vi.mock("@/lib/ai-edition/store/projectStore", () => ({
	useProjectStore: { getState: () => ({ document: null, currentTimeSec: 1 }) },
}));
const order: string[] = [];
vi.mock("@/lib/ai-edition/timeline/keycapImage", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/lib/ai-edition/timeline/keycapImage")>();
	return {
		...actual,
		ensureKeycapFont: vi.fn(async () => {
			await Promise.resolve();
			order.push("ensure");
		}),
		renderKeycapImage: vi.fn((..._args: unknown[]) => {
			order.push("render");
			return null;
		}),
	};
});
vi.mock("@/native/client", () => ({
	nativeBridgeClient: { cursor: { getRecordingData: vi.fn(async () => null) } },
}));

describe("parseCombination", () => {
	it("reads modifiers and a key, in any case", () => {
		expect(parseCombination("Cmd+Shift+Z")).toEqual({ key: "Z", modifiers: ["cmd", "shift"] });
		expect(parseCombination("ctrl + opt + k")).toEqual({ key: "K", modifiers: ["ctrl", "alt"] });
	});

	it("reads a plain key and the named ones", () => {
		expect(parseCombination("e")).toEqual({ key: "E", modifiers: [] });
		expect(parseCombination("Cmd+Enter")).toEqual({ key: "Return", modifiers: ["cmd"] });
		expect(parseCombination("space")).toEqual({ key: "Space", modifiers: [] });
	});

	it("has no key for an empty text", () => {
		expect(parseCombination("  ")).toBeNull();
		expect(parseCombination("+")).toBeNull();
	});
});

describe("KeycapsDialog under a look", () => {
	afterEach(cleanup);

	function open(aspectValue: number, look: Look | null) {
		const addKeycaps = vi.fn(async (_plans: unknown[], _options?: unknown) => 1);
		const props = { open: true, onOpenChange: () => undefined, addKeycaps, aspectValue, look };
		const view = render(createElement(KeycapsDialog, props));
		return {
			addKeycaps,
			rerender: (next: Partial<typeof props>) =>
				view.rerender(createElement(KeycapsDialog, { ...props, ...next })),
		};
	}
	async function addByHand() {
		fireEvent.change(screen.getByPlaceholderText("keycapsDialog.manualPlaceholder"), {
			target: { value: "Cmd+K" },
		});
		fireEvent.click(screen.getByText("keycapsDialog.addAtPlayhead"));
		await vi.waitFor(() => undefined);
	}

	it("starts the size at 5.7 on a looked portrait frame and follows the aspect", async () => {
		const filmareto = builtInLook("filmareto") as Look;
		const { addKeycaps, rerender } = open(9 / 16, filmareto);
		await addByHand();
		await vi.waitFor(() => expect(addKeycaps).toHaveBeenCalledTimes(1));
		expect(addKeycaps.mock.calls[0][1]).toEqual({ heightPct: 5.7 });
		rerender({ aspectValue: 16 / 9 });
		await addByHand();
		await vi.waitFor(() => expect(addKeycaps).toHaveBeenCalledTimes(2));
		expect(addKeycaps.mock.calls[1][1]).toEqual({ heightPct: 6.5 });
	});

	it("loads the look's font before drawing and hands it to the renderer", async () => {
		const { ensureKeycapFont, renderKeycapImage } = await import(
			"@/lib/ai-edition/timeline/keycapImage"
		);
		order.length = 0;
		vi.mocked(renderKeycapImage).mockClear();
		const look = builtInLook("filmareto") as Look;
		const { addKeycaps } = open(9 / 16, look);
		await addByHand();
		await vi.waitFor(() => expect(addKeycaps).toHaveBeenCalled());
		const font = vi.mocked(ensureKeycapFont).mock.calls.at(-1)?.[0];
		expect(font).toMatchObject({ family: look.graphics.titleFont.family });
		expect(vi.mocked(renderKeycapImage).mock.calls[0][2]).toEqual(font);
		expect(order[0]).toBe("ensure");
		expect(order).toContain("render");
	});

	it("keeps 6.5 with no look", async () => {
		const { addKeycaps } = open(9 / 16, null);
		await addByHand();
		await vi.waitFor(() => expect(addKeycaps).toHaveBeenCalledTimes(1));
		expect(addKeycaps.mock.calls[0][1]).toEqual({ heightPct: 6.5 });
	});

	it("starts the theme on the look's: light for Plain, dark for Filmareto and no look", () => {
		const pressed = () => screen.getByText("keycapsDialog.light").getAttribute("aria-pressed");
		open(9 / 16, builtInLook("plain") as Look);
		expect(pressed()).toBe("true");
		cleanup();
		open(9 / 16, builtInLook("filmareto") as Look);
		expect(pressed()).toBe("false");
		cleanup();
		open(9 / 16, null);
		expect(pressed()).toBe("false");
	});
});
