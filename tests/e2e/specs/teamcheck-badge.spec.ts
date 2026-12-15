import { test, expect, Page, Browser } from '@playwright/test';
import { newPlayer, createTeam, joinAsPlayer, addPlayersViaApi, asUser, getSid, gotoStats, pageReady } from './helpers';

/**
 * B-180 step 2: the Team-Check in the board settings (teamcheck_badge.js): a badge with the unlock rule 3x3x3 and the
 * progress of the board (grey until unlocked, then in colour), the team switch "Team-Check" (greyed and off while
 * locked) and the toast "Team-Check now active" when the board unlocks - for open boards at once, else once per
 * browser and board on the next opening (localStorage with unlocked_at: locking and unlocking again shows it again).
 * Unlocking and locking through the admin in stats.php (tab Team-Check), which notifies the open boards.
 */

const TOAST = 'Team-Check now active';

async function openTeamTab(page: Page) {
  await page.locator('#cset_btn').click();
  await page.locator('#cset_box').getByRole('tab', { name: 'Team' }).click();
  await expect(page.locator('#cet_show_tips')).toBeVisible();
}

const sec = (page: Page) => page.locator('#cet_teamcheck');
const badge = (page: Page) => sec(page).locator('.tcb-badge');
const tcRadio = (page: Page, value: '0' | '1') => page.locator(`input[name=cet_teamcheck_on][value="${value}"]`);
const toast = (page: Page) => page.locator('#toast');

/** stats.php, tab Team-Check: unlock or lock the board again (notifies its open boards) */
async function admin(browser: Browser, t: string, action: 'Unlock now' | 'Lock again') {
  const page = await newPlayer(browser);
  await gotoStats(page, '/stats.php?tab=teamcheck');
  const section = page.locator('section.teamcheck');
  await section.locator('input[name=team]').fill(t);
  await section.getByRole('button', { name: 'Choose' }).click();
  await expect(page.locator('#tc_msg')).toHaveText('Board chosen.');
  await section.getByRole('button', { name: action }).click();
  if (action === 'Unlock now') await expect(page.locator('[data-tc="unlocked"]')).not.toHaveText('locked');
  else await expect(page.locator('[data-tc="unlocked"]')).toHaveText('locked');
  await page.close();
}

/** no toast on this page for a while (the board state arrived) */
async function noToast(page: Page) {
  await pageReady(page);
  await page.waitForTimeout(800);
  await expect(toast(page)).not.toHaveClass(/toast-on/);
}

test('locked: grey badge with the progress, greyed switch; "Tips" without "& Team-Check" (B-180)', async ({ browser }) => {
  const alice = await newPlayer(browser);
  const url = await createTeam(alice, 'TC Badge Locked');
  const t = new URL(url).searchParams.get('t') as string;
  await joinAsPlayer(alice, url, 'Alice');
  // one counting round: three player cards, revealed, then New round
  const ids = await addPlayersViaApi(alice, url, ['Bob', 'Cleo']);
  for (const id of ids) {
    expect((await alice.request.post(`/api/setc.php?${new URLSearchParams({ t, cardkey: 'five001' })}`, asUser(id))).ok()).toBeTruthy();
  }
  const sid = await getSid(alice);
  expect((await alice.request.post(`/api/setc.php?${new URLSearchParams({ t, cardkey: 'five001' })}`, asUser(sid))).ok()).toBeTruthy();
  expect((await alice.request.post(`/api/newround.php?${new URLSearchParams({ t })}`, asUser(sid))).ok()).toBeTruthy();

  await openTeamTab(alice);
  await expect(alice.locator('#cet_show_tips legend')).toHaveText('Tips');
  await expect(sec(alice)).toBeVisible();
  await expect(sec(alice)).toHaveAttribute('lang', 'en');
  await expect(badge(alice)).toHaveAttribute('data-unlocked', 'false');
  await expect(badge(alice).locator('.tcb-name')).toHaveText('Team-Check');
  await expect(badge(alice).locator('.tcb-flag')).toHaveText('Locked');
  await expect(badge(alice).locator('.tcb-rule')).toHaveText('3 days with 3 rounds of 3+ players');
  await expect(badge(alice).locator('.tcb-state')).toHaveText('Today 1 of 3 rounds');
  // the days as mini cards: none done, today a third filled by its one round
  await expect(badge(alice).locator('.tcb-days .tcb-day')).toHaveCount(3);
  await expect(badge(alice).locator('.tcb-day-done')).toHaveCount(0);
  await expect(badge(alice).locator('.tcb-day-today')).toHaveCount(1);
  // today with 3 of 3 rounds is already a done day: no second card filling up (Andreas on staging)
  expect(await alice.evaluate(() => {
    const box = document.createElement('div');
    // @ts-ignore global of teamcheck_badge.js
    teamcheckDays(box, { days_needed: 3, days_done: 1, rounds_today: 3, rounds_needed: 3 }, false);
    return Array.from(box.children).map(c => c.className);
  })).toEqual(['tcb-day tcb-day-done', 'tcb-day tcb-day-open', 'tcb-day tcb-day-open']);
  // grey: the icon without colour
  expect(await badge(alice).locator('.tcb-icon').evaluate(el => getComputedStyle(el).filter)).toContain('grayscale');
  await expect(sec(alice).locator('.tcb-legend')).toHaveText('Team-Check');
  await expect(tcRadio(alice, '0')).toBeDisabled();
  await expect(tcRadio(alice, '1')).toBeDisabled();
  await expect(tcRadio(alice, '0')).toBeChecked();
  await expect(sec(alice).locator('.tcb-hint')).toHaveText('Available once the board is unlocked.');
  await noToast(alice);
});

