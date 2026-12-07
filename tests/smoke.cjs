const { chromium } = require('playwright');
const fs = require('node:fs/promises');
const assert = require('node:assert/strict');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
  page.on('pageerror', error => errors.push(error.message));

  try {
    const response = await page.goto('http://127.0.0.1:4173/', { waitUntil: 'networkidle', timeout: 90000 });
    assert.equal(response.status(), 200, 'index must load');
    await page.locator('.page.active').waitFor({ timeout: 30000 });
    assert.match(await page.title(), /ENEM Planner 2027/i);
    assert.equal(await page.locator('.nav button[data-page]').count(), 10, 'all 10 navigation sections should exist');

    for (const id of ['dashboard','schedule','monthly','subjects','tasks','reviews','essays','simulados','errors','stats']) {
      await page.locator('.nav button[data-page="' + id + '"]').click();
      await page.locator('#' + id + '.page.active').waitFor();
    }

    // Create a task and confirm that it survives a full reload.
    await page.locator('.nav button[data-page="tasks"]').click();
    await page.locator('button').filter({ hasText: 'Nova tarefa' }).first().click();
    await page.locator('#taskForm [name="title"]').fill('Teste automatizado de persistência');
    await page.locator('#taskForm [name="subject"]').fill('Matemática');
    await page.locator('#taskForm button[type="submit"], #taskForm button:not([type])').click();
    await page.locator('#taskTable').getByText('Teste automatizado de persistência', { exact: true }).waitFor();
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('.page.active').waitFor();
    await page.locator('.nav button[data-page="tasks"]').click();
    await page.locator('#taskTable').getByText('Teste automatizado de persistência', { exact: true }).waitFor();

    // Update the profile and verify that the exported backup includes it.
    await page.locator('.profile-chip').click();
    await page.locator('#profileForm [name="name"]').fill('Isa Teste');
    await page.locator('#profileForm [name="goal"]').fill('Validar o ENEM Planner');
    await page.locator('#profileForm button[type="submit"], #profileForm button:not([type])').click();
    await page.getByText('Isa Teste', { exact: true }).first().waitFor();
    const backup = await page.evaluate(async () => {
      const originalCreate = URL.createObjectURL;
      const originalRevoke = URL.revokeObjectURL;
      const originalClick = HTMLAnchorElement.prototype.click;
      let capturedBlob;
      URL.createObjectURL = blob => { capturedBlob = blob; return 'blob:smoke-test'; };
      URL.revokeObjectURL = () => {};
      HTMLAnchorElement.prototype.click = function () {};
      try {
        exportBackup();
        return JSON.parse(await capturedBlob.text());
      } finally {
        URL.createObjectURL = originalCreate;
        URL.revokeObjectURL = originalRevoke;
        HTMLAnchorElement.prototype.click = originalClick;
      }
    });
    assert.equal(backup.data.profile.name, 'Isa Teste');
    assert.ok(backup.data.tasks.some(task => task.title === 'Teste automatizado de persistência'));

    // Confirm that importing a backup restores the profile and stored records.
    await page.locator('.profile-chip').click();
    await page.locator('#profileForm [name="name"]').fill('Perfil temporário');
    await page.locator('#profileForm button[type="submit"], #profileForm button:not([type])').click();
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#backupFile').setInputFiles({
      name: 'enem-planner-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(backup))
    });
    await page.getByText('Isa Teste', { exact: true }).first().waitFor();

    // Check install metadata and offline resources.
    const manifest = await page.evaluate(async () => {
      const link = document.querySelector('link[rel="manifest"]');
      if (!link) return null;
      const response = await fetch(link.href);
      return response.ok ? response.json() : null;
    });
    assert.ok(manifest, 'web app manifest must be available');
    assert.equal(manifest.display, 'standalone');
    for (const icon of manifest.icons) {
      const result = await page.request.get(new URL(icon.src, 'http://127.0.0.1:4173/').toString());
      assert.equal(result.status(), 200, 'PWA icon must be served: ' + icon.src);
    }
    await page.waitForFunction(() => 'serviceWorker' in navigator && navigator.serviceWorker.controller, { timeout: 30000 });
    await page.context().setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.locator('.page.active').waitFor({ timeout: 30000 });
    await page.getByText('Isa Teste', { exact: true }).first().waitFor();
    await page.context().setOffline(false);

    // Mobile viewport: ensure the dashboard renders and the page itself does not overflow horizontally.
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    mobile.on('pageerror', error => errors.push(error.message));
    await mobile.goto('http://127.0.0.1:4173/', { waitUntil: 'networkidle', timeout: 90000 });
    await mobile.locator('.page.active').waitFor();
    const dimensions = await mobile.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      document: document.documentElement.scrollWidth
    }));
    assert.ok(dimensions.document <= dimensions.viewport + 2, 'mobile layout must not overflow horizontally: ' + JSON.stringify(dimensions));
    await mobile.close();

    assert.deepEqual(errors, [], 'no uncaught browser JavaScript errors');
    process.stdout.write('PASS: navigation, task CRUD/persistence, profile, backup, PWA metadata/icons, offline reload, mobile layout, and browser runtime.\n');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
