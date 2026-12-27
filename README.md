# agent-docs

A calm, self-hosted collaborative Markdown document editor built for human–agent writing and inline commenting loops.

- **Reading first, commenting second, editing third:** Physical `780px` paper sheet on a calm desk (`624px` document measure, `2px` radius, `28px` top gap) that scales proportionally on narrow desktops (`640–828px`) instead of reflowing text, shifts `0px` across all panel and comment toggles, keeps fixed-width `292px` comment cards floating on the right, and switches below `640px` to a mobile flow with a bottom-half right slide-in comments drawer.
- **Dockable file tree & macOS-style menu:** Collapsible folder tree (`244px`) backed by a single-canonical-parent `folders` SQLite schema, toggling via a pin icon between docked sidebar and triangle-pointed popover with a `+ New | ▾` split button (`New document`, `New folder`). Document actions (`View ▸ Rich / Markdown`, `Copy Markdown`, `Export .md`, `Delete document`, `Sign out`) live inside a compact `⋯` menu.
- **Rich & Raw Markdown modes:** Switch cleanly (`⋯ → View ▸` or `⌘M`) between a TipTap WYSIWYG view (with buried `⋮⋮` block controls) and a syntax-highlighted monospaced Markdown editor (CodeMirror 6) while keeping pure yellow comments highlighted in place via an AST source map.
- **Clean Markdown source of truth:** Documents, revision snapshots, and sidecar W3C text-quote anchors (`exact`, `prefix`, `suffix`, `hintOffset`) live in one SQLite database (WAL mode). Raw `.md` content stays free of proprietary HTML spans.
- **Built-in Streamable HTTP MCP server (`/mcp`):** Agents read documents with open comment threads injected inline right at their anchored text, apply targeted search/replace patches, reply to threads, and resolve/reopen comments.
- **Orthogonal auth & Tailscale-friendly deployment:** Single Docker container bound to `127.0.0.1:4173`. App auth (scrypt username/password cookies for humans, scoped bearer tokens for agents) is completely independent of your network transport (`tailscale serve`, reverse proxy, or localhost).

## Quickstart (Docker + Tailscale Serve)

1. Create a `.env` file next to `docker-compose.yml`:

```env
AGENT_DOCS_USER=will
AGENT_DOCS_PASS=change-me-strong-password
AGENT_DOCS_DISPLAY_NAME=Will
AGENT_DOCS_TOKEN=ad_change_me_agent_bearer_token
AGENT_DOCS_AGENT_NAME=Claude
AGENT_DOCS_SECURE_COOKIE=1
```

2. Start the container (bound only to `127.0.0.1:4173` with SQLite persisted in `./data`):

```bash
docker compose up -d --build
```

3. Expose over your tailnet with automatic HTTPS:

```bash
tailscale serve --bg http://127.0.0.1:4173
```

*(If port 443 is already in use on that host, pass `--https=8443`.)*

## Connecting an Agent via MCP

`agent-docs` exposes a Streamable HTTP MCP endpoint at `POST /mcp` authenticated with `Authorization: Bearer <AGENT_DOCS_TOKEN>`.

Example MCP server entry:

```json
{
  "mcpServers": {
    "agent-docs": {
      "type": "http",
      "url": "https://<your-host>.<your-tailnet>.ts.net/mcp",
      "headers": {
        "Authorization": "Bearer ad_change_me_agent_bearer_token"
      }
    }
  }
}
```

Available MCP tools:
- `list_documents` — list documents (with `folderId`, `folderPath`, revision, and open comment counts) and folders
- `create_folder` — create a folder (optionally nested inside `parent_id`)
- `read_document` — returns clean Markdown + `annotatedMarkdown` with open `<comment-thread>` blocks injected inline
- `create_document` — create a new Markdown document (optionally inside a `folder_id` or `folder_path`)
- `edit_document` — apply targeted `{ old_string, new_string }` patches (with optional `expected_revision` check) or full content replacement
- `add_comment`, `reply_to_comment`, `resolve_comment`, `reopen_comment`

## Managing Users & Tokens via CLI

```bash
npm run cli -- add-user <username> <password> [displayName]
npm run cli -- add-token <label> [agentAuthorName]
npm run cli -- list-tokens
```

## Working in this repo

- **Requirements:** Node 24+ (uses built-in `node:sqlite`, no native C++ build toolchain needed).
- **Layout:**
  - `src/shared/` — types, AST Markdown plain-text projection + source map (`markdownMap.ts`), W3C text-quote anchoring & inline annotation renderer (`anchor.ts`)
  - `src/server/` — SQLite store (`db.ts`, including canonical `folders` table and additive migrations), orthogonal scrypt + bearer auth (`auth.ts`), WebSocket live hub (`ws.ts`), Streamable HTTP MCP server (`mcp.ts`), Express API (`app.ts`)
  - `src/web/` — React + TipTap (`RichEditor.tsx`), CodeMirror 6 (`MarkdownEditor.tsx`), physical-sheet `App.tsx`, dockable `FileTree.tsx`, macOS-style `DocumentMenu.tsx`, floating `CommentGutter.tsx` + `ThreadCard.tsx`, `CommentsPopover.tsx`, `MobileCommentsDrawer.tsx`, and inline SVG `Icons.tsx`
  - `tests/` — Vitest unit & integration tests (anchors, auth, folders CRUD/reparenting, REST & MCP)
  - `scripts/render-screenshots.mjs` — headless Playwright `0px` layout-shift verification + multi-viewport PR screenshot generator (`docs/renders/`)
- **Commands:**
  - `AUTH_DISABLED=1 npm run dev` — run backend (`:4173`) + Vite dev server (`:5173`) without login locally
  - `npm run typecheck` — check both client and server TypeScript configs
  - `npm test` — run Vitest unit and integration tests
  - `npm run test:ui` — run headless Playwright UI interaction tests (`0px` sheet invariance across file tree & comment toggles, `720px` proportional scaling, hover-to-handle bridge, macOS menu & Markdown highlight sync, mobile bottom-half drawer)
  - `npm run build` — build frontend (`dist/web`) and server (`dist/server`)
  - `npm run render:screenshots` — run built server, assert `0px` layout shift on commenting, and write wide/laptop/scaled/mobile screenshots to `docs/renders/`
