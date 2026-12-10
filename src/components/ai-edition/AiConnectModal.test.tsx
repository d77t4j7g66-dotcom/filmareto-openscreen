// @vitest-environment jsdom
import "@testing-library/jest-dom";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@/contexts/I18nContext";
import { AiConnectModal } from "./AiConnectModal";

vi.mock("sonner", () => ({ toast: { message: vi.fn(), error: vi.fn() } }));

const api = window as unknown as { electronAPI?: Record<string, unknown> };

async function open(electronAPI: Record<string, unknown>) {
	api.electronAPI = electronAPI;
	render(
		<I18nProvider>
			<AiConnectModal open onClose={() => undefined} />
		</I18nProvider>,
	);
	await act(async () => {
		await new Promise((done) => setTimeout(done, 0));
	});
}

const workspace = (over: Record<string, unknown> = {}) => ({
	folder: "/Users/me/Documents/App AI Workspace",
	exists: false,
	current: false,
	server: "app",
	claudeCommand: 'cd "/Users/me/Documents/App AI Workspace" && claude',
	lastConnectedAt: null,
	...over,
});

afterEach(() => {
	cleanup();
	api.electronAPI = undefined;
});

describe("Connect AI", () => {
	it("offers the sign-in and the workspace when there is neither", async () => {
		const claudeSignIn = vi.fn();
		const aiWorkspaceWrite = vi.fn(async () => ({ folder: "", written: [], kept: [] }));
		const aiWorkspaceStatus = vi
			.fn()
			.mockResolvedValueOnce(workspace())
			.mockResolvedValue(workspace({ exists: true, current: true }));
		await open({
			claudeStatus: async () => ({ installed: true, signedIn: false, plan: null }),
			claudeSignIn,
			aiWorkspaceStatus,
			aiWorkspaceWrite,
		});
		expect(screen.getByText("Not signed in, or the sign-in expired")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Sign in to Claude" }));
		expect(claudeSignIn).toHaveBeenCalled();

		expect(screen.getByText("Not created yet")).toBeInTheDocument();
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Create workspace" }));
			await new Promise((done) => setTimeout(done, 0));
		});
		expect(aiWorkspaceWrite).toHaveBeenCalledTimes(1);
		expect(screen.getByText("Ready")).toBeInTheDocument();
		expect(screen.getByText(workspace().claudeCommand)).toBeInTheDocument();
	});

	it("shows a signed-in Claude, a workspace to update and the last connection", async () => {
		await open({
			claudeStatus: async () => ({ installed: true, signedIn: true, plan: "max" }),
			aiWorkspaceStatus: async () =>
				workspace({ exists: true, current: false, lastConnectedAt: 0 }),
		});
		expect(screen.getByText("Signed in (max)")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Sign in to Claude" })).toBeNull();
		expect(screen.getByRole("button", { name: "Update" })).toBeInTheDocument();
		expect(screen.getByText(/An AI app used the editor's tools at/)).toBeInTheDocument();
	});
});
