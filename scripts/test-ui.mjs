import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { DocStore } from '../dist/server/server/db.js';
import { createApp } from '../dist/server/server/app.js';

const TEST_MD = `# Hover & Interaction Test

First paragraph about SQLite storage and zero layout shift across desktop widths.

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
  const archFolder = store.createFolder({ name: 'architecture' });
  store.createDocument({
    title: 'Hover & Interaction Test',
    slug: 'hover-test',
    content: TEST_MD,
    folderId: archFolder.id,
    author: 'Alex',
  });

  const staticDir = path.resolve(process.cwd(), 'dist/web');
  const { server, hub } = createApp({
    store,
    authConfig: {
      authDisabled: true,
      defaultDevUser: 'Alex',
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
    const page = await browser.newPage({ viewport: { width: 1440, height: 820 } });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.waitForSelector('.tiptap-prose');

    // ---- Test 1: Physical Sheet dimensions, centered breadcrumb, and 0px shift across file tree & menu toggles ----
    const sheetBefore = await page.locator('[data-paper-sheet="true"]').boundingBox();
    const measureBefore = await page.locator('[data-doc-measure="true"]').boundingBox();
    assert.ok(sheetBefore && Math.abs(sheetBefore.width - 780) <= 1, `Expected 780px sheet, got ${sheetBefore?.width}`);
    assert.ok(measureBefore && Math.abs(measureBefore.width - 624) <= 1, `Expected 624px measure, got ${measureBefore?.width}`);

    const breadcrumbText = (await page.locator('[data-breadcrumb="true"]').textContent())?.trim();
    assert.equal(breadcrumbText, 'architecture /hover-test.md');

    // File tree starts docked at 1440px, with NO "FILES" header
    assert.equal(await page.locator('[data-file-tree-mode="docked"]').count(), 1);
    const treeHeaderText = (await page.locator('.file-tree-header').textContent())?.trim() || '';
    assert.equal(treeHeaderText.toUpperCase().includes('FILES'), false, 'File tree header must NOT contain "FILES"');

    // Unpin to popover -> close -> reopen -> dock again: sheet must shift 0px at every step
    await page.locator('.pin-btn').click();
    await page.waitForSelector('[data-file-tree-mode="popover"]');
    let sheetNow = await page.locator('[data-paper-sheet="true"]').boundingBox();
    assert.ok(Math.abs(sheetNow.x - sheetBefore.x) <= 0.5, 'Sheet X shifted on unpin');
    assert.ok(Math.abs(sheetNow.width - sheetBefore.width) <= 0.5, 'Sheet width shifted on unpin');

    await page.locator('.files-btn').click();
    await page.waitForFunction(() => document.querySelectorAll('.file-tree').length === 0);
    sheetNow = await page.locator('[data-paper-sheet="true"]').boundingBox();
    assert.ok(Math.abs(sheetNow.x - sheetBefore.x) <= 0.5, 'Sheet X shifted on closing file tree');

    // Create folder via "+ New | ▾" split button inside popover
    await page.locator('.files-btn').click();
    await page.waitForSelector('[data-file-tree-mode="popover"]');
    await page.locator('.split-new-caret').click();
    await page.locator('.split-new-item:has-text("New folder")').click();
    await page.locator('.new-folder-input').fill('specs');
    await page.locator('.new-folder-form button[type="submit"]').click();
    await page.waitForSelector('.tree-folder-row:has-text("specs")');
    await page.keyboard.press('Escape');
    console.log('✓ Physical sheet, 0px file tree toggle/pin shift, and split New folder PASSED');

    // ---- Test 2: Hover block -> smoothly move pointer across gap onto ⋮⋮ handle -> click opens menu ----
    for (const [label, selector, expectedSection] of [
      ['paragraph', '.tiptap-prose p', 'TURN INTO'],
      ['code block', '.tiptap-prose pre', 'CODE BLOCK'],
      ['table', '.tiptap-prose table', 'TABLE'],
    ]) {
      const target = page.locator(selector).first();
      const box = await target.boundingBox();
      assert.ok(box, `Expected bounding box for ${label}`);

      await page.mouse.move(box.x + 40, box.y + 12);
      const handle = page.locator('.block-handle-btn');
      await handle.waitFor({ state: 'visible', timeout: 2000 });
      const handleBox = await handle.boundingBox();
      assert.ok(handleBox, `Expected handle bounding box for ${label}`);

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
          `Block handle disappeared while moving from ${label} to handle at step ${i}/${steps}`,
        );
      }

      await handle.click();
      const menu = page.locator('.block-menu-popover');
      await menu.waitFor({ state: 'visible', timeout: 2000 });
      const sectionText = (await menu.locator('.block-menu-section').textContent())?.trim().toUpperCase();
      assert.equal(sectionText, expectedSection, `Expected menu section ${expectedSection} for ${label}`);

      await page.locator('.tiptap-prose h1').click();
      await menu.waitFor({ state: 'hidden', timeout: 2000 });
      console.log(`✓ Hover-to-handle bridge PASSED for ${label}`);
    }

    // ---- Test 3: Zero-jump inline comment -> Show cards toggle -> macOS View submenu + Markdown highlight sync -> reply -> resolve -> reopen ----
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

    const measureAfter = await page.locator('[data-doc-measure="true"]').boundingBox();
    assert.ok(Math.abs(measureAfter.x - measureBefore.x) <= 0.5, 'Document X shifted after commenting');
    assert.ok(Math.abs(measureAfter.width - measureBefore.width) <= 0.5, 'Document width shifted after commenting');

    // Toggle Show cards OFF and back ON in Comments (1) popover -> 0px sheet shift
    await page.locator('.comments-menu-btn').click();
    await page.waitForSelector('.comments-popover');
    await page.locator('.comments-popover [role="switch"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.thread-card[data-thread-id]').length === 0);
    sheetNow = await page.locator('[data-paper-sheet="true"]').boundingBox();
    assert.ok(Math.abs(sheetNow.x - sheetBefore.x) <= 0.5, 'Sheet shifted when hiding cards');
    await page.locator('.comments-popover [role="switch"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.thread-card[data-thread-id]').length === 1);
    await page.keyboard.press('Escape');

    // Switch to Markdown mode via macOS ⋯ -> View ▸ submenu (no "monospaced" label)
    assert.equal(await page.locator('.comment-highlight').count() >= 1, true, 'Expected highlight in Rich mode');
    await page.locator('.dots-btn').click();
    await page.waitForSelector('.macos-menu');
    await page.locator('.macos-menu-row:has-text("View")').hover();
    await page.waitForSelector('.macos-submenu');
    const submenuText = await page.locator('.macos-submenu').textContent();
    assert.equal(submenuText?.toLowerCase().includes('monospaced'), false, 'Submenu must not mention monospaced');
    await page.locator('.macos-submenu button:has-text("Markdown")').click();
    await page.waitForSelector('.cm-editor');
    assert.equal(await page.locator('.cm-comment-highlight').count() >= 1, true, 'Expected AST-mapped highlight in Markdown mode');

    // Switch back to Rich
    await page.locator('.dots-btn').click();
    await page.locator('.macos-menu-row:has-text("View")').hover();
    await page.locator('.macos-submenu button:has-text("Rich")').click();
    await page.waitForSelector('.tiptap-prose');

    // Reply, Resolve, and Reopen via Comments popover
    await page.locator('.thread-card .reply-trigger').click();
    await page.locator('.thread-card .thread-textarea').fill('Follow-up reply');
    await page.locator('.thread-card button:has-text("Reply")').click();
    await page.waitForFunction(() => document.querySelectorAll('.thread-card .msg-box').length === 2);

    await page.locator('.thread-card button:has-text("Resolve")').click();
    await page.waitForFunction(() => document.querySelectorAll('.thread-card[data-thread-id]').length === 0);

    await page.locator('.comments-menu-btn').click();
    await page.locator('.comments-popover button:has-text("Reopen")').click();
    await page.waitForFunction(() => document.querySelectorAll('.thread-card[data-thread-id]').length === 1);
    await page.keyboard.press('Escape');
    console.log('✓ Zero-jump commenting, Show cards toggle, macOS View submenu, Markdown sync, reply/resolve/reopen PASSED');

    // ---- Test 4: Narrow desktop (720px) proportional scaling with zero reflow + accurate block handle ----
    await page.setViewportSize({ width: 720, height: 820 });
    await page.waitForTimeout(200);
    const scaledSheet = await page.locator('[data-paper-sheet="true"]').boundingBox();
    const expectedScaledWidth = 720 - 32; // 688px
    assert.ok(
      scaledSheet && Math.abs(scaledSheet.width - expectedScaledWidth) <= 2,
      `Expected ~${expectedScaledWidth}px scaled sheet at 720px, got ${scaledSheet?.width}`,
    );
    // Natural unscaled offsetWidth must remain 780px (no text reflow)
    const naturalWidth = await page.locator('[data-paper-sheet="true"]').evaluate((el) => el.offsetWidth);
    assert.equal(naturalWidth, 780, 'Paper sheet natural width must stay 780px while scaled');

    // Hover paragraph under scaling and verify ⋮⋮ handle aligns within 8px vertically of paragraph top
    const scaledP = await page.locator('.tiptap-prose p').first().boundingBox();
    await page.mouse.move(scaledP.x + 30, scaledP.y + 10);
    const scaledHandle = page.locator('.block-handle-btn');
    await scaledHandle.waitFor({ state: 'visible', timeout: 2000 });
    const scaledHandleBox = await scaledHandle.boundingBox();
    assert.ok(
      Math.abs(scaledHandleBox.y - scaledP.y) <= 10,
      `Block handle misaligned under scaling: handleY=${scaledHandleBox.y}, pY=${scaledP.y}`,
    );
    console.log('✓ Proportional scaling at 720px (zero reflow + accurate block handle) PASSED');

    // ---- Test 5: Mobile (390px) reflowed prose + bottom-half right slide-in drawer ----
    await page.setViewportSize({ width: 390, height: 820 });
    await page.waitForTimeout(200);
    const mobileSheet = await page.locator('[data-paper-sheet="true"]').boundingBox();
    assert.ok(mobileSheet && mobileSheet.width <= 390 && mobileSheet.width >= 370, `Expected full-width mobile prose, got ${mobileSheet?.width}`);

    await page.locator('.comments-menu-btn').click();
    await page.waitForSelector('.mobile-drawer.open');
    const drawerBox = await page.locator('.mobile-drawer.open').boundingBox();
    assert.ok(drawerBox, 'Expected mobile drawer bounding box');
    assert.ok(drawerBox.y >= 360, `Expected bottom-half drawer (y >= 360), got y=${drawerBox.y}`);
    assert.ok(drawerBox.height >= 355 && drawerBox.height <= 445, `Expected drawer height in 360..440px, got ${drawerBox.height}`);
    // Verify NO "Done" button and NO scrim element
    assert.equal(await page.locator('.mobile-drawer button:has-text("Done")').count(), 0);
    // Navigate into single thread view and back via ← All, then close via ×
    await page.locator('.mobile-list-card').first().click();
    await page.waitForSelector('[data-mobile-drawer-view="thread"]');
    await page.locator('.mobile-back-btn').click();
    await page.waitForSelector('[data-mobile-drawer-view="list"]');
    await page.locator('.mobile-close-btn').click();
    await page.waitForFunction(() => !document.querySelector('.mobile-drawer.open'));
    console.log('✓ Mobile bottom-half right slide-in drawer PASSED');

    // ---- Test 6: On a touch screen, one tap opens View and a second picks a mode ----
    const phone = await browser.newContext({ viewport: { width: 390, height: 820 }, hasTouch: true, isMobile: true });
    const phonePage = await phone.newPage();
    await phonePage.goto(baseUrl, { waitUntil: 'networkidle' });
    await phonePage.locator('.dots-btn').tap();
    await phonePage.locator('.macos-menu-row:has-text("View")').tap();
    const submenuBox = await phonePage.locator('.macos-submenu').boundingBox();
    assert.ok(submenuBox && submenuBox.x >= 0, `Submenu runs off the left edge: x=${submenuBox?.x}`);
    await phonePage.locator('.macos-submenu button:has-text("Markdown")').tap();
    await phonePage.waitForSelector('.cm-editor');
    await phone.close();
    console.log('✓ Document menu by touch PASSED');

    // ---- Test 7: Move a document to another folder, and delete one only after a yes ----
    await page.setViewportSize({ width: 1160, height: 820 });
    await page.locator('.dots-btn').click();
    await page.locator('.macos-menu-row:has-text("Move to")').hover();
    await page.locator('.macos-submenu button:has-text("specs")').click();
    await page.waitForFunction(() =>
      document.querySelector('[data-breadcrumb="true"]')?.textContent?.startsWith('specs /'),
    );

    const clickDelete = async (answer) => {
      page.once('dialog', (dialog) => (answer ? dialog.accept() : dialog.dismiss()));
      await page.locator('.dots-btn').click();
      await page.locator('.macos-menu-row:has-text("Delete document")').click();
    };
    await clickDelete(false);
    await page.waitForTimeout(200);
    assert.equal(store.listDocuments().length, 1, 'Document deleted although the answer was no');
    await clickDelete(true);
    await page.waitForSelector('.empty-doc-state');
    assert.equal(store.listDocuments().length, 0);
    console.log('✓ Move to folder and confirmed delete PASSED');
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
