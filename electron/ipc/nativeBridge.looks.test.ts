import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { builtInLook } from "../../src/lib/ai-edition/looks/catalog";
import { myLookFrom } from "../../src/lib/ai-edition/looks/mine";
import type { Look } from "../../src/lib/ai-edition/looks/model";
import type { NativeBridgeResponse } from "../../src/native/contracts";
import { LooksStore } from "../looks/looksStore";
import { type NativeBridgeContext, registerNativeBridgeHandlers } from "./nativeBridge";

const electron = vi.hoisted(() => ({ handle: vi.fn() }));
vi.mock("electron", () => ({
	app: { getAppPath: () => "", isPackaged: false },
	ipcMain: { handle: electron.handle, removeHandler: vi.fn() },
	shell: {},
}));
// The bridge builds these at registration; none of them is under test here.
vi.mock("../native-bridge/services/compositorViewService", () => ({
	CompositorViewService: class {},
}));
vi.mock("../native-bridge/services/aiEditionService", () => ({
	AiEditionService: class {},
}));

let root: string;
let file: string;
let store: LooksStore;
let invoke: (request: unknown) => Promise<NativeBridgeResponse>;

function own(name: string, existing: readonly Look[] = []): Look {
	const base = builtInLook("filmareto");
	if (!base) throw new Error("no built-in look");
	return myLookFrom(base, name, existing);
}

function register(context: Partial<NativeBridgeContext>) {
	electron.handle.mockClear();
	registerNativeBridgeHandlers({
		getPlatform: () => "darwin",
		getAiEditionDocuments: () => ({}),
		getAiEditionLlmConfig: () => ({}),
		getStylePresets: () => ({}),
		...context,
	} as unknown as NativeBridgeContext);
	const handler = electron.handle.mock.calls[0]?.[1] as (
		event: unknown,
		request: unknown,
	) => Promise<NativeBridgeResponse>;
	invoke = (request) => handler({ sender: {} }, request);
}

beforeEach(async () => {
	root = await fs.mkdtemp(path.join(os.tmpdir(), "bridge-looks-"));
	file = path.join(root, "looks.json");
	store = new LooksStore(file);
	register({ getLooks: () => store });
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(async () => {
	vi.restoreAllMocks();
	await fs.rm(root, { recursive: true, force: true });
});

const exists = (target: string) =>
	fs.access(target).then(
		() => true,
		() => false,
	);

describe("native bridge looks domain", () => {
	it("lists nothing at first", async () => {
		expect(await invoke({ domain: "looks", action: "list" })).toMatchObject({
			ok: true,
			data: [],
		});
	});

	it("saves a look and answers the store's list", async () => {
		const mine = own("Mine");
		const saved = await invoke({ domain: "looks", action: "save", payload: { look: mine } });
		expect(saved).toMatchObject({ ok: true });
		expect(saved.ok && saved.data).toEqual([mine]);

		const listed = await invoke({ domain: "looks", action: "list" });
		expect(listed.ok && listed.data).toEqual([mine]);
		expect(listed.ok && listed.data).toEqual(await store.list());
	});

	it("deletes a look by id and answers the list that is left", async () => {
		const a = own("A");
		const b = own("B", [a]);
		await invoke({ domain: "looks", action: "save", payload: { look: a } });
		await invoke({ domain: "looks", action: "save", payload: { look: b } });
		const left = await invoke({ domain: "looks", action: "delete", payload: { id: a.id } });
		expect(left.ok && left.data).toEqual([b]);
		expect(await store.list()).toEqual([b]);
	});

	it("answers the list for an id that is not there", async () => {
		const a = own("A");
		await invoke({ domain: "looks", action: "save", payload: { look: a } });
		const left = await invoke({ domain: "looks", action: "delete", payload: { id: "nope" } });
		expect(left.ok && left.data).toEqual([a]);
	});

	it("answers INVALID_REQUEST for a save whose payload is not a look, and writes nothing", async () => {
		const bad: unknown[] = [
			undefined,
			null,
			"look",
			[],
			{},
			{ look: null },
			{ look: "look" },
			{ look: [] },
			{ look: {} },
			{ look: { id: "x" } },
			{ look: { ...own("X"), version: 2 } },
			{ look: { ...own("X"), subtitle: null } },
			{ look: { ...own("X"), subtitle: { ...own("X").subtitle, fontSize: 10n } } },
			{ look: { ...own("X"), id: "filmareto" } },
			{ look: { ...own("X"), id: "x".repeat(65) } },
			{ look: { ...own("X"), name: " \n " } },
			own("Loose"),
		];
		for (const payload of bad) {
			const answer = await invoke({ domain: "looks", action: "save", payload });
			expect(answer, inspect(payload, { depth: 1 })).toMatchObject({
				ok: false,
				error: { code: "INVALID_REQUEST", retryable: false },
			});
		}
		expect(await exists(file)).toBe(false);
		expect(await fs.readdir(root)).toEqual([]);
		// A bad request is answered at the door, it is not a failure to log.
		expect(console.error).not.toHaveBeenCalled();
	});

	it("answers INVALID_REQUEST for a look that is too big to be one", async () => {
		const big = own("Big");
		big.subtitle.fx = { glow: { colors: ["#fff".repeat(40_000)], em: 1, strength: 1 } };
		const answer = await invoke({ domain: "looks", action: "save", payload: { look: big } });
		expect(answer).toMatchObject({ ok: false, error: { code: "INVALID_REQUEST" } });
		expect(await exists(file)).toBe(false);
	});

	it("answers INVALID_REQUEST for a delete whose id is not a short string", async () => {
		const bad: unknown[] = [
			undefined,
			null,
			{},
			{ id: 7 },
			{ id: "" },
			{ id: "x".repeat(65) },
			{ id: ["a"] },
		];
		for (const payload of bad) {
			const answer = await invoke({ domain: "looks", action: "delete", payload });
			expect(answer, JSON.stringify(payload)).toMatchObject({
				ok: false,
				error: { code: "INVALID_REQUEST" },
			});
		}
	});

	it("answers an error for a full store, not a crash", async () => {
		const looks: Look[] = [];
		for (let i = 0; i < 200; i++) {
			looks.push({ ...own(`Look ${i}`), id: `mine_${String(i).padStart(8, "0")}` });
		}
		await fs.writeFile(file, JSON.stringify({ version: 1, looks }));
		const answer = await invoke({
			domain: "looks",
			action: "save",
			payload: { look: own("One too many", looks) },
		});
		expect(answer).toMatchObject({ ok: false, error: { code: "INVALID_REQUEST" } });
		expect(await store.list()).toHaveLength(200);
	});

	it("answers UNSUPPORTED_ACTION for an action it does not have", async () => {
		expect(await invoke({ domain: "looks", action: "rename", payload: {} })).toMatchObject({
			ok: false,
			error: { code: "UNSUPPORTED_ACTION" },
		});
	});

	it("answers UNAVAILABLE when the app has no looks store", async () => {
		register({});
		for (const request of [
			{ domain: "looks", action: "list" },
			{ domain: "looks", action: "save", payload: { look: own("Mine") } },
			{ domain: "looks", action: "delete", payload: { id: "x" } },
		]) {
			expect(await invoke(request)).toMatchObject({
				ok: false,
				error: { code: "UNAVAILABLE" },
			});
		}
	});

	it("reads a file that is not JSON as an empty list, and keeps it until a save", async () => {
		await fs.writeFile(file, "not json");
		expect(await invoke({ domain: "looks", action: "list" })).toMatchObject({
			ok: true,
			data: [],
		});
		expect(await fs.readFile(file, "utf8")).toBe("not json");
	});
});
