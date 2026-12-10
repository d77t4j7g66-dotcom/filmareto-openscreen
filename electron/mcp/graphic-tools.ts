// The motion graphics (HyperFrames templates) as MCP tools: list them, put one on the timeline,
// change its words, and write a new template into the owner's graphics folder. The renders are the
// Graphics tab's own (`electron/graphics`), handed in, so nothing here imports Electron.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { GraphicData } from "../../src/components/video-editor/types";
import {
	type GraphicRenderResult,
	graphicFrameSize,
	graphicRegion,
} from "../../src/lib/ai-edition/annotations/graphics";
import { createId } from "../../src/lib/ai-edition/document/ids";
import { resolveAspectRatioValue } from "../../src/lib/ai-edition/document/outputFormat";
import {
	FILMARETO_HOOK_TEMPLATE_ID,
	faceField,
	freeHookSpan,
	hookFace,
} from "../../src/lib/ai-edition/hooks/graphicHooks";
import { GRAPHIC_HOOK_FAMILIES } from "../../src/lib/ai-edition/hooks/model";
import type { AxcutDocument } from "../../src/lib/ai-edition/schema";
import { getEditorSettings } from "../../src/lib/ai-edition/store/editorSettings";
import { anchorRegionsWithDerivedMs } from "../../src/lib/ai-edition/timeline/timelineMap";
import type { McpToolRunner, RunnerEdit } from "./openscreen-mcp-server";

export const ADD_GRAPHIC_TOOL = "addGraphic";
export const SET_GRAPHIC_FIELDS_TOOL = "setGraphicFields";

export interface GraphicTemplateInfo {
	id: string;
	name: string;
	variables: { id: string; label: string; default: string }[];
	durationSec: number;
	holdSec: number;
	fitsFormat: boolean;
}

/** `electron/graphics`'s service, as these tools need it. */
export interface GraphicsRenderer {
	list(): GraphicTemplateInfo[];
	render(
		templateId: string,
		variables: Record<string, string>,
		width: number,
		height: number,
	): Promise<GraphicRenderResult>;
	saveTemplate(
		name: string,
		html: string,
		width: number,
		height: number,
	): Promise<{
		templateId: string;
		path: string;
		render: GraphicRenderResult;
		template: GraphicTemplateInfo;
	}>;
	fonts(): string[];
	folder(): string;
}

const FIELDS = z
	.record(z.string(), z.string())
	.describe(
		"Words of the graphic by field id (listGraphics gives them); a field left out keeps its default.",
	);

export const ADD_GRAPHIC_ARGS = z.object({
	projectId: z.string(),
	templateId: z
		.string()
		.optional()
		.describe(
			"A template id from listGraphics, such as user:subscribe-card. Leave it out with hook: the Filmareto Hook graphic is used.",
		),
	hook: z
		.enum(GRAPHIC_HOOK_FAMILIES)
		.optional()
		.describe(
			"Make it a Filmareto hook on the Hooks track, in that style: podcast (orange plasma key word, Geologica), ads (gold 3D key word, cream line), pill (white plate). The line goes in fields.text with the key word marked *like this* (a number, name, thing or verb, never a small word; 3-12 words); fields.beats can give each word's spoken time in seconds from startSec, comma separated, so the rows come in on the voice. Give startSec/endSec of the spoken line: it lasts the whole line and the subtitles step aside.",
		),
	startSec: z.number().nonnegative().describe("Ruler seconds where it starts."),
	endSec: z
		.number()
		.positive()
		.optional()
		.describe("Ruler seconds where it must be gone by; it plays its own length otherwise."),
	fields: FIELDS.optional(),
	behind: z
		.boolean()
		.optional()
		.describe(
			"Behind the speaker: the camera's person is drawn over it, so words sit behind his head. Needs a camera in the frame; without one it plays on top.",
		),
});

