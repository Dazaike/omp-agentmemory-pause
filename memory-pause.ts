/**
 * Pause AgentMemory for one chat only ("pause memory", /memory-pause).
 *
 * Wraps the installed AgentMemory extension and gates its handlers and tools, so
 * its own module must stay disabled ("extension-module:index" in
 * disabledExtensions) or it captures a second time around this gate.
 */
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import agentmemory from "../agentmemory/dist/index.mjs";

type State = "paused" | "resuming" | "active";
type Action = "pause" | "resume" | "status";
type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
type Tool = Parameters<ExtensionAPI["registerTool"]>[0];

const AGENT_DIR = path.join(homedir(), ".omp", "agent");
const STATE_DIR = path.join(AGENT_DIR, "memory-pause");
const VENDOR_MODULE_ID = "extension-module:index";
// Send only session id, project and cwd; the vendor needs them to track the current session.
const PASSTHROUGH_EVENTS: Record<string, true> = { session_start: true, session_switch: true, session_shutdown: true };
const PAUSED_NOTE =
	"AgentMemory is paused for this chat. Do not call memory_search, memory_save, or the AgentMemory API or CLI. Resume only when the user explicitly asks.";

// Covers subagents of a --no-session chat, which have no transcript path to inherit from.
let mainPaused = false;

// State files are the only source of truth: subagents may run in other worker threads.
function readState(id: string): State | undefined {
	try {
		const state = readFileSync(path.join(STATE_DIR, id), "utf8").trim();
		return state === "active" || state === "resuming" ? state : "paused";
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : "paused";
	}
}

function writeState(id: string, state: State): void {
	mkdirSync(STATE_DIR, { recursive: true });
	writeFileSync(path.join(STATE_DIR, id), state);
}

function blocks(state: State | undefined): boolean {
	return state === "paused" || state === "resuming";
}

// Subagent transcripts live under <ts>_<parentSessionId>/.
function ancestorPaused(ctx: ExtensionContext): boolean {
	let dir: string | undefined = ctx.sessionManager.getSessionFile();
	while (dir && path.dirname(dir) !== dir) {
		dir = path.dirname(dir);
		const id = /_([0-9a-f-]{36})$/i.exec(path.basename(dir))?.[1];
		if (id && blocks(readState(id))) return true;
	}
	return false;
}

function isPaused(ctx: ExtensionContext): boolean {
	const id: string = ctx.sessionManager.getSessionId();
	let state = readState(id);
	if (state === undefined) {
		// Decided once: forks, branches and subagents keep what they started with.
		const parent: string | undefined = ctx.sessionManager.getHeader()?.parentSession;
		const parentId = parent && path.basename(parent, ".jsonl").split("_").pop();
		const inherited = (parentId ? blocks(readState(parentId)) : false) || ancestorPaused(ctx);
		if (parentId || inherited) {
			state = inherited ? "paused" : "active";
			writeState(id, state);
		}
	}
	const paused = blocks(state) || ancestorPaused(ctx);
	if (ctx.agent.kind === "main") mainPaused = paused;
	return paused || (ctx.agent.kind === "sub" && mainPaused);
}

function vendorDisabled(): boolean {
	try {
		// Only the one list is read, and it is checked at runtime.
		const config = Bun.YAML.parse(readFileSync(path.join(AGENT_DIR, "config.yml"), "utf8")) as {
			disabledExtensions?: unknown;
		} | null;
		const disabled = config?.disabledExtensions;
		return Array.isArray(disabled) && disabled.includes(VENDOR_MODULE_ID);
	} catch {
		return false;
	}
}

function showStatus(ctx: ExtensionContext): void {
	ctx.ui.setStatus("memory-pause", isPaused(ctx) ? "⏸ memory paused" : undefined);
}

