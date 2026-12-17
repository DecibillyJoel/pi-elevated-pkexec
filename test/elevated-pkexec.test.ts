import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier.startsWith(".") && specifier.endsWith(".js")) {
			try {
				return nextResolve(specifier, context);
			} catch {
				return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
			}
		}
		return nextResolve(specifier, context);
	},
});

import { initTheme } from "@earendil-works/pi-coding-agent";

// Static imports are hoisted, so the hook must run before the dynamic import below.
const { default: register } = await import("../extensions/elevated-pkexec/index.ts");

interface ToolResult {
	content: Array<{ type: string; text: string }>;
	details?: Record<string, unknown>;
	isError?: boolean;
}

interface Tool {
	name: string;
	label?: string;
	exposure?: string;
	annotations?: { destructiveHint?: boolean };
	execute: (...args: unknown[]) => Promise<ToolResult>;
}

interface ExecCall {
	command: string;
	args: string[];
	script: string | null;
}

interface Harness {
	tool: Tool;
	execCalls: ExecCall[];
}

type PiHost = Parameters<typeof register>[0];

interface ExecResult {
	stdout: string;
	stderr: string;
	code: number;
	killed: boolean;
	truncated: boolean;
}

/** Load the extension against a fake host and capture the registered tool. */
function loadExtension(execResult?: Partial<ExecResult>): Harness {
	const execCalls: ExecCall[] = [];
	let registered: Tool | undefined;

	const pi = {
		registerTool(tool: Tool) {
			registered = tool;
		},
		async exec(command: string, args: string[]) {
			// Read the temp script here: the tool removes it before it returns.
			const path = args[1];
			const script = path === undefined ? null : readFileSync(path, "utf8");
			execCalls.push({ command, args, script });
			return { stdout: "0\n", stderr: "", code: 0, killed: false, truncated: false, ...execResult };
		},
	};

	register(pi as unknown as PiHost);

	if (registered === undefined) throw new Error("the extension registered no tool");
	return { tool: registered, execCalls };
}

/** A context that cannot render the approval window. */
function headlessContext() {
	return { mode: "print", ui: { custom: async () => undefined } };
}

/** A TUI context whose window returns the given decisions in order. */
function tuiContext(decisions: Array<string | undefined>, options?: { editor?: () => string | undefined; input?: () => string | undefined }) {
	const queue = [...decisions];
	const seen: { editor: string[]; input: string[] } = { editor: [], input: [] };
	const context = {
		mode: "tui",
		seen,
		ui: {
			custom: async () => queue.shift(),
			editor: async (_title: string, current: string) => {
				seen.editor.push(current);
				return options?.editor ? options.editor() : undefined;
			},
			input: async (_title: string, _placeholder: string) => {
				seen.input.push(_title);
				return options?.input ? options.input() : undefined;
			},
		},
	};
	return context;
}

function textOf(result: ToolResult): string {
	return result.content.map((part) => part.text).join("\n");
}

/** A TUI context that renders the approval window once and returns one decision. */
function renderContext(decision: string, rendered: string[]) {
	return {
		mode: "tui",
		ui: {
			custom: async (
				factory: (
					tui: { requestRender: () => void },
					theme: { fg: (color: string, text: string) => string; bold: (text: string) => string },
					keybindings: undefined,
					done: (value: string) => void,
				) => { render(width: number): readonly string[] },
			) => {
				const tui = { requestRender() {}, terminal: { rows: 30, columns: 100 } };
				// The Markdown component reads the active theme, so load one first.
				initTheme();
				const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
				const component = factory(tui, theme, undefined, () => {});
				rendered.push(component.render(100).join("\n"));
				return decision;
			},
			editor: async () => undefined,
			input: async () => undefined,
		},
	};
}

async function run(tool: Tool, params: { script: string; reason: string }, context: unknown, signal?: AbortSignal): Promise<ToolResult> {
	return tool.execute("call-1", params, signal, undefined, context);
}