export const SET_GRAPHIC_FIELDS_ARGS = z.object({
	projectId: z.string(),
	graphicId: z.string().describe("The graphicId addGraphic returned."),
	fields: FIELDS.optional(),
	behind: z
		.boolean()
		.optional()
		.describe(
			"Behind the speaker: the camera's person is drawn over it, so words sit behind his head. Needs a camera in the frame; without one it plays on top.",
		),
});

const SAVE_TEMPLATE_ARGS = z.object({
	name: z
		.string()
		.min(1)
		.max(60)
		.describe(
			"The template's name; its folder and id (user:<folder>) are made from it. The same name replaces it.",
		),
	html: z
		.string()
		.min(1)
		.describe("The whole index.html, written to the contract in openscreen://graphics/contract."),
	format: z
		.enum(["9:16", "16:9", "1:1", "4:5"])
		.default("9:16")
		.describe("The frame to test-render it in."),
});

function frameSizeOf(document: AxcutDocument): { width: number; height: number } {
	return graphicFrameSize(
		resolveAspectRatioValue(document, getEditorSettings(document).aspectRatio),
	);
}

const ASPECTS: Record<z.infer<typeof SAVE_TEMPLATE_ARGS>["format"], number> = {
	"9:16": 9 / 16,
	"16:9": 16 / 9,
	"1:1": 1,
	"4:5": 4 / 5,
};

function variablesOf(
	template: GraphicTemplateInfo,
	given: Record<string, string> = {},
): GraphicData["fields"] {
	return template.variables.map((v) => ({
		id: v.id,
		label: v.label,
		value: given[v.id] ?? v.default,
	}));
}

function unknownFields(
	template: GraphicTemplateInfo,
	given: Record<string, string> = {},
): string[] {
	const known = new Set(template.variables.map((v) => v.id));
	return Object.keys(given).filter((id) => !known.has(id));
}

const failure = (resultJson: string) => ({ ok: false, resultJson });

