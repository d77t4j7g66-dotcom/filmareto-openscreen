// @vitest-environment jsdom
// The shim keeps own looks in memory, under the same rules as the store in the main process.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { builtInLook } from "../lib/ai-edition/looks/catalog";
import { MY_LOOKS_MAX, myLookFrom } from "../lib/ai-edition/looks/mine";
import type { Look } from "../lib/ai-edition/looks/model";
import { installBrowserShims } from "./browserShim";
import { NativeBridgeRequestError, nativeBridgeClient } from "./client";

const looks = nativeBridgeClient.looks;

function own(name: string, existing: readonly Look[] = []): Look {
	const base = builtInLook("filmareto");
	if (!base) throw new Error("no built-in look");
	return myLookFrom(base, name, existing);
}

beforeAll(() => {
	window.history.replaceState(null, "", "/?browser");
});
beforeEach(() => {
	// A fresh shim, so the array in memory starts empty. The shim does not install over an
	// `electronAPI` (its own, from the last test, included).
	delete (window as unknown as { electronAPI?: unknown }).electronAPI;
	vi.spyOn(console, "info").mockImplementation(() => undefined);
	installBrowserShims();
});
afterEach(() => {
	vi.restoreAllMocks();
});

describe("browser shim: own looks", () => {
	it("starts empty", async () => {
		expect(await looks.list()).toEqual([]);
	});

	it("saves, lists, replaces by id and deletes", async () => {
		const a = own("A");
		const b = own("B", [a]);
		expect(await looks.save(a)).toEqual([a]);
		expect(await looks.save(b)).toEqual([a, b]);
		const edited = { ...a, subtitle: { ...a.subtitle, color: "#010203" } };
		expect((await looks.save(edited))[0].subtitle.color).toBe("#010203");
		expect(await looks.list()).toHaveLength(2);
		expect((await looks.delete(a.id)).map((look) => look.id)).toEqual([b.id]);
		expect((await looks.delete("unknown")).map((look) => look.id)).toEqual([b.id]);
	});

	it("saves as an own look with a clean name, and clamps its numbers", async () => {
		const wild = { ...own("x"), name: "  Mon  look ", source: "app" as const };
		wild.subtitle.fontSize = 9999;
		const [saved] = await looks.save(wild);
		expect(saved).toMatchObject({ name: "Mon look", source: "mine" });
		expect(saved.subtitle.fontSize).toBe(200);
	});

	it("answers copies: changing an answer does not change the shim", async () => {
		const [saved] = await looks.save(own("A"));
		saved.name = "Changed";
		expect((await looks.list())[0].name).toBe("A");
	});

	it("refuses what the store refuses, with INVALID_REQUEST", async () => {
		const bad = [
			{ id: "x" } as unknown as Look,
			{ ...own("X"), id: "filmareto" },
			{ ...own("X"), name: " " },
			{ ...own("X"), version: 2 } as unknown as Look,
		];
		for (const look of bad) {
			const failure = await looks.save(look).then(
				() => null,
				(error: unknown) => error,
			);
			expect(failure).toBeInstanceOf(NativeBridgeRequestError);
			expect((failure as NativeBridgeRequestError).code).toBe("INVALID_REQUEST");
		}
		expect(await looks.list()).toEqual([]);
	});

	it("refuses a new look past the limit and still replaces one at it", async () => {
		const all: Look[] = [];
		for (let i = 0; i < MY_LOOKS_MAX; i++) {
			const look = { ...own(`Look ${i}`), id: `mine_${String(i).padStart(8, "0")}` };
			all.push(look);
			await looks.save(look);
		}
		await expect(looks.save(own("One too many", all))).rejects.toBeInstanceOf(
			NativeBridgeRequestError,
		);
		expect(await looks.save(all[0])).toHaveLength(MY_LOOKS_MAX);
	});
});