test("registers one direct tool named elevated_pkexec", () => {
	const { tool } = loadExtension();
	assert.equal(tool.name, "elevated_pkexec");
	assert.equal(tool.exposure, undefined, "the tool must be direct, not deferred");
	assert.equal(tool.annotations?.destructiveHint, true);
});

test("refuses in a headless session and runs nothing", async () => {
	const { tool, execCalls } = loadExtension();
	const result = await run(tool, { script: "id -u", reason: "test" }, headlessContext());

	assert.match(textOf(result), /^Refused: elevated_pkexec needs an interactive session/);
	assert.deepEqual(result.details, { refused: true, reason: "non-interactive" });
	assert.equal(execCalls.length, 0);
});

test("denies when the window returns deny and runs nothing", async () => {
	const { tool, execCalls } = loadExtension();
	const result = await run(tool, { script: "id -u", reason: "test" }, tuiContext(["deny"]));

	assert.equal(textOf(result), "Denied. Nothing was run.");
	assert.deepEqual(result.details, { decision: "deny", edited: false });
	assert.equal(execCalls.length, 0);
});

test("treats an undefined decision as deny", async () => {
	const { tool, execCalls } = loadExtension();
	const result = await run(tool, { script: "id -u", reason: "test" }, tuiContext([undefined]));

	assert.equal(textOf(result), "Denied. Nothing was run.");
	assert.equal(execCalls.length, 0);
});

test("modify reopens the window and still runs nothing on a later deny", async () => {
	const { tool, execCalls } = loadExtension();
	const context = tuiContext(["modify", "deny"], { editor: () => "id -u" });
	const result = await run(tool, { script: "whoami", reason: "test" }, context);

	assert.deepEqual(context.seen.editor, ["whoami"], "the editor must open on the current script");
	assert.equal(textOf(result), "Denied. Nothing was run.");
	assert.equal(execCalls.length, 0);
});

test("request changes returns the message and runs nothing", async () => {
	const { tool, execCalls } = loadExtension();
	const context = tuiContext(["request"], { input: () => "  use a read-only command  " });
	const result = await run(tool, { script: "id -u", reason: "test" }, context);

	assert.match(textOf(result), /^Changes requested\. Nothing was run\./);
	assert.match(textOf(result), /use a read-only command/);
	assert.equal(result.details?.decision, "request-changes");
	assert.equal(result.details?.message, "use a read-only command");
	assert.equal(execCalls.length, 0);
});

test("an empty request-changes message reopens the window instead of ending the call", async () => {
	const { tool, execCalls } = loadExtension();
	const context = tuiContext(["request", "deny"], { input: () => "   " });
	const result = await run(tool, { script: "id -u", reason: "test" }, context);

	assert.equal(textOf(result), "Denied. Nothing was run.");
	assert.equal(execCalls.length, 0);
});

test("runs nothing when the call is already aborted", async () => {
	const { tool, execCalls } = loadExtension();
	const controller = new AbortController();
	controller.abort();

	const result = await run(tool, { script: "id -u", reason: "test" }, tuiContext(["accept"]), controller.signal);

	assert.match(textOf(result), /^Cancelled: the tool call was aborted/);
	assert.deepEqual(result.details, { refused: true, reason: "aborted" });
	assert.equal(execCalls.length, 0);
});

test("strips C1 control sequences from the script", async () => {
	const { tool, execCalls } = loadExtension();
	await run(tool, { script: "\u009b31mid -u\u009b0m", reason: "test" }, tuiContext(["accept"]));

	const call = execCalls[0];
	if (call === undefined) throw new Error("no exec call");
	assert.equal(call.script, "id -u\n", "a single-byte CSI must not survive into the script");
});

test("the approval window shows a sanitized working directory", async () => {
	const base = mkdtempSync(join(tmpdir(), "pkexec-cwd-"));
	const weird = join(base, "root\u009b31m");
	mkdirSync(weird);
	const before = process.cwd();
	process.chdir(weird);

	try {
		const { tool, execCalls } = loadExtension();
		const rendered: string[] = [];
		await run(tool, { script: "id -u", reason: "test" }, renderContext("deny", rendered));

		const window = rendered.join("\n");
		assert.match(window, /Working directory:/);
		assert.equal(window.includes("\u009b"), false, "the window must not carry a C1 control byte");
		assert.equal(execCalls.length, 0);
	} finally {
		process.chdir(before);
		rmSync(base, { recursive: true, force: true });
	}
});

