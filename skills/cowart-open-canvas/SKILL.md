---
name: cowart-open-canvas
description: Open the native Local Creative Canvas Codex widget, a tldraw-powered infinite canvas. Use when the user asks to open, launch, view, or work in Local Creative Canvas or wants an infinite canvas inside Codex.
---

# Local Creative Canvas

## Workflow

1. Use the Local Creative Canvas MCP `render_local_creative_canvas_widget` tool to open the canvas as a native Codex widget. Pass the user's active Codex workspace as `projectDir`; do not pass the plugin repository directory.

```json
{
  "projectDir": "/absolute/path/to/user/codex-project"
}
```

The tool returns `openai/outputTemplate: ui://widget/local-creative-canvas/canvas.html`, which tells Codex to render the widget directly. Do not start `scripts/start-canvas.sh` or open a localhost URL for normal use.

2. Confirm the widget is actually visible to the user. A successful MCP tool result only proves that Codex accepted the render request; it does not prove that the widget JavaScript started or that the user can see the canvas. Never say that the canvas is open, fullscreen, or ready until the user confirms it is visible. If the user reports a blank/collapsed result, treat that as an opening failure and diagnose the native widget lifecycle; `widget_running` is the minimum host-side runtime signal.

The canvas data is stored in the active project:

```text
canvas/pages/<page-id>/cowart-canvas.json
canvas/pages/<page-id>/assets/
```

3. If the MCP tool is not visible in the current session, use tool discovery for Cowart widget/render capabilities. If the plugin was just installed or upgraded, the running Codex process may still hold the previous MCP server. Tell the user to fully quit and reopen Codex before retrying; use a new conversation only if the tool schema still does not refresh.

## Constraints

Do not launch the old local web service, inspect canvas files, run builds, check storage layout, take screenshots, or perform other validation steps unless opening the widget fails or the user explicitly asks for those checks. The `scripts/start-canvas.sh` path is now only a local-development fallback.
