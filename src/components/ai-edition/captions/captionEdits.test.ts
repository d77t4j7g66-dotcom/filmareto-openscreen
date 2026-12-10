// The pane's one edit queue: each edit runs on the document the one before it left, shows at once,
// is saved once with one undo step, and a save that does not land takes back that edit and no other.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MeasureText } from "@/lib/ai-edition/annotations/placement";
import { builtInLook } from "@/lib/ai-edition/looks/catalog";
import { fixtureDocument } from "@/lib/ai-edition/looks/lookDocument.testutil";
import { withLook } from "@/lib/ai-edition/looks/project";
import { type AxcutDocument, createEmptyDocument } from "@/lib/ai-edition/schema";
import { useProjectStore } from "@/lib/ai-edition/store/projectStore";
import {
	applyEdit,
	applyLookToProjectGraphics,
	type CaptionEdit,
	resetCaptionEditQueue,
} from "./captionEdits";

vi.mock("@/native", () => ({ nativeBridgeClient: { aiEdition: {} } }));
vi.mock("@/native/client", () => ({ nativeBridgeClient: { aiEdition: {} } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

const realSave = useProjectStore.getState().saveDocument;

const docOf = (title = ""): AxcutDocument =>
	({
		...createEmptyDocument({ projectId: "p1", title: "Edits" }),
		legacyEditor: { captions: { enabled: true, note: title } },
	}) as unknown as AxcutDocument;

/** What the edits write: a note in the captions blob, so each edit is easy to see in the result. */
const noteOf = (doc: AxcutDocument | null): string =>
	((doc as unknown as { legacyEditor: { captions: { note: string } } }).legacyEditor.captions
		.note ?? "") as string;

/** An edit that appends `text` to the note: two of them show their order in what they leave. */
const append =
	(text: string): CaptionEdit =>
	(doc) =>
		({
			...doc,
			legacyEditor: { captions: { enabled: true, note: `${noteOf(doc)}${text}` } },
		}) as unknown as AxcutDocument;

type Landing = { document: AxcutDocument; land: (saved: boolean) => void };

/** A store whose saves wait until the test lets them land. */
function deferredStore(document: AxcutDocument) {
	const pending: Landing[] = [];
	const saveDocument = vi.fn(
		(next: AxcutDocument, _opts: unknown) =>
			new Promise<boolean>((resolve) => {
				pending.push({
					document: next,
					land: (saved) => {
						if (saved) useProjectStore.setState({ document: next });
						resolve(saved);
					},
				});
			}),
	);
	useProjectStore.setState({ projectId: "p1", document, saveDocument });
	return { saveDocument, pending };
}

const stored = (): AxcutDocument => useProjectStore.getState().document as AxcutDocument;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
	resetCaptionEditQueue();
	useProjectStore.getState().clear();
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	resetCaptionEditQueue();
	useProjectStore.setState({ saveDocument: realSave });
	vi.restoreAllMocks();
});

describe("applyEdit", () => {
	it("shows the edit at once, then saves it once, with the document it came from as the history base", async () => {
		const before = docOf();
		const { saveDocument, pending } = deferredStore(before);
		const done = applyEdit(append("A"));
		await settle();
		// On screen before the save has come back, and not recorded as an undo step by that write.
		expect(noteOf(stored())).toBe("A");
		expect(saveDocument).toHaveBeenCalledTimes(1);
		expect(saveDocument.mock.calls[0][1]).toEqual({ history: true, historyBase: before });
		pending[0].land(true);
		await expect(done).resolves.toBe(true);
		expect(noteOf(stored())).toBe("A");
	});

	it("runs edits one after the other, each on the document the one before it left", async () => {
		const { saveDocument, pending } = deferredStore(docOf());
		const first = applyEdit(append("A"));
		const second = applyEdit(append("B"));
		await settle();
		// The second has not started: the first is still being saved.
		expect(saveDocument).toHaveBeenCalledTimes(1);
		pending[0].land(true);
		await first;
		await settle();
		expect(saveDocument).toHaveBeenCalledTimes(2);
		expect(noteOf(pending[1].document)).toBe("AB");
		pending[1].land(true);
		await second;
		expect(noteOf(stored())).toBe("AB");
	});

	it("saves nothing, and says it is done, for an edit that changes nothing", async () => {
		const { saveDocument } = deferredStore(docOf());
		await expect(applyEdit((doc) => doc)).resolves.toBe(true);
		expect(saveDocument).not.toHaveBeenCalled();
	});

	it("takes back an edit whose save did not land, and only that one", async () => {
		const { pending } = deferredStore(docOf());
		const first = applyEdit(append("A"));
		const second = applyEdit(append("B"));
		await settle();
		pending[0].land(false);
		await expect(first).resolves.toBe(false);
		// The first is off the screen again, and the second was built on what is there now.
		await settle();
		expect(noteOf(pending[1].document)).toBe("B");
		pending[1].land(true);
		await expect(second).resolves.toBe(true);
		expect(noteOf(stored())).toBe("B");
	});

	it("leaves what an earlier edit saved when a later one fails", async () => {
		const { pending } = deferredStore(docOf());
		const first = applyEdit(append("A"));
		const second = applyEdit(append("B"));
		await settle();
		pending[0].land(true);
		await first;
		await settle();
		expect(noteOf(stored())).toBe("AB");
		pending[1].land(false);
		await expect(second).resolves.toBe(false);
		expect(noteOf(stored())).toBe("A");
	});

	it("takes the edit back when the save throws, and goes on with the next", async () => {
		const before = docOf();
		const saveDocument = vi
			.fn()
			.mockRejectedValueOnce(new Error("disk full"))
			.mockImplementation(async (next: AxcutDocument) => {
				useProjectStore.setState({ document: next });
				return true;
			});
		useProjectStore.setState({ projectId: "p1", document: before, saveDocument });
		await expect(applyEdit(append("A"))).resolves.toBe(false);
		expect(stored()).toBe(before);
		await expect(applyEdit(append("B"))).resolves.toBe(true);
		expect(noteOf(stored())).toBe("B");
	});

	it("does not put the previous document back over one that replaced the edit's (an undo)", async () => {
		const { pending } = deferredStore(docOf());
		const done = applyEdit(append("A"));
		await settle();
		const undone = docOf("undone");
		useProjectStore.setState({ document: undone });
		pending[0].land(false);
		await done;
		expect(stored()).toBe(undone);
	});

	it("says, just before it takes the edit back, that it is about to", async () => {
		const { pending } = deferredStore(docOf());
		let heldAtRollback: AxcutDocument | null = null;
		const done = applyEdit(append("A"), {
			onRollback: () => {
				heldAtRollback = stored();
			},
		});
		await settle();
		pending[0].land(false);
		await done;
		// Still the edit's document when told, and the previous one afterwards.
		expect(noteOf(heldAtRollback)).toBe("A");
		expect(noteOf(stored())).toBe("");
	});

	it("does not call that back for an edit that landed", async () => {
		const { pending } = deferredStore(docOf());
		const onRollback = vi.fn();
		const done = applyEdit(append("A"), { onRollback });
		await settle();
		pending[0].land(true);
		await done;
		expect(onRollback).not.toHaveBeenCalled();
	});

	it("does not stop the queue when an edit throws", async () => {
		const { saveDocument } = deferredStore(docOf());
		saveDocument.mockImplementation(async (next: AxcutDocument) => {
			useProjectStore.setState({ document: next });
			return true;
		});
		await expect(
			applyEdit(() => {
				throw new Error("no transcript");
			}),
		).resolves.toBe(false);
		await expect(applyEdit(append("B"))).resolves.toBe(true);
		expect(noteOf(stored())).toBe("B");
	});

	it("writes nothing when there is no project", async () => {
		const saveDocument = vi.fn(async () => true);
		useProjectStore.setState({ projectId: null, document: null, saveDocument });
		await expect(applyEdit(append("A"))).resolves.toBe(false);
		expect(saveDocument).not.toHaveBeenCalled();
	});

	it("does not write an edit asked for in one project over the next one", async () => {
		const { saveDocument, pending } = deferredStore(docOf());
		const first = applyEdit(append("A"));
		const second = applyEdit(append("B"));
		await settle();
		// The user opens another project while the first edit is being saved.
		const other = docOf("other");
		useProjectStore.setState({ projectId: "p2", document: other });
		pending[0].land(false);
		await first;
		await expect(second).resolves.toBe(false);
		expect(saveDocument).toHaveBeenCalledTimes(1);
		expect(stored()).toBe(other);
	});
});

describe("applyLookToProjectGraphics", () => {
	const measure: MeasureText = (content, style) => ({
		width: content.length * style.fontSize * 0.5,
		height: style.fontSize * 1.2,
	});
	const title = (id: string) =>
		({
			id,
			startMs: 0,
			endMs: 2000,
			type: "text",
			content: "Hello",
			space: "frame",
			position: { x: 40, y: 45 },
			size: { width: 20, height: 10 },
			style: {
				color: "#ffffff",
				backgroundColor: "transparent",
				fontSize: 32,
				fontFamily: "Inter",
				fontWeight: "bold",
				fontStyle: "normal",
				textDecoration: "none",
				textAlign: "center",
				textAnimation: "none",
			},
			zIndex: 1,
		}) as unknown as AxcutDocument["annotations"][number];
	const key = (id: string) =>
		({
			...title(id),
			type: "image",
			content: "data:old",
			annotationSource: "keycap",
			keycapToken: "⌘",
		}) as unknown as AxcutDocument["annotations"][number];

	function looked(annotations: AxcutDocument["annotations"], withLookOn = true): AxcutDocument {
		const doc = { ...fixtureDocument(), annotations };
		const look = builtInLook("filmareto");
		return withLookOn && look ? withLook(doc, look) : doc;
	}
	const titleOf = (doc: AxcutDocument | null, id: string) =>
		doc?.annotations.find((a) => a.id === id);

	function landingStore(document: AxcutDocument) {
		const saveDocument = vi.fn(async (next: AxcutDocument, _o: unknown) => {
			useProjectStore.setState({ document: next });
			return true;
		});
		useProjectStore.setState({ projectId: document.project.id, document, saveDocument });
		return saveDocument;
	}

	it("makes one save and one undo step for two titles", async () => {
		const before = looked([title("t1"), title("t2")]);
		const saveDocument = landingStore(before);
		const counts = await applyLookToProjectGraphics({ measure, renderKeycap: () => null });
		expect(counts).toMatchObject({ titles: 2 });
		expect(saveDocument).toHaveBeenCalledTimes(1);
		expect(saveDocument.mock.calls[0][1]).toEqual({ history: true, historyBase: before });
		expect(
			titleOf(stored(), "t1")?.type === "text" && (titleOf(stored(), "t1") as never),
		).toBeTruthy();
		expect((titleOf(stored(), "t1") as { style: { fontFamily: string } }).style.fontFamily).toBe(
			"Geologica Black",
		);
		// The history base is the untouched document: Ctrl+Z brings it back.
		expect(saveDocument.mock.calls[0][1]).toMatchObject({ historyBase: before });
		expect((titleOf(before, "t1") as { style: { fontFamily: string } }).style.fontFamily).toBe(
			"Inter",
		);
	});

	it("builds on the latest document: a title added during the keycap render is kept and dressed", async () => {
		landingStore(looked([title("t1"), key("k1")]));
		let release: (url: string | null) => void = () => undefined;
		const done = applyLookToProjectGraphics({
			measure,
			renderKeycap: () => new Promise<string | null>((resolve) => (release = resolve)),
		});
		await settle();
		useProjectStore.setState({
			document: { ...stored(), annotations: [...stored().annotations, title("t2")] },
		});
		release("data:new");
		const counts = await done;
		expect(counts).toMatchObject({ titles: 2, keycapsRedrawn: 1 });
		expect(titleOf(stored(), "t2")).toBeTruthy();
		expect((titleOf(stored(), "t2") as { style: { fontFamily: string } }).style.fontFamily).toBe(
			"Geologica Black",
		);
	});

	it("returns null and saves nothing when the project changed during the awaits", async () => {
		const saveDocument = landingStore(looked([title("t1"), key("k1")]));
		let release: (url: string | null) => void = () => undefined;
		const done = applyLookToProjectGraphics({
			measure,
			renderKeycap: () => new Promise<string | null>((resolve) => (release = resolve)),
		});
		await settle();
		useProjectStore.setState({ projectId: "other" });
		release("data:new");
		await expect(done).resolves.toBeNull();
		expect(saveDocument).not.toHaveBeenCalled();
	});

	it("still saves, and counts the cap as left, when a keycap fails to render", async () => {
		const saveDocument = landingStore(looked([title("t1"), key("k1")]));
		const counts = await applyLookToProjectGraphics({ measure, renderKeycap: () => null });
		expect(counts).toMatchObject({ titles: 1, keycapsRedrawn: 0, keycapsLeft: 1 });
		expect(saveDocument).toHaveBeenCalledTimes(1);
	});

	it("skips the redrawn keycaps and counts them left when the look changed during the render", async () => {
		landingStore(looked([title("t1"), key("k1")]));
		let release: (url: string | null) => void = () => undefined;
		const done = applyLookToProjectGraphics({
			measure,
			renderKeycap: () => new Promise<string | null>((resolve) => (release = resolve)),
		});
		await settle();
		// The user switches to another look while the key picture is drawn in the old one.
		const other = builtInLook("editorial");
		if (!other) throw new Error("editorial");
		useProjectStore.setState({ document: withLook(stored(), other) });
		release("data:old-look");
		const counts = await done;
		expect(counts).toMatchObject({ titles: 1, keycapsRedrawn: 0, keycapsLeft: 1 });
		const cap = titleOf(stored(), "k1");
		expect(cap?.type === "image" && cap.content).toBe("data:old");
		// The title took the new look all the same.
		expect((titleOf(stored(), "t1") as { style: { fontFamily: string } }).style.fontFamily).toBe(
			"Inter",
		);
	});

	it("still redraws the keycaps when the look is the same after the render", async () => {
		landingStore(looked([key("k1")]));
		const counts = await applyLookToProjectGraphics({ measure, renderKeycap: () => "data:new" });
		expect(counts).toMatchObject({ keycapsRedrawn: 1, keycapsLeft: 0 });
	});

	it("calls onNothing when there is no graphic, and when a second press changes nothing", async () => {
		const noGraphics = landingStore(looked([]));
		const onNothing = vi.fn();
		await expect(applyLookToProjectGraphics({ measure, onNothing })).resolves.toBeNull();
		expect(onNothing).toHaveBeenCalledTimes(1);
		expect(noGraphics).not.toHaveBeenCalled();
		landingStore(looked([title("t1")]));
		const second = vi.fn();
		await applyLookToProjectGraphics({ measure, onNothing: second });
		expect(second).not.toHaveBeenCalled();
		await applyLookToProjectGraphics({ measure, onNothing: second });
		expect(second).toHaveBeenCalledTimes(1);
	});

	it("does not call onNothing for no look, another project or a save that did not land", async () => {
		const onNothing = vi.fn();
		landingStore(looked([title("t1")], false));
		await applyLookToProjectGraphics({ measure, onNothing });
		const doc = looked([title("t1")]);
		useProjectStore.setState({
			projectId: doc.project.id,
			document: doc,
			saveDocument: vi.fn(async () => false),
		});
		await applyLookToProjectGraphics({ measure, onNothing });
		expect(onNothing).not.toHaveBeenCalled();
	});

	it("is null, with no save, when there is nothing to change", async () => {
		const saveDocument = landingStore(looked([title("t1")], false));
		await expect(applyLookToProjectGraphics({ measure })).resolves.toBeNull();
		expect(saveDocument).not.toHaveBeenCalled();
		// And a second press on a dressed project.
		const first = landingStore(looked([title("t1")]));
		await applyLookToProjectGraphics({ measure });
		expect(first).toHaveBeenCalledTimes(1);
		await expect(applyLookToProjectGraphics({ measure })).resolves.toBeNull();
		expect(first).toHaveBeenCalledTimes(1);
	});
});
