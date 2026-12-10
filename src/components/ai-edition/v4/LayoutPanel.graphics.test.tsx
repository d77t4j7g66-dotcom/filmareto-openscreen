// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import { GraphicsGrid } from "./LayoutPanel";

vi.mock("@/contexts/I18nContext", () => ({
	useScopedT: (scope: string) => (key: string) => `${scope}.${key}`,
}));

type Grid = Parameters<typeof GraphicsGrid>[0]["tl"];

const template = (id: string, name: string) => ({
	id,
	name,
	variables: [],
	durationSec: 3,
	holdSec: 2.6,
	fitsFormat: true,
});

function mockApi(list: ReturnType<typeof template>[] | Promise<ReturnType<typeof template>[]>) {
	Object.defineProperty(window, "electronAPI", {
		configurable: true,
		value: {
			graphics: {
				list: vi.fn().mockReturnValue(Promise.resolve(list)),
				preview: vi.fn().mockResolvedValue(null),
				openFolder: vi.fn(),
			},
		},
	});
}

describe("GraphicsGrid", () => {
	beforeEach(() => {
		useProjectStore.setState({ currentTimeSec: 0, document: null });
	});
	afterEach(() => {
		Reflect.deleteProperty(window, "electronAPI");
	});

	const tl = { clips: [] } as unknown as Grid;

	it("shows a user template as one tile, with the folder button", async () => {
		mockApi([template("user:mine", "Mine")]);
		render(<GraphicsGrid tl={tl} onSeek={vi.fn()} />);
		expect(await screen.findByRole("button", { name: "Mine" })).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "editor.studio.graphicsFolder" }),
		).toBeInTheDocument();
		expect(screen.queryByText("editor.studio.graphicsEmpty")).toBeNull();
	});

	it("says where the speech graphics are when no template is listed", async () => {
		mockApi([]);
		render(<GraphicsGrid tl={tl} onSeek={vi.fn()} />);
		expect(await screen.findByText("editor.studio.graphicsEmpty")).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "editor.studio.graphicsFolder" }),
		).toBeInTheDocument();
		expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
			"editor.studio.graphicsFolder",
		]);
	});

	it("does not say the list is empty before it has answered", async () => {
		let resolve: (list: ReturnType<typeof template>[]) => void = () => {};
		mockApi(new Promise((r) => (resolve = r)));
		render(<GraphicsGrid tl={tl} onSeek={vi.fn()} />);
		expect(screen.queryByText("editor.studio.graphicsEmpty")).toBeNull();
		resolve([]);
		expect(await screen.findByText("editor.studio.graphicsEmpty")).toBeInTheDocument();
	});

	it("settles to the empty text when the list rejects", async () => {
		mockApi([]);
		(window.electronAPI.graphics.list as ReturnType<typeof vi.fn>).mockReturnValue(
			Promise.reject(new Error("ipc down")),
		);
		render(<GraphicsGrid tl={tl} onSeek={vi.fn()} />);
		expect(await screen.findByText("editor.studio.graphicsEmpty")).toBeInTheDocument();
	});
});
