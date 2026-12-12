import { test, expect, Page, Browser, BrowserContextOptions } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { newPlayer, createTeam, joinAsPlayer, addPlayersViaApi, asUser, getSid, pageReady } from './helpers';

/**
 * B-177: the hint for the "Agile Poker Review" (review_hint.js): a card at the left edge of the window and an
 * announcement card on top of "What's new", only for browsers whose first language is German and only until the next
 * event of release_notes.json ("events") has ended. The card is docked at the left edge of the window, vertically
 * centred. A player sees it only while alone on the board, an observer always, but folded to a tab first; never in
 * presenter mode or on phones. Only the × keeps it away for this event (localStorage).
 * The clock is fixed (page.clock), so the tests do not depend on today's date.
 */

const DESKTOP = { width: 1280, height: 900 };
const BEFORE = '2027-01-10T12:00:00+01:00';  // a Sunday before the event
const SAME_DAY = '2027-01-15T09:30:00+01:00';
const AFTER = '2027-01-15T11:46:00+01:00';   // the event (11:00-11:45 Berlin) has ended

const card = (page: Page) => page.locator('#review_hint');

async function boardAt(browser: Browser, name: string, time: string, options: BrowserContextOptions = {}) {
  const page = await newPlayer(browser, { viewport: DESKTOP, locale: 'de-DE', ...options });
  await page.clock.setFixedTime(new Date(time));
  const url = await createTeam(page, name);
  return { page, url, t: new URL(url).searchParams.get('t') as string };
}

/** a board whose clock runs (page.clock.install): timers fire, fastForward() jumps ahead */
async function boardRunningAt(browser: Browser, name: string, time: string) {
  const page = await newPlayer(browser, { viewport: DESKTOP, locale: 'de-DE' });
  await page.clock.install({ time: new Date(time) });
  const url = await createTeam(page, name);
  return { page, url };
}

/** moves the last board load of a player back, so dao.php shows him away (same credentials as tests/e2e/setup.sh) */
function makeAway(url: string, id: string): void {
  const t = new URL(url).searchParams.get('t') as string;
  expect(t).toMatch(/^[A-Za-z0-9_-]+$/);
  expect(id).toMatch(/^[A-Z0-9]+$/);
  execFileSync('mysql', ['-h127.0.0.1', '-upok_e2e', '-ppok_e2e', 'pok_e2e', '-e',
    `update pok_players_tbl set last_callback_time = current_timestamp - interval 600 second
      where team_id = '${t}' and id = '${id}'`], { stdio: ['ignore', 'pipe', 'pipe'] });
}

async function openNotes(page: Page, mobile = false) {
  if (mobile) {
    await page.locator('#menu_btn').click();
    await page.locator('#menu_index [data-open="feedback"]').click();
  } else {
    await page.locator('#feedback_btn').click();
  }
  await page.locator('#wn_open').click();
  await expect(page.locator('#whats_new')).toBeVisible();
  await expect(page.locator('#whats_new .wn-rel').first()).toBeVisible();
}

test('German browser: the card at the left edge and the announcement in What\'s new; English browser: neither (B-177)', async ({ browser }) => {
  const { page, url } = await boardAt(browser, 'Review DE', BEFORE);
  await joinAsPlayer(page, url, 'Alice');
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator('.rh-cal-static .rh-cal-m')).toHaveText('JAN');
  await expect(card(page).locator('.rh-cal-static .rh-cal-d')).toHaveText('15');
  await expect(card(page).locator('.rh-t')).toHaveText('Agile Poker Review, Fr. 11 Uhr');
  await expect(card(page).locator('.rh-x')).toHaveText('Was ist neu, was wünscht ihr euch? Offen für alle, online.');
  const link = card(page).locator('.rh-link');
  await expect(link).toHaveText('Dabei sein →');
  await expect(link).toHaveAttribute('href', 'https://www.komplexitaeter.de/agile-poker-review/?ref=agile-poker');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener');
  await expect(card(page).locator('.rh-close')).toHaveAttribute('aria-label', 'Hinweis ausblenden');
  await expect(card(page).locator('.rh-tab')).toBeHidden(); // a player: the full card, no tab
  // docked at the left edge, vertically centred, in the order calendar sheet, title, text, link
  const box = (await card(page).boundingBox())!;
  expect(Math.round(box.x)).toBe(0);
  expect(Math.abs(box.y + box.height / 2 - DESKTOP.height / 2)).toBeLessThanOrEqual(2);
  const ys = await Promise.all(['.rh-cal-static', '.rh-t', '.rh-x', '.rh-link'].map(async sel => (await card(page).locator(sel).boundingBox())!.y));
  expect([...ys].sort((a, b) => a - b)).toEqual(ys);

  await openNotes(page);
  const ann = page.locator('#wn_list > .wn-ann');
  await expect(ann).toBeVisible();
  await expect(page.locator('#wn_list > *').first()).toHaveClass(/wn-ann/); // on top
  await expect(ann.locator('.wn-ann-l')).toHaveText('Ankündigung');
  await expect(ann.locator('.wn-ann-card .rh-cal')).toHaveText('JAN15');
  await expect(ann.locator('.wn-item-t')).toHaveText('Agile Poker Review: Sei dabei');
  await expect(ann.locator('.wn-item-x')).toHaveText('Wir zeigen live, was sich in Agile Poker getan hat, schauen uns ein, '
    + 'zwei Neuerungen genauer an und sprechen über offene Fragen für die Zukunft. Offen für alle, 45 Minuten, online, '
    + 'auf Deutsch. Freitag, 15. Januar 2027, 11:00 Uhr.');
  await expect(ann.locator('a.wn-link')).toHaveText('Mehr erfahren und in den Kalender eintragen');
  await expect(ann.locator('a.wn-link')).toHaveAttribute('href', 'https://www.komplexitaeter.de/agile-poker-review/?ref=agile-poker');
  await expect(page.locator('#feedback_btn .dot, #feedback_btn.has-dot')).toHaveCount(0);

  const en = await boardAt(browser, 'Review EN', BEFORE, { locale: 'en-US' });
  await joinAsPlayer(en.page, en.url, 'Ben');
  await openNotes(en.page);
  await expect(en.page.locator('#wn_list > .wn-ann')).toHaveCount(0);
  await expect(card(en.page)).toBeHidden();
});

