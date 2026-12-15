import { test, expect, Page, Browser, BrowserContextOptions, APIRequestContext } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newPlayer, createTeam, joinAsPlayer } from './helpers';

/**
 * B-180 step 4: the status and "who takes part" in the Team-Check tile (teamcheck_tile.js), from the status of
 * api/teamcheck_today.php: collecting (one text without numbers and a progress bar), calm, alert with 1-3 topic
 * links (strongest first; new tab, rel=noopener, referrerpolicy=origin, "(de)" behind a German page on an English
 * interface). Folded: "!" when a topic stands out and this topic set was not seen unfolded yet in this browser
 * (TEAMCHECK_SEEN), the dot while today's statement is open - both at once. The answers of other people go straight into
 * the table, each with its own hash (as in teamcheck-status.spec.ts).
 */

const DB_ARGS = ['-h127.0.0.1', '-upok_e2e', '-ppok_e2e', 'pok_e2e'];
const DESKTOP = { width: 1280, height: 900 };
const content = JSON.parse(readFileSync(join(__dirname, '../../../teamcheck.json'), 'utf8'));
type Topic = { id: string; titel: { de: string; en: string }; seite: string; seite_lang: string; aussagen: { id: string }[] };
const topicOf = (id: string): Topic => content.probleme.find((p: Topic) => p.id === id);