/** addGraphic's change: render the template for the project's format, then place it. */
export async function addGraphicEdit(
	document: AxcutDocument,
	args: z.infer<typeof ADD_GRAPHIC_ARGS>,
	graphics: GraphicsRenderer,
): ReturnType<RunnerEdit> {
	const templateId = args.templateId ?? (args.hook ? FILMARETO_HOOK_TEMPLATE_ID : undefined);
	if (!templateId) return failure("Give templateId, or hook for a Filmareto hook.");
	const template = graphics.list().find((t) => t.id === templateId);
	if (!template) {
		return failure(`No graphic template ${templateId}: call listGraphics for the ids.`);
	}
	const extra = unknownFields(template, args.fields);
	if (extra.length > 0) {
		return failure(
			`${template.name} has no field ${extra.join(", ")}. Its fields: ${template.variables.map((v) => v.id).join(", ") || "none"}.`,
		);
	}
	if (args.endSec !== undefined && args.endSec <= args.startSec) {
		return failure("endSec must come after startSec.");
	}
	// A hook: one message at a time, and never on the face.
	let hookEndMs = args.endSec !== undefined ? Math.round(args.endSec * 1000) : undefined;
	let hookFields: Record<string, string> | undefined;
	if (args.hook && templateId === FILMARETO_HOOK_TEMPLATE_ID) {
		const startMs = Math.round(args.startSec * 1000);
		const free = freeHookSpan(
			document,
			startMs,
			hookEndMs ?? startMs + template.durationSec * 1000,
		);
		if (!free) {
			return failure(
				`Something with words (a hook, a title or a graphic) is already on the frame at ${args.startSec}s or starts too soon after it: one message at a time. Pick another line or remove it first.`,
			);
		}
		hookEndMs = free.endMs;
		const aspect = resolveAspectRatioValue(document, getEditorSettings(document).aspectRatio);
		hookFields = {
			...args.fields,
			style: args.hook,
			...(args.fields?.face
				? {}
				: { face: faceField(hookFace(document, aspect, startMs, free.endMs)) }),
		};
	}
	const fields = variablesOf(template, hookFields ?? args.fields);
	const rendered = await graphics.render(
		template.id,
		Object.fromEntries(fields.map((f) => [f.id, f.value])),
		frameSizeOf(document).width,
		frameSizeOf(document).height,
	);
	const graphicId = createId("gfx");
	const made = graphicRegion({
		id: createId("ann"),
		graphicId,
		template,
		fields,
		rendered,
		startMs: Math.round(args.startSec * 1000),
		...(args.endSec !== undefined ? { endLimitMs: Math.round(args.endSec * 1000) } : {}),
		zIndex: document.annotations.length + 1,
		behind: args.behind,
	});
	// A hook lasts its whole line (the lockup holds its last frame) and sits on the Hooks track.
	const hookId = args.hook ? createId("hook") : undefined;
	const region =
		args.hook && hookId
			? {
					...made,
					...(hookEndMs !== undefined ? { endMs: hookEndMs } : {}),
					hook: { id: hookId, family: args.hook },
				}
			: made;
	const placed = anchorRegionsWithDerivedMs([region], document.timeline.clips, () =>
		createId("ann"),
	);
	if (!placed.some((r) => "clipId" in r && r.clipId)) {
		return failure(
			`${args.startSec}s is past the end of the timeline: no clip is there for the graphic to sit on.`,
		);
	}
	const startSec = Math.min(...placed.map((r) => r.startMs)) / 1000;
	const endSec = Math.max(...placed.map((r) => r.endMs)) / 1000;
	return {
		ok: true,
		document: {
			...document,
			annotations: [...document.annotations, ...placed] as AxcutDocument["annotations"],
		},
		resultJson: JSON.stringify({
			graphicId,
			...(hookId ? { hookId, hook: args.hook } : {}),
			name: template.name,
			startSec,
			endSec,
			fields: Object.fromEntries(fields.map((f) => [f.id, f.value])),
			...(args.behind ? { behind: true } : {}),
		}),
		summary: `added graphic ${template.name} ${startSec.toFixed(2)}s – ${endSec.toFixed(2)}s`,
	};
}

/** setGraphicFields's change: render the new words and swap the frames of every piece. */
export async function setGraphicFieldsEdit(
	document: AxcutDocument,
	args: z.infer<typeof SET_GRAPHIC_FIELDS_ARGS>,
	graphics: GraphicsRenderer,
): ReturnType<RunnerEdit> {
	type WithGraphic = { graphicData?: GraphicData };
	const pieces = document.annotations.filter(
		(a) => (a as WithGraphic).graphicData?.graphicId === args.graphicId,
	);
	const graphic = (pieces[0] as WithGraphic | undefined)?.graphicData;
	if (!graphic) return failure(`No graphic ${args.graphicId} in this project.`);
	const known = new Set(graphic.fields.map((f) => f.id));
	const given = args.fields ?? {};
	if (Object.keys(given).length === 0 && args.behind === undefined) {
		return failure("Give fields to change, or behind.");
	}
	const extra = Object.keys(given).filter((id) => !known.has(id));
	if (extra.length > 0) {
		return failure(
			`${graphic.name} has no field ${extra.join(", ")}. Its fields: ${[...known].join(", ") || "none"}.`,
		);
	}
	const fields = graphic.fields.map((f) => ({ ...f, value: given[f.id] ?? f.value }));
	// Only the place behind or in front changes: no render.
	const rendered =
		Object.keys(given).length === 0
			? {}
			: await graphics.render(
					graphic.templateId,
					Object.fromEntries(fields.map((f) => [f.id, f.value])),
					frameSizeOf(document).width,
					frameSizeOf(document).height,
				);
	const annotations = document.annotations.map((a) => {
		if ((a as WithGraphic).graphicData?.graphicId !== args.graphicId) return a;
		const { behind: _was, ...rest } = a as typeof a & { behind?: boolean };
		const behind = args.behind ?? (a as { behind?: boolean }).behind;
		return {
			...rest,
			...(behind ? { behind: true } : {}),
			graphicData: { ...graphic, fields, ...rendered },
		};
	});
	return {
		ok: true,
		document: { ...document, annotations: annotations as AxcutDocument["annotations"] },
		resultJson: JSON.stringify({
			graphicId: args.graphicId,
			fields: Object.fromEntries(fields.map((f) => [f.id, f.value])),
		}),
		summary:
			Object.keys(given).length === 0
				? `put graphic ${graphic.name} ${args.behind ? "behind the speaker" : "in front"}`
				: `changed the words of graphic ${graphic.name}`,
	};
}

