import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { DocStore } from '../dist/server/server/db.js';
import { createApp } from '../dist/server/server/app.js';

const TEST_MD = `# Hover & Interaction Test

First paragraph about SQLite storage and zero layout shift.

\`\`\`bash
echo "hello from code block"
\`\`\`

| Col A | Col B |
| --- | --- |
| Row 1A | Row 1B |
`;

async function launchBrowser() {
  try {
    return await chromium.launch();
  } catch {
    return await chromium.launch({ channel: 'chrome' });
  }
}

async function run() {
  const store = new DocStore(':memory:');
  store.createDocument({ title: 'Hover & Interaction Test', slug: 'hover-test', content: TEST_MD, author: 'Will' });

  const staticDir = path.resolve(process.cwd(), 'dist/web');
  const { server, hub } = createApp({
    store,
    authConfig: {
      authDisabled: true,
      defaultDevUser: 'Will',
      envAgentName: 'Claude',
      secureCookie: false,
    },
    staticDir,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const browser = await launchBrowser();

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('.tiptap-prose');

    // ---- Test 1: Hover block -> smoothly move pointer across gap onto ⋮⋮ handle -> never disappears -> click opens menu ----
    for (const [label, selector, expectedSection] of [
      ['paragraph', '.tiptap-prose p', 'TURN INTO'],
      ['code block', '.tiptap-prose pre', 'CODE BLOCK'],
      ['table', '.tiptap-prose table', 'TABLE'],
    ]) {
      const target = page.locator(selector).first();
      const box = await target.boundingBox();
      assert.ok(box, `Expected bounding box for ${label}`);

      // Hover inside the block
      await page.mouse.move(box.x + 40, box.y + 12);
      const handle = page.locator('.block-handle-btn');
      await handle.waitFor({ state: 'visible', timeout: 2000 });
      const handleBox = await handle.boundingBox();
      assert.ok(handleBox, `Expected handle bounding box for ${label}`);

      // Smoothly drag cursor horizontally across the gap from inside the block to the center of ⋮⋮
      const startX = box.x + 40;
      const endX = handleBox.x + handleBox.width / 2;
      const midY = handleBox.y + handleBox.height / 2;
      const steps = 10;
      for (let i = 1; i <= steps; i++) {
        const x = startX + ((endX - startX) * i) / steps;
        await page.mouse.move(x, midY);
        const stillVisible = await handle.isVisible();
        assert.equal(
          stillVisible,
          true,
          `Block handle disappeared while moving from ${label} to handle at step ${i}/${steps} (x=${Math.round(x)})`,
        );
      }

      // Click the handle and assert the contextual menu opens with the right section
      await handle.click();
      const menu = page.locator('.block-menu-popover');
      await menu.waitFor({ state: 'visible', timeout: 2000 });
      const sectionText = (await menu.locator('.block-menu-section').textContent())?.trim().toUpperCase();
      assert.equal(sectionText, expectedSection, `Expected menu section ${expectedSection} for ${label}`);

      // Close menu before next block
      await page.locator('.tiptap-prose h1').click();
      await menu.waitFor({ state: 'hidden', timeout: 2000 });
      console.log(`✓ Hover-to-handle bridge PASSED for ${label}`);
    }

    // ---- Test 2: Zero-jump inline comment -> reply -> resolve -> reopen + Rich/Markdown highlight sync ----
    const measureBefore = await page.locator('[data-doc-measure="true"]').boundingBox();
    const pBox = await page.locator('.tiptap-prose p').first().boundingBox();

    await page.mouse.move(pBox.x + 115, pBox.y + 10);
    await page.mouse.down();
    await page.mouse.move(pBox.x + 215, pBox.y + 10, { steps: 6 });
    await page.mouse.up();

    await page.waitForSelector('.selection-pill');
    await page.locator('.selection-pill button').click();
    await page.waitForSelector('[data-composer="true"]');
    await page.locator('[data-composer="true"] .thread-textarea').fill('Test inline comment');
    await page.locator('[data-composer="true"] button:has-text("Comment")').click();
    await page.waitForSelector('.thread-card[data-thread-id]');

    // Verify 0px layout shift
    const measureAfter = await page.locator('[data-doc-measure="true"]').boundingBox();
    assert.ok(Math.abs(measureAfter.x - measureBefore.x) <= 0.5, 'Document X shifted after commenting');
    assert.ok(Math.abs(measureAfter.width - measureBefore.width) <= 0.5, 'Document width shifted after commenting');

    // Verify highlight exists in Rich mode AND persists in Markdown mode
    assert.equal(await page.locator('.comment-highlight').count() >= 1, true, 'Expected highlight in Rich mode');
    await page.click('button[role="tab"]:has-text("Markdown")');
    await page.waitForSelector('.cm-editor');
    assert.equal(await page.locator('.cm-comment-highlight').count() >= 1, true, 'Expected AST-mapped highlight in Markdown mode');
    await page.click('button[role="tab"]:has-text("Rich")');
    await page.waitForSelector('.tiptap-prose');

    // Reply, Resolve, and Reopen via popover
    await page.locator('.thread-card .reply-trigger').click();
    await page.locator('.thread-card .thread-textarea').fill('Follow-up reply');
    await page.locator('.thread-card button:has-text("Reply")').click();
    await page.waitForFunction(() => document.querySelectorAll('.thread-card .msg-box').length === 2);

    await page.locator('.thread-card button:has-text("Resolve")').click();
    await page.waitForFunction(() => document.querySelectorAll('.thread-card[data-thread-id]').length === 0);

    await page.locator('.comments-menu-btn').click();
    await page.locator('.comments-popover button:has-text("Reopen")').click();
    await page.waitForFunction(() => document.querySelectorAll('.thread-card[data-thread-id]').length === 1);
    console.log('✓ Zero-jump commenting, Markdown highlight sync, reply, resolve & reopen PASSED');
  } finally {
    await browser.close();
    hub.close();
    await new Promise((resolve) => server.close(resolve));
    store.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