function sql(statement: string): string {
  return execFileSync('mysql', [...DB_ARGS, '-N', '-B', '-e', statement],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function safe(value: string): string {
  expect(value).toMatch(/^[A-Za-z0-9_-]+$/); // safe to put into the SQL below
  return value;
}

const person = (t: string) => createHash('sha256').update(randomBytes(32).toString('hex') + t).digest('hex');

type Answer = { topic: string; value: number | null; daysAgo?: number; hash?: string };

/** answers of other people on the board; every answer of its own person unless a hash is given */
async function answers(request: APIRequestContext, t: string, list: Answer[]) {
  const res = await request.post(`/api/teamcheck_today.php?${new URLSearchParams({ t })}`, { form: { h: person(t), lang: 'en' } });
  expect(res.status()).toBe(200);
  const day = safe((await res.json()).date as string);
  const used: Record<string, number> = {};
  const rows = list.map((a) => {
    const ids = topicOf(a.topic).aussagen.map(s => s.id);
    const id = safe(ids[(used[a.topic] = (used[a.topic] ?? -1) + 1) % ids.length]);
    const hash = a.hash ?? person(t);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    return `('${t}', date_sub('${day}', interval ${a.daysAgo ?? 0} day), '${hash}', '${id}', ${a.value === null ? 'null' : a.value})`;
  });
  sql(`insert into pok_teamcheck_answers_tbl (team_id, answer_date, person_hash, statement_id, value) values ${rows.join(',')}`);
}

const many = (topic: string, value: number | null, n: number): Answer[] => Array.from({ length: n }, () => ({ topic, value }));

const tile = (page: Page) => page.locator('#teamcheck_tile');
const tab = (page: Page) => tile(page).locator('.tc-tab');
const dot = (page: Page) => tile(page).locator('.tct-dot');
const mark = (page: Page) => tile(page).locator('.tct-mark');

/** --brand-pink as the browser computes it (rgb) */
const pink = (page: Page) => page.evaluate(() => {
  const probe = document.createElement('i');
  probe.style.color = 'var(--brand-pink)';
  document.body.append(probe);
  const rgb = getComputedStyle(probe).color;
  probe.remove();
  return rgb;
});

/** an unlocked board with the given answers of others; then the player joins */
async function boardWith(browser: Browser, name: string, list: Answer[], options: BrowserContextOptions = {}) {
  const page = await newPlayer(browser, { viewport: DESKTOP, ...options });
  const url = await createTeam(page, name);
  const t = safe(new URL(url).searchParams.get('t') as string);
  sql(`update pok_teams_tbl set teamcheck_unlocked_at = current_timestamp, teamcheck_on = 1 where id = '${t}'`);
  if (list.length > 0) await answers(page.request, t, list);
  await joinAsPlayer(page, url, 'Alice');
  await expect(tile(page)).toBeVisible();
  return { page, t };
}

test('alert: "!" folded together with the dot; topic links strongest first, new tab, origin referrer, "(de)" (B-180)', async ({ browser }) => {
  // ziele: 4 x "fits fully" (3.0), fokus: 3 x "rather" (2.0), team: 3 x "not at all" (calm): 10 answers, 10 persons
  const { page } = await boardWith(browser, 'TCST Alert',
    [...many('ziele', 3, 4), ...many('fokus', 2, 3), ...many('team', 0, 3)]);
  await expect(mark(page)).toBeVisible();
  await expect(mark(page)).toHaveText('!');
  await expect(dot(page)).toBeVisible(); // today's statement is open: the dot as well (no longer "! wins")
  await expect(tab(page)).toHaveAttribute('aria-label', 'Open Team-Check (A topic stands out, A statement for today)');
  expect(await mark(page).evaluate(el => getComputedStyle(el).backgroundColor)).toBe(await pink(page));

  await tab(page).click();
  await expect(tile(page).locator('.tct-statement')).toBeVisible(); // the statement first
  await expect(tile(page).locator('.tct-alert')).toHaveText('Something to look at:');
  const links = tile(page).locator('.tct-topic-link');
  await expect(links).toHaveText([topicOf('ziele').titel.en, topicOf('fokus').titel.en]);
  for (const [n, id] of [[0, 'ziele'], [1, 'fokus']] as const) {
    const link = links.nth(n);
    const href = (await link.getAttribute('href'))!;
    expect(href.startsWith(topicOf(id).seite)).toBeTruthy();
    expect(new URL(href).searchParams.get('ref')).toBe('agile-poker-teamcheck');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener');
    await expect(link).toHaveAttribute('referrerpolicy', 'origin');
    await expect(link).toHaveAttribute('lang', 'en');
  }
  // the pages are German: "(de)" behind the links on an English interface
  await expect(tile(page).locator('.tct-topic')).toHaveText([topicOf('ziele').titel.en + ' (de)', topicOf('fokus').titel.en + ' (de)']);
  await expect(tile(page).locator('.tct-part')).toHaveCount(0); // no "who takes part" on the board (Andreas)
  await expect(tile(page)).not.toContainText('This week');

  // "Not today": the statement goes, the status stays; the topics were seen unfolded: no "!" any more
  await tile(page).getByRole('button', { name: 'Not today' }).click();
  await expect(tile(page).locator('.tct-statement')).toHaveCount(0);
  await expect(links).toHaveCount(2);
  await expect(mark(page)).toBeHidden();
  // the old Team-Check teaser (B-178) is gone
  await expect(page.locator('#team_check')).toHaveCount(0);
});

test('"!" only until seen: unfold, fold - no "!", the dot stays; after a reload too; a new topic set brings it back (B-180)', async ({ browser }) => {
  const { page, t } = await boardWith(browser, 'TCST Seen',
    [...many('ziele', 3, 4), ...many('fokus', 2, 3), ...many('team', 0, 3)]);
  await expect(mark(page)).toBeVisible();
  await expect(dot(page)).toBeVisible();
  await tab(page).click();
  await expect(tile(page).locator('.tct-topic-link')).toHaveCount(2);
  await tab(page).click(); // fold again
  await expect(tile(page).locator('.tc-main')).toBeHidden();
  await expect(mark(page)).toBeHidden();
  await expect(dot(page)).toBeVisible(); // today's statement is still open
  await expect(tab(page)).toHaveAttribute('aria-label', 'Open Team-Check (A statement for today)');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('TEAMCHECK_SEEN') || '{}')))
    .toEqual({ [t]: 'ziele,fokus' }); // only the topic ids, strongest first

  await page.reload();
  await expect(tile(page)).toBeVisible();
  await expect(dot(page)).toBeVisible();
  await expect(mark(page)).toBeHidden();

  // another topic moves to the top (kunde 3.0 before ziele 3.0 by id): a new set, the "!" is back
  await answers(page.request, t, many('kunde', 3, 3));
  await page.reload();
  await expect(tile(page)).toBeVisible();
  await expect(mark(page)).toBeVisible();
  await expect(dot(page)).toBeVisible();
  await tab(page).click();
  await expect(tile(page).locator('.tct-topic-link')).toHaveText([topicOf('kunde').titel.en, topicOf('ziele').titel.en, topicOf('fokus').titel.en]);
  await tab(page).click();
  await expect(mark(page)).toBeHidden();
});

