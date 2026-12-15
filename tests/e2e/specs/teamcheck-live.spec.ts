import { test, expect, Page, Browser } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newPlayer, createTeam, joinAsPlayer, gotoStats } from './helpers';

/**
 * B-180 live status (Andreas, 2026-12-15): dao.php "teamcheck.rev" moves with every change of the board's answers
 * (an answer, "Delete answers" / "Generate test answers" in stats.php); every open board then loads the tile again
 * (teamcheck_tile.js), folded too: the progress bar and the "!" change without a reload. rev is a plain counter, null
 * while locked or switched off.
 */

const DB_ARGS = ['-h127.0.0.1', '-upok_e2e', '-ppok_e2e', 'pok_e2e'];
const DESKTOP = { width: 1280, height: 900 };
const content = JSON.parse(readFileSync(join(__dirname, '../../../teamcheck.json'), 'utf8'));
type Topic = { id: string; aussagen: { id: string }[] };
const topicOf = (id: string): Topic => content.probleme.find((p: Topic) => p.id === id);

function sql(statement: string): string {
  return execFileSync('mysql', [...DB_ARGS, '-N', '-B', '-e', statement],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function safe(value: string): string {
  expect(value).toMatch(/^[A-Za-z0-9_-]+$/); // safe to put into the SQL below
  return value;
}

const person = (seed: string) => createHash('sha256').update(randomBytes(32).toString('hex') + seed).digest('hex');

const tile = (page: Page) => page.locator('#teamcheck_tile');
const tab = (page: Page) => tile(page).locator('.tc-tab');
const mark = (page: Page) => tile(page).locator('.tct-mark');
const bar = (page: Page) => tile(page).locator('.tct-progress');

/** dao.php of the page as the board loads it (its own UID in the header) */
const dao = (page: Page) => page.evaluate(() => apiFetch('./api/dao.php?t=' + encodeURIComponent(t)).then(r => r.json()));
declare function apiFetch(url: string): Promise<Response>;
declare const t: string;

/** two persons of the board answered "ziele" with "fully true" (one of them also yesterday): 2 persons, ziele evaluable */
function twoPersonsOnZiele(board: string, day: string) {
  const [s1, s2] = topicOf('ziele').aussagen.map(s => safe(s.id));
  const x = person('x'), y = person('y');
  sql(`insert into pok_teamcheck_answers_tbl (team_id, answer_date, person_hash, statement_id, value) values
       ('${board}', date_sub('${day}', interval 1 day), '${x}', '${s1}', 3),
       ('${board}', '${day}', '${x}', '${s2}', 3),
       ('${board}', '${day}', '${y}', '${s1}', 3)`);
}

/** an unlocked board with Alice and Bob, each with the tile */
async function unlockedBoard(browser: Browser, name: string) {
  const alice = await newPlayer(browser, { viewport: DESKTOP });
  const url = await createTeam(alice, name);
  const board = safe(new URL(url).searchParams.get('t') as string);
  sql(`update pok_teams_tbl set teamcheck_unlocked_at = current_timestamp, teamcheck_on = 1 where id = '${board}'`);
  const res = await alice.request.post(`/api/teamcheck_today.php?${new URLSearchParams({ t: board })}`,
    { form: { h: person(board), lang: 'en' } });
  expect(res.status()).toBe(200);
  const day = safe((await res.json()).date as string);
  twoPersonsOnZiele(board, day);
  await joinAsPlayer(alice, url, 'Alice');
  const bob = await newPlayer(browser, { viewport: DESKTOP });
  await joinAsPlayer(bob, url, 'Bob');
  await expect(tile(alice)).toBeVisible();
  await expect(tile(bob)).toBeVisible();
  return { alice, bob, board };
}

test('an answer on one board updates the folded tile on the other without a reload (B-180)', async ({ browser }) => {
  const { alice, bob, board } = await unlockedBoard(browser, 'TCL Answer');
  // Bob: folded, collecting (2 persons): the dot, no "!"
  await expect(tile(bob).locator('.tc-main')).toBeHidden();
  await expect(tile(bob).locator('.tct-dot')).toBeVisible();
  await expect(mark(bob)).toBeHidden();
  const before = await dao(bob);
  expect(typeof before.teamcheck.rev).toBe('number');

  // Alice answers in her tile: the third person - ziele (3.0) stands out
  await tab(alice).click();
  await tile(alice).getByRole('button', { name: 'Fully true' }).click();
  await expect(tile(alice)).toContainText("Thanks! That's enough for today.");

  // Bob, still folded and never reloaded: the "!" comes with the pull
  await expect(mark(bob)).toBeVisible();
  await expect(tile(bob).locator('.tc-main')).toBeHidden();
  const after = await dao(bob);
  expect(after.teamcheck.rev).toBe(before.teamcheck.rev + 1); // a plain counter: no who, no what
  expect(Object.keys(after.teamcheck).sort()).toEqual(['on', 'progress', 'rev', 'unlocked', 'unlocked_at']);
  await tab(bob).click();
  await expect(tile(bob).locator('.tct-topic-link')).toHaveCount(1);

  // locked or off: no rev
  sql(`update pok_teams_tbl set teamcheck_on = 0 where id = '${board}'`);
  expect((await dao(bob)).teamcheck.rev).toBeNull();
});

test('unfolded: the bar moves with an answer of another; "Delete answers" in stats.php resets it live (B-180)', async ({ browser }) => {
  const { alice, bob, board } = await unlockedBoard(browser, 'TCL Admin');
  // Bob unfolded: collecting, 2 persons and 3 of 9 answers -> 33
  await tab(bob).click();
  await expect(bar(bob)).toHaveAttribute('aria-valuenow', '33');
  await tab(alice).click();
  await tile(alice).getByRole('button', { name: 'Fully true' }).click();
  // the third person: ziele stands out, the bar gives way to the topic
  await expect(tile(bob).locator('.tct-topic-link')).toHaveCount(1);
  await expect(bar(bob)).toHaveCount(0);
  await expect(mark(bob)).toBeHidden(); // seen right away: Bob has the tile unfolded (no "!" until another topic set)

  const admin = await newPlayer(browser);
  await gotoStats(admin, '/stats.php?tab=teamcheck');
  const section = admin.locator('section.teamcheck');
  await section.locator('input[name=team]').fill(board);
  await section.getByRole('button', { name: 'Choose' }).click();
  await expect(admin.locator('#tc_msg')).toHaveText('Board chosen.');
  await section.getByRole('button', { name: 'Delete answers' }).click();
  await expect(admin.locator('#tc_msg')).toHaveText('4 answers deleted.');

  await expect(mark(bob)).toBeHidden();
  await expect(bar(bob)).toHaveAttribute('aria-valuenow', '0');
  await admin.close();
});