test('closed with ×: gone, also after a reload; the next event shows again (B-177)', async ({ browser }) => {
  const { page, url } = await boardAt(browser, 'Review Close', BEFORE);
  await joinAsPlayer(page, url, 'Alice');
  await expect(card(page)).toBeVisible();
  await card(page).locator('.rh-close').click();
  await expect(card(page)).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('REVIEW_HINT_HIDDEN'))).toBe('2027-01-15');
  await page.reload();
  await pageReady(page);
  await expect(page.locator('#round_status')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(card(page)).toBeHidden();

  // a later event only needs a new entry: it shows although the first one was closed
  await page.route(/\/release_notes\.json/, async route => {
    const json = await (await route.fetch()).json();
    json.events = [{ id: '2027-01-15', start: '2027-01-15T11:00:00+01:00', end: '2027-01-15T11:45:00+01:00',
      url: 'https://www.komplexitaeter.de/agile-poker-review/?ref=agile-poker' },
    { id: '2027-03-12', start: '2027-03-12T11:00:00+01:00', end: '2027-03-12T11:45:00+01:00',
      url: 'https://www.komplexitaeter.de/agile-poker-review/?ref=agile-poker' }];
    await route.fulfill({ json });
  });
  await page.clock.setFixedTime(new Date('2027-01-20T12:00:00+01:00'));
  await page.reload();
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator('.rh-cal-static .rh-cal-m')).toHaveText('MÄR');
  await expect(card(page).locator('.rh-cal-static .rh-cal-d')).toHaveText('12');
  await expect(card(page).locator('.rh-t')).toHaveText('Agile Poker Review, Fr. 11 Uhr');
});

test('the clock: "Heute" on the day itself, nothing after the event (B-177)', async ({ browser }) => {
  const day = await boardAt(browser, 'Review Day', SAME_DAY);
  await joinAsPlayer(day.page, day.url, 'Alice');
  await expect(card(day.page).locator('.rh-t')).toHaveText('Heute 11 Uhr: Agile Poker Review');

  const after = await boardAt(browser, 'Review After', AFTER);
  await joinAsPlayer(after.page, after.url, 'Ben');
  await openNotes(after.page);
  await expect(after.page.locator('#wn_list > .wn-ann')).toHaveCount(0);
  await expect(card(after.page)).toBeHidden();
});

test('the clock runs on without a new board state: "Heute" from midnight, gone at the end (B-177)', async ({ browser }) => {
  const eve = await boardRunningAt(browser, 'Review Eve', '2027-01-14T23:58:00+01:00');
  await joinAsPlayer(eve.page, eve.url, 'Alice');
  await expect(card(eve.page).locator('.rh-t')).toHaveText('Agile Poker Review, Fr. 11 Uhr');
  await eve.page.clock.fastForward('05:00');
  await expect(card(eve.page).locator('.rh-t')).toHaveText('Heute 11 Uhr: Agile Poker Review');

  const end = await boardRunningAt(browser, 'Review End', '2027-01-15T11:43:00+01:00');
  await joinAsPlayer(end.page, end.url, 'Ben');
  await expect(card(end.page)).toBeVisible();
  await openNotes(end.page);
  await expect(end.page.locator('#wn_list > .wn-ann')).toHaveCount(1);
  await end.page.clock.fastForward('05:00'); // past 11:45, alone: no pull, no new board state
  await expect(end.page.locator('#wn_list > .wn-ann')).toHaveCount(0);
  await expect(end.page.locator('#wn_list .wn-rel').first()).toBeVisible();
  await expect(card(end.page)).toBeHidden();
});

