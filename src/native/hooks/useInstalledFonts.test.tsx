// @vitest-environment jsdom
/**
 * The Captions pane asks the machine whether a look's font is installed, and shows a note beside
 * the look tiles when it is not. The failure worth guarding is the false POSITIVE: a note that
 * says a font is missing when it is not. So everything the machine does not answer, or answers
 * badly, reads as installed, and a family the app ships is never asked about at all.
 */

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryFontsInstalled: vi.fn() }));

vi.mock("../compositorViewClient", () => ({
	queryFontsInstalled: mocks.queryFontsInstalled,
}));

import { resetInstalledFontsForTests, useInstalledFonts } from "./useInstalledFonts";

const MAC_FONT = "CF Asty Std Black";

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

/** Lets every promise the hook is waiting on settle, inside act so React sees the update. */
async function settle() {
	await act(async () => {
		await new Promise((done) => setTimeout(done, 0));
	});
}

describe("useInstalledFonts", () => {
	let consoleError: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.queryFontsInstalled.mockReset();
		// React reports an update that escaped act() here, and the runner hides the output of a
		// passing test, so the test has to look for it.
		consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
		resetInstalledFontsForTests();
	});

	afterEach(() => {
		expect(consoleError).not.toHaveBeenCalled();
		consoleError.mockRestore();
	});

	it("says a family the app ships is installed, without asking", async () => {
		const { result } = renderHook(() => useInstalledFonts());
		expect(result.current.isInstalled("Inter")).toBe(true);
		act(() => result.current.ask("Inter"));
		await settle();
		expect(result.current.isInstalled("Inter")).toBe(true);
		expect(mocks.queryFontsInstalled).not.toHaveBeenCalled();
	});

	it("says a name is installed until the machine says it is not, then re-renders", async () => {
		const answer = deferred<Record<string, boolean>>();
		mocks.queryFontsInstalled.mockReturnValue(answer.promise);
		const seen: boolean[] = [];
		const { result } = renderHook(() => {
			const fonts = useInstalledFonts();
			seen.push(fonts.isInstalled(MAC_FONT));
			return fonts;
		});

		act(() => result.current.ask(MAC_FONT));
		expect(mocks.queryFontsInstalled).toHaveBeenCalledTimes(1);
		expect(mocks.queryFontsInstalled).toHaveBeenCalledWith([MAC_FONT]);
		expect(result.current.isInstalled(MAC_FONT)).toBe(true);

		answer.resolve({ [MAC_FONT]: false });
		await settle();
		expect(result.current.isInstalled(MAC_FONT)).toBe(false);
		// The hook rendered again with the answer, not only the cache changed behind it.
		expect(seen.at(-1)).toBe(false);
	});

	it("keeps a name installed when the machine says so", async () => {
		mocks.queryFontsInstalled.mockResolvedValue({ [MAC_FONT]: true });
		const { result } = renderHook(() => useInstalledFonts());
		act(() => result.current.ask(MAC_FONT));
		await settle();
		expect(mocks.queryFontsInstalled).toHaveBeenCalledTimes(1);
		expect(result.current.isInstalled(MAC_FONT)).toBe(true);
	});

	it("leaves a name installed when the probe failed to answer, and does not ask again", async () => {
		mocks.queryFontsInstalled.mockResolvedValue({});
		const { result } = renderHook(() => useInstalledFonts());
		act(() => result.current.ask(MAC_FONT));
		await settle();
		// The answer has landed (the mock ran to its end), and it says nothing about the font.
		expect(mocks.queryFontsInstalled).toHaveBeenCalledTimes(1);
		expect(result.current.isInstalled(MAC_FONT)).toBe(true);
		// A consumer that asks on every render must not turn into one IPC call per render.
		act(() => result.current.ask(MAC_FONT));
		await settle();
		expect(mocks.queryFontsInstalled).toHaveBeenCalledTimes(1);
	});

	it("leaves a name installed when the query itself rejects", async () => {
		mocks.queryFontsInstalled.mockRejectedValue(new Error("bridge"));
		const { result } = renderHook(() => useInstalledFonts());
		act(() => result.current.ask(MAC_FONT));
		await settle();
		expect(mocks.queryFontsInstalled).toHaveBeenCalledTimes(1);
		expect(result.current.isInstalled(MAC_FONT)).toBe(true);
	});

	it("asks once for a name however many times it is asked before the answer", async () => {
		const answer = deferred<Record<string, boolean>>();
		mocks.queryFontsInstalled.mockReturnValue(answer.promise);
		const { result } = renderHook(() => useInstalledFonts());
		act(() => {
			result.current.ask(MAC_FONT);
			result.current.ask(MAC_FONT);
		});
		expect(mocks.queryFontsInstalled).toHaveBeenCalledTimes(1);
		answer.resolve({ [MAC_FONT]: false });
		await settle();
		expect(result.current.isInstalled(MAC_FONT)).toBe(false);
	});

	it("does not ask about an empty name", async () => {
		const { result } = renderHook(() => useInstalledFonts());
		act(() => result.current.ask(""));
		await settle();
		expect(mocks.queryFontsInstalled).not.toHaveBeenCalled();
		expect(result.current.isInstalled("")).toBe(true);
	});

	it("answers every consumer, not only the one that asked", async () => {
		mocks.queryFontsInstalled.mockResolvedValue({ [MAC_FONT]: false });
		const askingSaw: boolean[] = [];
		const watchingSaw: boolean[] = [];
		const asking = renderHook(() => {
			const fonts = useInstalledFonts();
			askingSaw.push(fonts.isInstalled(MAC_FONT));
			return fonts;
		});
		const watching = renderHook(() => {
			const fonts = useInstalledFonts();
			watchingSaw.push(fonts.isInstalled(MAC_FONT));
			return fonts;
		});
		act(() => asking.result.current.ask(MAC_FONT));
		await settle();
		expect(asking.result.current.isInstalled(MAC_FONT)).toBe(false);
		expect(watching.result.current.isInstalled(MAC_FONT)).toBe(false);
		// Both rendered again with the answer: a pane with the picker in one place and the note
		// in another must not leave one of them showing the old state.
		expect(askingSaw.at(-1)).toBe(false);
		expect(watchingSaw.at(-1)).toBe(false);
		// And the one that asks later gets the answer without a second question.
		const late = renderHook(() => useInstalledFonts());
		expect(late.result.current.isInstalled(MAC_FONT)).toBe(false);
		expect(mocks.queryFontsInstalled).toHaveBeenCalledTimes(1);
	});

	it("keeps the same ask for the life of the hook", async () => {
		mocks.queryFontsInstalled.mockResolvedValue({ [MAC_FONT]: false });
		const { result } = renderHook(() => useInstalledFonts());
		const firstAsk = result.current.ask;
		act(() => result.current.ask(MAC_FONT));
		await settle();
		// The cache changed and the hook rendered again, but an effect that lists `ask` as a
		// dependency must not run again for that.
		expect(result.current.ask).toBe(firstAsk);
	});

	it("forgets everything on reset, including an answer still on its way", async () => {
		const answer = deferred<Record<string, boolean>>();
		mocks.queryFontsInstalled.mockReturnValue(answer.promise);
		const { result } = renderHook(() => useInstalledFonts());
		act(() => result.current.ask(MAC_FONT));
		act(() => resetInstalledFontsForTests());
		// The late answer of the previous test must not write into this one.
		answer.resolve({ [MAC_FONT]: false });
		await settle();
		expect(result.current.isInstalled(MAC_FONT)).toBe(true);

		// And the name can be asked about again, as in a fresh session.
		mocks.queryFontsInstalled.mockResolvedValue({ [MAC_FONT]: false });
		act(() => result.current.ask(MAC_FONT));
		await settle();
		expect(mocks.queryFontsInstalled).toHaveBeenCalledTimes(2);
		expect(result.current.isInstalled(MAC_FONT)).toBe(false);
	});

	it("reads a name that looks like an object key as an ordinary name", async () => {
		mocks.queryFontsInstalled.mockResolvedValue({});
		const { result } = renderHook(() => useInstalledFonts());
		expect(result.current.isInstalled("__proto__")).toBe(true);
		expect(result.current.isInstalled("constructor")).toBe(true);
		act(() => result.current.ask("__proto__"));
		await settle();
		expect(result.current.isInstalled("__proto__")).toBe(true);
	});
});
