// The AI Workspace: a folder the user opens in their own AI app (Claude Code, Codex, Claude
// Desktop…), which then has the editor's tools through `<app> mcp`, on the user's own plan.
// Filmareto has no AI inside and never sees their login: the folder only says where the tools
// are and how to use them well. The same idea as Borumi's "AI Workspace", which is what an app
// with an MCP server is expected to hand its users.
//
// Written only when the user asks for it, never at launch. A file the user changed after we
// wrote it is left as it is: `.filmareto-workspace.json` keeps a hash of what we wrote, and
// only a file that still matches it (or is missing) is written again.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

/** How an AI app starts the editor's tools: the app's own binary with `mcp`. */
export interface McpLaunch {
	command: string;
	args: string[];
}

export interface AiWorkspaceStatus {
	folder: string;
	/** The folder holds a workspace. */
	exists: boolean;
	/** Its `.mcp.json` starts this very app: false after the app moved, or for another channel's. */
	current: boolean;
	/** The tools' server name in the workspace's `.mcp.json`. */
	server: string;
	/** What to type in a terminal to start Claude Code there. */
	claudeCommand: string;
	/** When an AI app last connected to the open editor, since the app started (ms since epoch). */
	lastConnectedAt: number | null;
}

export interface AiWorkspaceWriteResult {
	folder: string;
	written: string[];
	/** Files the user changed after we wrote them: kept as they are. */
	kept: string[];
}

const MANIFEST = ".filmareto-workspace.json";

/** Tools that are not edits of a project: Claude asks before each. */
const ASK_FIRST = ["startRecording", "stopRecording", "exportVideo", "removeMedia"];

/**
 * The server's name in the workspace: the app's own, so it never meets another `openscreen` the
 * user registered (Claude Code picks one of two same-named servers and warns), and the beta and the
 * stable app stay apart. "Filmareto OpenScreen Beta" → "filmareto-openscreen-beta".
 */
export function serverNameFor(appName: string): string {
	return (
		appName
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "openscreen"
	);
}

export function workspaceFolder(documentsDir: string, appName: string): string {
	return path.join(documentsDir, `${appName} AI Workspace`);
}

function guide(appName: string): string {
	const SERVER = serverNameFor(appName);
	return `# ${appName} AI Workspace

This folder connects you to ${appName}, a screen recorder and video editor on this Mac.
The \`${SERVER}\` MCP server (see \`.mcp.json\`) gives you the editor's own tools: read a
project, cut, trim, zoom, captions, layouts, effects, record and export. Every edit lands in
the user's project and is saved at once.

Reply in the user's language.

## How to work

1. \`listProjects\` for the projects, then pass the one the user means as \`projectId\` to
   every call. If the editor is open, the project in it is the one they are looking at.
2. \`getCurrentDocument\` before you change anything: the document is the single source of
   truth, and the user may have changed it since your last call.
3. \`createCheckpoint\` before a series of edits. If the result is not what the user wanted,
   \`restoreCheckpoint\` takes the whole series back in one step. Tell the user it exists.
4. Make the edits, then look at the result with \`getFrames\` before you say it is done.
5. Record (\`startRecording\`) and export (\`exportVideo\`) only when the user asks for it.

## Time

- Clips and trims are in **source** seconds of an asset.
- Zooms, speed, annotations, camera full-screen, effects and captions placement are in
  **ruler** seconds: the editor's timeline, where the clips sit end to end. A trim leaves a
  hole in the ruler and a speed region does not stretch it, so always place these in ruler
  seconds, never in the exported video's own clock.

## Speech and captions

A fresh take has no transcript. Call \`transcribe\` first; everything that reads speech
(\`getTranscript\`, \`getTranscriptWords\`, \`removeWords\`, captions) needs it.

A hook is \`addAnnotation\` with \`hook\` (shine, inverted, stop-motion or box): a big line on
its own track, and the subtitles step aside while it plays. Give it the caption line it replaces
(same seconds, x 50, the subtitle's height).

## Motion graphics

\`listGraphics\` lists the HyperFrames templates and \`addGraphic\` puts one on the timeline with
its words. For a new one, read \`openscreen://graphics/contract\`, write it with
\`saveGraphicTemplate\`, look at the frames it returns, then add it.

## Edits and undo

When the project is open in the editor, each call is one Cmd+Z step there. A project that is
not open can only be taken back with \`restoreCheckpoint\`, so make one first.
`;
}