const text = (body: string, isError = false): CallToolResult => ({
	content: [{ type: "text", text: body }],
	...(isError ? { isError: true } : {}),
});

/** Frames spread over the render, for the agent to look at: the way in, the hold, the way out. */
export function sampleFrames(render: GraphicRenderResult, count = 4): string[] {
	const frames = render.frames;
	if (frames.length <= count) return frames.map((f) => f.path);
	return Array.from(
		{ length: count },
		(_unused, i) => frames[Math.round((i * (frames.length - 1)) / (count - 1))].path,
	);
}

export const GRAPHICS_CONTRACT_URI = "openscreen://graphics/contract";

export function graphicsContract(fonts: string[], folder: string): string {
	return [
		"# OpenScreen motion graphic templates",
		"",
		"A template is one folder holding index.html: a HyperFrames composition OpenScreen renders offline, frame by frame, into PNGs with alpha that play over the video. No network: every script, picture and font is in the folder or is one of the app's fonts.",
		`Templates you write go to ${folder}/<folder>/index.html (saveGraphicTemplate writes it for you). Pictures it uses go in that folder too.`,
		"",
		"## Rules",
		"- The page is transparent: `html, body { background: transparent }`. Only the graphic itself is drawn.",
		'- The root: `<div id="root" data-composition-id="main" data-start="0" data-duration="3" data-fit-format>`. data-duration is its length in seconds. data-fit-format lays it out for whatever frame the project has (9:16, 16:9...): size with vmin, %, vw/vh, never fixed pixels. Without it, give data-width and data-height and it is drawn at that size.',
		"- Motion is CSS @keyframes on elements inside #root, with fixed durations and delays (seeked frame by frame, so nothing may depend on the clock, randomness or input). No GSAP from a CDN; a script is fine if it ships in the folder and registers a paused timeline at window.__timelines.main.",
		"- The runtime sizes every element that has data-start (a clip) to the whole frame, so never place a clip with top/height or flex: put the layout on a plain child inside it.",
		'- On the <html> element: data-graphic-name="Its name", data-graphic-hold="2.6" (the second its way out starts: a longer slot holds the frame before it), and data-composition-variables=\'[{"id":"title","type":"string","label":"Title","default":"..."}]\' for the words the user can change.',
		'- An element shows a field with data-var-text="title". data-fit-width="0.86" on it shrinks a long word to that share of the frame\'s width (call nothing: it runs once the fonts are in).',
		'- The last script in <body>: a still timeline the runtime can seek, as the built-in templates do: `<script>window.__timelines=window.__timelines||{};(function(){var r=document.getElementById("root"),t=0;window.__timelines.main={pause(){return this},seek(x){t=x;return this},time(){return t},duration(){return Number(r.dataset.duration)}};})();</script>`',
		`- Fonts you can name without shipping a file: ${fonts.map((f) => `"${f}"`).join(", ") || "none found"}. Greek: "Geologica Black", "Geologica", "Inter".`,
		"- Keep words off the face: put the graphic in the top third or the bottom third of a vertical frame, inside 6% margins. Big words behind the head (addGraphic with behind: true) may sit at head height: the person is drawn over them.",
		"",
		"## Loop",
		"saveGraphicTemplate (it renders once and gives you frame PNG paths: look at them), fix and save again under the same name, then addGraphic with its id. setGraphicFields changes the words of a graphic already placed.",
	].join("\n");
}

