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

async function main() {
  const store = new DocStore(':memory:');
  store.upsertUser('alex', 'Alex', hashPassword('demo-pass-123'));

  const doc = store.createDocument({
    title: 'Self-Hosted Deployment Plan',
    slug: 'deployment-plan',
    content: SAMPLE_MD,
    author: 'Claude',
  });
  store.createDocument({
    title: 'Comment Anchoring',
    slug: 'comment-anchoring',
    content: '# Comment Anchoring\n\nW3C text-quote anchors keep highlights attached across edits.\n',
    author: 'Claude',
  });

  // Seed realistic threads matching placeholder data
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
    body: 'Done—app auth uses scrypt U/P cookies for humans and bearer tokens for MCP; Tailscale is transport only.',
  });
  store.addMessage(t2.id, {
    author: 'Alex',
    authorType: 'human',
    body: 'Great. Also note the loopback-only port binding in docker-compose.yml.',
  });
  store.addMessage(t2.id, {
    author: 'Claude',
    authorType: 'agent',
    body: 'Updated docker-compose.yml to bind 127.0.0.1:4173:4173 by default.',
  });

  // Seed one resolved thread for the popover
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
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    // 1. Capture Login Screen
    await page.waitForSelector('.login-card');
    await page.screenshot({ path: path.join(outDir, '01-login.png') });

    // Sign in
    await page.fill('#username', 'alex');
    await page.fill('#password', 'demo-pass-123');
    await page.click('button[type="submit"]');
    await page.waitForSelector('.tiptap-prose');
    await page.waitForTimeout(300);

    // Measure document column rect BEFORE commenting interaction (Axiom #3 zero-jump invariant)
    const measureRectBefore = await page.locator('[data-doc-measure="true"]').boundingBox();
    const h2Before = await page.locator('.tiptap-prose h2').first().boundingBox();

    // Activate the 4-message thread and open its reply box for screenshot
    const secondCard = page.locator('.thread-card').nth(1);
    await secondCard.click();
    await secondCard.locator('.reply-trigger').click();
    await secondCard.locator('.thread-textarea').fill('Looks solid—ready to run behind tailscale serve.');
    await page.waitForTimeout(250);

    // Assert 0px layout shift on document column!
    const measureRectAfter = await page.locator('[data-doc-measure="true"]').boundingBox();
    const h2After = await page.locator('.tiptap-prose h2').first().boundingBox();

    const dx = Math.abs(measureRectAfter.x - measureRectBefore.x);
    const dw = Math.abs(measureRectAfter.width - measureRectBefore.width);
    const dy = Math.abs(h2After.y - h2Before.y);
    if (dx > 0.5 || dw > 0.5 || dy > 0.5) {
      throw new Error(`Layout shift detected on comment interaction! dx=${dx}, dw=${dw}, dy=${dy}`);
    }
    console.log(`Zero-jump check PASSED (dx=${dx}px, dw=${dw}px, dy=${dy}px)`);

    // 2. Capture Rich Mode + Active 4-Message Chat-Box Thread
    await page.screenshot({ path: path.join(outDir, '02-rich-commenting.png') });

    // Select a phrase with a real mouse drag and verify opening new composer causes 0px document shift too
    await page.keyboard.press('Escape');
    const p3Box = await page.locator('.tiptap-prose p').nth(2).boundingBox();
    await page.mouse.move(p3Box.x + 120, p3Box.y + 10);
    await page.mouse.down();
    await page.mouse.move(p3Box.x + 320, p3Box.y + 10, { steps: 6 });
    await page.mouse.up();
    await page.waitForSelector('.selection-pill');
    await page.locator('.selection-pill button').click();
    await page.waitForSelector('[data-composer="true"]');
    await page.waitForTimeout(150);

    const measureRectComposer = await page.locator('[data-doc-measure="true"]').boundingBox();
    const h2Composer = await page.locator('.tiptap-prose h2').first().boundingBox();
    if (
      Math.abs(measureRectComposer.x - measureRectBefore.x) > 0.5 ||
      Math.abs(h2Composer.y - h2Before.y) > 0.5
    ) {
      throw new Error('Layout shift detected when opening new comment composer!');
    }
    console.log('Zero-jump composer check PASSED (0px shift)');
    await page.locator('[data-composer="true"] button:has-text("Cancel")').click();

    // 3. Capture Raw Monospaced Markdown Mode with AST-mapped highlights
    await page.click('button[role="tab"]:has-text("Markdown")');
    await page.waitForSelector('.cm-editor');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, '03-markdown-mode.png') });

    // 4. Switch back to Rich, reveal buried block menu on the Table
    await page.click('button[role="tab"]:has-text("Rich")');
    await page.waitForSelector('.tiptap-prose table');
    const tblBox = await page.locator('.tiptap-prose table').boundingBox();
    await page.mouse.move(tblBox.x + 20, tblBox.y + 12);
    await page.waitForSelector('.block-handle-btn');
    await page.click('.block-handle-btn');
    await page.waitForSelector('.block-menu-popover');
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(outDir, '04-block-menu.png') });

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
