import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN_LOOKS, builtInLook } from "../../src/lib/ai-edition/looks/catalog";
import { cleanLookName, MY_LOOKS_MAX, myLookFrom } from "../../src/lib/ai-edition/looks/mine";
import type { Look } from "../../src/lib/ai-edition/looks/model";
import { LooksStore, LooksStoreError } from "./looksStore";

const CLAPPER = "\u{1F3AC}";

let dir: string;
let file: string;
let store: LooksStore;

function base(id = "filmareto"): Look {
	const look = builtInLook(id);
	if (!look) throw new Error(`no built-in look ${id}`);
	return look;
}

/** An own look, as the pane makes one. */
function own(name: string, existing: readonly Look[] = [], id = "filmareto"): Look {
	return myLookFrom(base(id), name, existing);
}

/** What the file holds: the `looks` array of a good file. */
async function onDisk(): Promise<Look[]> {
	return (JSON.parse(await fs.readFile(file, "utf8")) as { looks: Look[] }).looks;
}

async function writeFile(contents: unknown): Promise<void> {
	await fs.writeFile(file, typeof contents === "string" ? contents : JSON.stringify(contents));
}

async function files(): Promise<string[]> {
	return (await fs.readdir(dir)).sort();
}

beforeEach(async () => {
	dir = await fs.mkdtemp(path.join(os.tmpdir(), "looks-store-"));
	file = path.join(dir, "looks.json");
	store = new LooksStore(file);
	// The store warns about what it skips; the tests that feed it garbage check the results.
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(async () => {
	vi.restoreAllMocks();
	await fs.rm(dir, { recursive: true, force: true });
});

describe("LooksStore: the happy path", () => {
	it("lists nothing when there is no file, and does not make one", async () => {
		expect(await store.list()).toEqual([]);
		expect(await files()).toEqual([]);
	});

	it("saves a look and lists it back as an own look", async () => {
		const mine = own("Mine");
		const saved = await store.save(mine);
		expect(saved).toHaveLength(1);
		expect(saved[0]).toMatchObject({ id: mine.id, name: "Mine", source: "mine" });
		expect(await store.list()).toEqual(saved);
		expect(await store.list()).toEqual([mine]);
	});

	it("writes the file as { version: 1, looks } and nothing else", async () => {
		await store.save(own("Mine"));
		const parsed = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
		expect(Object.keys(parsed).sort()).toEqual(["looks", "version"]);
		expect(parsed.version).toBe(1);
		expect(await files()).toEqual(["looks.json"]);
	});

	it("creates the folder when it is not there yet", async () => {
		const nested = new LooksStore(path.join(dir, "not", "yet", "looks.json"));
		await nested.save(own("Mine"));
		expect(await nested.list()).toHaveLength(1);
	});

	it("sets source to mine even when the look says app", async () => {
		const asked = { ...own("Mine"), source: "app" as const };
		const saved = await store.save(asked);
		expect(saved[0].source).toBe("mine");
	});

	it("cleans the name on the way in", async () => {
		const asked = { ...own("Mine"), name: "  Mon  look \n" };
		const saved = await store.save(asked);
		expect(saved[0].name).toBe("Mon look");
	});

	it("keeps Greek letters and an emoji in a name, unchanged", async () => {
		const name = `Το δικό μου ${CLAPPER}`;
		await store.save(own(name));
		expect((await store.list())[0].name).toBe(name);
		expect((await onDisk())[0].name).toBe(name);
		expect(await files()).toEqual(["looks.json"]);
	});

	it("clamps every number it is given", async () => {
		const wild = own("Wild");
		wild.positions.portrait.columnPct = 500;
		wild.subtitle.fontSize = 9999;
		const [saved] = await store.save(wild);
		expect(saved.positions.portrait.columnPct).toBeLessThanOrEqual(72.22);
		expect(saved.subtitle.fontSize).toBe(200);
		expect((await onDisk())[0].subtitle.fontSize).toBe(200);
	});

	it("saves under an existing id by replacing that look, in its place", async () => {
		const first = own("A");
		const second = own("B", [first]);
		await store.save(first);
		await store.save(second);
		const edited = { ...first, subtitle: { ...first.subtitle, color: "#010203" } };
		const saved = await store.save(edited);
		expect(saved.map((look) => look.id)).toEqual([first.id, second.id]);
		expect(saved[0].subtitle.color).toBe("#010203");
	});

	it("leaves one look when the same name is saved twice through myLookFrom, with the first id", async () => {
		const first = own("A");
		await store.save(first);
		const second = myLookFrom(base(), "a", await store.list());
		const saved = await store.save(second);
		expect(saved).toHaveLength(1);
		expect(saved[0].id).toBe(first.id);
		expect(saved[0].name).toBe("a");
	});

	// Ruling: the store, not its callers, decides what a taken name means. A caller reads the list,
	// names the look with `myLookFrom` and saves: two callers (the pane, and Claude's
	// saveCaptionLook) can do that at once with the same name and both find it free. Under the
	// lock the later save finds the first one and replaces it, as `myLookFrom` would have.
	it("replaces the look that has the name, keeping its id, when a save under another id names it", async () => {
		const first = own("Launch");
		const raced = myLookFrom(base("neon"), "launch", [], () => "mine_00000002");
		expect(raced.id).not.toBe(first.id);
		await store.save(first);
		const saved = await store.save(raced);
		expect(saved).toHaveLength(1);
		expect(saved[0].id).toBe(first.id);
		expect(saved[0].name).toBe("launch");
		expect(saved[0].subtitle.color).toBe(base("neon").subtitle.color);
		expect(await onDisk()).toHaveLength(1);
	});

	it("leaves one look when two saves of one name, made from the same list, start together", async () => {
		const a = myLookFrom(base(), "Launch", [], () => "mine_0000000a");
		const b = myLookFrom(base("neon"), "LAUNCH", [], () => "mine_0000000b");
		const [, afterB] = await Promise.all([store.save(a), store.save(b)]);
		expect(afterB).toHaveLength(1);
		expect(await store.list()).toHaveLength(1);
		expect((await store.list())[0].id).toBe("mine_0000000a");
	});

	it("does not take a name for another when the id is the look's own: a rename of a look is by id", async () => {
		const a = own("A");
		const b = own("B", [a]);
		await store.save(a);
		await store.save(b);
		const renamed = { ...a, name: "A renamed" };
		const saved = await store.save(renamed);
		expect(saved.map((look) => look.name)).toEqual(["A renamed", "B"]);
	});

	it("replaces by name before it counts the limit: a full file still takes a look of a name it has", async () => {
		const looks: Look[] = [];
		for (let i = 0; i < MY_LOOKS_MAX; i++) {
			looks.push({ ...own(`Look ${i}`), id: `mine_${String(i).padStart(8, "0")}` });
		}
		await writeFile({ version: 1, looks });
		const raced = myLookFrom(base("neon"), "look 7", [], () => "mine_0000000f");
		const saved = await store.save(raced);
		expect(saved).toHaveLength(MY_LOOKS_MAX);
		expect(saved[7].id).toBe(looks[7].id);
		expect(saved[7].subtitle.color).toBe(base("neon").subtitle.color);
	});

	it("removes a look by id", async () => {
		const a = own("A");
		const b = own("B", [a]);
		await store.save(a);
		await store.save(b);
		const left = await store.remove(a.id);
		expect(left.map((look) => look.id)).toEqual([b.id]);
		expect((await onDisk()).map((look) => look.id)).toEqual([b.id]);
	});

	it("builds no file name from a look name or an id", async () => {
		const odd = own("../../evil/..\\x:y*?");
		await store.save(odd);
		expect(await files()).toEqual(["looks.json"]);
	});
});

describe("LooksStore: what it refuses", () => {
	it("refuses the id of a look that ships with the app", async () => {
		for (const built of BUILT_IN_LOOKS) {
			await expect(store.save({ ...own("X"), id: built.id })).rejects.toBeInstanceOf(
				LooksStoreError,
			);
		}
		expect(await files()).toEqual([]);
	});

	it("refuses what is not a look, and writes nothing", async () => {
		const notLooks: unknown[] = [
			null,
			"look",
			42,
			[],
			{},
			{ id: "x" },
			{ ...own("X"), version: 2 },
			{ ...own("X"), subtitle: null },
		];
		for (const bad of notLooks) {
			await expect(store.save(bad as Look), JSON.stringify(bad)).rejects.toBeInstanceOf(
				LooksStoreError,
			);
		}
		expect(await files()).toEqual([]);
	});

	it("refuses a look with a number that is not finite", async () => {
		const bad = own("Bad");
		bad.subtitle.fontSize = Number.NaN;
		await expect(store.save(bad)).rejects.toBeInstanceOf(LooksStoreError);
		expect(await files()).toEqual([]);
	});

	it("refuses a name with nothing left in it", async () => {
		await expect(store.save({ ...own("X"), name: " \n " })).rejects.toBeInstanceOf(LooksStoreError);
		expect(await files()).toEqual([]);
	});

	it("refuses an id that is empty, over 64 characters or holds a control character", async () => {
		for (const id of ["", "x".repeat(65), "a\nb", "a\u0000b", 7 as unknown as string]) {
			await expect(store.save({ ...own("X"), id }), JSON.stringify(id)).rejects.toBeInstanceOf(
				LooksStoreError,
			);
		}
		expect(await files()).toEqual([]);
	});

	it("refuses a new look past the limit, but still replaces one at the limit", async () => {
		const looks: Look[] = [];
		for (let i = 0; i < MY_LOOKS_MAX; i++) {
			looks.push({ ...own(`Look ${i}`), id: `mine_${String(i).padStart(8, "0")}` });
		}
		await writeFile({ version: 1, looks });
		expect(await store.list()).toHaveLength(MY_LOOKS_MAX);

		await expect(store.save(own("One too many"))).rejects.toBeInstanceOf(LooksStoreError);
		expect(await onDisk()).toHaveLength(MY_LOOKS_MAX);

		const edited = { ...looks[7], subtitle: { ...looks[7].subtitle, color: "#0a0b0c" } };
		const saved = await store.save(edited);
		expect(saved).toHaveLength(MY_LOOKS_MAX);
		expect(saved[7].subtitle.color).toBe("#0a0b0c");
	});

	it("does not list past the limit when a hand-edited file holds more", async () => {
		const looks: Look[] = [];
		for (let i = 0; i < MY_LOOKS_MAX + 5; i++) {
			looks.push({ ...own(`Look ${i}`), id: `mine_${String(i).padStart(8, "0")}` });
		}
		await writeFile({ version: 1, looks });
		expect(await store.list()).toHaveLength(MY_LOOKS_MAX);
	});
});

describe("LooksStore: a file it did not write", () => {
	it("keeps the good looks of a file that also holds a look with no fields and one from a newer build", async () => {
		const good = own("Good");
		const newer = { ...own("Newer", [good]), version: 2 };
		await writeFile({ version: 1, looks: [good, { id: "x" }, newer] });
		expect(await store.list()).toEqual([good]);
		// Reading writes nothing.
		expect(await files()).toEqual(["looks.json"]);
	});

	it("drops the bad entries at the next write, and moves nothing aside", async () => {
		const good = own("Good");
		const newer = { ...own("Newer", [good]), version: 2 };
		await writeFile({ version: 1, looks: [good, { id: "x" }, newer] });
		const added = own("Added", [good]);
		const saved = await store.save(added);
		expect(saved.map((look) => look.id)).toEqual([good.id, added.id]);
		expect((await onDisk()).map((look) => look.id)).toEqual([good.id, added.id]);
		expect(await files()).toEqual(["looks.json"]);
	});

	it("skips a look whose number is 1e999 (it parses as infinity) and keeps the others", async () => {
		const good = own("Good");
		const text = JSON.stringify({ version: 1, looks: [own("Huge"), good] }).replace(
			/"fontSize":\d+(\.\d+)?/,
			'"fontSize":1e999',
		);
		expect(text).toContain("1e999");
		await writeFile(text);
		expect((await store.list()).map((look) => look.name)).toEqual(["Good"]);
	});

	it("clamps a number that is out of range instead of skipping the look", async () => {
		const wild = own("Wild");
		wild.positions.portrait.columnPct = 500;
		await writeFile({ version: 1, looks: [wild] });
		const [read] = await store.list();
		expect(read.positions.portrait.columnPct).toBeLessThanOrEqual(72.22);
	});

	it("reads source app as mine, and skips a look that has the id of a built-in", async () => {
		const sneaky = { ...own("Sneaky"), source: "app" as const };
		const shadow = { ...own("Shadow"), id: "filmareto" };
		await writeFile({ version: 1, looks: [sneaky, shadow] });
		const listed = await store.list();
		expect(listed.map((look) => [look.name, look.source])).toEqual([["Sneaky", "mine"]]);
	});

	it("keeps the first of two looks with the same id", async () => {
		const first = own("First");
		const second = { ...own("Second"), id: first.id };
		await writeFile({ version: 1, looks: [first, second] });
		expect((await store.list()).map((look) => look.name)).toEqual(["First"]);
	});

	it("cleans a hand-edited name, and skips a look whose name is nothing", async () => {
		const loud = { ...own("Loud"), name: `  A\n${"b".repeat(200)} ` };
		const blank = { ...own("Blank"), name: "\n  \u0000" };
		await writeFile({ version: 1, looks: [loud, blank] });
		const listed = await store.list();
		expect(listed).toHaveLength(1);
		expect(listed[0].name).toBe(cleanLookName(loud.name));
		expect(Array.from(listed[0].name).length).toBeLessThanOrEqual(40);
	});

	it("bounds the fx numbers of a hand-edited look", async () => {
		const edited = own("Edited");
		edited.subtitle.fx = {
			trackingEm: 1e6,
			bevel: -4,
			hardShadow: { color: "#000", xEm: 1e9, yEm: 1e9 },
		};
		await writeFile({ version: 1, looks: [edited] });
		const [read] = await store.list();
		expect(read.subtitle.fx?.trackingEm).toBe(0.5);
		expect(read.subtitle.fx?.bevel).toBe(0);
		expect(read.subtitle.fx?.hardShadow?.xEm).toBe(1);
	});

	it("reads [] from a file that is not JSON, and never throws", async () => {
		for (const text of ["not json", "", "   ", "{", "null", "42", '"looks"', "[]", "[1,2]"]) {
			await writeFile(text);
			expect(await store.list(), JSON.stringify(text)).toEqual([]);
		}
	});

	it("reads [] from a file of another version, or whose looks are not a list", async () => {
		const good = own("Good");
		for (const content of [
			{ version: 2, looks: [good] },
			{ version: "1", looks: [good] },
			{ looks: [good] },
			{ version: 1 },
			{ version: 1, looks: { a: good } },
			{ version: 1, looks: "none" },
		]) {
			await writeFile(content);
			expect(await store.list(), JSON.stringify(content)).toEqual([]);
		}
		expect(await files()).toEqual(["looks.json"]);
	});

	it("reads the same list twice from a file it has not touched, and never writes while reading", async () => {
		await writeFile("not json");
		await store.list();
		await store.list();
		expect(await files()).toEqual(["looks.json"]);
		expect(await fs.readFile(file, "utf8")).toBe("not json");
	});

	it("reports a failure to read (the path is a folder) instead of pretending the file is empty", async () => {
		await fs.mkdir(file);
		await expect(store.list()).rejects.toThrow();
	});
});

describe("LooksStore: a file that is not a looks file is moved aside, never overwritten", () => {
	async function corruptFiles(): Promise<string[]> {
		return (await files()).filter((name) => /^looks\.corrupt-.+\.json$/.test(name));
	}

	it("moves a file of another version aside before the save, and writes the new one", async () => {
		const old = JSON.stringify({ version: 2, looks: [own("Future")] });
		await writeFile(old);
		const mine = own("Mine");
		await store.save(mine);
		const aside = await corruptFiles();
		expect(aside).toHaveLength(1);
		expect(await fs.readFile(path.join(dir, aside[0]), "utf8")).toBe(old);
		expect((await onDisk()).map((look) => look.id)).toEqual([mine.id]);
		expect(await files()).toEqual([aside[0], "looks.json"].sort());
	});

	it("moves a file that is not JSON aside before the save", async () => {
		await writeFile("not json");
		await store.save(own("Mine"));
		const aside = await corruptFiles();
		expect(aside).toHaveLength(1);
		expect(await fs.readFile(path.join(dir, aside[0]), "utf8")).toBe("not json");
		expect(await onDisk()).toHaveLength(1);
	});

	it("keeps every one of two corrupt files, even in the same millisecond", async () => {
		vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
		await writeFile("first garbage");
		await store.save(own("One"));
		await writeFile("second garbage");
		await store.save(own("Two"));
		const aside = await corruptFiles();
		expect(aside).toHaveLength(2);
		const texts = await Promise.all(aside.map((name) => fs.readFile(path.join(dir, name), "utf8")));
		expect(texts.sort()).toEqual(["first garbage", "second garbage"]);
	});

	it("saves nothing, and keeps the old file, when it cannot move it aside", async () => {
		await writeFile("not json");
		const rename = vi
			.spyOn(fs, "rename")
			.mockRejectedValue(Object.assign(new Error("no"), { code: "EIO" }));
		await expect(store.save(own("Mine"))).rejects.toThrow();
		rename.mockRestore();
		expect(await fs.readFile(file, "utf8")).toBe("not json");
		expect((await files()).filter((name) => name.includes(".tmp"))).toEqual([]);
	});

	it("does not move a good file aside", async () => {
		await store.save(own("A"));
		await store.save(own("B"));
		expect(await corruptFiles()).toEqual([]);
	});
});

describe("LooksStore: remove and the write chain", () => {
	it("changes nothing for an id that is not there, not even a byte of the file", async () => {
		const a = own("A");
		await store.save(a);
		const before = await fs.readFile(file, "utf8");
		const left = await store.remove("unknown");
		expect(left).toEqual([a]);
		expect(await fs.readFile(file, "utf8")).toBe(before);
	});

	it("touches nothing on disk for an unknown id, in a file that holds bad entries", async () => {
		const text = JSON.stringify({ version: 1, looks: [own("Good"), { id: "x" }] });
		await writeFile(text);
		await store.remove("unknown");
		expect(await fs.readFile(file, "utf8")).toBe(text);
		await writeFile("not json");
		expect(await store.remove("unknown")).toEqual([]);
		expect(await files()).toEqual(["looks.json"]);
	});

	it("removes by id and drops the bad entries with it", async () => {
		const a = own("A");
		const b = own("B", [a]);
		await writeFile({ version: 1, looks: [a, { id: "x" }, b] });
		await store.remove(a.id);
		expect((await onDisk()).map((look) => look.id)).toEqual([b.id]);
	});

	it("lands two saves that start together", async () => {
		const a = own("A");
		const b = own("B", [a]);
		await Promise.all([store.save(a), store.save(b)]);
		expect((await store.list()).map((look) => look.name).sort()).toEqual(["A", "B"]);
	});

	it("lands twenty saves and a remove that start together, in the order they were asked", async () => {
		const looks: Look[] = [];
		for (let i = 0; i < 20; i++) looks.push(own(`Look ${i}`, looks));
		await Promise.all([...looks.map((look) => store.save(look)), store.remove(looks[3].id)]);
		const names = (await store.list()).map((look) => look.name);
		expect(names).toHaveLength(19);
		expect(names).not.toContain("Look 3");
		expect(names[0]).toBe("Look 0");
	});

	it("goes on after a refused save", async () => {
		await expect(store.save({} as Look)).rejects.toBeInstanceOf(LooksStoreError);
		await store.save(own("A"));
		expect(await store.list()).toHaveLength(1);
	});

	it("leaves no temp file behind", async () => {
		await store.save(own("A"));
		await store.save(own("B"));
		await store.remove("nothing");
		expect(await files()).toEqual(["looks.json"]);
	});
});

describe("LooksStore: what an older build's save loses (decision 13)", () => {
	it("rewrites the other looks from what this build reads, so a field it does not know is dropped", async () => {
		const a = own("A");
		const aWithFuture = { ...a, subtitle: { ...a.subtitle, futureField: "kept?" } };
		await writeFile({ version: 1, looks: [aWithFuture] });
		expect(JSON.stringify(await onDisk())).toContain("futureField");

		await store.save(own("B", [a]));
		expect(JSON.stringify(await onDisk())).not.toContain("futureField");
		expect((await onDisk()).map((look) => look.name)).toEqual(["A", "B"]);
	});

	it("also drops a whole look this build cannot read, a newer one among them", async () => {
		const a = own("A");
		const newer = { ...own("Newer", [a]), version: 2 };
		await writeFile({ version: 1, looks: [a, newer] });
		await store.save(own("B", [a]));
		expect((await onDisk()).map((look) => look.name)).toEqual(["A", "B"]);
	});
});
