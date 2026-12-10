// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { listHooks } from "@/lib/ai-edition/hooks/model";
import { fixtureDocument } from "@/lib/ai-edition/looks/lookDocument.testutil";
import { hookAtPlayhead } from "./HooksSection";

describe("hookAtPlayhead", () => {
	it("turns the line at the playhead into a hook on that line's time", () => {
		const next = hookAtPlayhead(fixtureDocument(), 100, "inverted");
		expect(next).not.toBeNull();
		const hooks = listHooks(next);
		expect(hooks).toHaveLength(1);
		expect(hooks[0].family).toBe("inverted");
		expect(hooks[0].startMs).toBe(0);
		expect(hooks[0].text.length).toBeGreaterThan(0);
	});

	it("takes the next line when the playhead is between lines, none after the last", () => {
		expect(hookAtPlayhead(fixtureDocument(), 60_000, "box")).toBeNull();
	});
});

describe("hookAtPlayhead on a hook", () => {
	it("makes nothing where a hook already plays", () => {
		const once = hookAtPlayhead(fixtureDocument(), 100, "box");
		expect(once && hookAtPlayhead(once, 100, "box")).toBeNull();
	});
});
