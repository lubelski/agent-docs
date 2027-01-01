# agent-docs

A calm, self-hosted collaborative Markdown document editor built for human–agent writing and inline commenting loops.

- **Reading first, commenting second, editing third:** Physical `780px` paper sheet on a calm desk (`624px` document measure, `2px` radius, `28px` top gap) that scales proportionally on narrow desktops (`640–828px`) instead of reflowing text, shifts `0px` across all panel and comment toggles, keeps fixed-width `292px` comment cards floating on the right, and switches below `640px` to a mobile flow with a bottom-half right slide-in comments drawer.
- **Dockable file tree & macOS-style menu:** Collapsible folder tree (`244px`) backed by a single-canonical-parent `folders` SQLite schema, toggling via a pin icon between docked sidebar and triangle-pointed popover with a `+ New | ▾` split button (`New document`, `New folder`). Right-click a folder, or use its `⋯` button, to rename or delete it. Document actions (`View ▸ Rich / Markdown`, `Move to ▸`, `Copy Markdown`, `Export .md`, `Delete document`, `Sign out`) live inside a compact `⋯` menu.
- **Rich & Raw Markdown modes:** Switch cleanly (`⋯ → View ▸`) between a TipTap WYSIWYG view (with buried `⋮⋮` block controls) and a syntax-highlighted monospaced Markdown editor (CodeMirror 6) while keeping pure yellow comments highlighted in place via an AST source map.
- **Clean Markdown source of truth:** Documents, revision snapshots, and sidecar W3C text-quote anchors (`exact`, `prefix`, `suffix`, `hintOffset`) live in one SQLite database (WAL mode). Raw `.md` content stays free of proprietary HTML spans.
- **Unsaved text survives a crash:** Text the server does not have yet is also kept in the browser's storage. After a crash it is put back and saved when the page is next opened. If someone else changed the document since, it is shown as a conflict, not written over their change.
- **Built-in Streamable HTTP MCP server (`/mcp`):** Agents read documents with open comment threads injected inline right at their anchored text, apply targeted search/replace patches, reply to threads, and resolve/reopen comments.
- **Orthogonal auth & Tailscale-friendly deployment:** Single Docker container bound to `127.0.0.1:4173`. App auth (scrypt username/password cookies for humans, bearer tokens for agents) is completely independent of your network transport (`tailscale serve`, reverse proxy, or localhost).

## Quickstart (Docker + Tailscale Serve)

1. Create the settings file and the two folders the container writes to. Create the folders yourself, as the user who will own them: the container does not run as root and cannot write to a folder Docker made.

```bash
cp .env.example .env && chmod 600 .env
mkdir -p data backups
```

Put an agents' token in `.env`, and set the login in the next step. If `id -u` does not print `1000`, set `AGENT_DOCS_UID` and `AGENT_DOCS_GID` there too.

2. Set the login. This also builds the image the first time, and starts the container (bound only to `127.0.0.1:4173`):

```bash
scripts/set-login.sh
```

Run it again at any time to change the password. A new username adds a login and leaves the old one working.

3. Expose over your tailnet with automatic HTTPS:

```bash
tailscale serve --bg http://127.0.0.1:4173
```

*(If port 443 is already in use on that host, pass `--https=8443`.)*

## Backups

The app copies its database into `./backups` once a day, checks each copy, and keeps the newest 14. Each is one complete SQLite file. A copy on the same disk does not survive losing the disk, so copy the folder to another machine as well, for example with a daily `rsync`.

Back up now:

```bash
docker compose exec agent-docs node dist/server/server/cli.js backup
```

Restore (the old `-wal` and `-shm` files must go too, or SQLite may apply them to the restored file):

```bash
docker compose down
rm -f data/agent-docs.db-wal data/agent-docs.db-shm
cp backups/agent-docs-<time>.db data/agent-docs.db
docker compose up -d --wait
```

## Updating

```bash
docker compose exec agent-docs node dist/server/server/cli.js backup
old="$(docker image inspect -f '{{.Id}}' agent-docs:latest)"
git pull --ff-only
docker compose up -d --build --wait
[ "$old" = "$(docker image inspect -f '{{.Id}}' agent-docs:latest)" ] || docker image rm "$old" 2> /dev/null || true
```

There is one image tag, `agent-docs:latest`, which each build moves. The last line deletes the image it left behind, and nothing else. On newer Docker installs the image is already gone by then, which is fine. Each build also adds to Docker's build cache. `docker builder prune` clears that, but for everything on the machine, so use it only where nothing else builds images. No Docker volumes are used, and container logs are capped at 30 MB.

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

