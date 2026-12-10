// LooksStore: main-process owner of the owner's own looks. One file, `looks.json`, in the app's data
// folder: `{ "version": 1, "looks": [...] }`. Like StylePresetService it takes the path from outside,
// so this module imports nothing from `electron`, and it serialises every write per instance (one
// shared instance in the main process).
//
// The file can be edited by hand and can come from another build, so nothing in it is trusted:
//  - every entry is read through `checkMyLook` (`readLook`, so every number is clamped, a name is
//    cleaned and a built-in's id is refused); an entry that fails is skipped and a warning says so;
//  - a file that is not a looks file (not JSON, not an object, `version` other than 1, `looks` not a
//    list) reads as no looks, and is moved aside to `looks.corrupt-<timestamp>.json` before the next
//    write, never overwritten: a newer build's file survives an older build's first save;
//  - reading never writes, and content never makes it throw. A failure of the disk itself (a folder
//    where the file should be, no permission) does throw, and a save then writes nothing.
//
// No file is ever named after a look's name or id.

import { randomUUID } from "node:crypto";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { checkMyLook, MY_LOOKS_MAX, sameLookName } from "../../src/lib/ai-edition/looks/mine";
import type { Look } from "../../src/lib/ai-edition/looks/model";
import { renameWithRetry } from "../atomic-rename";

/** The `version` of the file this build reads and writes. */
const FILE_VERSION = 1;

export type LooksStoreErrorCode = "INVALID_LOOK" | "TOO_MANY";

/** A look the store refuses (not a look, a built-in's id, no name) or a store that is full. */
export class LooksStoreError extends Error {
	constructor(
		public readonly code: LooksStoreErrorCode,
		message: string,
	) {
		super(message);
		this.name = "LooksStoreError";
	}
}

interface FileState {
	/** The own looks the file holds that this build can read, in the file's order. */
	looks: Look[];
	/** The file is there but is not a looks file this build can read. */
	unreadable: boolean;
}

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === "ENOENT";

const exists = (target: string): Promise<boolean> =>
	fs.access(target).then(
		() => true,
		() => false,
	);

export class LooksStore {
	/** Every write runs through this one chain, so two saves that start together both land. */
	private writeTail: Promise<void> = Promise.resolve();

	constructor(private readonly filePath: string) {}

	/** The own looks, every one checked. `[]` for a file that is missing or not a looks file. */
	async list(): Promise<Look[]> {
		return (await this.readState()).looks;
	}

	/**
	 * Adds `look`, or replaces the look that has its id. The look is read through `readLook`, so its
	 * numbers are clamped; it is saved with `source: "mine"` and a cleaned name. Refuses a look that
	 * is not one, the id of a built-in, an empty name, and a new look past `MY_LOOKS_MAX`.
	 *
	 * Ruling: a name is also a key, decided here under the lock. A caller reads the list, names the
	 * look with `myLookFrom` and saves, and the pane and Claude's saveCaptionLook can do that at the
	 * same time with the same name, each finding it free. A look whose id nobody has, but whose name
	 * (case-insensitive) another look has, therefore replaces that look and keeps ITS id, as
	 * `myLookFrom` would have named it had it seen the file. Cost: a caller that wanted two looks of
	 * one name under two ids gets one; no caller wants that (two tiles of one name cannot be told
	 * apart). The look that results is in the list this returns. The browser shim (dev only, one
	 * writer, the pane's queue) saves by id alone: it has no second writer to race.
	 */
	async save(look: Look): Promise<Look[]> {
		const checked = checkMyLook(look);
		if (!checked.ok) throw new LooksStoreError("INVALID_LOOK", checked.reason);
		const given = checked.look;
		return this.serialise(async () => {
			const state = await this.readState();
			let at = state.looks.findIndex((other) => other.id === given.id);
			let mine = given;
			if (at === -1) {
				at = state.looks.findIndex((other) => sameLookName(other.name, given.name));
				if (at !== -1) mine = { ...given, id: state.looks[at].id };
			}
			if (at === -1 && state.looks.length >= MY_LOOKS_MAX) {
				throw new LooksStoreError("TOO_MANY", `There is room for ${MY_LOOKS_MAX} own looks.`);
			}
			const next =
				at === -1
					? [...state.looks, mine]
					: state.looks.map((other, index) => (index === at ? mine : other));
			await this.write(next, state);
			return next;
		});
	}

