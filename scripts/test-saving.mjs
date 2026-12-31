// What stays on screen, and what reaches the server, when saves are slow or refused.
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { DocStore } from '../dist/server/server/db.js';
import { createApp } from '../dist/server/server/app.js';

async function launchBrowser() {
  try {
    return await chromium.launch();
  } catch {
    return await chromium.launch({ channel: 'chrome' });
  }
}

async function until(check, message) {
  for (let i = 0; i < 60; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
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
  const first = store.createDocument({ title: 'First', content: '# First\n\nAlpha', author: 'Alex' });
  const second = store.createDocument({ title: 'Second', content: '# Second\n\nBeta', author: 'Alex' });
  const page = await browser.newPage({ viewport: { width: 1440, height: 820 } });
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
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.close();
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
    await t.page.keyboard.press('Home');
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
} finally {
  await browser.close();
  hub.close();
  await new Promise((resolve) => server.close(resolve));
  store.close();
}
process.exit(failures ? 1 : 0);
