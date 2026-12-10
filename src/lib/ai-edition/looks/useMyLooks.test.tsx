// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { builtInLook } from "./catalog";
import { myLookFrom } from "./mine";
import type { Look } from "./model";

const bridge = vi.hoisted(() => ({
	list: vi.fn(),
	save: vi.fn(),
	delete: vi.fn(),
}));

vi.mock("@/native/client", () => ({ nativeBridgeClient: { looks: bridge } }));

import { useMyLooks } from "./useMyLooks";

function base(): Look {
	const look = builtInLook("filmareto");
	if (!look) throw new Error("no built-in look");
	return look;
}

/** The store, in memory: what the bridge answers. */
function fakeStore(initial: Look[] = []) {
	let looks = initial;
	bridge.list.mockImplementation(async () => structuredClone(looks));
	bridge.save.mockImplementation(async (look: Look) => {
		looks = looks.some((other) => other.id === look.id)
			? looks.map((other) => (other.id === look.id ? look : other))
			: [...looks, look];
		return structuredClone(looks);
	});
	bridge.delete.mockImplementation(async (id: string) => {
		looks = looks.filter((look) => look.id !== id);
		return structuredClone(looks);
	});
}

async function settle() {
	await act(async () => {
		await new Promise((done) => setTimeout(done, 0));
	});
}

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	bridge.list.mockReset();
	bridge.save.mockReset();
	bridge.delete.mockReset();
	// React reports an update that escaped act() here.
	consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	expect(consoleError).not.toHaveBeenCalled();
	vi.restoreAllMocks();
});

describe("useMyLooks", () => {
	it("lists the own looks of the file on mount", async () => {
		const mine = myLookFrom(base(), "Mine", []);
		fakeStore([mine]);
		const { result } = renderHook(() => useMyLooks());
		expect(result.current.looks).toEqual([]);
		await settle();
		expect(result.current.looks).toEqual([mine]);
		expect(result.current.error).toBeNull();
	});

	it("saves a copy of a look under a name", async () => {
		fakeStore();
		const { result } = renderHook(() => useMyLooks());
		await settle();
		await act(async () => {
			await result.current.saveFrom(base(), "  Mon  look ");
		});
		expect(result.current.looks).toHaveLength(1);
		expect(result.current.looks[0]).toMatchObject({ name: "Mon look", source: "mine" });
		expect(result.current.looks[0].id).toMatch(/^mine_[0-9a-f]{8}$/);
	});

	it("replaces the look with the same name, whatever its case, instead of adding one", async () => {
		fakeStore();
		const { result } = renderHook(() => useMyLooks());
		await settle();
		await act(async () => {
			await result.current.saveFrom(base(), "A");
		});
		const firstId = result.current.looks[0].id;
		await act(async () => {
			await result.current.saveFrom(base(), "a");
		});
		expect(result.current.looks).toHaveLength(1);
		expect(result.current.looks[0]).toMatchObject({ id: firstId, name: "a" });
	});

	it("takes the names to match from the file, not from what it last showed", async () => {
		const stale = myLookFrom(base(), "Other", []);
		fakeStore([stale]);
		const { result } = renderHook(() => useMyLooks());
		await settle();
		// Another window saved "A" meanwhile.
		const other = myLookFrom(base(), "A", [stale]);
		bridge.list.mockResolvedValue([stale, other]);
		await act(async () => {
			await result.current.saveFrom(base(), "A");
		});
		expect(bridge.save.mock.calls[0][0].id).toBe(other.id);
	});

	it("lands two saves of the same name started together as one look", async () => {
		fakeStore();
		const { result } = renderHook(() => useMyLooks());
		await settle();
		await act(async () => {
			await Promise.all([
				result.current.saveFrom(base(), "A"),
				result.current.saveFrom(base(), "a"),
			]);
		});
		expect(result.current.looks).toHaveLength(1);
	});

	it("removes a look by id", async () => {
		const a = myLookFrom(base(), "A", []);
		const b = myLookFrom(base(), "B", [a]);
		fakeStore([a, b]);
		const { result } = renderHook(() => useMyLooks());
		await settle();
		await act(async () => {
			await result.current.remove(a.id);
		});
		expect(result.current.looks.map((look) => look.id)).toEqual([b.id]);
	});

	it("puts a refusal in error and keeps the list", async () => {
		const mine = myLookFrom(base(), "Mine", []);
		fakeStore([mine]);
		const { result } = renderHook(() => useMyLooks());
		await settle();
		bridge.save.mockRejectedValue(new Error("There is room for 200 own looks."));
		await act(async () => {
			await result.current.saveFrom(base(), "Another");
		});
		expect(result.current.error).toBe("There is room for 200 own looks.");
		expect(result.current.looks).toEqual([mine]);
	});

	it("puts an empty name in error without asking the bridge to save", async () => {
		fakeStore();
		const { result } = renderHook(() => useMyLooks());
		await settle();
		await act(async () => {
			await result.current.saveFrom(base(), "  ");
		});
		expect(result.current.error).toBe("A look needs a name.");
		expect(bridge.save).not.toHaveBeenCalled();
	});

	it("puts a failure to list in error, and clears it with the next answer", async () => {
		bridge.list.mockRejectedValueOnce(new Error("disk"));
		bridge.save.mockImplementation(async (look: Look) => [look]);
		const { result } = renderHook(() => useMyLooks());
		await settle();
		expect(result.current.error).toBe("disk");
		bridge.list.mockResolvedValue([]);
		await act(async () => {
			await result.current.saveFrom(base(), "A");
		});
		expect(result.current.error).toBeNull();
		expect(result.current.looks).toHaveLength(1);
	});
});
