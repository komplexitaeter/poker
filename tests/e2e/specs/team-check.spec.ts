import { test, expect, Page, Browser, BrowserContextOptions, Route } from '@playwright/test';
import { newPlayer, createTeam, joinAsPlayer, addPlayersViaApi, asUser, getSid, pageReady } from './helpers';

/**
 * B-178: the "Team-Check" box (team_check.js): the same tab at the left edge as the review hint (B-177), folded first;
 * open it shows two quotes of the Team-Navigator (two different fields) as links to komplexitaeter.de. For observers
 * (players never) with a German browser and Tips on; never in presenter mode or on phones; the review hint wins (one box at
 * a time). A quote or "Trifft beides nicht zu" hides it for today (localStorage), × and Escape only fold it.
 * The quotes come from the website: here always from page.route (newPlayer() blocks every external host, so no other
 * spec ever gets the box). The clock is fixed (page.clock).
 */

const QUOTES_URL = 'https://www.komplexitaeter.de/wp-content/uploads/kx-navigator/quotes.json';
const LINK = 'https://www.komplexitaeter.de/methoden/?ref=agile-poker#s-{feldA}-{indexA}-{feldB}-{indexB}-{gewaehlt}';
const QUOTES: Record<string, string[]> = {
  kunde: ['Wir wissen, wofür unsere Kunden uns bezahlen.', 'Feedback von Kunden kommt bei uns selten an.'],
  fokus: ['Wir arbeiten an zu vielen Dingen gleichzeitig.'],
  team: ['Wir helfen uns gegenseitig.', 'Jeder arbeitet für sich.', 'Wir lernen gemeinsam aus Fehlern.'],
};
const DATA = { version: 3, link: LINK, felder: Object.entries(QUOTES).map(([id, zitate]) => ({ id, zitate })) };

const DESKTOP = { width: 1280, height: 900 };
const BEFORE = '2027-01-10T12:00:00+01:00';  // a Sunday before the review event (2027-01-15, 11:00-11:45 Berlin)
const AFTER = '2099-01-20T12:00:00+01:00';   // after every review event (release_notes.json): no review hint

const box = (page: Page) => page.locator('#team_check');
const tab = (page: Page) => box(page).locator('.tc-tab');
const review = (page: Page) => page.locator('#review_hint');

type Quotes = 'ok' | 'abort' | 'invalid';

/** serves the quotes file (CORS open, like the website); counts the requests */
async function routeQuotes(page: Page, quotes: Quotes = 'ok') {
  const calls = { n: 0 };
  await page.route(QUOTES_URL, async (route: Route) => {
    calls.n++;
    if (quotes === 'abort') return route.abort();
    const headers = { 'Access-Control-Allow-Origin': '*' };
    if (quotes === 'invalid') {
      return route.fulfill({ headers, json: { ...DATA, link: 'https://evil.example/{feldA}' } });
    }
    return route.fulfill({ headers, json: DATA });
  });
  return calls;
}

async function boardAt(browser: Browser, name: string, options: BrowserContextOptions = {},
                       { time = AFTER, quotes = 'ok' as Quotes, running = false } = {}) {
  const page = await newPlayer(browser, { viewport: DESKTOP, locale: 'de-DE', ...options });
  const calls = await routeQuotes(page, quotes);
  if (running) await page.clock.install({ time: new Date(time) });
  else await page.clock.setFixedTime(new Date(time));
  const url = await createTeam(page, name);
  return { page, url, calls, t: new URL(url).searchParams.get('t') as string };
}

async function joinAsObserver(page: Page, name: string) {
  await page.locator('#nameinput').fill(name);
  await page.locator('#become_observer_btn').click();
  await expect(page.locator('#overlay_name_input')).toHaveClass(/hidden/);
  await expect(page.locator('#ctl')).toHaveClass(/ctl_as_guest/);
}

/** the board is shown and had time to load the quotes: a box now would be wrong */
async function settled(page: Page) {
  await pageReady(page);
  await expect(page.locator('#round_status')).toBeAttached();
  await page.waitForTimeout(700);
}