test('a second player who is away still counts: no card for the player (B-177)', async ({ browser }) => {
  const { page, url } = await boardAt(browser, 'Review Away', BEFORE);
  await joinAsPlayer(page, url, 'Alice');
  await expect(card(page)).toBeVisible();
  const [bob] = await addPlayersViaApi(page, url, ['Bob']);
  makeAway(url, bob);
  await page.reload();
  await expect(page.locator('#cbox .c')).toHaveCount(2);
  const t = new URL(url).searchParams.get('t') as string;
  const dao = await (await page.request.get(`/api/dao.php?t=${encodeURIComponent(t)}`, asUser(await getSid(page)))).json();
  expect(dao.players.find((p: { name: string }) => p.name === 'Bob').away).toBe(true);
  await openNotes(page); // the event is loaded: a card now would be the bug
  await expect(page.locator('#wn_list > .wn-ann')).toHaveCount(1);
  await expect(card(page)).toBeHidden();
});

test('a player only while alone; an observer always, folded to a tab first (B-177)', async ({ browser }) => {
  const { page, url } = await boardAt(browser, 'Review Alone', BEFORE);
  await joinAsPlayer(page, url, 'Alice');
  await expect(card(page)).toBeVisible();
  await addPlayersViaApi(page, url, ['Bob']); // someone else is here: the card goes
  await expect(page.locator('#cbox .c')).toHaveCount(2);
  await expect(card(page)).toBeHidden();

  // an observer sees it with others on the board
  const obs = await boardAt(browser, 'Review Observer', BEFORE);
  await obs.page.request.post(`/api/name.php?type=observer&name=Olga&t=${encodeURIComponent(obs.t)}`,
    asUser(await getSid(obs.page)));
  await addPlayersViaApi(obs.page, obs.url, ['Bob', 'Cleo']);
  await obs.page.reload();
  await expect(obs.page.locator('#cbox .c')).toHaveCount(2);
  await expect(obs.page.locator('#ctl')).toHaveClass(/ctl_as_guest/);
  await expect(card(obs.page)).toBeVisible();
  const tab = card(obs.page).locator('.rh-tab');
  await expect(tab).toBeVisible();
  await expect(tab).toHaveAttribute('aria-expanded', 'false');
  await expect(tab).toHaveAttribute('aria-label', 'Agile Poker Review – Hinweis öffnen');
  await expect(tab).toHaveText('JAN15');
  await expect(card(obs.page).locator('.rh-t')).toBeHidden();
  const folded = (await card(obs.page).boundingBox())!;
  expect(Math.round(folded.x)).toBe(0);
  expect(Math.abs(folded.y + folded.height / 2 - DESKTOP.height / 2)).toBeLessThanOrEqual(2);
  await tab.click();
  await expect(tab).toHaveAttribute('aria-expanded', 'true');
  await expect(card(obs.page).locator('.rh-t')).toHaveText('Agile Poker Review, Fr. 11 Uhr');
  await expect(card(obs.page).locator('.rh-link')).toBeVisible();
  await tab.click();
  await expect(card(obs.page).locator('.rh-t')).toBeHidden();
  await tab.click();
  await expect(card(obs.page).locator('.rh-t')).toBeVisible();
  await obs.page.keyboard.press('Escape');
  await expect(card(obs.page).locator('.rh-t')).toBeHidden();
  await expect(tab).toHaveAttribute('aria-expanded', 'false');
  await expect(card(obs.page)).toBeVisible(); // folded, not dismissed
});

test('presenter mode and the presenter window: no card (B-177)', async ({ browser }) => {
  const { page, url } = await boardAt(browser, 'Review Presenter', BEFORE);
  await joinAsPlayer(page, url, 'Alice');
  await expect(card(page)).toBeVisible();
  const popup = page.context().waitForEvent('page');
  await page.evaluate(() => (window as unknown as { openPresenter: () => void }).openPresenter());
  const remote = await popup;
  await pageReady(remote);
  await expect(page.locator('html')).toHaveClass(/pk-presenter/);
  await expect(card(page)).toBeHidden();
  await expect(remote.locator('html')).toHaveClass(/pk-remote/);
  await expect(remote.locator('#ctl > *').first()).toBeVisible();
  await expect(card(remote)).toBeHidden();
});

test('phone: no card, but the announcement in What\'s new (B-177)', async ({ browser }) => {
  const { page, url } = await boardAt(browser, 'Review Phone', BEFORE,
    { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await joinAsPlayer(page, url, 'Alice');
  await expect(page.locator('#round_status')).toBeAttached();
  await page.waitForTimeout(500);
  await expect(card(page)).toBeHidden();
  await openNotes(page, true);
  await expect(page.locator('#wn_list > .wn-ann .wn-item-t')).toHaveText('Agile Poker Review: Sei dabei');
});
