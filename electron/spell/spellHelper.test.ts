// The spell check the captions pane asks for: the macOS Greek dictionary, through the small
// `filmareto-spell` helper. Nothing here starts a real process: `child_process` is a fake, and
// `process.platform` is pinned, since CI is Linux and the helper only exists on macOS.

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	spawn: vi.fn(),
	existsSync: vi.fn(),
}));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn, default: { spawn: mocks.spawn } }));
vi.mock("node:fs", () => ({
	existsSync: mocks.existsSync,
	default: { existsSync: mocks.existsSync },
}));

const RESOURCES = "/Applications/App.app/Contents/Resources";
const HELPER = `${RESOURCES}/electron/native/bin/darwin-arm64/filmareto-spell`;

/** What `spawn` returns: pipes the test drives by hand. */
class FakeChild extends EventEmitter {
	stdin = Object.assign(new EventEmitter(), { end: vi.fn() });
	stdout = new EventEmitter();
	stderr = new EventEmitter();
	kill = vi.fn();

	/** The helper answers and exits. */
	answer(text: string, code = 0): void {
		this.stdout.emit("data", Buffer.from(text));
		this.emit("close", code);
	}
}

let child: FakeChild;
const originals = {
	platform: Object.getOwnPropertyDescriptor(process, "platform"),
	arch: Object.getOwnPropertyDescriptor(process, "arch"),
	resourcesPath: Object.getOwnPropertyDescriptor(process, "resourcesPath"),
	appRoot: process.env.APP_ROOT,
};

function pin(name: "platform" | "arch" | "resourcesPath", value: string | undefined): void {
	Object.defineProperty(process, name, { value, configurable: true });
}

function restore(name: "platform" | "arch" | "resourcesPath"): void {
	const original = originals[name];
	if (original) Object.defineProperty(process, name, original);
	else Reflect.deleteProperty(process, name);
}

async function load() {
	vi.resetModules();
	return import("./spellHelper");
}

/** The words the helper was given, as it read them on its stdin. */
function sent(): string[] {
	return JSON.parse(child.stdin.end.mock.calls[0][0] as string);
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	pin("platform", "darwin");
	pin("arch", "arm64");
	pin("resourcesPath", RESOURCES);
	Reflect.deleteProperty(process.env, "APP_ROOT");
	child = new FakeChild();
	mocks.spawn.mockReset().mockImplementation(() => child);
	mocks.existsSync.mockReset().mockImplementation((p: string) => p === HELPER);
	warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.useRealTimers();
	warn.mockRestore();
	restore("platform");
	restore("arch");
	restore("resourcesPath");
	if (originals.appRoot === undefined) Reflect.deleteProperty(process.env, "APP_ROOT");
	else process.env.APP_ROOT = originals.appRoot;
});