test("a dismissed authorization is a user decision, not a tool error", async () => {
	const { tool, execCalls } = loadExtension({
		code: 126,
		stdout: "",
		stderr: "Error executing command as another user: Not authorized\n",
	});
	const result = await run(tool, { script: "id -u", reason: "test" }, tuiContext(["accept"]));

	assert.equal(execCalls.length, 1);
	assert.match(textOf(result), /126/);
	assert.match(textOf(result), /dismissed/i);
	assert.equal(result.isError, false, "a dismissed dialog is not a tool failure");
	assert.equal(result.details?.exitCode, 126);
});

test("a non-zero exit that is not a dismissal stays a tool error", async () => {
	const { tool } = loadExtension({ code: 1, stdout: "", stderr: "boom\n" });
	const result = await run(tool, { script: "false", reason: "test" }, tuiContext(["accept"]));

	assert.equal(result.isError, true);
	assert.equal(result.details?.exitCode, 1);
});

test("accept runs the sanitized script through pkexec and removes the temp file", async () => {
	const { tool, execCalls } = loadExtension();
	const result = await run(tool, { script: "\u001b[31mid -u\u001b[0m", reason: "test" }, tuiContext(["accept"]));

	assert.equal(execCalls.length, 1);
	const call = execCalls[0];
	if (call === undefined) throw new Error("no exec call");

	assert.equal(call.command, "pkexec");
	assert.equal(call.args[0], "/bin/bash");
	const path = call.args[1];
	if (path === undefined) throw new Error("no script path");

	assert.match(path, /pi-pkexec-[0-9a-f]{16}\.sh$/);
	assert.equal(call.script, "id -u\n", "escape sequences must be stripped and a newline added");
	assert.equal(existsSync(path), false, "the temp script must be removed");
	assert.equal(result.details?.exitCode, 0);
	assert.equal(result.isError, false);
});

test("the approval window renders a large script within the viewport", async () => {
	const lines = Array.from({ length: 200 }, (_value, index) => `echo line-${index}`).join("\n");
	const rendered: string[] = [];
	const { tool } = loadExtension();
	await run(tool, { script: lines, reason: "test" }, renderContext("deny", rendered));

	const output = rendered[0];
	if (output === undefined) throw new Error("no rendered output");
	const outputLines = output.split("\n");
	assert.ok(outputLines.length < 60, `the window must stay small, got ${outputLines.length} lines`);
	assert.match(output, /lines 1-\d+ of \d+/);
});

test("pageDown scrolls the script window without denying", async () => {
	const lines = Array.from({ length: 200 }, (_value, index) => `echo line-${index}`).join("\n");
	const decisions: string[] = [];
	const { tool } = loadExtension();
	const context = {
		mode: "tui",
		ui: {
			custom: async (
				factory: (
					tui: { requestRender: () => void; terminal: { rows: number; columns: number } },
					theme: { fg: (color: string, text: string) => string; bold: (text: string) => string },
					keybindings: undefined,
					done: (value: string) => void,
				) => { render(width: number): readonly string[]; handleInput?(data: string): void },
			) => {
				initTheme();
				const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
				const component = factory(
					{ requestRender() {}, terminal: { rows: 30, columns: 100 } },
					theme,
					undefined,
					(value: string) => decisions.push(value),
				);
				const before = component.render(100).join("\n");
				component.handleInput?.("\u001b[6~");
				const after = component.render(100).join("\n");
				assert.notEqual(before, after, "pageDown must move the window");
				assert.equal(decisions.length, 0, "pageDown must not decide");
				return "deny";
			},
			editor: async () => undefined,
			input: async () => undefined,
		},
	};
	await run(tool, { script: lines, reason: "test" }, context);
});