test('a notice seen unfolded is not stored: the same topics turning into an alert bring the "!" (B-180)', async ({ browser }) => {
  const { page, t } = await boardWith(browser, 'TCST Notice to alert', [
    ...many('team', 2, 9), ...many('team', 1, 1),     // 1.9
    ...many('fokus', 2, 3), ...many('fokus', 1, 2),   // 1.6
  ]);
  await expect(mark(page)).toBeHidden();
  await tab(page).click();
  await expect(tile(page).locator('.tct-topic-link')).toHaveText([topicOf('team').titel.en, topicOf('fokus').titel.en]);
  await tab(page).click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('TEAMCHECK_SEEN') || '{}'))).toEqual({});

  await answers(page.request, t, many('team', 3, 3)); // team 2.2: an alert with the same topics
  await page.reload();
  await expect(tile(page)).toBeVisible();
  await expect(mark(page)).toBeVisible();
  await tab(page).click();
  await expect(tile(page).locator('.tct-topic-link')).toHaveText([topicOf('team').titel.en, topicOf('fokus').titel.en]);
  await tab(page).click();
  await expect(mark(page)).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('TEAMCHECK_SEEN') || '{}'))).toEqual({ [t]: 'team,fokus' });
});

test('German interface: calm, the pink dot; the thanks with the status, no "Diese Woche" (B-180)', async ({ browser }) => {
  const { page } = await boardWith(browser, 'TCST Calm', [...many('ziele', 0, 5), ...many('team', 1, 5), ...many('fokus', 0, 3)], { locale: 'de-DE' });
  await expect(dot(page)).toBeVisible();
  await expect(mark(page)).toBeHidden();
  expect(await dot(page).evaluate(el => getComputedStyle(el).backgroundColor)).toBe(await pink(page)); // pink, not grey
  await tab(page).click();
  await expect(tile(page).locator('.tct-state')).toHaveText('Keine Auffälligkeiten in euren Antworten.');
  await tile(page).getByRole('button', { name: 'trifft gar nicht zu' }).click();
  await expect(tile(page).locator('.tct-msg')).toHaveText('Danke! Für heute genügt das.');
  await expect(tile(page)).not.toContainText('Diese Woche');
  await expect(tile(page).locator('.tct-state')).toHaveText('Keine Auffälligkeiten in euren Antworten.');
  await expect(dot(page)).toBeHidden();
});

test('notice (1.6 to 1.9): the topics without "!", the pink dot while today is open; 2.2 and 1.6: "!" with both (B-180)', async ({ browser }) => {
  const { page } = await boardWith(browser, 'TCST Notice', [
    ...many('team', 2, 9), ...many('team', 1, 1),     // 1.9
    ...many('fokus', 2, 3), ...many('fokus', 1, 2),   // 1.6
  ]);
  await expect(dot(page)).toBeVisible();
  await expect(mark(page)).toBeHidden();
  await tab(page).click();
  await expect(tile(page).locator('.tct-alert')).toHaveText('Something to look at:');
  await expect(tile(page).locator('.tct-topic-link')).toHaveText([topicOf('team').titel.en, topicOf('fokus').titel.en]);
  await expect(tile(page)).not.toContainText('Nothing unusual');
  // answered: no dot, still no "!"
  await tile(page).getByRole('button', { name: 'Hardly true' }).click();
  await expect(tile(page).locator('.tct-msg')).toHaveText("Thanks! That's enough for today.");
  await expect(dot(page)).toBeHidden();
  await expect(mark(page)).toBeHidden();

  const second = await boardWith(browser, 'TCST Alert mixed', [
    ...many('ziele', 2, 4), ...many('ziele', 3, 1),   // 2.2
    ...many('fokus', 2, 3), ...many('fokus', 1, 2),   // 1.6
  ]);
  await expect(mark(second.page)).toBeVisible();
  await tab(second.page).click();
  await expect(tile(second.page).locator('.tct-topic-link')).toHaveText([topicOf('ziele').titel.en, topicOf('fokus').titel.en]);
});

