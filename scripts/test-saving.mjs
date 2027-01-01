// What stays on screen, and what reaches the server, when saves are slow or refused.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { DocStore } from '../dist/server/server/db.js';
import { createApp } from '../dist/server/server/app.js';

async function launchBrowser(launch = (options) => chromium.launch(options)) {
  try {
    return await launch({});
  } catch {
    return await launch({ channel: 'chrome' });
  }
}

async function until(check, message, tries = 60) {
  for (let i = 0; i < tries; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(message);
}

async function untilAsync(check, message, tries = 20) {
  for (let i = 0; i < tries; i++) if (await check()) return;
  assert.fail(message);
}

const store = new DocStore(':memory:');
const { server, hub } = createApp({
  store,
  authConfig: { authDisabled: true, defaultDevUser: 'Alex', envAgentName: 'Claude', secureCookie: false },
  staticDir: path.resolve(process.cwd(), 'dist/web'),
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const browser = await launchBrowser();
let failures = 0;

async function scenario(name, run) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  const first = store.createDocument({ title: 'First', content: '# First\n\nAlpha', author: 'Alex' });
  const second = store.createDocument({ title: 'Second', content: '# Second\n\nBeta', author: 'Alex' });
  // Its own context, so that closing the page behaves like closing a tab
  const context = await browser.newContext({ viewport: { width: 1440, height: 820 } });
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  // Holds the reply to each save, after the server has handled it
  let replyDelay = 0;
  await page.route('**/api/docs/*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue();
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, replyDelay));
    await route.fulfill({ response }).catch(() => {});
  });
  const t = {
    page,
    context,
    first,
    second,
    delayReplies: (ms) => (replyDelay = ms),
    open: async (doc) => {
      await page.locator(`.file-tree >> text=${doc.slug}.md`).click();
      await page.locator(`.tiptap-prose h1:has-text("${doc.title}")`).waitFor();
    },
    typeAtEnd: async (text) => {
      await page.locator('.tiptap-prose p').last().click();
      await page.keyboard.press('End');
      await page.keyboard.type(text);
    },
    onScreen: () => page.locator('.tiptap-prose').innerText(),
    stored: (doc) => store.getDocument(doc.id).content,
  };
  try {
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await t.open(first);
    await run(t);
    console.log(`✓ ${name} PASSED`);
  } catch (err) {
    failures++;
    console.error(`✗ ${name} FAILED: ${err.message}`);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
    await context.close();
    for (const doc of [first, second]) store.deleteDocument(doc.id);
  }
}