/** Registers listGraphics, addGraphic, setGraphicFields and saveGraphicTemplate on `server`. */
export function registerGraphicTools(
	server: McpServer,
	deps: { graphics: GraphicsRenderer; runTool: McpToolRunner },
): void {
	const { graphics, runTool } = deps;
	server.registerResource(
		"graphics-contract",
		GRAPHICS_CONTRACT_URI,
		{
			description: "How to write a motion graphic template OpenScreen can render.",
			mimeType: "text/markdown",
		},
		async (uri) => ({
			contents: [{ uri: uri.href, text: graphicsContract(graphics.fonts(), graphics.folder()) }],
		}),
	);

	server.registerTool(
		"listGraphics",
		{
			description:
				"The motion graphic templates (HyperFrames) addGraphic can put on the timeline: the owner's own and the app's, each with its id, length in seconds and the fields (words) it takes.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async () =>
			text(
				JSON.stringify({
					templates: graphics.list().map((t) => ({
						id: t.id,
						name: t.name,
						durationSec: t.durationSec,
						fields: t.variables,
						fitsFormat: t.fitsFormat,
					})),
					contract: GRAPHICS_CONTRACT_URI,
				}),
			),
	);

	server.registerTool(
		ADD_GRAPHIC_TOOL,
		{
			description:
				"Put a motion graphic (a template from listGraphics) on the timeline at startSec, ruler seconds, with its words. It is rendered for the project's format, plays over the video for its own length (or until endSec), and the subtitles step aside while a graphic with words plays. Returns its graphicId. An edit like any other: one Cmd+Z in the editor, or restoreCheckpoint.",
			inputSchema: ADD_GRAPHIC_ARGS,
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
		},
		(args) =>
			runTool(ADD_GRAPHIC_TOOL, args, {
				edit: (document) => addGraphicEdit(document, args, graphics),
			}),
	);

	server.registerTool(
		SET_GRAPHIC_FIELDS_TOOL,
		{
			description:
				"Change the words of a graphic already on the timeline (graphicId from addGraphic or getCurrentDocument's annotations[].graphicData), and/or put it behind the speaker or back in front (behind). New words are rendered again; its place and timing stay.",
			inputSchema: SET_GRAPHIC_FIELDS_ARGS,
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
		},
		(args) =>
			runTool(SET_GRAPHIC_FIELDS_TOOL, args, {
				edit: (document) => setGraphicFieldsEdit(document, args, graphics),
			}),
	);

	server.registerTool(
		"saveGraphicTemplate",
		{
			description: `Write a new motion graphic template into the owner's graphics folder (the same name replaces it), then render it once to check it. Read ${GRAPHICS_CONTRACT_URI} first. Returns its templateId for addGraphic and the paths of a few rendered frames (PNG with alpha): look at them before you use it. It shows in the editor's Graphics tab too.`,
			inputSchema: SAVE_TEMPLATE_ARGS,
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
		},
		async (args) => {
			const aspect = ASPECTS[args.format];
			const { width, height } = graphicFrameSize(aspect);
			try {
				const saved = await graphics.saveTemplate(args.name, args.html, width, height);
				return text(
					JSON.stringify({
						templateId: saved.templateId,
						path: saved.path,
						name: saved.template.name,
						durationSec: saved.template.durationSec,
						fields: saved.template.variables,
						frameSize: { width, height },
						frames: sampleFrames(saved.render),
					}),
				);
			} catch (error) {
				return text(
					`Saved, but it did not render: ${error instanceof Error ? error.message : String(error)}. Check it against ${GRAPHICS_CONTRACT_URI}.`,
					true,
				);
			}
		},
	);
}
