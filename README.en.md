# Local Creative Canvas Web

[中文](README.md) · [Download the offline demo](https://github.com/yvain57-afk/local-creative-canvas-web/releases/download/layout-demo-v1/Canvas-Layout.html) · [Report a problem](https://github.com/yvain57-afk/local-creative-canvas-web/issues/new?template=bug.md)

## Try the layout with 11 posters

Open the downloaded HTML file in your browser. Choose **Insert note**, then **Finish layout**. Five sunset posters leave room for your note, and six sunrise posters start a second row. The demo draws everything locally without an account, installation or API key. Generating images in the full app requires your own key and may incur charges.

![Two poster series with a reserved space for a note](examples/layout/preview.svg)

[Example source](examples/layout) · [Attribution and third-party licenses](NOTICE.md)

## Full application

A local-first infinite canvas with semantic, grouped image queues. Bring your own OpenAI API key; keep artwork on your own machine. See [the Chinese README](README.md) and [the Mac mini Codex deployment prompt](docs/MAC_MINI_CODEX_PROMPT.md).

Requires Node.js 22.12+ and npm. On macOS, Swift command-line tools support secure Keychain storage.

```sh
npm ci --no-audit --no-fund
mkdir -p "$HOME/Code/local-creative-workspace"
node scripts/open-web.mjs "$HOME/Code/local-creative-workspace"
```

Configure your own key in the local webpage settings. Never commit keys, `.env`, logs, personal artwork or runtime data. This repository contains a clean source snapshot, not the author's private repository history. The server only listens on localhost; this is a development/local-evaluation application, not a hardened multi-user deployment.

Natural-language requirements become ordered groups. Each completed image is immediately persisted and inserted; each group occupies its own row. Stop and resume skip completed tasks; ambiguous API outcomes are never blindly repeated. Uploaded references, image editing, multiple pages and ZIP downloads are supported.

The optional Codex plugin retains its identity `local-creative-canvas-plugin@local-creative-canvas-dev`. It is not needed for the web application.

Application code is MIT with original Cowart attribution. The tldraw SDK remains under its separate license; production use requires the appropriate active license, including a hobby license for non-commercial projects. See [NOTICE](NOTICE.md) and [tldraw licensing](https://tldraw.dev/community/license).