async function expectFolded(page: Page) {
  await expect(box(page)).toBeVisible();
  await expect(tab(page)).toHaveText('Team-Check?');
  await expect(tab(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(box(page).locator('.tc-main')).toBeHidden();
}

test('German observer, alone and with others: the folded tab at the left edge; English browser and players: nothing (B-178)', async ({ browser }) => {
  const { page, url, calls } = await boardAt(browser, 'Check DE');
  await joinAsObserver(page, 'Alice');
  await expectFolded(page);
  // folded: only the icon chip; hovering the tab slides the text out (the name stays with aria-label)
  await expect(tab(page)).toHaveAccessibleName('Team-Check öffnen');
  const label = box(page).locator('.tc-tab-t');
  const labelWidth = async () => (await label.boundingBox())?.width ?? 0;
  expect(await labelWidth()).toBeLessThan(1);
  await tab(page).hover();
  await expect.poll(labelWidth).toBeGreaterThan(40);
  await page.mouse.move(900, 80);
  await expect.poll(labelWidth).toBeLessThan(1);
  const b = (await box(page).boundingBox())!;
  expect(Math.round(b.x)).toBe(0);
  expect(Math.abs(b.y + b.height / 2 - DESKTOP.height / 2)).toBeLessThanOrEqual(2);
  await expect(review(page)).toBeHidden(); // the review event is over

  await addPlayersViaApi(page, url, ['Bob', 'Cleo']);
  await page.reload();
  await expect(page.locator('#cbox .c')).toHaveCount(2); // the observer has no card
  await expectFolded(page);
  expect(calls.n).toBe(2); // once per page load (before and after the reload)

  const en = await boardAt(browser, 'Check EN', { locale: 'en-US' });
  await joinAsObserver(en.page, 'Ben');
  await settled(en.page);
  await expect(box(en.page)).toBeHidden();
  expect(en.calls.n).toBe(0); // not even asked

  // a German player: nothing either (observers only for a start)
  const pl = await boardAt(browser, 'Check Player');
  await joinAsPlayer(pl.page, pl.url, 'Pia');
  await settled(pl.page);
  await expect(box(pl.page)).toBeHidden();
  expect(pl.calls.n).toBe(0);
});

test('Tips off: no box, the quotes are not even loaded (B-178)', async ({ browser }) => {
  const { page, url, t, calls } = await boardAt(browser, 'Check Tips');
  await joinAsObserver(page, 'Alice');
  const res = await page.request.post(`/api/update_team.php?t=${encodeURIComponent(t)}&show_tips=0`,
    asUser(await getSid(page)));
  expect(res.ok()).toBeTruthy();
  calls.n = 0;
  await page.reload();
  await settled(page);
  await expect(box(page)).toBeHidden();
  expect(calls.n).toBe(0);
});

test('an observer: the review hint first; closed with ×, the Team-Check follows the next new round (anyone\'s) or a reload (B-178)', async ({ browser }) => {
  const { page, url, t } = await boardAt(browser, 'Check Observer', {}, { time: BEFORE });
  await joinAsObserver(page, 'Olga');
  await expect(review(page).locator('.rh-tab')).toBeVisible();
  await settled(page);
  await expect(box(page)).toBeHidden();
  await review(page).locator('.rh-tab').click();
  await review(page).locator('.rh-close').click();
  await expect(review(page)).toBeHidden();
  await page.waitForTimeout(700); // as in settled(): not right after the ×
  await expect(box(page)).toBeHidden();

  // a card on the table enables "Restart round"; a new board state alone does not bring the box
  const [bob] = await addPlayersViaApi(page, url, ['Bob']);
  const res = await page.request.post(`/api/setc.php?${new URLSearchParams({ t, cardkey: 'five001' })}`, asUser(bob));
  expect(res.ok()).toBeTruthy();
  await expect(page.locator('#newroundbtn')).toBeEnabled();
  await page.waitForTimeout(700);
  await expect(box(page)).toBeHidden();
  // Bob (a player) starts the new round, not the observer herself
  const nr = await page.request.post(`/api/newround.php?${new URLSearchParams({ t })}`, asUser(bob));
  expect(nr.ok()).toBeTruthy();
  await expectFolded(page);

  // never clicked: the next page load shows it (the review hint stays closed)
  const other = await boardAt(browser, 'Check Observer Reload', {}, { time: BEFORE });
  await joinAsObserver(other.page, 'Otto');
  await review(other.page).locator('.rh-tab').click();
  await review(other.page).locator('.rh-close').click();
  await other.page.waitForTimeout(700);
  await expect(box(other.page)).toBeHidden();
  await other.page.reload();
  await expectFolded(other.page);
  await expect(review(other.page)).toBeHidden();
});

test('an observer: once the review event has ended, the Team-Check shows (B-178)', async ({ browser }) => {
  const { page } = await boardAt(browser, 'Check Review End', {},
    { time: '2027-01-15T11:43:00+01:00', running: true });
  await joinAsObserver(page, 'Olga');
  await expect(review(page)).toBeVisible();
  await expect(box(page)).toBeHidden();
  await page.clock.fastForward('05:00'); // past 11:45, no new board state
  await expect(review(page)).toBeHidden();
  await expectFolded(page);
});

test('open: the question, two quotes of two fields as links (0 above, 1 below); × and Escape only fold (B-178)', async ({ browser }) => {
  const { page, url } = await boardAt(browser, 'Check Open');
  await joinAsObserver(page, 'Alice');
  await expectFolded(page);

  for (let round = 0; round < 3; round++) { // every unfolding picks anew; the rules hold each time
    await tab(page).click();
    await expect(tab(page)).toHaveAttribute('aria-expanded', 'true');
    const main = box(page).locator('.tc-main');
    await expect(main).toBeVisible();
    await expect(main.locator('.tc-q')).toHaveText('Was hört man in eurem Team häufiger?');
    await expect(tab(page)).toHaveText('Team-Check'); // no question mark when unfolded
    await expect(main.locator('.tc-or')).toHaveText('oder');
    await expect(main.locator('.tc-none')).toHaveText('Trifft beides nicht zu');
    await expect(main.locator('.tc-note')).toHaveText('Führt zum Team-Navigator auf komplexitaeter.de');
    const quotes = main.locator('a.tc-quote');
    await expect(quotes).toHaveCount(2);
    const picked = await quotes.evaluateAll(els => els.map(el => ({
      field: (el as HTMLElement).dataset.field as string, index: Number((el as HTMLElement).dataset.index),
      text: el.textContent, href: el.getAttribute('href'), target: el.getAttribute('target'), rel: el.getAttribute('rel'),
    })));
    const [a, b] = picked;
    expect(a.field).not.toBe(b.field);
    for (const q of picked) {
      expect(QUOTES[q.field][q.index]).toBe(q.text);
      expect(q.target).toBe('_blank');
      expect(q.rel).toBe('noopener noreferrer');
    }
    const base = `https://www.komplexitaeter.de/methoden/?ref=agile-poker#s-${a.field}-${a.index}-${b.field}-${b.index}-`;
    expect(a.href).toBe(base + '0');
    expect(b.href).toBe(base + '1');
    // the order: question, quote, "oder", quote, "Trifft beides nicht zu", note
    const ys = await Promise.all(['.tc-q', 'a.tc-quote >> nth=0', '.tc-or', 'a.tc-quote >> nth=1', '.tc-none', '.tc-note']
      .map(async sel => (await main.locator(sel).boundingBox())!.y));
    expect([...ys].sort((x, y) => x - y)).toEqual(ys);

    if (round === 0) {
      await box(page).locator('.tc-close').click();
      // a mouse click leaves no focus on the tab (no focus ring, the text slides back)
      expect(await page.evaluate(() => document.activeElement?.classList.contains('tc-tab'))).toBe(false);
    } else if (round === 1) await page.keyboard.press('Escape');
    else await tab(page).click();
    await expectFolded(page); // folded, not gone
  }
  await page.reload();
  await expectFolded(page);
});

test('a quote opens the navigator in a new tab; the box is gone for today, back the next day (B-178)', async ({ browser }) => {
  const { page, url } = await boardAt(browser, 'Check Quote');
  await joinAsObserver(page, 'Alice');
  // the navigator page itself (the context of newPlayer() blocks external hosts; a later route wins)
  await page.context().route('https://www.komplexitaeter.de/methoden/**',
    route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Team-Navigator</title>' }));
  await tab(page).click();
  const quote = box(page).locator('a.tc-quote').first();
  const href = await quote.getAttribute('href');
  const popup = page.context().waitForEvent('page');
  await quote.click();
  const opened = await popup;
  await expect.poll(() => opened.url()).toBe(href);
  await expect(box(page)).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('TEAM_CHECK_HIDDEN'))).toBe('2099-01-20');
  await page.reload();
  await settled(page);
  await expect(box(page)).toBeHidden();

  await page.clock.setFixedTime(new Date('2099-01-21T08:00:00+01:00'));
  await page.reload();
  await expectFolded(page);
});

test('"Trifft beides nicht zu": gone for today, also after a reload (B-178)', async ({ browser }) => {
  const { page, url } = await boardAt(browser, 'Check None');
  await joinAsObserver(page, 'Alice');
  await tab(page).click();
  await box(page).locator('.tc-none').click();
  await expect(box(page)).toBeHidden();
  expect(page.context().pages()).toHaveLength(1); // no new tab
  await page.reload();
  await settled(page);
  await expect(box(page)).toBeHidden();
});

test('the quotes fail or have a wrong format: no box, no message (B-178)', async ({ browser }) => {
  for (const quotes of ['abort', 'invalid'] as Quotes[]) {
    const { page, url, calls } = await boardAt(browser, 'Check Fail', {}, { quotes });
    await joinAsObserver(page, 'Alice');
    await expect.poll(() => calls.n).toBe(1);
    await settled(page);
    await expect(box(page)).toBeHidden();
  }
});

test('presenter mode and phones: no box (B-178)', async ({ browser }) => {
  const { page, url } = await boardAt(browser, 'Check Presenter');
  await joinAsObserver(page, 'Alice');
  await expectFolded(page);
  await page.locator('#presenter_btn').click();
  await expect(page.locator('html')).toHaveClass(/pk-presenter/);
  await expect(box(page)).toBeHidden();

  const phone = await boardAt(browser, 'Check Phone',
    { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await joinAsObserver(phone.page, 'Ben');
  await settled(phone.page);
  await expect(box(phone.page)).toBeHidden();
  expect(phone.calls.n).toBe(0);
});
