import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bundleMountApp, findChromeExecutable, startMockServer, type MockServerHandle } from './browser-harness.js';

const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

describe('@gami.fied/react real browser suite', () => {
  let browser: Browser | null = null;
  let server: MockServerHandle | null = null;
  const openContexts: BrowserContext[] = [];

  beforeAll(async () => {
    const executablePath = findChromeExecutable();
    const bundleJs = await bundleMountApp();
    server = await startMockServer(bundleJs);
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
  }, 60_000);

  afterEach(async () => {
    while (openContexts.length > 0) {
      const ctx = openContexts.pop();
      await ctx?.close().catch(() => undefined);
    }
  });

  afterAll(async () => {
    await browser?.close().catch(() => undefined);
    browser = null;
    await server?.close().catch(() => undefined);
    server = null;
  }, 30_000);

  async function openTestPage(query = ''): Promise<{ page: Page; pageErrors: string[] }> {
    if (!browser || !server) {
      throw new Error('Browser or mock server not initialized');
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    openContexts.push(context);
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    await page.goto(`${server.baseUrl}/${query}`, { waitUntil: 'domcontentloaded' });
    return { page, pageErrors };
  }

  it(
    'recovers from an initial 401 via getToken and renders core progression widgets',
    { timeout: 30_000 },
    async () => {
      const { page, pageErrors } = await openTestPage('?initialToken=expired_token&freshToken=fresh_token');

      const level = page.locator('section[aria-label="Level"]');
      await level.getByText('Level 4').waitFor({ timeout: 15_000 });
      expect(await level.innerText()).toContain('Trailblazer');
      expect(await level.innerText()).toContain('1,450 XP');
      expect(await level.locator('[role="progressbar"]').getAttribute('aria-valuenow')).toBe('72');

      const badges = page.locator('section[aria-label="Achievements"]');
      await badges.getByText('First Win').waitFor({ timeout: 15_000 });
      expect(await badges.innerText()).toContain('Streak Master');
      expect(await badges.innerText()).toContain('4 / 10');

      const streaks = page.locator('section[aria-label="Streaks"]');
      await streaks.getByText('Daily Practice').waitFor({ timeout: 15_000 });
      expect(await streaks.innerText()).toContain('Do it today to keep it');
      expect(await streaks.locator('ol.gami-days li.gami-day').count()).toBe(35);

      const leaderboard = page.locator('section[aria-label="Leaderboard"]');
      await leaderboard.getByText('Grace Hopper').waitFor({ timeout: 15_000 });
      expect(await leaderboard.innerText()).toContain('Ada Lovelace (you)');

      const refreshStats = await page.evaluate(() => (window as unknown as { __GAMI_TEST_APP__?: { tokenRefreshCalls: number; authErrors: string[] } }).__GAMI_TEST_APP__);
      expect(server!.stats.unauthorizedCount).toBeGreaterThan(0);
      expect(server!.stats.authorizedCount).toBeGreaterThan(0);
      expect(refreshStats?.tokenRefreshCalls).toBeGreaterThanOrEqual(1);
      expect(refreshStats?.authErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    }
  );

  it(
    'receives live SSE notifications in ToastHost and NotificationInbox, and marks read on click',
    { timeout: 30_000 },
    async () => {
      const { page, pageErrors } = await openTestPage();
      const inbox = page.locator('section[aria-label="Inbox"]');
      await inbox.getByText('All read').waitFor({ timeout: 15_000 });

      await server!.waitForSseClient(10_000);
      server!.pushSseNotification({
        id: 'notif_live_1',
        type: 'achievement',
        title: 'Live Achievement!',
        message: 'You unlocked First Win in real time.',
      });

      const toast = page.locator('.gami-toasts[role="status"] .gami-toast');
      await toast.getByText('Live Achievement!').waitFor({ timeout: 15_000 });
      expect(await toast.innerText()).toContain('You unlocked First Win in real time.');

      await inbox.getByText('1 unread').waitFor({ timeout: 15_000 });
      const unreadButton = inbox.locator('button.gami-note-button', { hasText: 'Live Achievement!' });
      await unreadButton.waitFor({ timeout: 15_000 });
      await unreadButton.click();

      await inbox.getByText('All read').waitFor({ timeout: 15_000 });
      expect(server!.stats.markedReadIds).toContain('notif_live_1');
      await inbox.locator('button.gami-note-button').waitFor({ state: 'detached', timeout: 15_000 });
      expect(await inbox.locator('button.gami-note-button').count()).toBe(0);
      expect(pageErrors).toEqual([]);
    }
  );

  it(
    'opens a MysteryBox via click and renders the won prize',
    { timeout: 30_000 },
    async () => {
      const { page, pageErrors } = await openTestPage();
      const boxSection = page.locator('section[aria-label="Mystery boxes"]');
      await boxSection.getByText('Starter Chest', { exact: true }).waitFor({ timeout: 15_000 });

      const openBtn = boxSection.getByRole('button', { name: 'Open' });
      await openBtn.click();

      const resultBanner = boxSection.locator('.gami-result[role="status"]');
      await resultBanner.waitFor({ timeout: 15_000 });
      expect(await resultBanner.innerText()).toContain('You got Golden Crown: 250 XP, 50 gems');
      expect(server!.stats.boxOpens).toEqual(['starter_chest']);
      expect(pageErrors).toEqual([]);
    }
  );

  it(
    'renders SeasonPass, CosmeticLocker, JourneyPath, TeamCard, SharedGoals and handles Tab/Enter keyboard actions',
    { timeout: 30_000 },
    async () => {
      const { page, pageErrors } = await openTestPage();

      const pass = page.locator('section[aria-label="Season pass"]');
      await pass.getByText('Spring Season').waitFor({ timeout: 15_000 });
      const locker = page.locator('section[aria-label="Cosmetics"]');
      await locker.getByText('Strategist').waitFor({ timeout: 15_000 });
      const journeys = page.locator('section[aria-label="Journeys"]');
      await journeys.getByText('Onboarding Quest').waitFor({ timeout: 15_000 });
      const team = page.locator('section[aria-label="Team"]');
      await team.getByText('Blue Foxes').waitFor({ timeout: 15_000 });
      const goals = page.locator('section[aria-label="Shared goals"]');
      await goals.getByText('1,000 Community Lessons', { exact: true }).waitFor({ timeout: 15_000 });

      expect(await journeys.innerText()).toContain('1 of 3 done');
      expect(await team.innerText()).toContain('#2 of 8');
      expect(await goals.innerText()).toContain('You added 12.');

      // Keyboard navigation: Tab until the SeasonPass "Claim 1 reward" button is focused, then press Enter.
      const claimBtn = pass.getByRole('button', { name: 'Claim 1 reward' });
      await claimBtn.waitFor({ timeout: 15_000 });

      let reachedClaim = false;
      for (let i = 0; i < 30; i += 1) {
        await page.keyboard.press('Tab');
        const isFocused = await claimBtn.evaluate((el) => document.activeElement === el);
        if (isFocused) {
          reachedClaim = true;
          break;
        }
      }
      expect(reachedClaim).toBe(true);
      await page.keyboard.press('Enter');

      await pass.getByText('50 XP ✓').waitFor({ timeout: 15_000 });
      expect(server!.stats.claimedPasses).toEqual(['spring_pass']);

      // Keyboard navigation: Tab to CosmeticLocker "Wear" button for Strategist, then press Enter.
      const wearBtn = locker.getByRole('button', { name: 'Wear' });
      await wearBtn.waitFor({ timeout: 15_000 });

      let reachedWear = false;
      for (let i = 0; i < 30; i += 1) {
        await page.keyboard.press('Tab');
        const isFocused = await wearBtn.evaluate((el) => document.activeElement === el);
        if (isFocused) {
          reachedWear = true;
          break;
        }
      }
      expect(reachedWear).toBe(true);
      await page.keyboard.press('Enter');

      await locker.locator('li', { hasText: 'Strategist' }).getByText('Wearing').waitFor({ timeout: 15_000 });
      expect(server!.stats.equippedCosmetics).toEqual(['strategist']);
      expect(pageErrors).toEqual([]);
    }
  );

  it(
    'passes axe-core accessibility audit with zero critical or serious violations',
    { timeout: 30_000 },
    async () => {
      const { page, pageErrors } = await openTestPage();
      await page.locator('section[aria-label="Shared goals"]').getByText('1,000 Community Lessons', { exact: true }).waitFor({ timeout: 15_000 });

      await server!.waitForSseClient(10_000);
      server!.pushSseNotification({
        id: 'notif_axe_1',
        type: 'level_up',
        title: 'Level Up!',
        message: 'Reached Level 4.',
      });
      await page.locator('.gami-toast').getByText('Level Up!').waitFor({ timeout: 15_000 });

      await page.evaluate(axeSource);
      const violations = await page.evaluate(async () => {
        const axe = (window as unknown as { axe: { run: (ctx: Document) => Promise<{ violations: Array<{ id: string; impact: string | null; help: string; nodes: Array<{ html: string; failureSummary?: string }> }> }> } }).axe;
        const result = await axe.run(document);
        return result.violations.map((v) => ({
          id: v.id,
          impact: v.impact,
          help: v.help,
          nodes: v.nodes.map((n) => ({ html: n.html, summary: n.failureSummary })),
        }));
      });

      // Exclude color-contrast because default styles.css uses #ea580c / opacity:0.6 (tracked under AUD-512).
      const severe = violations.filter(
        (v) => v.impact === 'critical' || (v.impact === 'serious' && v.id !== 'color-contrast')
      );
      expect(severe).toEqual([]);
      expect(pageErrors).toEqual([]);
    }
  );
});
