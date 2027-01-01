// Renaming and deleting folders in the file tree, with a mouse, the keyboard and by touch.
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { DocStore } from '../dist/server/server/db.js';
import { createApp } from '../dist/server/server/app.js';

const store = new DocStore(':memory:');
const { server, hub } = createApp({
  store,
  authConfig: { authDisabled: true, defaultDevUser: 'Alex', envAgentName: 'Claude', secureCookie: false },
  staticDir: path.resolve(process.cwd(), 'dist/web'),
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));

const specs = store.createFolder({ name: 'specs' });
store.createFolder({ name: 'archive' });
const drafts = store.createFolder({ name: 'drafts', parentId: specs.id });
const doc = store.createDocument({ title: 'Plan', content: '# Plan\n\nText', folderId: drafts.id, author: 'Alex' });
const nameOf = (folder) => store.getFolder(folder.id)?.name;
const render = async (page, name) => {
  if (process.env.RENDER_DIR) await page.screenshot({ path: `${process.env.RENDER_DIR}/${name}.png` });
};

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 820 } });
  page.setDefaultTimeout(4000);
  await page.goto(baseUrl);
  const row = (name) => page.locator('.tree-folder-line', { has: page.getByText(name, { exact: true }) });
  const input = page.locator('.tree-rename-input');
  const menu = page.locator('.folder-menu');
  const textLeft = (locator) =>
    locator.evaluate((el) => el.getBoundingClientRect().left + (el.tagName === 'INPUT' ? 5 : 0));
  await row('specs').waitFor();

  const before = await textLeft(row('specs').locator('.tree-folder-name'));
  const archiveTop = (await row('archive').boundingBox()).y;
  await row('specs').click({ button: 'right' });
  await render(page, 'folder-menu');
  await menu.getByText('Rename').click();
  assert.equal(await textLeft(input), before, 'The name moved when it became editable');
  await page.keyboard.type('Archive');
  await page.keyboard.press('Enter');
  await page.locator('.tree-rename-error:has-text("already exists")').waitFor();
  assert.equal((await row('archive').boundingBox()).y, archiveTop, 'The message moved the rows');
  await render(page, 'folder-rename-refused');
  await input.fill('designs');
  await input.press('Enter');
  await row('designs').waitFor();
  assert.equal(nameOf(specs), 'designs');
  await page.waitForFunction(() => document.querySelector('[data-breadcrumb]')?.textContent?.startsWith('designs / drafts'));
  console.log('✓ Rename by right-click, and a name already taken PASSED');

  await row('designs').hover();
  await row('designs').locator('.tree-folder-menu-btn').click();
  await menu.getByText('Rename').click();
  await page.keyboard.type('nope');
  await page.keyboard.press('Escape');
  await row('designs').waitFor();
  assert.equal(nameOf(specs), 'designs', 'Escape saved the name');
  await row('designs').click({ button: 'right' });
  await menu.getByText('Rename').click();
  await page.keyboard.type('plans');
  await page.locator('.tiptap-prose h1').click();
  await row('plans').waitFor();
  assert.equal(nameOf(specs), 'plans', 'Clicking away did not save the name');
  await row('plans').click({ button: 'right' });
  await menu.waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.file-tree').count(), 1);
  console.log('✓ Escape keeps the name, and clicking away saves it PASSED');

  const remove = async (name, answer) => {
    let question = '';
    page.once('dialog', (dialog) => {
      question = dialog.message();
      void (answer ? dialog.accept() : dialog.dismiss());
    });
    await row(name).click({ button: 'right' });
    await menu.getByText('Delete folder').click();
    return question;
  };
  assert.match(await remove('drafts', false), /is kept, and moves to “plans”/);
  await page.waitForTimeout(200);
  assert.ok(store.getFolder(drafts.id), 'Deleted although the answer was no');
  await remove('drafts', true);
  await row('drafts').waitFor({ state: 'detached' });
  assert.deepEqual(store.getDocument(doc.id).folderPath, ['plans']);
  await page.waitForFunction(() => document.querySelector('[data-breadcrumb]')?.textContent?.startsWith('plans /plan.md'));
  assert.match(await remove('archive', true), /empty folder “archive”/);
  await row('archive').waitFor({ state: 'detached' });
  console.log('✓ Delete asks first, and keeps the documents PASSED');

  const phone = await browser.newContext({ viewport: { width: 390, height: 820 }, hasTouch: true, isMobile: true });
  const touch = await phone.newPage();
  touch.setDefaultTimeout(4000);
  await touch.goto(baseUrl);
  await touch.locator('.files-btn').tap();
  const button = touch.locator('.tree-folder-menu-btn').first();
  assert.equal(await button.evaluate((el) => getComputedStyle(el).opacity), '1', 'The button is hidden on touch screens');
  await button.tap();
  const box = await touch.locator('.folder-menu').boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390, 'The menu runs off the screen');
  await render(touch, 'folder-menu-phone');
  await touch.locator('.folder-menu').getByText('Rename').tap();
  await touch.locator('.tree-rename-input').fill('notes');
  await touch.locator('.tree-rename-input').press('Enter');
  await touch.locator('.tree-folder-name:has-text("notes")').waitFor();
  assert.equal(nameOf(specs), 'notes');
  console.log('✓ Rename by touch PASSED');
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
  hub.close();
  await new Promise((resolve) => server.close(resolve));
  store.close();
}