test('unlocked: toast on open boards, badge in colour, the switch works for the whole team; the toast only once (B-180)', async ({ browser }) => {
  const alice = await newPlayer(browser);
  const url = await createTeam(alice, 'TC Badge Unlock');
  const t = new URL(url).searchParams.get('t') as string;
  await joinAsPlayer(alice, url, 'Alice');
  const bob = await newPlayer(browser);
  await joinAsPlayer(bob, url, 'Bob');
  await openTeamTab(alice);
  await openTeamTab(bob);
  await expect(badge(alice)).toHaveAttribute('data-unlocked', 'false');

  await admin(browser, t, 'Unlock now');
  for (const page of [alice, bob]) {
    await expect(toast(page)).toHaveText(TOAST);
    await expect(toast(page)).toHaveClass(/toast-on/);
    await expect(badge(page)).toHaveAttribute('data-unlocked', 'true');
    await expect(badge(page).locator('.tcb-flag')).toHaveText('Unlocked');
    await expect(badge(page).locator('.tcb-state')).toBeHidden(); // the flag says it all (Andreas)
    await expect(badge(page).locator('.tcb-rule')).toBeHidden();
    await expect(tcRadio(page, '1')).toBeEnabled();
    await expect(tcRadio(page, '1')).toBeChecked();
    await expect(sec(page).locator('.tcb-hint')).toHaveText('For everyone on this board.');
  }
  expect(await badge(alice).locator('.tcb-icon').evaluate(el => getComputedStyle(el).filter)).toBe('none');
  await expect(badge(alice).locator('.tcb-day-done')).toHaveCount(3);
  await expect(toast(alice).locator('.toast-tcb')).toHaveCount(1); // the badge in front of the text
  await expect(toast(alice)).not.toHaveClass(/toast-on/, { timeout: 8000 }); // goes by itself

  // the switch: off and on again, Bob's board follows
  await tcRadio(alice, '0').check();
  await expect(tcRadio(bob, '0')).toBeChecked();
  const dao = async () => (await (await alice.request.get(`/api/dao.php?${new URLSearchParams({ t })}`,
    asUser(await getSid(alice)))).json()).teamcheck;
  expect((await dao()).on).toBe(false);
  await tcRadio(alice, '1').check();
  await expect(tcRadio(bob, '1')).toBeChecked();
  expect((await dao()).on).toBe(true);

  // a reload: no toast again
  await alice.reload();
  await noToast(alice);
  // locked and unlocked again (stats.php): the toast once more
  await admin(browser, t, 'Lock again');
  await expect(badge(bob)).toHaveAttribute('data-unlocked', 'false');
  await expect(badge(bob).locator('.tcb-rule')).toBeVisible(); // locked again: rule and progress come back
  await expect(badge(bob).locator('.tcb-state')).toBeVisible();
  await admin(browser, t, 'Unlock now');
  await expect(toast(bob)).toHaveText(TOAST);
  await expect(toast(bob)).toHaveClass(/toast-on/);
});

