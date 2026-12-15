import { test, expect, Page, Browser, BrowserContextOptions, Request } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { newPlayer, createTeam, joinAsPlayer, gotoStats, pageReady } from './helpers';

/**
 * B-180 step 3: the Team-Check tile at the left edge, "statement of the day" (teamcheck_tile.js). For players and
 * observers once the board is unlocked and the switch is on; folded the badge symbol with a neutral dot while today's
 * statement is open; open the question, the statement, four answers, "makes no sense" and "Not today". The requests
 * are pseudonymous: plain fetch without X-Poker-User and without cookies. Not in presenter mode. The old teaser
 * (B-178) steps aside; with the review hint (B-177, JAN 15) the tile is on top.
 */

const DB_ARGS = ['-h127.0.0.1', '-upok_e2e', '-ppok_e2e', 'pok_e2e'];
const DESKTOP = { width: 1280, height: 900 };
const BEFORE_REVIEW = '2027-01-10T12:00:00+01:00'; // before the review event of release_notes.json (JAN 15)

function sql(statement: string): string {
  return execFileSync('mysql', [...DB_ARGS, '-N', '-B', '-e', statement],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function safe(value: string): string {
  expect(value).toMatch(/^[A-Za-z0-9_-]+$/); // safe to put into the SQL below
  return value;
}

const tile = (page: Page) => page.locator('#teamcheck_tile');
const tab = (page: Page) => tile(page).locator('.tc-tab');
const dot = (page: Page) => tile(page).locator('.tct-dot');

async function board(browser: Browser, name: string, options: BrowserContextOptions = {}, time?: string) {
  const page = await newPlayer(browser, { viewport: DESKTOP, ...options });
  if (time) await page.clock.setFixedTime(new Date(time));
  const url = await createTeam(page, name);
  return { page, url, t: safe(new URL(url).searchParams.get('t') as string) };
}

async function joinAsObserver(page: Page, name: string) {
  await page.locator('#nameinput').fill(name);
  await page.locator('#become_observer_btn').click();
  await expect(page.locator('#overlay_name_input')).toHaveClass(/hidden/);
}

/** the board is shown and had time to ask the server: a tile now would be wrong */
async function settled(page: Page) {
  await pageReady(page);
  await page.waitForTimeout(800);
}

/** stats.php, tab Team-Check: unlock the board (notifies its open boards) */
async function unlockViaAdmin(browser: Browser, t: string) {
  const page = await newPlayer(browser);
  await gotoStats(page, '/stats.php?tab=teamcheck');
  const section = page.locator('section.teamcheck');
  await section.locator('input[name=team]').fill(t);
  await section.getByRole('button', { name: 'Choose' }).click();
  await expect(page.locator('#tc_msg')).toHaveText('Board chosen.');
  await section.getByRole('button', { name: 'Unlock now' }).click();
  await expect(page.locator('[data-tc="unlocked"]')).not.toHaveText('locked');
  await page.close();
}

const unlockViaSql = (t: string) => sql(`update pok_teams_tbl set teamcheck_unlocked_at = current_timestamp, teamcheck_on = 1 where id = '${t}'`);

/** every request to the pseudonymous endpoints, with its headers */
function watchRequests(page: Page) {
  const seen: { url: string, headers: Record<string, string> }[] = [];
  page.on('request', async (req: Request) => {
    if (/\/api\/teamcheck_(today|answer)\.php/.test(req.url())) seen.push({ url: req.url(), headers: await req.allHeaders() });
  });
  return seen;
}

test('locked or switched off: no tile (B-180)', async ({ browser }) => {
  const { page, url, t } = await board(browser, 'TCT Locked');
  const seen = watchRequests(page);
  await joinAsPlayer(page, url, 'Alice');
  await settled(page);
  await expect(tile(page)).toBeHidden();
  sql(`update pok_teams_tbl set teamcheck_unlocked_at = current_timestamp, teamcheck_on = 0 where id = '${t}'`);
  await page.reload();
  await settled(page);
  await expect(tile(page)).toBeHidden();
  expect(seen).toHaveLength(0); // nothing asked while locked or off
});

test('unlocked via stats.php: tile with dot, statement, answer, thanks; reload: already answered; no UID sent (B-180)', async ({ browser }) => {
  const { page, url, t } = await board(browser, 'TCT Answer');
  const seen = watchRequests(page);
  await joinAsPlayer(page, url, 'Alice');
  await settled(page);
  await expect(tile(page)).toBeHidden();

  const todayRes = page.waitForResponse(r => r.url().includes('/api/teamcheck_today.php'));
  await unlockViaAdmin(browser, t);
  const today = await (await todayRes).json();
  expect(today.answered_today).toBe(false);
  await expect(tile(page)).toBeVisible();
  await expect(tile(page)).toHaveAttribute('lang', 'en');
  await expect(dot(page)).toBeVisible();
  await expect(tab(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(tab(page)).toHaveAttribute('aria-label', 'Open Team-Check (A statement for today)'); // the folded marks in the label

  await tab(page).click();
  await expect(tab(page)).toHaveAttribute('aria-expanded', 'true');
  await expect(tile(page).locator('.tc-q')).toHaveText('How well does this statement fit your team?');
  const statement = tile(page).locator('.tct-statement');
  await expect(statement).toHaveText(today.statement.text);
  await expect(statement).toHaveAttribute('lang', today.statement.lang);
  expect(today.statement.lang).toBe('en'); // English statements from the website (teamcheck.json)
  await expect(tile(page).locator('.tct-answer')).toHaveText(['Fully true', 'Rather true', 'Hardly true', 'Not true at all']);
  await expect(tile(page).locator('.tct-none')).toHaveText('Makes no sense for us');
  await expect(tile(page).locator('.tct-skip')).toHaveText('Not today');
  // the tile is on top of everything else at the left edge
  const b = (await tile(page).boundingBox())!;
  expect(Math.round(b.x)).toBe(0);

  await tile(page).getByRole('button', { name: 'Rather true' }).click();
  await expect(tile(page).locator('.tct-msg')).toHaveText("Thanks! That's enough for today.");
  await expect(dot(page)).toBeHidden();
  expect(sql(`select concat(statement_id, ':', value) from pok_teamcheck_answers_tbl where team_id = '${t}'`))
    .toBe(today.statement.id + ':2');

  await page.reload();
  await expect(tile(page)).toBeVisible();
  await expect(dot(page)).toBeHidden();
  await tab(page).click();
  await expect(tile(page).locator('.tct-msg')).toHaveText('You already answered today.');
  await expect(tile(page).locator('.tct-answer')).toHaveCount(0);

  // pseudonymous: POST, no UID header, no cookies, the hash only in the body
  expect(seen.length).toBeGreaterThanOrEqual(3);
  for (const r of seen) {
    expect(Object.keys(r.headers).map(h => h.toLowerCase())).not.toContain('x-poker-user');
    expect(r.headers['cookie']).toBeUndefined();
    expect(new URL(r.url).searchParams.get('h')).toBeNull();
  }
  // the secret stays the same in this browser (one person)
  expect(await page.evaluate(() => localStorage.getItem('TEAMCHECK_SECRET'))).toMatch(/^[0-9a-f]{64}$/);
});

test('German browser: German texts; "Heute nicht" hides the statement for today, also after a reload; the status stays (B-180)', async ({ browser }) => {
  const { page, url, t } = await board(browser, 'TCT Heute nicht', { locale: 'de-DE' });
  unlockViaSql(t);
  await joinAsPlayer(page, url, 'Anna');
  await expect(tile(page)).toBeVisible();
  await expect(tile(page)).toHaveAttribute('lang', 'de');
  await expect(dot(page)).toBeVisible();
  await tab(page).click();
  await expect(tile(page).locator('.tc-q')).toHaveText('Wie sehr passt dieser Satz zu eurem Team?');
  await expect(tile(page).locator('.tct-statement')).toHaveAttribute('lang', 'de');
  await expect(tile(page).locator('.tct-statement')).not.toBeEmpty();
  await expect(tile(page).locator('.tct-answer')).toHaveText(['trifft voll zu', 'trifft eher zu', 'trifft kaum zu', 'trifft gar nicht zu']);
  await expect(tile(page).locator('.tct-none')).toHaveText('ergibt für uns keinen Sinn');
  // wide enough for "trifft gar nicht zu" on one line (Andreas)
  const longest = (await tile(page).locator('.tct-answer').nth(3).boundingBox())!;
  expect(longest.height).toBeLessThan(36);
  await tile(page).getByRole('button', { name: 'Heute nicht' }).click();
  await expect(tile(page)).toBeVisible();
  await expect(tile(page).locator('.tct-statement')).toHaveCount(0);
  await expect(tile(page).locator('.tct-answer')).toHaveCount(0);
  await expect(tile(page).locator('.tct-state')).toHaveText('Noch zu wenige Antworten, um eine erste Einschätzung abgeben zu können.');
  await expect(tile(page).locator('.tct-progress')).toHaveAttribute('aria-valuenow', '0');
  await expect(dot(page)).toBeHidden();
  await page.reload();
  await expect(tile(page)).toBeVisible();
  await expect(dot(page)).toBeHidden();
  await tab(page).click();
  await expect(tile(page).locator('.tct-state')).toBeVisible();
  await expect(tile(page).locator('.tct-statement')).toHaveCount(0);
  expect(sql(`select count(1) from pok_teamcheck_answers_tbl where team_id = '${t}'`)).toBe('0');
});

test('with the review hint (JAN 15): the tile on top; no old Team-Check teaser (B-180)', async ({ browser }) => {
  // German observer before the review event: both tiles, the Team-Check above the review hint
  const { page, t } = await board(browser, 'TCT Order', { locale: 'de-DE' }, BEFORE_REVIEW);
  unlockViaSql(t);
  await joinAsObserver(page, 'Olga');
  await expect(tile(page)).toBeVisible();
  await expect(page.locator('#review_hint')).toBeVisible();
  const a = (await tile(page).boundingBox())!;
  const r = (await page.locator('#review_hint').boundingBox())!;
  expect(Math.round(a.x)).toBe(0);
  expect(Math.round(r.x)).toBe(0);
  expect(a.y + a.height).toBeLessThanOrEqual(r.y);
  // together still centred
  expect(Math.abs((a.y + r.y + r.height) / 2 - DESKTOP.height / 2)).toBeLessThanOrEqual(2);

  // the old Team-Check teaser (B-178) is gone
  await expect(page.locator('#team_check')).toHaveCount(0);
});

test('presenter mode: no tile (B-180)', async ({ browser }) => {
  const { page, t } = await board(browser, 'TCT Presenter');
  unlockViaSql(t);
  await joinAsObserver(page, 'Olga');
  await expect(tile(page)).toBeVisible();
  await page.locator('#presenter_btn').click();
  await expect(page.locator('html')).toHaveClass(/pk-presenter/);
  await expect(tile(page)).toBeHidden();
  await expect(page.locator('.edge-tiles')).toBeHidden(); // no tiles at the left edge at all, JAN 15 included (Andreas)
});
