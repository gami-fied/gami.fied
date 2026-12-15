/* global window, document -- page.waitForFunction and page.evaluate callbacks run in the browser. */
// Mutating browser E2E suite for core dashboard CRUD & workflow journeys against a running stack:
//   DASHBOARD_URL=http://localhost:3000 pnpm --filter @gami/dashboard e2e
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const out = join(root, 'walk-output');
const dashboard = (process.env.DASHBOARD_URL || 'http://localhost:3000').replace(/\/$/, '');
const suffix = Date.now().toString(36);

const CHROME_PATHS = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

function browserPath() {
  const found = CHROME_PATHS.find((path) => existsSync(path));
  if (!found) throw new Error('No Chrome found. Set CHROME_PATH to an installed Chrome or Chromium.');
  return found;
}

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

async function main() {
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ executablePath: browserPath() });
  const context = await browser.newContext({
    viewport: { width: 1366, height: 800 },
    colorScheme: 'dark',
    baseURL: dashboard,
  });
  const page = await context.newPage();

  const pageErrors = [];
  const serverErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('response', (response) => {
    if (response.status() >= 500) {
      serverErrors.push(`${response.status()} ${new URL(response.url()).pathname}`);
    }
  });

  const step = async (name, run) => {
    try {
      const result = await run();
      console.log(`ok - ${name}`);
      return result;
    } catch (error) {
      const screenshotPath = join(out, `e2e-failure-${slugify(name)}.png`);
      await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => {});
      const message = error instanceof Error ? error.message : String(error);
      console.error(`FAIL - ${name}: ${message}`);
      console.error(`  url: ${page.url()}`);
      console.error(`  screenshot: ${screenshotPath}`);
      if (pageErrors.length) console.error(`  pageerrors: ${pageErrors.join('; ')}`);
      if (serverErrors.length) console.error(`  5xx responses: ${serverErrors.join('; ')}`);
      throw error;
    }
  };

  try {
    // 1. Sign up, onboarding, QuickStart -> cURL tab -> ingest event -> Overview XP
    const prodProjectId = await step('signup, onboarding, and QuickStart event XP', async () => {
      await page.goto('/register', { waitUntil: 'domcontentloaded' });
      await page.getByLabel('Full Name').fill('E2E Admin');
      await page.getByLabel('Work Email').fill(`e2e_${suffix}@example.com`);
      await page.getByLabel('Password').fill(`E2E-pass-${suffix}`);
      await page.getByRole('button', { name: /Register/i }).click();
      await page.waitForURL(/\/dashboard/, { timeout: 20_000 });

      await page.getByPlaceholder('e.g. Acme Corp').fill(`E2E Org ${suffix}`);
      await page.locator('form button[type="submit"]').click();
      await page.getByPlaceholder('e.g. Production App').fill('Production App');
      await page.locator('form button[type="submit"]').click();
      await page.getByText('Quick start').waitFor({ timeout: 20_000 });

      await page.waitForFunction(
        () => Boolean(new URL(window.location.href).searchParams.get('project')),
        { timeout: 15_000 }
      );
      const projectId = new URL(page.url()).searchParams.get('project');
      if (!projectId) throw new Error('Missing production project ID after onboarding');

      await page.getByText('Reward finished lessons.').click();
      await page.getByRole('tab', { name: 'cURL' }).click();
      const sample = await page
        .locator('main pre')
        .filter({ hasText: 'x-api-key:' })
        .first()
        .innerText({ timeout: 20_000 });
      const apiKey = sample.match(/x-api-key:\s*([^"\s]+)/)?.[1];
      const payload = sample.match(/-d '(.+)'/s)?.[1];
      if (!apiKey || !payload) throw new Error('QuickStart cURL snippet missing API key or payload');

      const res = await fetch(`${dashboard}/v1/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
        body: payload,
      });
      if (res.status !== 202) throw new Error(`POST /v1/events returned ${res.status}`);

      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        await page.reload({ waitUntil: 'networkidle' }).catch(() => {});
        const text = await page.locator('main').innerText();
        if (/XP awarded\s*\n\s*[1-9]/.test(text) && text.includes('user_123')) {
          return projectId;
        }
        await page.waitForTimeout(1_500);
      }
      throw new Error('Timed out waiting for QuickStart XP and user_123 on Overview');
    });

    // 2. Rules CRUD + Backtest on /dashboard/rules
    await step('rules create, edit, backtest, and reload persistence', async () => {
      await page.goto(`/dashboard/rules?project=${prodProjectId}`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: 'Create Rule' }).first().click();

      const dialog = page.getByRole('dialog');
      await dialog.getByLabel(/Rule Name/).fill('E2E Lesson Bonus');
      await dialog.getByLabel(/Trigger Event Name/).fill('lesson_completed');
      await dialog.getByLabel(/Description/).fill('Created by E2E CRUD');
      await dialog.getByLabel('Reason').fill('Completed lesson bonus');
      await dialog.getByRole('button', { name: 'Create Rule' }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 15_000 });

      const createdRow = page.locator('tr', { hasText: 'E2E Lesson Bonus' });
      await createdRow.waitFor({ timeout: 15_000 });
      await createdRow.getByTitle('Edit Rule').click();

      await dialog.getByLabel(/Rule Name/).fill('E2E Lesson Bonus Updated');
      await dialog.getByLabel('Reason').fill('Completed lesson bonus');
      await dialog.getByRole('button', { name: 'Run test' }).click();
      await dialog.getByText('Events looked at').waitFor({ timeout: 15_000 });
      await dialog.getByRole('button', { name: 'Update Rule' }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 15_000 });

      await page.reload({ waitUntil: 'networkidle' });
      await page.locator('tr', { hasText: 'E2E Lesson Bonus Updated' }).waitFor({ timeout: 15_000 });
    });

    // 3. Events inspection on /dashboard/events
    await step('events inspection', async () => {
      await page.goto(`/dashboard/events?project=${prodProjectId}`, { waitUntil: 'domcontentloaded' });
      const eventRow = page.locator('tr', { hasText: 'lesson_completed' }).first();
      await eventRow.waitFor({ timeout: 15_000 });
      await eventRow.getByRole('button', { name: 'View JSON' }).click();

      const dialog = page.getByRole('dialog');
      await dialog.getByText('lessonId').waitFor({ timeout: 10_000 });
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden', timeout: 10_000 });
    });

    // 4. Player detail (/dashboard/users/[userId]) & XP adjustment
    const playerId = await step('player detail, XP ledger, and XP adjustment', async () => {
      await page.goto(`/dashboard/users?project=${prodProjectId}`, { waitUntil: 'domcontentloaded' });
      const userRow = page.locator('tr', { hasText: 'user_123' }).first();
      await userRow.waitFor({ timeout: 15_000 });
      await userRow.getByRole('link', { name: 'Ledger' }).click();
      await page.waitForURL(/\/dashboard\/users\/[^/?]+/, { timeout: 15_000 });

      const id = new URL(page.url()).pathname.split('/').pop();
      if (!id) throw new Error('Missing player ID in player detail URL');

      await page.getByText('+50 XP').first().waitFor({ timeout: 15_000 });
      await page.waitForFunction(
        () => /\bXP\s*\n\s*[\d,]+/.test(document.querySelector('main')?.innerText ?? ''),
        { timeout: 15_000 }
      );
      const beforeText = await page.locator('main').innerText();
      const xpMatch = beforeText.match(/\bXP\s*\n\s*([\d,]+)/);
      if (!xpMatch) throw new Error('Could not read initial XP balance on player detail page');
      const beforeXp = Number(xpMatch[1].replace(/,/g, ''));

      await page.getByRole('button', { name: 'Give or remove XP' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('Amount').fill('25');
      await dialog.getByLabel('Reason').fill('E2E bonus XP');
      await dialog.getByRole('button', { name: 'Save' }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 15_000 });

      const expectedXp = (beforeXp + 25).toLocaleString();
      await page.getByText('E2E bonus XP').waitFor({ timeout: 15_000 });
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByText('E2E bonus XP').waitFor({ timeout: 15_000 });
      await page.waitForFunction(
        () => /\bXP\s*\n\s*[\d,]+/.test(document.querySelector('main')?.innerText ?? ''),
        { timeout: 15_000 }
      );

      const afterText = await page.locator('main').innerText();
      const afterMatch = afterText.match(/\bXP\s*\n\s*([\d,]+)/);
      if (!afterMatch || afterMatch[1] !== expectedXp) {
        throw new Error(`Expected XP balance ${expectedXp} after reload, got ${afterMatch?.[1] ?? 'none'}`);
      }
      return id;
    });

    // 5. Store CRUD + wallet credit + redemption + Purchases verification
    await step('store currency, reward, wallet credit, redemption, and purchases', async () => {
      await page.goto(`/dashboard/store?project=${prodProjectId}`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('tab', { name: 'Currencies', exact: true }).click();
      await page.getByRole('button', { name: /New currency|Create a currency/i }).first().click();

      const dialog = page.getByRole('dialog');
      await dialog.getByLabel(/Name/).fill('Coins');
      await dialog.getByLabel(/Symbol/).fill('C');
      await dialog.getByLabel(/Key/).fill('coins');
      await dialog.getByRole('button', { name: 'Create currency', exact: true }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 15_000 });
      await page.getByRole('heading', { name: /Coins/ }).waitFor({ timeout: 15_000 });

      await page.getByRole('tab', { name: 'Rewards', exact: true }).click();
      await page.getByRole('button', { name: /New reward|Add a reward/i }).first().click();
      await dialog.getByLabel(/Name/).fill('Free Coffee');
      await dialog.getByLabel(/Key/).fill('free_coffee');
      await dialog.getByLabel(/Price/).fill('40');
      await dialog.getByRole('button', { name: 'Create reward', exact: true }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 15_000 });
      await page.getByRole('heading', { name: 'Free Coffee' }).waitFor({ timeout: 15_000 });

      await page.goto(`/dashboard/users/${playerId}?tab=wallet&project=${prodProjectId}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.getByRole('button', { name: 'Give or remove', exact: true }).click();
      await dialog.getByLabel(/Amount/).fill('100');
      await dialog.getByLabel(/Reason/).fill('E2E store credit');
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 15_000 });
      await page.getByText('E2E store credit').waitFor({ timeout: 15_000 });

      const redeem = await page.evaluate(
        async ({ pid, uid }) => {
          const res = await fetch(`/api/projects/${pid}/users/${uid}/rewards/free_coffee/redeem`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ idempotencyKey: `e2e_redeem_${Date.now()}` }),
          });
          return { status: res.status, text: await res.text() };
        },
        { pid: prodProjectId, uid: playerId }
      );
      if (redeem.status !== 200 && redeem.status !== 201) {
        throw new Error(`Reward redemption returned ${redeem.status}: ${redeem.text}`);
      }

      await page.goto(`/dashboard/store?project=${prodProjectId}`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('tab', { name: /Purchases/ }).click();
      const purchaseRow = page.locator('tr', { hasText: 'Free Coffee' });
      await purchaseRow.waitFor({ timeout: 15_000 });
      const rowText = await purchaseRow.innerText();
      if (!rowText.includes('user_123')) {
        throw new Error(`Expected purchase row to mention user_123, got: ${rowText}`);
      }
    });

    // 6. Staging -> Production promotion
    await step('staging project creation, diff preview, and promotion to production', async () => {
      await page.getByRole('button', { name: 'Select a project', exact: true }).click();
      await page.getByRole('button', { name: '+ New project', exact: true }).click();

      const dialog = page.getByRole('dialog');
      await dialog.getByLabel(/Project Name/).fill('Staging App');
      await dialog.getByRole('button', { name: 'Create Project', exact: true }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 15_000 });

      await page.waitForFunction(
        (oldId) => {
          const id = new URL(window.location.href).searchParams.get('project');
          return Boolean(id && id !== oldId);
        },
        prodProjectId,
        { timeout: 15_000 }
      );
      const stagingProjectId = new URL(page.url()).searchParams.get('project');
      if (!stagingProjectId || stagingProjectId === prodProjectId) {
        throw new Error('Failed to switch to newly created Staging App project');
      }

      await page.goto(`/dashboard/settings?project=${stagingProjectId}`, {
        waitUntil: 'domcontentloaded',
      });
      const envForm = page.locator('form').filter({ hasText: 'This project is' });
      await envForm.locator('button[aria-haspopup="listbox"]').first().click();
      await envForm.getByRole('button', { name: /Staging/ }).click();
      await envForm.locator('button[aria-haspopup="listbox"]').nth(1).click();
      await envForm.getByRole('button', { name: /Production App/ }).click();
      await envForm.getByRole('button', { name: 'Save environment' }).click();
      await page.getByRole('link', { name: 'Compare and promote' }).waitFor({ timeout: 15_000 });

      await page.goto(`/dashboard/achievements?project=${stagingProjectId}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.getByRole('button', { name: /Create Achievement|Create an achievement/i }).first().click();
      await dialog.getByLabel(/Achievement Key/).fill('staging_badge');
      await dialog.getByLabel(/Achievement Name/).fill('Staging Badge');
      await dialog.getByLabel(/Description/).fill('Promoted from staging');
      await dialog.getByRole('button', { name: 'Save Achievement', exact: true }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 15_000 });
      await page.getByText('Staging Badge').waitFor({ timeout: 15_000 });

      await page.goto(`/dashboard/promotion?project=${stagingProjectId}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.getByText('Staging Badge').waitFor({ timeout: 15_000 });
      await page.getByRole('button', { name: /^Promote \d+/ }).click();
      await dialog.getByRole('button', { name: 'Promote', exact: true }).click();
      await dialog.waitFor({ state: 'hidden', timeout: 15_000 });
      await page.getByText('Nothing to promote').waitFor({ timeout: 15_000 });

      await page.goto(`/dashboard/achievements?project=${prodProjectId}`, {
        waitUntil: 'domcontentloaded',
      });
      await page.getByText('Staging Badge').waitFor({ timeout: 15_000 });
    });

    if (pageErrors.length > 0) {
      throw new Error(`Uncaught browser page errors: ${pageErrors.join('; ')}`);
    }
    if (serverErrors.length > 0) {
      throw new Error(`HTTP 5xx responses observed: ${serverErrors.join('; ')}`);
    }
    console.log('All E2E CRUD journeys passed.');
  } finally {
    await context.close().catch(() => {});
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
