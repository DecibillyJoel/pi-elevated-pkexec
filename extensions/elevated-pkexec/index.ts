/**
 * elevated_pkexec - run one bash script as root through pkexec.
 *
 * The tool shows an in-TUI approval window with the reason and a
 * syntax-highlighted, editable script. The user accepts, modifies the script,
 * requests changes, or denies. Nothing runs until the user accepts.
 *
 * The tool refuses when the session cannot render the approval window.
 * A headless subagent can load this tool through tool_search, so the guard
 * must stay the first statement in execute().
 */

import { randomBytes } from "node:crypto";
import { chmod, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	defineTool,
	getMarkdownTheme,
	getSelectListTheme,
	type ExtensionAPI,
	type Theme,
} from "@earendil-works/pi-coding-agent";
import {
	Box,
	Key,
	Markdown,
	SelectList,
	Text,
	matchesKey,
	type Component,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { nextOffset, scrollIndicator, viewportBudget, visibleWindow, wheelDelta } from "./viewport.js";

type Decision = "accept" | "modify" | "request" | "deny";

const DENIED_TEXT = "Denied. Nothing was run.";

/** pkexec returns 126 when the user dismisses the authorization dialog. */
const DISMISSED_EXIT_CODE = 126;

/** Return a code fence that the script cannot close by accident. */
function codeFence(script: string): string {
	const runs = script.match(/`+/g) ?? [];
	const longest = runs.reduce((max, run) => Math.max(max, run.length), 0);
	return "`".repeat(Math.max(3, longest + 1));
}

/** Escape sequences a terminal would interpret, plus stray control bytes.
 * C0 covers U+0000 to U+001F. C1 covers U+0080 to U+009F, and U+009B is the
 * single-byte form of CSI, so a whole sequence can start with it. */
const ANSI_SEQUENCE = /(?:\x1b\[|\u009b)[0-9;]*[A-Za-z]/g;
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f\u0080-\u009f]/g;

type SanitizedText = { text: string; stripped: boolean };

/**
 * Remove escape sequences and control characters from model-supplied text.
 * A terminal obeys them, so the text could repaint the window and hide a
 * command. Newlines and tabs are kept.
 */
function sanitizeText(raw: string): SanitizedText {
	const text = raw.replace(ANSI_SEQUENCE, "").replace(CONTROL_CHARS, "");
	return { text, stripped: text !== raw };
}

/** Approval window: reason, working directory, script, and the four actions. */
class ApprovalView implements Component {
	private readonly box = new Box(1, 1);
	private readonly body: Markdown;
	private readonly list: SelectList;
	private readonly status: Text;
	private readonly terminalRows: () => number;
	private readonly requestRender: () => void;
	private readonly done: (decision: Decision) => void;
	private finished = false;
	private offset = 0;
	private bodyLines: string[] = [];
	private bodyWidth = 0;

	/** Take the viewport keys so the transcript does not scroll behind the window. */
	capturesViewportInput = true;

	constructor(
		script: SanitizedText,
		reason: SanitizedText,
		cwd: SanitizedText,
		theme: Theme,
		terminalRows: () => number,
		requestRender: () => void,
		done: (decision: Decision) => void,
	) {
		this.requestRender = requestRender;
		this.terminalRows = terminalRows;
		this.done = done;

		this.box.addChild(new Text(theme.fg("accent", theme.bold("Run a privileged command?")), 0, 0));
		this.box.addChild(new Text(theme.fg("text", `Reason: ${reason.text}`), 0, 1));
		this.box.addChild(new Text(theme.fg("muted", `Working directory: ${cwd.text}`), 0, 0));
		this.box.addChild(new Text(theme.fg("muted", "Script for: pkexec /bin/bash <file>"), 0, 0));

		const fence = codeFence(script.text);
		const stripped: string[] = [];
		if (reason.stripped) stripped.push("reason");
		if (script.stripped) stripped.push("script");
		if (cwd.stripped) stripped.push("working directory");
		const warning =
			stripped.length === 0
				? ""
				: `Escape sequences and control characters removed from the ${stripped.join(" and ")}.`;
		const code = `${fence}bash\n${script.text}\n${fence}`;
		this.body = new Markdown(warning === "" ? code : `${warning}\n\n${code}`, 0, 1, getMarkdownTheme());
		this.box.addChild(this.body);

		this.list = new SelectList(
			[
				{ value: "accept", label: "Accept and run", description: "Run the script as root" },
				{
					value: "modify",
					label: "Modify / View in editor",
					description: "Edit the script, then review it again",
				},
				{
					value: "request",
					label: "Request changes",
					description: "Send a message to the agent and run nothing",
				},
				{ value: "deny", label: "Deny", description: "Run nothing" },
			],
			3,
			getSelectListTheme(),
		);
		this.list.onSelect = (item) => this.settle(item.value as Decision);
		this.list.onCancel = () => this.settle("deny");
		this.box.addChild(this.list);
		this.status = new Text("", 0, 0);
		this.box.addChild(this.status);
		this.box.addChild(
			new Text(
				theme.fg("dim", "up/down move, enter confirms, escape denies, pgup/pgdn scrolls the script"),
				0,
				1,
			),
		);
	}

	private settle(decision: Decision): void {
		this.finished = true;
		this.done(decision);
	}

	private viewportHeight(): number {
		return viewportBudget(this.terminalRows());
	}

	/** Paint the body once at the dialog width, then show only the window slice. */
	private paintBody(width: number): void {
		const bodyWidth = Math.max(1, width - 2);
		if (this.bodyLines.length > 0 && this.bodyWidth === bodyWidth) return;
		this.bodyWidth = bodyWidth;
		this.bodyLines = [...this.body.render(bodyWidth)];
	}

	private describeWindow(): string {
		const window = visibleWindow(this.bodyLines.length, this.viewportHeight(), this.offset);
		return scrollIndicator(window.start, window.end, this.bodyLines.length);
	}

	private scroll(delta: number): void {
		this.paintBody(this.bodyWidth === 0 ? 80 : this.bodyWidth + 2);
		this.offset = nextOffset(this.offset, delta, this.bodyLines.length, this.viewportHeight());
		this.status.setText(this.describeWindow());
	}

	render(width: number): readonly string[] {
		this.paintBody(width);
		const viewport = this.viewportHeight();
		const window = visibleWindow(this.bodyLines.length, viewport, this.offset);
		this.offset = window.start;
		this.status.setText(this.describeWindow());

		const lines: string[] = [];
		for (const child of this.box.children) {
			if (child === this.body) {
				for (const line of this.bodyLines.slice(window.start, window.end)) lines.push(` ${line}`);
				continue;
			}
			lines.push(...child.render(width));
		}
		return lines;
	}

	handleInput(data: string): void {
		const page = Math.max(1, this.viewportHeight() - 1);
		if (matchesKey(data, Key.pageUp)) {
			this.scroll(-page);
			this.requestRender();
			return;
		}
		if (matchesKey(data, Key.pageDown)) {
			this.scroll(page);
			this.requestRender();
			return;
		}
		if (matchesKey(data, Key.home)) {
			this.scroll(-Number.MAX_SAFE_INTEGER);
			this.requestRender();
			return;
		}
		if (matchesKey(data, Key.end)) {
			this.scroll(Number.MAX_SAFE_INTEGER);
			this.requestRender();
			return;
		}
		this.list.handleInput(data);
		if (!this.finished) this.requestRender();
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		const delta = wheelDelta(event);
		if (delta !== 0) {
			this.scroll(delta);
			this.requestRender();
			return { handled: true };
		}
		return this.box.handleMouse(event);
	}

	invalidate(): void {
		this.box.invalidate();
		this.bodyLines = [];
	}
}

/** Write the script to a 0700 temp file, run it through pkexec, then remove it. */
async function runPrivileged(
	pi: ExtensionAPI,
	script: string,
	cwd: string,
	signal: AbortSignal | undefined,
): Promise<{ output: string; exitCode: number }> {
	const file = join(tmpdir(), `pi-pkexec-${randomBytes(8).toString("hex")}.sh`);
	try {
		await writeFile(file, script.endsWith("\n") ? script : `${script}\n`, { mode: 0o700 });
		await chmod(file, 0o700);

		// Pass the directory the window showed, so a relative path resolves there.
		const result = await pi.exec("pkexec", ["/bin/bash", file], { cwd, signal });

		const parts: string[] = [];
		if (result.stdout.trim() !== "") parts.push(result.stdout.trimEnd());
		if (result.stderr.trim() !== "") parts.push(`stderr:\n${result.stderr.trimEnd()}`);
		parts.push(`exit code: ${result.code}`);
		if (result.killed) parts.push("killed: yes");
		// A clipped output must never look complete, so say so in the text.
		if (result.truncated) parts.push("truncated: yes, the output is incomplete");

		return { output: parts.join("\n"), exitCode: result.code };
	} finally {
		await rm(file, { force: true });
	}
}

export default function (pi: ExtensionAPI) {
	pi.registerTool(
		defineTool({
			name: "elevated_pkexec",
			label: "Elevated pkexec",
			description:
				"Run one bash script as root through pkexec. Shows an approval window with the reason and the script. " +
				"The user accepts, modifies the script, requests changes, or denies. Nothing runs until the user accepts. " +
				"Requires an interactive session.",
			promptSnippet: "Run one bash script as root through pkexec, after the user approves it in a window.",
			promptGuidelines: [
				"Use elevated_pkexec only when the command needs root privileges.",
				"The user must approve the script in the approval window before anything runs.",
			],
			parameters: Type.Object({
				script: Type.String(),
				reason: Type.String(),
			}),
			annotations: { destructiveHint: true },

			async execute(_toolCallId, params, signal, _onUpdate, ctx) {
				// Headless sessions expose a no-op ctx.ui.custom that resolves to undefined.
				// A mode check is required: without it a headless run would fall through
				// to the accept branch and run a privileged command with no review.
				if (ctx.mode !== "tui" || !ctx.ui?.custom) {
					return {
						content: [
							{
								type: "text",
								text: "Refused: elevated_pkexec needs an interactive session to show the approval window. Nothing was run.",
							},
						],
						details: { refused: true, reason: "non-interactive" },
					};
				}

				// The window must show the directory the script will run in, so a
				// relative path in the script cannot resolve somewhere unseen.
				const cwd = process.cwd();
				const shownCwd = sanitizeText(cwd);
				const reason = sanitizeText(params.reason);
				let script = sanitizeText(params.script);
				let edited = false;

				for (;;) {
					const decision = await ctx.ui.custom<Decision>(
						(tui, theme, _keybindings, done) =>
							new ApprovalView(
								script,
								reason,
								shownCwd,
								theme,
								() => tui.terminal?.rows ?? 30,
								() => tui.requestRender(),
								done,
							),
						{ blocked: { kind: "permission", message: "Approve a privileged command" } },
					);

					if (decision === "modify") {
						const next = await ctx.ui.editor("Edit the privileged script", script.text);
						// A cancelled editor keeps the current script and shows the window again.
						if (next !== undefined && next !== script.text) {
							script = sanitizeText(next);
							edited = true;
						}
						continue;
					}

					// "Request changes" ends this call. The agent revises the script and calls
					// the tool again, so the next window shows the new script.
					if (decision === "request") {
						const asked = await ctx.ui.input("Request changes", "What should change?");
						const message = asked === undefined ? "" : sanitizeText(asked).text.trim();
						// A cancelled or empty message keeps the window open rather than guessing.
						if (message === "") continue;
						return {
							content: [
								{
									type: "text",
									text:
										"Changes requested. Nothing was run.\n\n" +
										`The user asked for these changes:\n\n${message}\n\n` +
										"Revise the script and call elevated_pkexec again.",
								},
							],
							details: { decision: "request-changes", message, edited },
						};
					}

					// Deny, escape, and any unexpected result all run nothing.
					if (decision !== "accept") {
						return {
							content: [{ type: "text", text: DENIED_TEXT }],
							details: { decision: "deny", edited },
						};
					}

					// The user can cancel the tool call while the window is open, so check
					// again here: root must not start for a call that is already cancelled.
					if (signal?.aborted) {
						return {
							content: [
								{
									type: "text",
									text: "Cancelled: the tool call was aborted before the privileged command started. Nothing was run.",
								},
							],
							details: { refused: true, reason: "aborted" },
						};
					}

					try {
						const result = await runPrivileged(pi, script.text, cwd, signal);
						// A dismissed dialog is the user's decision, not a tool failure.
						if (result.exitCode === DISMISSED_EXIT_CODE) {
							return {
								content: [
									{
										type: "text",
										text:
											`Nothing ran: pkexec returned ${DISMISSED_EXIT_CODE}, so the authorization dialog was dismissed or not approved.\n\n` +
											result.output,
									},
								],
								details: { decision: "accept", edited, exitCode: result.exitCode, dismissed: true },
								isError: false,
							};
						}
						return {
							content: [{ type: "text", text: result.output }],
							details: { decision: "accept", edited, exitCode: result.exitCode },
							isError: result.exitCode !== 0,
						};
					} catch (error) {
						return {
							content: [{ type: "text", text: `elevated_pkexec failed: ${String(error)}` }],
							details: { decision: "accept", edited },
							isError: true,
						};
					}
				}
			},
		}),
	);
}