	/** Removes the look with this id. An id that is not there changes nothing, not even the file. */
	remove(id: string): Promise<Look[]> {
		return this.serialise(async () => {
			const state = await this.readState();
			if (!state.looks.some((look) => look.id === id)) return state.looks;
			const next = state.looks.filter((look) => look.id !== id);
			await this.write(next, state);
			return next;
		});
	}

	private async readState(): Promise<FileState> {
		let text: string;
		try {
			text = await fs.readFile(this.filePath, "utf8");
		} catch (error) {
			if (isMissing(error)) return { looks: [], unreadable: false };
			throw error;
		}
		let parsed: unknown;
		try {
			// A byte order mark is what an editor on Windows may put in front of a hand-edited file.
			parsed = JSON.parse(text.replace(/^﻿/, ""));
		} catch {
			console.warn("[looks] looks.json is not JSON: reading it as no looks");
			return { looks: [], unreadable: true };
		}
		const file = parsed as { version?: unknown; looks?: unknown } | null;
		if (
			typeof file !== "object" ||
			file === null ||
			Array.isArray(file) ||
			file.version !== FILE_VERSION ||
			!Array.isArray(file.looks)
		) {
			console.warn(
				"[looks] looks.json is not a looks file of this version: reading it as no looks",
			);
			return { looks: [], unreadable: true };
		}
		const looks: Look[] = [];
		const ids = new Set<string>();
		for (const [index, entry] of file.looks.entries()) {
			if (looks.length >= MY_LOOKS_MAX) {
				console.warn(
					`[looks] looks.json holds more than ${MY_LOOKS_MAX} looks: the rest is skipped`,
				);
				break;
			}
			let checked: ReturnType<typeof checkMyLook>;
			try {
				checked = checkMyLook(entry);
			} catch (error) {
				checked = { ok: false, reason: String(error) };
			}
			if (!checked.ok) {
				console.warn(`[looks] skipping entry ${index} of looks.json: ${checked.reason}`);
			} else if (ids.has(checked.look.id)) {
				console.warn(`[looks] skipping entry ${index} of looks.json: its id is taken`);
			} else {
				ids.add(checked.look.id);
				looks.push(checked.look);
			}
		}
		return { looks, unreadable: false };
	}

	/**
	 * Writes `looks` as the whole file. What this build could not read is not in `looks`, so it is
	 * gone from the file after this: an entry that failed `checkMyLook`, a look of a newer build, a
	 * field this build does not know in a look it did read (`readLook` rebuilds every look from the
	 * fields it knows). That is decision 13: an older build's save loses what a newer build wrote.
	 * The one thing kept is a file that is not a looks file at all, which is moved aside first.
	 */
	private async write(looks: Look[], state: FileState): Promise<void> {
		await fs.mkdir(path.dirname(this.filePath), { recursive: true });
		if (state.unreadable) await this.moveAside();
		const contents = `${JSON.stringify({ version: FILE_VERSION, looks }, null, 2)}\n`;
		await this.writeAtomic(contents);
	}

	/** `looks.json` to `looks.corrupt-<timestamp>.json`, under a name nothing else has. */
	private async moveAside(): Promise<void> {
		const { dir, name } = path.parse(this.filePath);
		for (let attempt = 0; ; attempt++) {
			const suffix = attempt === 0 ? "" : `-${attempt}`;
			const target = path.join(dir, `${name}.corrupt-${Date.now()}${suffix}.json`);
			if (await exists(target)) continue;
			await renameWithRetry(this.filePath, target);
			return;
		}
	}

	private serialise<T>(work: () => Promise<T>): Promise<T> {
		// Chained on both settlements: one failed write must not cancel the next.
		const run = this.writeTail.then(work, work);
		this.writeTail = run.then(
			() => undefined,
			() => undefined,
		);
		return run;
	}

	/** Temp file, flush, rename: a crash or a full disk mid-write leaves the old file whole. */
	private async writeAtomic(contents: string): Promise<void> {
		const tempPath = `${this.filePath}.tmp-${process.pid}-${randomUUID()}`;
		let handle: FileHandle | undefined;
		try {
			handle = await fs.open(tempPath, "w");
			await handle.writeFile(contents, "utf8");
			await handle.sync();
			await handle.close();
			handle = undefined;
			await renameWithRetry(tempPath, this.filePath);
		} catch (error) {
			await handle?.close().catch(() => undefined);
			await fs.unlink(tempPath).catch(() => undefined);
			throw error;
		}
	}
}
