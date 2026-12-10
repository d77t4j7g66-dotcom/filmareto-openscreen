import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RETIRED_TEMPLATE_IDS, SHOWN_BUILTIN_TEMPLATE_IDS, visibleTemplates } from "./retired";

const templatesDir = path.join(__dirname, "templates");
const folders = readdirSync(templatesDir, { withFileTypes: true })
	.filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"))
	.map((entry) => entry.name);

describe("retired templates", () => {
	it("drops the four built-in templates and keeps every other one", () => {
		const list = [
			"builtin:hook",
			"builtin:lower-third",
			"builtin:word-pill",
			"builtin:cta-follow",
			"user:mine",
			"builtin:other",
		].map((id) => ({ id }));
		expect(visibleTemplates(list).map((t) => t.id)).toEqual(["user:mine", "builtin:other"]);
	});

	// A new template folder fails here and forces a decision: retire it, or show it.
	it("names exactly the template folders that ship", () => {
		expect([...RETIRED_TEMPLATE_IDS, ...SHOWN_BUILTIN_TEMPLATE_IDS].sort()).toEqual(
			folders.map((f) => `builtin:${f}`).sort(),
		);
	});

	// Old projects re-render them by id, so the folders stay.
	it("still ships each folder's index.html", () => {
		for (const folder of folders) {
			expect(existsSync(path.join(templatesDir, folder, "index.html"))).toBe(true);
		}
	});
});
