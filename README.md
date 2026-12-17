# pi-elevated-pkexec

A pi extension that runs one bash script as root through `pkexec`, after the user approves it in a window.

The tool never runs anything without an explicit accept. The user reviews the exact script in a syntax-highlighted window. The window also shows the reason and the working directory.

## Requirements

- Linux with polkit installed.
- A pi TUI session. The tool refuses in a headless session.
- A polkit agent. The desktop session supplies one.

## Install

```bash
pi install git:github.com/DecibillyJoel/pi-elevated-pkexec
```

The package registers one direct tool, `elevated_pkexec`.

## Tool

`elevated_pkexec({ script, reason })`

- `script` is one bash script. It runs with `/bin/bash`.
- `reason` is one short sentence that tells the user why root is needed.

The tool writes the script to a `0700` file in the temp directory. It runs `pkexec /bin/bash <file>`. It removes the file afterwards, whatever the result.

## The four actions

The window offers four actions. Use the arrow keys to move, enter to confirm, and escape to deny.

The script scrolls in a fixed viewport of 3 to 20 lines. The viewport shows the visible line range, for example `lines 1-18 of 204`. Use page up, page down, home, and end to move. The mouse wheel also scrolls. The list keeps its four actions visible at all times.

- `Accept and run` runs the script.
- `Modify / View in editor` opens an editor. The window then shows the edited script again.
- `Request changes` asks the user for a message. Nothing runs. The tool returns the message so the agent can revise the script.
- `Deny` runs nothing. This is the default. Escape, a cancelled window, and any unexpected result all deny.

## Safety rules

- The headless guard is the first statement of `execute`. A headless session cannot render the window, so the tool refuses before it reads the script.
- A `deferred` tool can be loaded by a headless subagent through `tool_search`. This is why the guard tests `ctx.mode` and `ctx.ui.custom`, and does not test a flag the caller controls.
- The tool removes terminal escape sequences and stray control bytes from the script, the reason, and the working directory before it shows them. It strips C0 and C1 bytes, including the single-byte CSI form `U+009B`.
- The tool shows the working directory. A relative path in the script resolves there, and nowhere else.
- The tool checks `signal.aborted` after the accept. Root does not start for a call that the user already cancelled.
- A clipped output carries an explicit `truncated: yes` line, so a partial result never looks complete.
- Exit code `126` means the user dismissed the authorization dialog. The tool reports that as a decision, not a failure. Any other non-zero exit is a failure.

## Development

```bash
npm install
npm test
npm run typecheck
```

The tests run the extension against a fake pi host. They cover the registration, the headless refusal, the deny paths, the abort path, the dismissal exit code, C1 stripping, the working-directory sanitization, and one full accept with a temp-file cleanup check.

## License

MIT