describe("checkSpelling on macOS", () => {
	it("gives the helper the unique words as a JSON list on stdin and returns what it answers", async () => {
		const { checkSpelling } = await load();
		const result = checkSpelling(["Θεσαλονίκι", "καλημέρα", "Θεσαλονίκι"]);
		child.answer('{"Θεσαλονίκι":["Θεσσαλονίκη"]}');

		expect(await result).toEqual({ Θεσαλονίκι: ["Θεσσαλονίκη"] });
		expect(sent()).toEqual(["Θεσαλονίκι", "καλημέρα"]);
	});

	it("starts the helper from the packaged resources, with an argument list and no shell", async () => {
		const { checkSpelling } = await load();
		const result = checkSpelling(["λάθος"]);
		child.answer("{}");
		await result;

		expect(mocks.spawn).toHaveBeenCalledTimes(1);
		const [file, args, options] = mocks.spawn.mock.calls[0];
		expect(file).toBe(HELPER);
		expect(args).toEqual([]);
		expect(options?.shell).toBeFalsy();
	});

	it("finds the helper under the app root when running from the checkout", async () => {
		process.env.APP_ROOT = "/work/openscreen";
		const dev = "/work/openscreen/electron/native/bin/darwin-arm64/filmareto-spell";
		mocks.existsSync.mockImplementation((p: string) => p === dev);
		const { checkSpelling } = await load();
		const result = checkSpelling(["λάθος"]);
		child.answer("{}");
		await result;

		expect(mocks.spawn.mock.calls[0][0]).toBe(dev);
	});

	it("looks for the Intel build on an Intel Mac", async () => {
		pin("arch", "x64");
		mocks.existsSync.mockImplementation((p: string) => String(p).includes("darwin-x64"));
		const { checkSpelling } = await load();
		const result = checkSpelling(["λάθος"]);
		child.answer("{}");
		await result;

		expect(mocks.spawn.mock.calls[0][0]).toBe(
			`${RESOURCES}/electron/native/bin/darwin-x64/filmareto-spell`,
		);
	});

	it("keeps only the answers about words it sent, as lists of at most four suggestions", async () => {
		const { checkSpelling } = await load();
		const result = checkSpelling(["λάθος", "άλλο"]);
		child.answer(
			JSON.stringify({
				λάθος: ["α", "β", "γ", "δ", "ε", 7],
				άλλο: "not a list",
				"never sent": ["x"],
			}),
		);

		expect(await result).toEqual({ λάθος: ["α", "β", "γ", "δ"] });
	});

	it("stops the timer once the helper has answered", async () => {
		vi.useFakeTimers();
		const { checkSpelling } = await load();
		const result = checkSpelling(["λάθος"]);
		child.answer("{}");
		await result;

		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("checkSpelling: which words it sends", () => {
	it("sends only words with a Greek letter, polytonic ones included", async () => {
		const { checkSpelling } = await load();
		const result = checkSpelling([
			"hello",
			"Filmareto",
			"123",
			"",
			"...",
			"καλά",
			"ἀγαθός",
			"Notion-ος",
		]);
		child.answer("{}");
		await result;

		expect(sent()).toEqual(["καλά", "ἀγαθός", "Notion-ος"]);
	});

	it("drops a word with a lone surrogate, which the helper cannot read, and keeps the others", async () => {
		const { checkSpelling } = await load();
		// A transcript cut mid-emoji leaves one; the JSON of it would fail the whole question.
		const result = checkSpelling(["καλά\ud83d", "\ude00λάθος", "ωραία", "😀ναι"]);
		child.answer("{}");
		await result;

		expect(sent()).toEqual(["ωραία", "😀ναι"]);
	});

	it("drops a word longer than 64 characters and keeps one of exactly 64", async () => {
		const { checkSpelling } = await load();
		const result = checkSpelling(["α".repeat(65), "β".repeat(64)]);
		child.answer("{}");
		await result;

		expect(sent()).toEqual(["β".repeat(64)]);
	});

	it("sends at most 5000 words, the first ones", async () => {
		const { checkSpelling } = await load();
		const words = Array.from({ length: 6000 }, (_, i) => `λέξη${i}`);
		const result = checkSpelling(words);
		child.answer("{}");
		await result;

		const given = sent();
		expect(given).toHaveLength(5000);
		expect(given[0]).toBe("λέξη0");
		expect(given[4999]).toBe("λέξη4999");
	});

	it("counts the 5000 over distinct words, so repeats do not use it up", async () => {
		const { checkSpelling } = await load();
		const words = [...Array.from({ length: 3000 }, () => "ίδιο"), "άλλο"];
		const result = checkSpelling(words);
		child.answer("{}");
		await result;

		expect(sent()).toEqual(["ίδιο", "άλλο"]);
	});

	it("does not start the helper when no word is left to check", async () => {
		const { checkSpelling } = await load();

		expect(await checkSpelling([])).toEqual({});
		expect(await checkSpelling(["hello", "42"])).toEqual({});
		expect(mocks.spawn).not.toHaveBeenCalled();
		expect(warn).not.toHaveBeenCalled();
	});
});

describe("checkSpelling off macOS", () => {
	it.each([
		"linux",
		"win32",
	])("answers nothing on %s, without starting anything", async (platform) => {
		pin("platform", platform);
		const { checkSpelling } = await load();

		expect(await checkSpelling(["λάθος"])).toEqual({});
		expect(mocks.spawn).not.toHaveBeenCalled();
		expect(mocks.existsSync).not.toHaveBeenCalled();
		expect(warn).not.toHaveBeenCalled();
	});
});

describe("checkSpelling when the helper does not work", () => {
	it("answers nothing, and says so once, when the helper is not installed", async () => {
		mocks.existsSync.mockReturnValue(false);
		const { checkSpelling } = await load();

		expect(await checkSpelling(["λάθος"])).toEqual({});
		expect(await checkSpelling(["άλλο"])).toEqual({});
		expect(mocks.spawn).not.toHaveBeenCalled();
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("answers nothing, and says so once, when the helper exits with an error", async () => {
		const { checkSpelling } = await load();
		const first = checkSpelling(["λάθος"]);
		child.answer("", 2);
		expect(await first).toEqual({});

		child = new FakeChild();
		const second = checkSpelling(["άλλο"]);
		child.answer("", 1);
		expect(await second).toEqual({});

		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("answers nothing, and says so once, for every kind of failure after the first", async () => {
		const { checkSpelling } = await load();
		const first = checkSpelling(["λάθος"]);
		child.answer("not json");
		expect(await first).toEqual({});

		child = new FakeChild();
		const second = checkSpelling(["άλλο"]);
		child.emit("error", new Error("spawn EACCES"));
		expect(await second).toEqual({});

		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("answers nothing when the answer is not a JSON object", async () => {
		const { checkSpelling } = await load();
		const result = checkSpelling(["λάθος"]);
		child.answer('["λάθος"]');

		expect(await result).toEqual({});
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("answers nothing when the helper cannot be started", async () => {
		mocks.spawn.mockImplementation(() => {
			throw new Error("spawn failed");
		});
		const { checkSpelling } = await load();

		expect(await checkSpelling(["λάθος"])).toEqual({});
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("kills a helper that takes longer than 10 seconds, and answers nothing", async () => {
		vi.useFakeTimers();
		const { checkSpelling } = await load();
		const result = checkSpelling(["λάθος"]);

		await vi.advanceTimersByTimeAsync(9_999);
		expect(child.kill).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);

		expect(child.kill).toHaveBeenCalledTimes(1);
		expect(await result).toEqual({});
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("kills a helper whose answer grows past 1 MB, and answers nothing", async () => {
		const { checkSpelling } = await load();
		const result = checkSpelling(["λάθος"]);
		child.stdout.emit("data", Buffer.alloc(600_000, 0x20));
		expect(child.kill).not.toHaveBeenCalled();
		child.stdout.emit("data", Buffer.alloc(600_000, 0x20));

		expect(child.kill).toHaveBeenCalledTimes(1);
		expect(await result).toEqual({});
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("does not crash when the helper closes its input before it was written", async () => {
		const { checkSpelling } = await load();
		const result = checkSpelling(["λάθος"]);
		expect(() => child.stdin.emit("error", new Error("write EPIPE"))).not.toThrow();
		child.answer('{"λάθος":["λάθο"]}');

		expect(await result).toEqual({ λάθος: ["λάθο"] });
	});

	it("takes the first outcome only: a late exit after a timeout changes nothing", async () => {
		vi.useFakeTimers();
		const { checkSpelling } = await load();
		const result = checkSpelling(["λάθος"]);
		await vi.advanceTimersByTimeAsync(10_000);
		child.answer('{"λάθος":["x"]}');

		expect(await result).toEqual({});
		expect(warn).toHaveBeenCalledTimes(1);
	});
});