const README = (
	appName: string,
	claudeCommand: string,
	SERVER: string,
) => `# ${appName} AI Workspace

Open this folder in your own AI app and it can edit your ${appName} projects with the
editor's tools, on your own plan. ${appName} has no AI inside and never sees your login.

- **Claude Code**: in Terminal, run \`${claudeCommand}\`. The first time, Claude asks to use
  the \`${SERVER}\` server from \`.mcp.json\`: say yes.
- **Codex**: run \`codex\` in this folder (\`.codex/config.toml\`).
- **Claude Desktop, Cursor, others**: add the \`${SERVER}\` server from \`.mcp.json\` to the app.

Edits are saved as they land and show live in the open editor, one Cmd+Z step each. Claude
asks before it records, exports or removes media.

You may change these files. ${appName} leaves a file you changed as it is when it updates the
workspace.
`;

function shellQuote(text: string): string {
	return `"${text.replace(/(["\\$`])/g, "\\$1")}"`;
}

export function claudeCommandFor(folder: string): string {
	return `cd ${shellQuote(folder)} && claude`;
}

function tomlString(text: string): string {
	return JSON.stringify(text);
}

/** Every file of the workspace, by its path in the folder. Pure. */
export function workspaceFiles(options: {
	appName: string;
	folder: string;
	launch: McpLaunch;
}): Record<string, string> {
	const { appName, folder, launch } = options;
	const SERVER = serverNameFor(appName);
	const server = { type: "stdio", command: launch.command, args: launch.args };
	const text = guide(appName);
	return {
		".mcp.json": `${JSON.stringify({ mcpServers: { [SERVER]: server } }, null, 2)}\n`,
		"CLAUDE.md": text,
		"AGENTS.md": text,
		"README.md": README(appName, claudeCommandFor(folder), SERVER),
		".claude/settings.local.json": `${JSON.stringify(
			{
				enabledMcpjsonServers: [SERVER],
				permissions: {
					allow: [`mcp__${SERVER}`],
					ask: ASK_FIRST.map((tool) => `mcp__${SERVER}__${tool}`),
				},
			},
			null,
			2,
		)}\n`,
		".codex/config.toml": `[mcp_servers.${SERVER}]\ncommand = ${tomlString(launch.command)}\nargs = [${launch.args
			.map(tomlString)
			.join(", ")}]\n`,
	};
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");

async function readManifest(folder: string): Promise<Record<string, string>> {
	try {
		const raw = JSON.parse(await fs.readFile(path.join(folder, MANIFEST), "utf8")) as {
			files?: Record<string, string>;
		};
		return raw.files && typeof raw.files === "object" ? raw.files : {};
	} catch {
		return {};
	}
}

/** Writes the workspace, keeping any file the user changed. */
export async function writeWorkspace(
	folder: string,
	files: Record<string, string>,
): Promise<AiWorkspaceWriteResult> {
	const manifest = await readManifest(folder);
	const written: string[] = [];
	const kept: string[] = [];
	for (const [name, content] of Object.entries(files)) {
		const target = path.join(folder, name);
		const current = await fs.readFile(target, "utf8").catch(() => null);
		if (current === content) {
			manifest[name] = hash(content);
			continue;
		}
		// There, and not what we last wrote: the user's.
		if (current !== null && manifest[name] !== hash(current)) {
			kept.push(name);
			continue;
		}
		await fs.mkdir(path.dirname(target), { recursive: true });
		await fs.writeFile(target, content, "utf8");
		manifest[name] = hash(content);
		written.push(name);
	}
	await fs.writeFile(
		path.join(folder, MANIFEST),
		`${JSON.stringify({ files: manifest }, null, 2)}\n`,
		"utf8",
	);
	return { folder, written, kept };
}

/** Whether the folder's `.mcp.json` starts this launch of the tools. */
export function workspaceIsCurrent(folder: string, launch: McpLaunch, server: string): boolean {
	try {
		const raw = JSON.parse(readFileSync(path.join(folder, ".mcp.json"), "utf8")) as {
			mcpServers?: Record<string, { command?: string; args?: unknown }>;
		};
		const entry = raw.mcpServers?.[server];
		return (
			entry?.command === launch.command &&
			JSON.stringify(entry.args ?? []) === JSON.stringify(launch.args)
		);
	} catch {
		return false;
	}
}

export function workspaceStatus(
	folder: string,
	launch: McpLaunch,
	appName: string,
	lastConnectedAt: number | null,
): AiWorkspaceStatus {
	return {
		folder,
		exists: existsSync(path.join(folder, ".mcp.json")),
		current: workspaceIsCurrent(folder, launch, serverNameFor(appName)),
		server: serverNameFor(appName),
		claudeCommand: claudeCommandFor(folder),
		lastConnectedAt,
	};
}