test('enough people, but no topic with 3 answers: not enough answers yet, the bar, not calm (B-180)', async ({ browser }) => {
  const topics = ['austausch', 'entscheiden', 'fokus', 'ziele', 'ownership', 'team', 'beziehungen', 'lernen', 'sicherheit', 'kunde'];
  const { page } = await boardWith(browser, 'TCST Thin', topics.map((topic) => ({ topic, value: 0 })), { locale: 'de-DE' });
  await tab(page).click();
  await expect(tile(page).locator('.tct-state')).toHaveText('Noch zu wenige Antworten, um eine erste Einschätzung abgeben zu können.');
  // 10 persons, 10 topics with 1 answer each: 3 of 9 - the bar, no number shown
  const bar = tile(page).locator('.tct-progress[role="progressbar"]');
  await expect(bar).toHaveAttribute('aria-valuenow', '33');
  await expect(bar).toHaveAttribute('aria-valuemin', '0');
  await expect(bar).toHaveAttribute('aria-valuemax', '100');
  await expect(bar).toHaveAttribute('aria-label', 'Fortschritt bis zur ersten Einschätzung');
  expect(await bar.evaluate(el => el.style.getPropertyValue('--tct-progress'))).toBe('33%');
  await expect(tile(page).locator('.tct-status')).not.toContainText('33');
  await expect(tile(page)).not.toContainText('Keine Auffälligkeiten');
});

test('German topic links on a German interface: no "(de)" (B-180)', async ({ browser }) => {
  const { page } = await boardWith(browser, 'TCST Alert DE', [...many('kunde', 3, 10)], { locale: 'de-DE' });
  await expect(mark(page)).toBeVisible();
  await tab(page).click();
  await expect(tile(page).locator('.tct-alert')).toHaveText('Darauf könntet ihr schauen:');
  await expect(tile(page).locator('.tct-topic')).toHaveText([topicOf('kunde').titel.de]);
  await expect(tile(page).locator('.tct-topic-link')).toHaveAttribute('lang', 'de');
});

test('collecting: one text and the progress bar; the own answer does not yet give an assessment (B-180)', async ({ browser }) => {
  // two persons, nine answers over the last days ("not at all"): one person and one answer missing
  const page0 = await newPlayer(browser, { viewport: DESKTOP });
  const url = await createTeam(page0, 'TCST Collect');
  const t = safe(new URL(url).searchParams.get('t') as string);
  sql(`update pok_teams_tbl set teamcheck_unlocked_at = current_timestamp, teamcheck_on = 1 where id = '${t}'`);
  const [a, b] = [person(t), person(t)];
  await answers(page0.request, t, [
    ...[1, 2, 3, 4, 5].map(d => ({ topic: 'team', value: 0, daysAgo: d, hash: a })),
    ...[1, 2, 3, 4].map(d => ({ topic: 'fokus', value: 0, daysAgo: d, hash: b })),
  ]);
  await joinAsPlayer(page0, url, 'Alice');
  await expect(tile(page0)).toBeVisible();
  await tab(page0).click();
  await expect(tile(page0).locator('.tct-state')).toHaveText('Not enough answers yet for a first assessment.');
  // 2 persons (cap 2/3), two topics with 3 answers or more
  await expect(tile(page0).locator('.tct-progress')).toHaveAttribute('aria-valuenow', '67');
  await expect(tile(page0).locator('.tct-progress')).toHaveAttribute('aria-label', 'Progress to the first assessment');
  await tile(page0).getByRole('button', { name: 'Not true at all' }).click();
  await expect(tile(page0).locator('.tct-msg')).toHaveText("Thanks! That's enough for today.");
  // 3 persons, but only 2 topics with 3 answers: no assessment yet (not "Nothing unusual")
  await expect(tile(page0).locator('.tct-state')).toHaveText('Not enough answers yet for a first assessment.');

  // another board, still collecting
  const other = await newPlayer(browser, { viewport: DESKTOP });
  const url2 = await createTeam(other, 'TCST Collect 2');
  const t2 = safe(new URL(url2).searchParams.get('t') as string);
  sql(`update pok_teams_tbl set teamcheck_unlocked_at = current_timestamp, teamcheck_on = 1 where id = '${t2}'`);
  await answers(other.request, t2, many('team', null, 4));
  await joinAsPlayer(other, url2, 'Bob');
  await tab(other).click();
  await expect(tile(other).locator('.tct-state')).toHaveText('Not enough answers yet for a first assessment.');
  await expect(tile(other).locator('.tct-progress')).toHaveAttribute('aria-valuenow', '0'); // only "makes no sense"
});