try {
  await scenario('A late save leaves the newly opened document open', async (t) => {
    t.delayReplies(600);
    await t.typeAtEnd(' one');
    await t.open(t.second);
    await t.page.waitForTimeout(1600);
    assert.match(await t.onScreen(), /Second/);
    assert.match(t.stored(t.first), /Alpha one/);
  });

  await scenario('Typing in a second document does not cancel the save of the first', async (t) => {
    await t.typeAtEnd(' one');
    await t.open(t.second);
    await t.typeAtEnd(' two');
    await until(() => /Beta two/.test(t.stored(t.second)), 'The second document was not saved');
    assert.match(t.stored(t.first), /Alpha one/);
  });

  await scenario('Text typed while a save is on its way is kept, with the cursor in place', async (t) => {
    t.delayReplies(500);
    await t.typeAtEnd(' one');
    await until(() => /Alpha one/.test(t.stored(t.first)), 'The first save did not arrive');
    await t.page.keyboard.type(' two');
    await t.page.waitForTimeout(550);
    await t.page.keyboard.type(' three');
    await until(() => /Alpha one two three/.test(t.stored(t.first)), `Stored: ${t.stored(t.first)}`);
    assert.match(await t.onScreen(), /Alpha one two three/);
    assert.equal(await t.page.locator('.conflict-pill').count(), 0, 'It conflicted with its own save');
  });

  await scenario('A save leaves the cursor in the middle of the text', async (t) => {
    await t.typeAtEnd('');
    // Right after a click, the browser now and then ignores the key
    await untilAsync(async () => {
      await t.page.keyboard.press('Home');
      return t.page.evaluate(() => getSelection().anchorOffset === 0);
    }, 'The cursor did not move');
    await t.page.keyboard.type('X');
    await until(() => /XAlpha/.test(t.stored(t.first)), 'Not saved');
    await t.page.waitForTimeout(300);
    await t.page.keyboard.type('Y');
    await until(() => /XYAlpha/.test(t.stored(t.first)), `Stored: ${t.stored(t.first)}`);
  });

  await scenario('Refused text survives opening another document, until reload', async (t) => {
    await t.typeAtEnd(' mine');
    // Written straight to the store, so the page does not hear of it before it saves
    store.updateDocument(t.first.id, { content: '# First\n\nTheirs', author: 'Claude' });
    await t.page.locator('.conflict-pill').waitFor();
    await t.open(t.second);
    await t.open(t.first);
    assert.match(await t.onScreen(), /Alpha mine/);
    await t.page.locator('.conflict-pill').click();
    await t.page.locator('.tiptap-prose p:has-text("Theirs")').waitFor();
    assert.match(t.stored(t.first), /Theirs/);
  });

  await scenario("Someone else's change still appears on its own", async (t) => {
    await t.page.request.patch(`${baseUrl}/api/docs/${t.first.id}`, { data: { content: '# First\n\nTheirs' } });
    await t.page.locator('.tiptap-prose p:has-text("Theirs")').waitFor();
  });

  await scenario('Text typed just before the page closes is saved, without a question', async (t) => {
    let asked = false;
    t.page.on('dialog', (dialog) => { asked = true; void dialog.accept(); });
    await t.page.unrouteAll();
    await t.typeAtEnd(' last words');
    await t.page.close({ runBeforeUnload: true });
    await until(() => /Alpha last words/.test(t.stored(t.first)), `Stored: ${t.stored(t.first)}`);
    assert.equal(asked, false, 'It asked although the text could be sent');
  });

  await scenario('An unreachable server shows a message, and the text is sent when it is back', async (t) => {
    await t.page.route('**/api/docs/*', (route) => route.abort());
    await t.typeAtEnd(' offline');
    await t.page.locator('.conflict-pill:has-text("Not saved")').waitFor();
    if (process.env.RENDER_DIR) await t.page.screenshot({ path: `${process.env.RENDER_DIR}/not-saved.png` });
    await t.page.keyboard.type(' still');
    await t.page.waitForTimeout(900);
    assert.equal(await t.page.locator('.conflict-pill').count(), 1, 'The message went away while typing');
    const [dialog] = await Promise.all([
      t.page.waitForEvent('dialog'),
      t.page.close({ runBeforeUnload: true }),
    ]);
    assert.equal(dialog.type(), 'beforeunload');
    await dialog.dismiss();
    await t.page.unrouteAll();
    await until(() => /Alpha offline still/.test(t.stored(t.first)), 'Not sent by itself', 140);
    await t.page.locator('.conflict-pill').waitFor({ state: 'detached' });
  });

  await scenario('A save whose reply was lost does not become a conflict', async (t) => {
    let lost = 0;
    await t.page.route('**/api/docs/*', async (route) => {
      if (route.request().method() !== 'PATCH' || lost++) return route.fallback();
      await route.fetch();
      await route.abort();
    });
    await t.typeAtEnd(' one');
    await t.page.locator('.conflict-pill:has-text("Not saved")').waitFor();
    assert.match(t.stored(t.first), /Alpha one/);
    await t.page.keyboard.type(' two');
    await until(() => /Alpha one two/.test(t.stored(t.first)), `Stored: ${t.stored(t.first)}`);
    await t.page.locator('.conflict-pill').waitFor({ state: 'detached' });
  });

  await scenario('Text saved as the page closed does not come back over a later change', async (t) => {
    await t.page.unrouteAll();
    await t.typeAtEnd(' last words');
    await t.page.close({ runBeforeUnload: true });
    await until(() => /Alpha last words/.test(t.stored(t.first)), `Stored: ${t.stored(t.first)}`);
    store.updateDocument(t.first.id, { content: '# First\n\nTheirs', author: 'Claude' });
    const page = await t.context.newPage();
    await page.goto(baseUrl);
    await page.locator('.tiptap-prose p:has-text("Theirs")').waitFor();
    await page.waitForTimeout(900);
    assert.equal(await page.locator('.conflict-pill').count(), 0, 'It conflicted with its own save');
    assert.match(t.stored(t.first), /Theirs/);
  });

  await scenario('A second tab leaves unsaved text to the tab it is being written in', async (t) => {
    await t.page.route('**/api/docs/*', (route) => route.abort());
    await t.typeAtEnd(' offline');
    await t.page.locator('.conflict-pill:has-text("Not saved")').waitFor();
    await t.page.waitForTimeout(600);
    const other = await t.context.newPage();
    await other.goto(baseUrl);
    await other.locator(`.file-tree >> text=${t.first.slug}.md`).click();
    await other.locator('.tiptap-prose h1:has-text("First")').waitFor();
    await other.waitForTimeout(900);
    assert.doesNotMatch(await other.locator('.tiptap-prose').innerText(), /offline/);
    await t.page.unrouteAll();
    await until(() => /Alpha offline/.test(t.stored(t.first)), 'Not sent by its own tab', 140);
    assert.equal(await t.page.locator('.conflict-pill').count(), 0);
  });

  // Kills the whole browser while the server can't be reached, then opens it again
  const crash = (name, whileClosed, afterwards) =>
    scenario(name, async (t) => {
      const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-docs-crash-'));
      const start = () =>
        launchBrowser((options) =>
          chromium.launchPersistentContext(profile, { ...options, viewport: { width: 1440, height: 820 } }),
        );
      let context = await start();
      try {
        let page = await context.newPage();
        await page.goto(baseUrl);
        await page.locator(`.file-tree >> text=${t.first.slug}.md`).click();
        await page.locator('.tiptap-prose h1:has-text("First")').waitFor();
        await page.route('**/api/docs/*', (route) => route.abort());
        await page.locator('.tiptap-prose p').last().click();
        await page.keyboard.press('End');
        await page.keyboard.type(' before the crash');
        await page.locator('.conflict-pill:has-text("Not saved")').waitFor();
        await page.waitForTimeout(600);
        execFileSync('pkill', ['-9', '-f', profile]);
        await context.close().catch(() => {});
        assert.doesNotMatch(t.stored(t.first), /crash/);
        whileClosed(t);

        context = await start();
        page = await context.newPage();
        await page.goto(baseUrl);
        await page.locator('.tiptap-prose p:has-text("before the crash")').waitFor();
        await afterwards(t, page);
      } finally {
        await context.close().catch(() => {});
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
      }
    });

  await crash(
    'Unsaved text survives a browser crash, and is saved when the page is next opened',
    (t) => store.updateDocument(t.second.id, { content: '# Second\n\nNewer', author: 'Claude' }),
    async (t, page) => {
      await until(() => /Alpha before the crash/.test(t.stored(t.first)), `Stored: ${t.stored(t.first)}`);
      await page.waitForTimeout(900);
      assert.equal(await page.locator('.conflict-pill').count(), 0);
      await page.reload();
      await page.locator('.tiptap-prose p:has-text("before the crash")').waitFor();
      assert.equal(await page.locator('.conflict-pill').count(), 0);
    },
  );

  await crash(
    "Text from before a crash does not replace someone else's later change",
    (t) => store.updateDocument(t.first.id, { content: '# First\n\nTheirs', author: 'Claude' }),
    async (t, page) => {
      await page.locator('.conflict-pill:has-text("Updated remotely")').waitFor();
      await page.waitForTimeout(900);
      assert.match(t.stored(t.first), /Theirs/);
      await page.locator('.conflict-pill').click();
      await page.locator('.tiptap-prose p:has-text("Theirs")').waitFor();
      await page.waitForTimeout(700);
      await page.reload();
      await page.locator('.tiptap-prose p:has-text("Theirs")').waitFor();
      assert.equal(await page.locator('.conflict-pill').count(), 0, 'Discarded text came back');
    },
  );
} finally {
  await browser.close();
  hub.close();
  await new Promise((resolve) => server.close(resolve));
  store.close();
}
process.exit(failures ? 1 : 0);