function control(action: Action, ctx: ExtensionContext): { text: string; isError?: boolean } {
	const id: string = ctx.sessionManager.getSessionId();
	const paused = isPaused(ctx);
	if (action === "status") {
		return { text: paused ? "Memory is paused for this chat." : "Memory is on for this chat." };
	}
	if (action === "pause") {
		if (!vendorDisabled()) {
			return {
				text: `NOT paused: AgentMemory is also loading directly. Add "${VENDOR_MODULE_ID}" to disabledExtensions in ~/.omp/agent/config.yml and restart OMP.`,
				isError: true,
			};
		}
		writeState(id, "paused");
		showStatus(ctx);
		return { text: "Memory paused for this chat. Anything recorded before now is still stored." };
	}
	if (!paused) return { text: "Memory is on for this chat." };
	if (ctx.agent.kind === "sub" || !blocks(readState(id))) return { text: "Memory is paused by the parent chat." };
	// Stays off until the next prompt: the vendor still holds the pre-pause one.
	writeState(id, "resuming");
	showStatus(ctx);
	return { text: "Memory resumes from your next message." };
}

function gateHandler(event: string, handler: Handler): Handler {
	if (PASSTHROUGH_EVENTS[event]) return handler;
	if (event === "before_agent_start") {
		return (payload, ctx) => {
			const id = ctx.sessionManager.getSessionId();
			if (ctx.agent.kind === "main" && readState(id) === "resuming") writeState(id, "active");
			if (!isPaused(ctx)) return handler(payload, ctx);
			const { systemPrompt } = payload as { systemPrompt: string[] }; // shape fixed by the event name
			return { systemPrompt: [...systemPrompt, PAUSED_NOTE] };
		};
	}
	return (payload, ctx) => (isPaused(ctx) ? undefined : handler(payload, ctx));
}

function gateTool(tool: Tool): Tool {
	if (tool.name === "memory_health") return tool;
	const execute: Tool["execute"] = async (...args) => {
		if (isPaused(args[4])) {
			return {
				content: [{ type: "text", text: "AgentMemory is paused for this chat; nothing was searched or saved." }],
				details: { paused: true },
			};
		}
		return tool.execute(...args);
	};
	return { ...tool, execute };
}

export default function memoryPause(pi: ExtensionAPI): void {
	// The gate is event-agnostic, so it registers through one untyped-event signature.
	const on = pi.on.bind(pi) as unknown as (event: string, handler: Handler) => void;
	const gated = new Proxy(pi, {
		get(target, property) {
			if (property === "on") {
				return (event: string, handler: Handler) => on(event, gateHandler(event, handler));
			}
			if (property === "registerTool") return (tool: Tool) => target.registerTool(gateTool(tool));
			const value: unknown = Reflect.get(target, property);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	agentmemory(gated);

	// Registered after the vendor's so a pending resume has already been applied.
	for (const event of ["session_start", "session_switch", "session_branch", "before_agent_start"]) {
		on(event, (_payload, ctx) => showStatus(ctx));
	}

	const { z } = pi.zod;
	pi.registerTool({
		name: "memory_pause",
		label: "Memory Pause",
		description:
			"Pause, resume, or check AgentMemory for this chat only. Call pause or resume only when the user explicitly asks.",
		parameters: z.object({ action: z.enum(["pause", "resume", "status"]) }),
		loadMode: "essential",
		async execute(
			_toolCallId: string,
			params: { action: Action },
			_signal: unknown,
			_onUpdate: unknown,
			ctx: ExtensionContext,
		) {
			const { text, isError } = control(params.action, ctx);
			return { content: [{ type: "text", text }], details: { action: params.action }, isError };
		},
	});

	for (const action of ["pause", "resume"] as const) {
		pi.registerCommand(`memory-${action}`, {
			description: `${action === "pause" ? "Pause" : "Resume"} AgentMemory for this chat only`,
			handler: async (_args: string, ctx: ExtensionContext) => {
				const { text, isError } = control(action, ctx);
				ctx.ui.notify(text, isError ? "error" : "info");
			},
		});
	}
}
