import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { DocStore } from '../dist/server/server/db.js';
import { hashPassword } from '../dist/server/server/auth.js';
import { createApp } from '../dist/server/server/app.js';
import { buildPlainTextMap } from '../dist/server/shared/markdownMap.js';
import { createTextQuoteAnchor } from '../dist/server/shared/anchor.js';

const outDir = path.resolve(process.cwd(), 'docs/renders');
fs.mkdirSync(outDir, { recursive: true });
// Clean old render files so docs/renders only contains current outputs
for (const entry of fs.readdirSync(outDir)) {
  if (entry.endsWith('.png')) {
    fs.unlinkSync(path.join(outDir, entry));
  }
}

const SAMPLE_MD = `# Self-Hosted Deployment Plan

agent-docs runs as a single self-hosted service backed by SQLite so documents, revision snapshots, and sidecar comment anchors live in one portable data directory.

## Multi-Machine Access Over Tailscale

Exposing the service via Tailscale Serve provides automatic HTTPS certificates without opening public ports. Application auth stays completely orthogonal to transport: browser sessions use a username/password cookie, and agents authenticate over MCP with a scoped bearer token.

## Comment Anchoring

Each comment stores a W3C text-quote anchor resolved against an AST plain-text projection so raw Markdown stays free of proprietary HTML spans.

\`\`\`bash
docker compose up -d
tailscale serve --bg http://127.0.0.1:4173
\`\`\`

| Layer | Mechanism | Scope |
| --- | --- | --- |
| Transport | Tailscale Serve (or reverse proxy) | HTTPS + multi-machine reachability |
| Browser auth | Username/password + HttpOnly cookie | Human reading, commenting, editing |
| Agent API | Scoped Bearer token | Streamable HTTP MCP & REST |
`;

async function setViewMode(page, name) {
  await page.locator('.dots-btn').click();
  await page.locator('.macos-menu-row:has-text("View")').hover();
  await page.locator(`.macos-submenu button:has-text("${name}")`).click();
}

