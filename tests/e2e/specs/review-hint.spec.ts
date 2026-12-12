import { test, expect, Page, Browser, BrowserContextOptions } from '@playwright/test';
import { newPlayer, createTeam, joinAsPlayer, addPlayersViaApi, asUser, getSid, pageReady, setTeamDeck } from './helpers';

/**
 * B-177: the hint for the "Agile Poker Review" (review_hint.js): a card bottom left in the deck strip and an
 * announcement on top of "What's new", only for browsers whose first language is German and only until the next
 * event of release_notes.json ("events") has ended. A player sees the card only while alone on the board, an observer
 * always; never in presenter mode or on phones. The × keeps it away for this event (localStorage).
 * The clock is fixed (page.clock), so the tests do not depend on today's date.
 */

const DESKTOP = { width: 1280, height: 900 };
const BEFORE = '2027-01-10T12:00:00+01:00';  // a Sunday before the event
const SAME_DAY = '2027-01-15T09:30:00+01:00';
const AFTER = '2027-01-15T11:46:00+01:00';   // the event (11:00-11:45 Berlin) has ended

const SMALL_DECK = ['one0001', 'two0001', 'three01', 'five001', 'eight01', 'thrtn01', 'twnty01'];

const card = (page: Page) => page.locator('#review_hint');

async function boardAt(browser: Browser, name: string, time: string, options: BrowserContextOptions = {}) {
  const page = await newPlayer(browser, { viewport: DESKTOP, locale: 'de-DE', ...options });
  await page.clock.setFixedTime(new Date(time));
  const url = await createTeam(page, name);
  // a deck of 7 cards (+ coffee, ?): room left of them at 1280px (the full Fibonacci deck fills the strip: no card)
  await setTeamDeck(page, url, 'fib-classic', SMALL_DECK);
  return { page, url, t: new URL(url).searchParams.get('t') as string };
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

test('German browser: the card bottom left and the announcement in What\'s new; English browser: neither (B-177)', async ({ browser }) => {
  const { page, url } = await boardAt(browser, 'Review DE', BEFORE);
  await joinAsPlayer(page, url, 'Alice');
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator('.rh-cal-m')).toHaveText('JAN');
  await expect(card(page).locator('.rh-cal-d')).toHaveText('15');
  await expect(card(page).locator('.rh-t')).toHaveText('Agile Poker Review, Fr. 11 Uhr');
  await expect(card(page).locator('.rh-x')).toHaveText('Was ist neu, was wünscht ihr euch? Offen für alle, online.');
  const link = card(page).locator('.rh-link');
  await expect(link).toHaveText('Dabei sein →');
  await expect(link).toHaveAttribute('href', 'https://www.komplexitaeter.de/agile-poker-review/?ref=agile-poker');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener');
  await expect(card(page).locator('.rh-close')).toHaveAttribute('aria-label', 'Hinweis ausblenden');
  // a wider screen: the card at its full width
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect.poll(async () => Math.round((await card(page).boundingBox())!.width)).toBe(220);
  // in the strip, left of the cards, not over them
  const box = (await card(page).boundingBox())!;
  const strip = (await page.locator('#down-container').boundingBox())!;
  const first = (await page.locator('#ctl > *').first().boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(strip.x);
  expect(box.x + box.width).toBeLessThan(first.x);
  expect(box.y).toBeGreaterThanOrEqual(strip.y);
  expect(box.y + box.height).toBeLessThanOrEqual(strip.y + strip.height);
  // the full deck leaves no room left of the cards: no card (never over them)
  await setTeamDeck(page, url, 'fib-classic');
  await page.setViewportSize(DESKTOP);
  await expect(page.locator('#ctl > *')).toHaveCount(14);
  await expect(card(page)).toBeHidden();

  await openNotes(page);
  const ann = page.locator('#wn_list > .wn-ann');
  await expect(ann).toBeVisible();
  await expect(page.locator('#wn_list > *').first()).toHaveClass(/wn-ann/); // on top
  await expect(ann.locator('.wn-rel-n')).toHaveText('Ankündigung');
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
  await expect(card(page).locator('.rh-cal-m')).toHaveText('MÄR');
  await expect(card(page).locator('.rh-cal-d')).toHaveText('12');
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

test('a player only while alone, an observer always (B-177)', async ({ browser }) => {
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
