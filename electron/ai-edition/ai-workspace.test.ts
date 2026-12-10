import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	claudeCommandFor,
	serverNameFor,
	workspaceFiles,
	workspaceFolder,
	workspaceStatus,
	writeWorkspace,
} from "./ai-workspace";

const launch = { command: "/Applications/App Beta.app/Contents/MacOS/App Beta", args: ["mcp"] };
const folders: string[] = [];
const newFolder = () => {
	const folder = mkdtempSync(path.join(tmpdir(), "ai-workspace-"));
	folders.push(folder);
	return folder;
};
const filesFor = (folder: string) => workspaceFiles({ appName: "App Beta", folder, launch });
const read = (folder: string, name: string) => readFileSync(path.join(folder, name), "utf8");

afterEach(() => {
	for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe("the AI Workspace", () => {
	it("is named after the app, so the beta and the stable app each have their own", () => {
		expect(workspaceFolder("/Users/me/Documents", "App Beta")).toBe(
			"/Users/me/Documents/App Beta AI Workspace",
		);
	});

	it("starts this app's tools for Claude Code and Codex, and asks before recording or exporting", () => {
		const files = filesFor("/tmp/w");
		expect(JSON.parse(files[".mcp.json"])).toEqual({
			mcpServers: { "app-beta": { type: "stdio", command: launch.command, args: ["mcp"] } },
		});
		const settings = JSON.parse(files[".claude/settings.local.json"]);
		expect(settings.enabledMcpjsonServers).toEqual(["app-beta"]);
		expect(settings.permissions.allow).toEqual(["mcp__app-beta"]);
		expect(settings.permissions.ask).toEqual(
			expect.arrayContaining(["mcp__app-beta__startRecording", "mcp__app-beta__exportVideo"]),
		);
		expect(files[".codex/config.toml"]).toBe(
			`[mcp_servers.app-beta]\ncommand = "${launch.command}"\nargs = ["mcp"]\n`,
		);
		expect(files["CLAUDE.md"]).toContain("createCheckpoint");
		expect(files["AGENTS.md"]).toBe(files["CLAUDE.md"]);
	});

	it("quotes the folder for the shell", () => {
		expect(claudeCommandFor('/Users/me/Documents/My "AI" $W')).toBe(
			'cd "/Users/me/Documents/My \\"AI\\" \\$W" && claude',
		);
	});

	it("writes every file, then is current", async () => {
		const folder = newFolder();
		expect(workspaceStatus(folder, launch, "App Beta", null)).toMatchObject({
			exists: false,
			current: false,
		});
		const first = await writeWorkspace(folder, filesFor(folder));
		expect(first.written.sort()).toEqual(Object.keys(filesFor(folder)).sort());
		expect(workspaceStatus(folder, launch, "App Beta", 5)).toMatchObject({
			exists: true,
			current: true,
			lastConnectedAt: 5,
		});
		expect(
			workspaceStatus(folder, { ...launch, command: "/elsewhere" }, "App Beta", null).current,
		).toBe(false);
		// Again, nothing changed: nothing to write.
		expect((await writeWorkspace(folder, filesFor(folder))).written).toEqual([]);
	});

	it("keeps a file the user changed, and updates one they did not", async () => {
		const folder = newFolder();
		await writeWorkspace(folder, filesFor(folder));
		writeFileSync(path.join(folder, "CLAUDE.md"), "my own notes\n");
		const moved = workspaceFiles({
			appName: "App Beta",
			folder,
			launch: { command: "/new/place", args: ["mcp"] },
		});
		const result = await writeWorkspace(folder, moved);
		expect(result.kept).toEqual(["CLAUDE.md"]);
		expect(result.written).toEqual(expect.arrayContaining([".mcp.json", ".codex/config.toml"]));
		expect(read(folder, "CLAUDE.md")).toBe("my own notes\n");
		expect(
			workspaceStatus(folder, { command: "/new/place", args: ["mcp"] }, "App Beta", null).current,
		).toBe(true);
	});

	it("leaves a file that was there before it alone", async () => {
		const folder = newFolder();
		writeFileSync(path.join(folder, "README.md"), "theirs\n");
		const result = await writeWorkspace(folder, filesFor(folder));
		expect(result.kept).toEqual(["README.md"]);
		expect(read(folder, "README.md")).toBe("theirs\n");
	});

	it("names the server after the app, apart from any other openscreen", () => {
		expect(serverNameFor("Filmareto OpenScreen Beta")).toBe("filmareto-openscreen-beta");
		expect(serverNameFor("Filmareto OpenScreen")).toBe("filmareto-openscreen");
	});
});