test('opened after the unlock: the toast once per browser; German texts for German browsers (B-180)', async ({ browser }) => {
  const alice = await newPlayer(browser);
  const url = await createTeam(alice, 'TC Badge Later');
  const t = new URL(url).searchParams.get('t') as string;
  await joinAsPlayer(alice, url, 'Alice');
  await admin(browser, t, 'Unlock now');
  await expect(toast(alice)).toHaveText(TOAST);

  // Sina: one key with at most 20 boards; Cleo's browser remembers 20 others already, the oldest goes
  const cleo = await newPlayer(browser, { locale: 'de-DE' });
  await cleo.goto('/');
  await cleo.evaluate(() => {
    const seen: Record<string, string> = {};
    for (let i = 0; i < 20; i++) seen['old-board-' + i] = '2026-12-01T10:00:00Z';
    localStorage.setItem('TEAMCHECK_TOAST', JSON.stringify(seen));
  });
  await joinAsPlayer(cleo, url, 'Cleo');
  await expect(toast(cleo)).toHaveText('Team-Check jetzt aktiv');
  await expect(toast(cleo)).toHaveClass(/toast-on/);
  const stored = await cleo.evaluate(() => ({
    seen: JSON.parse(localStorage.getItem('TEAMCHECK_TOAST') || 'null'),
    perBoard: Object.keys(localStorage).filter(k => k.startsWith('TEAMCHECK_TOAST_')).length,
  }));
  expect(stored.perBoard).toBe(0);
  expect(Object.keys(stored.seen)).toHaveLength(20);
  expect(stored.seen['old-board-0']).toBeUndefined(); // the oldest went
  expect(stored.seen['old-board-19']).toBe('2026-12-01T10:00:00Z');
  expect(stored.seen[t]).toMatch(/^\d{4}-\d\d-\d\dT/);

  // broken JSON counts as empty: the toast shows and the key is written anew
  const dora = await newPlayer(browser);
  await dora.goto('/');
  await dora.evaluate(() => localStorage.setItem('TEAMCHECK_TOAST', '{broken'));
  await joinAsPlayer(dora, url, 'Dora');
  await expect(toast(dora)).toHaveText(TOAST);
  expect(Object.keys(await dora.evaluate(() => JSON.parse(localStorage.getItem('TEAMCHECK_TOAST') || '{}')))).toEqual([t]);
  await openTeamTab(cleo);
  await expect(sec(cleo)).toHaveAttribute('lang', 'de');
  await expect(badge(cleo).locator('.tcb-flag')).toHaveText('Freigeschaltet');
  await expect(badge(cleo).locator('.tcb-rule')).toBeHidden();
  await expect(badge(cleo).locator('.tcb-state')).toBeHidden();
  await expect(sec(cleo).locator('.tcb-off')).toHaveText('Aus');
  await expect(sec(cleo).locator('.tcb-on')).toHaveText('An');
  await expect(sec(cleo).locator('.tcb-hint')).toHaveText('Für alle an diesem Board.');

  await cleo.reload();
  await noToast(cleo);
});

test('presenter mode: no toast; it comes once presenter mode is over (B-180)', async ({ browser }) => {
  const olga = await newPlayer(browser);
  const url = await createTeam(olga, 'TC Badge Presenter');
  const t = new URL(url).searchParams.get('t') as string;
  await olga.locator('#nameinput').fill('Olga');
  await olga.locator('#become_observer_btn').click();
  await expect(olga.locator('#overlay_name_input')).toHaveClass(/hidden/);
  await olga.locator('#presenter_btn').click();
  await expect(olga.locator('html')).toHaveClass(/pk-presenter/);

  await admin(browser, t, 'Unlock now');
  await expect(badge(olga)).toHaveAttribute('data-unlocked', 'true'); // the board state arrived
  await noToast(olga);
  await olga.keyboard.press('Escape');
  await expect(olga.locator('html')).not.toHaveClass(/pk-presenter/);
  await olga.reload(); // the next board state outside presenter mode
  await expect(toast(olga)).toHaveText(TOAST);
});