Everything an agent writes is signed with the name tied to its token: `AGENT_DOCS_AGENT_NAME` for the token in `.env`, or the author name given to `add-token`. A caller cannot choose another name. The `X-Agent-Name` header and the `author` tool argument, which older versions followed, are ignored. If several agents shared one token and told themselves apart that way, make a token for each with `add-token`.

Available MCP tools:
- `list_documents` — list documents (with `folderId`, `folderPath`, revision, and open comment counts) and folders
- `create_folder` — create a folder (optionally nested inside `parent_id`)
- `read_document` — returns clean Markdown + `annotatedMarkdown` with open `<comment-thread>` blocks injected inline
- `create_document` — create a new Markdown document (optionally inside a `folder_id` or `folder_path`)
- `rename_folder`, `delete_folder` — rename a folder, or delete it and move what is in it up one level
- `move_document` — move a document into a folder by path, creating the folder if needed
- `edit_document` — apply targeted `{ old_string, new_string }` patches (with optional `expected_revision` check) or full content replacement
- `add_comment`, `reply_to_comment`, `resolve_comment`, `reopen_comment`

## Managing Users & Tokens via CLI

```bash
npm run cli -- add-user <username> <password> [displayName]
npm run cli -- add-token <label> [agentAuthorName] [--expires-in-days <days>]
npm run cli -- list-tokens
npm run cli -- revoke-token <id>
```

In the container, use `docker compose exec agent-docs node dist/server/server/cli.js` in place of `npm run cli --`.

Every token reaches every document: it can read, edit, move and comment on all of them. It cannot delete a document, which only a signed-in person can do.

A token works until it expires or is revoked; without `--expires-in-days` it never expires. Both take effect at once, with no restart. An expiry cannot be changed later: make a new token and revoke the old one. Tokens made before expiry existed keep working and never expire.

The token in `AGENT_DOCS_TOKEN` is separate. It is not in `list-tokens` and never expires. To revoke it, put a new value in `.env` and run `docker compose up -d`.

## Sign-in limit

After 10 wrong passwords in a row for a username, that username gets one more try a minute, and other tries are answered with `429` and a `Retry-After` header. Signing in resets the count. People already signed in and agents using tokens are not affected. The count is kept in memory, so restarting the server clears it.

The limit is per username, not per network address, because behind a proxy every caller appears to have the proxy's address. This means someone who can reach the sign-in page can slow down another person's sign-in by guessing at their username.

## Working in this repo

- **Requirements:** Node 24+ (uses built-in `node:sqlite`, no native C++ build toolchain needed).
- **Layout:**
  - `src/shared/` — types, AST Markdown plain-text projection + source map (`markdownMap.ts`), W3C text-quote anchoring & inline annotation renderer (`anchor.ts`)
  - `src/server/` — SQLite store (`db.ts`, including canonical `folders` table and additive migrations), orthogonal scrypt + bearer auth (`auth.ts`), sign-in limit (`signInLimit.ts`), WebSocket live hub (`ws.ts`), Streamable HTTP MCP server (`mcp.ts`), Express API (`app.ts`)
  - `src/web/` — React + TipTap (`RichEditor.tsx`), CodeMirror 6 (`MarkdownEditor.tsx`), physical-sheet `App.tsx`, dockable `FileTree.tsx`, macOS-style `DocumentMenu.tsx`, floating `CommentGutter.tsx` + `ThreadCard.tsx`, `CommentsPopover.tsx`, `MobileCommentsDrawer.tsx`, and inline SVG `Icons.tsx`
  - `tests/` — Vitest unit & integration tests (anchors, auth, folders CRUD/reparenting, REST & MCP)
  - `scripts/render-screenshots.mjs` — headless Playwright `0px` layout-shift verification + multi-viewport PR screenshot generator (`docs/renders/`)
- **Commands:**
  - `AUTH_DISABLED=1 npm run dev` — run backend (`:4173`) + Vite dev server (`:5173`) without login locally
  - `npm run typecheck` — check both client and server TypeScript configs
  - `scripts/set-login.sh` — ask for the person's username and password, store them in `.env`, and restart
  - `scripts/test-container.sh` — build and run a copy of the compose setup, then check restart, backup and restore (needs Docker and port 4173 free)
  - `npm test` — run Vitest unit and integration tests
  - `npm run test:ui` — run headless Playwright UI interaction tests (`0px` sheet invariance across file tree & comment toggles, `720px` proportional scaling, hover-to-handle bridge, macOS menu & Markdown highlight sync, mobile bottom-half drawer; slow and refused saves, and a browser crash; renaming and deleting folders)
  - `npm run build` — build frontend (`dist/web`) and server (`dist/server`)
  - `npm run render:screenshots` — run built server, assert `0px` layout shift on commenting, and write wide/laptop/scaled/mobile screenshots to `docs/renders/`