async function main() {
  const store = new DocStore(':memory:');
  store.upsertUser('alex', 'Alex', hashPassword('demo-pass-123'));

  // Seed realistic placeholder folder hierarchy
  const archFolder = store.createFolder({ name: 'architecture' });
  const specsFolder = store.createFolder({ name: 'specs' });
  store.createFolder({ name: 'archive' });

  const doc = store.createDocument({
    title: 'Self-Hosted Deployment Plan',
    slug: 'deployment-plan',
    content: SAMPLE_MD,
    folderId: archFolder.id,
    author: 'Claude',
  });
  store.createDocument({
    title: 'Comment Anchoring',
    slug: 'comment-anchoring',
    content: '# Comment Anchoring\n\nW3C text-quote anchors keep highlights attached across edits.\n',
    folderId: archFolder.id,
    author: 'Claude',
  });
  const authDoc = store.createDocument({
    title: 'Auth and MCP',
    slug: 'auth-and-mcp',
    content: '# Auth and MCP\n\nBrowser sessions use scrypt cookies; agents use scoped bearer tokens.\n',
    folderId: archFolder.id,
    author: 'Claude',
  });
  store.createThread(authDoc.id, {
    anchor: { exact: 'scoped bearer tokens', prefix: 'agents use ', suffix: '.', hintOffset: 50 },
    body: 'Document per-device token revocation.',
    author: 'Alex',
    authorType: 'human',
  });

  const uxDoc = store.createDocument({
    title: 'Physical Sheet UX',
    slug: 'physical-sheet-ux',
    content: '# Physical Sheet UX\n\nThe paper sheet stays locked at 780px on desktop and scales smoothly below 828px.\n',
    folderId: specsFolder.id,
    author: 'Claude',
  });
  for (const note of [
    'Confirm 28px top desk gap above sheet.',
    'Keep floating cards at fixed 292px width.',
    'Use bottom-half slide-in drawer below 640px.',
  ]) {
    store.createThread(uxDoc.id, {
      anchor: { exact: '780px', prefix: 'locked at ', suffix: ' on desktop', hintOffset: 40 },
      body: note,
      author: 'Alex',
      authorType: 'human',
    });
  }
  store.createDocument({
    title: 'Block Controls',
    slug: 'block-controls',
    content: '# Block Controls\n\nBuried left-margin handle stays invisible until hovered.\n',
    folderId: specsFolder.id,
    author: 'Claude',
  });
  store.createDocument({
    title: 'README',
    slug: 'README',
    content: '# Workspace Overview\n\nShared Markdown documents for human and agent review.\n',
    folderId: null,
    author: 'Alex',
  });

  // Seed realistic threads on deployment-plan.md
  const { plainText } = buildPlainTextMap(SAMPLE_MD);
  const anchorOn = (phrase) => {
    const idx = plainText.indexOf(phrase);
    if (idx < 0) throw new Error(`Phrase not found: ${phrase}`);
    return createTextQuoteAnchor(plainText, idx, idx + phrase.length);
  };

  store.createThread(doc.id, {
    anchor: anchorOn('SQLite'),
    body: 'Make sure WAL mode and busy_timeout are enabled on startup.',
    author: 'Alex',
    authorType: 'human',
  });

  const t2 = store.createThread(doc.id, {
    anchor: anchorOn('Tailscale Serve provides automatic HTTPS'),
    body: 'Keep app auth completely orthogonal to Tailscale headers.',
    author: 'Alex',
    authorType: 'human',
  });
  store.addMessage(t2.id, {
    author: 'Claude',
    authorType: 'agent',
    body: 'Done — app auth uses scrypt U/P cookies for humans and bearer tokens for MCP; Tailscale is transport only.',
  });

  // Seed resolved threads for the Comments popover
  const tResolved = store.createThread(doc.id, {
    anchor: { exact: 'poll the server every 5 seconds', prefix: '', suffix: '', hintOffset: 0 },
    body: 'Switch to WebSocket push instead of polling.',
    author: 'Alex',
    authorType: 'human',
  });
  store.setThreadStatus(tResolved.id, 'resolved');

  const staticDir = path.resolve(process.cwd(), 'dist/web');
  const { server, hub } = createApp({
    store,
    authConfig: {
      authDisabled: false,
      defaultDevUser: 'Alex',
      envBearerToken: 'ad_demo_token',
      envAgentName: 'Claude',
      secureCookie: false,
    },
    staticDir,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  let browser;
  try {
    browser = await chromium.launch();
  } catch {
    browser = await chromium.launch({ channel: 'chrome' });
  }
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 820 } });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    // Sign in
    await page.waitForSelector('.login-card');
    await page.fill('#username', 'alex');
    await page.fill('#password', 'demo-pass-123');
    await page.click('button[type="submit"]');
    await page.waitForSelector('.tiptap-prose');

    // Open deployment-plan.md inside architecture/
    await page.locator('.tree-doc-row:has-text("deployment-plan.md")').click();
    await page.waitForFunction(() =>
      document.querySelector('[data-breadcrumb="true"]')?.textContent?.includes('deployment-plan.md'),
    );
    await page.waitForTimeout(300);

    // Measure paper sheet before interactions (zero-jump invariant)
    const sheetBefore = await page.locator('[data-paper-sheet="true"]').boundingBox();
    const h2Before = await page.locator('.tiptap-prose h2').first().boundingBox();

    // 1. Wide Desktop (1440px): Docked file tree + split "+ New | ▾" menu open + 780px sheet + right desk cards
    await page.locator('.split-new-caret').click();
    await page.waitForSelector('.split-new-menu');
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(outDir, '01-wide-docked-1440.png') });
    await page.locator('.split-new-caret').click();

    // Verify 0px shift when unpinning/closing file tree
    await page.locator('.pin-btn').click();
    await page.waitForSelector('[data-file-tree-mode="popover"]');
    const sheetAfterUnpin = await page.locator('[data-paper-sheet="true"]').boundingBox();
    const h2AfterUnpin = await page.locator('.tiptap-prose h2').first().boundingBox();
    const dx = Math.abs(sheetAfterUnpin.x - sheetBefore.x);
    const dw = Math.abs(sheetAfterUnpin.width - sheetBefore.width);
    const dy = Math.abs(h2AfterUnpin.y - h2Before.y);
    if (dx > 0.5 || dw > 0.5 || dy > 0.5) {
      throw new Error(`Layout shift detected on file tree toggle! dx=${dx}, dw=${dw}, dy=${dy}`);
    }
    console.log(`Zero-jump check PASSED (dx=${dx}px, dw=${dw}px, dy=${dy}px)`);

    // 2. Laptop (1160px): Popover file tree + macOS ⋯ menu with View ▸ submenu + encroaching card
    await page.setViewportSize({ width: 1160, height: 820 });
    await page.waitForTimeout(250);
    // Open macOS ⋯ menu and hover View to show left-opening submenu
    await page.locator('.dots-btn').click();
    await page.waitForSelector('.macos-menu');
    await page.locator('.macos-menu-row:has-text("View")').hover();
    await page.waitForSelector('.macos-submenu');
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(outDir, '02-laptop-macos-menu-1160.png') });
    await page.locator('.macos-menu-row:has-text("Move to")').hover();
    await page.waitForSelector('.macos-submenu:has-text("Top level")');
    await page.screenshot({ path: path.join(outDir, '02b-laptop-move-to-menu-1160.png') });

    // Also capture File Tree Popover at 1160px
    await page.locator('.files-btn').click();
    await page.waitForSelector('[data-file-tree-mode="popover"]');
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(outDir, '03-laptop-file-popover-1160.png') });

    // 3. Laptop (1160px): Comments (2) popover with Show cards toggled OFF to demonstrate unobstructed reading
    await page.locator('.comments-menu-btn').click();
    await page.waitForSelector('.comments-popover');
    await page.locator('.comments-popover [role="switch"]').click();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(outDir, '04-comments-popover-1160.png') });
    // Turn Show cards back ON and close popover
    await page.locator('.comments-popover [role="switch"]').click();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // 4. Narrow Desktop (720px): Proportionally scaled 780px sheet (88%) + 292px encroaching card
    await page.setViewportSize({ width: 720, height: 820 });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, '05-narrow-scaled-720.png') });

    // 5. Markdown Mode on physical sheet (1160px)
    await page.setViewportSize({ width: 1160, height: 820 });
    await page.waitForTimeout(200);
    await setViewMode(page, 'Markdown');
    await page.waitForSelector('.cm-editor');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, '06-markdown-mode-1160.png') });
    await setViewMode(page, 'Rich');
    await page.waitForSelector('.tiptap-prose');

    // 6. Buried ⋮⋮ Block Menu on Table (1160px)
    await page.waitForSelector('.tiptap-prose table');
    const tblBox = await page.locator('.tiptap-prose table').boundingBox();
    await page.mouse.move(tblBox.x + 20, tblBox.y + 12);
    await page.waitForSelector('.block-handle-btn');
    await page.click('.block-handle-btn');
    await page.waitForSelector('.block-menu-popover');
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(outDir, '07-block-menu-1160.png') });
    await page.locator('.tiptap-prose h1').click();

    // 7. Mobile (390x820): Bottom-half right slide-in drawer — List view + Single Thread view
    await page.setViewportSize({ width: 390, height: 820 });
    await page.waitForTimeout(250);
    await page.locator('.comments-menu-btn').click();
    await page.waitForSelector('.mobile-drawer.open');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, '08-mobile-list-390.png') });

    await page.locator('.mobile-list-card').nth(1).click();
    await page.waitForSelector('[data-mobile-drawer-view="thread"]');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(outDir, '09-mobile-thread-390.png') });

    console.log(`Screenshots saved to ${outDir}`);
  } finally {
    await browser.close();
    hub.close();
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
