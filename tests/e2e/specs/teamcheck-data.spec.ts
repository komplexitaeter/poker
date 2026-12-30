import { test, expect, APIRequestContext, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join as joinPath } from 'node:path';
import { asUser, gotoStats } from './helpers';

/**
 * B-180 step 1: Team-Check data and unlock 3x3x3 (api/lib_teamcheck.php), no board UI. A board unlocks when a round
 * is stored (New round) and 3 days (Europe/Berlin) each had at least 3 revealed rounds with at least 3 player cards;
 * observers do not count. The days come from SQL: the rounds of "today" are moved back by whole days. dao.php carries
 * teamcheck {unlocked, unlocked_at, on, progress}; the switch teamcheck_on is refused while locked. stats.php (tab
 * Team-Check) unlocks, locks, deletes and generates test answers (_TEAMCHECK_TEST_TOOLS in the test config).
 */

// same credentials as the test config written by tests/e2e/setup.sh
const DB_ARGS = ['-h127.0.0.1', '-upok_e2e', '-ppok_e2e', 'pok_e2e'];

function sql(statement: string): string {
  return execFileSync('mysql', [...DB_ARGS, '-N', '-B', '-e', statement],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function safe(value: string): string {
  expect(value).toMatch(/^[A-Za-z0-9_-]+$/); // safe to put into the SQL below
  return value;
}

type Board = { t: string; players: string[]; observer: string | null };

async function join(request: APIRequestContext, t: string, who: string, type: string): Promise<string> {
  const uid = (await (await request.post('/api/uid.php')).json()).id as string;
  expect((await request.post(`/api/name.php?${new URLSearchParams({ t, name: who, type })}`, asUser(uid))).ok()).toBeTruthy();
  return uid;
}

async function board(request: APIRequestContext, name: string, players: number, observer = false): Promise<Board> {
  const t = safe((await (await request.post(`/api/addteam.php?${new URLSearchParams({ t: name })}`)).json()).id as string);
  const ids: string[] = [];
  for (let i = 0; i < players; i++) ids.push(await join(request, t, `P${i + 1}`, 'player'));
  return { t, players: ids, observer: observer ? await join(request, t, 'Obs', 'observer') : null };
}

/** every player puts down a card (revealed), then "New round" stores the round */
async function round(request: APIRequestContext, b: Board) {
  for (const uid of b.players) {
    const res = await request.post(`/api/setc.php?${new URLSearchParams({ t: b.t, cardkey: 'five001' })}`, asUser(uid));
    expect(res.ok(), await res.text()).toBeTruthy();
  }
  expect((await request.post(`/api/newround.php?${new URLSearchParams({ t: b.t })}`, asUser(b.players[0]))).ok()).toBeTruthy();
}

async function teamcheck(request: APIRequestContext, b: Board) {
  return (await (await request.get(`/api/dao.php?${new URLSearchParams({ t: b.t })}`, asUser(b.players[0]))).json()).teamcheck;
}

/** the rounds stored in the last hour become rounds of $days days ago */
function moveRecentRounds(b: Board, days: number) {
  sql(`update pok_roundstats_tbl set creation_date = timestampadd(day, -${days}, creation_date)
        where team_id = '${b.t}' and creation_date >= timestampadd(hour, -1, current_timestamp)`);
}

test('3x3x3: two days are not enough, the third day unlocks with its third round; the switch only then', async ({ request }) => {
  const b = await board(request, 'TC Unlock', 3);
  const progress = (days: number, rounds: number) =>
    ({ days_done: days, days_needed: 3, rounds_today: rounds, rounds_needed: 3, players_needed: 3 });
  expect(await teamcheck(request, b)).toEqual({ unlocked: false, unlocked_at: null, on: false, rev: null, progress: progress(0, 0) });

  // day 1 (two days ago): three rounds
  for (let i = 0; i < 3; i++) await round(request, b);
  expect((await teamcheck(request, b)).progress).toEqual(progress(1, 3));
  moveRecentRounds(b, 2);
  // day 2 (yesterday): three rounds - two days done, still locked
  for (let i = 0; i < 3; i++) await round(request, b);
  expect(await teamcheck(request, b)).toMatchObject({ unlocked: false, progress: progress(2, 3) });
  moveRecentRounds(b, 1);

  // today: two rounds are not enough; a round without every card down (not revealed) does not count
  for (let i = 0; i < 2; i++) await round(request, b);
  const res = await request.post(`/api/setc.php?${new URLSearchParams({ t: b.t, cardkey: 'five001' })}`, asUser(b.players[0]));
  expect(res.ok()).toBeTruthy();
  expect((await request.post(`/api/newround.php?${new URLSearchParams({ t: b.t })}`, asUser(b.players[0]))).ok()).toBeTruthy();
  expect(await teamcheck(request, b)).toEqual({ unlocked: false, unlocked_at: null, on: false, rev: null, progress: progress(2, 2) });

  // the switch is refused while locked
  const locked = await request.post(`/api/update_team.php?${new URLSearchParams({ t: b.t, teamcheck_on: '0' })}`, asUser(b.players[0]));
  expect(locked.status()).toBe(409);
  expect(await locked.json()).toMatchObject({ error: 'teamcheck_locked' });

  // the third round of today unlocks (with the New round), for good
  await round(request, b);
  const open = await teamcheck(request, b);
  expect(open).toMatchObject({ unlocked: true, on: true, rev: 0, progress: progress(3, 0) });
  expect(open.unlocked_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  await round(request, b);
  expect((await teamcheck(request, b)).unlocked_at).toBe(open.unlocked_at);

  // now the team switch works (and only exactly 0/1)
  expect((await request.post(`/api/update_team.php?${new URLSearchParams({ t: b.t, teamcheck_on: '0' })}`, asUser(b.players[0]))).status()).toBe(200);
  expect((await teamcheck(request, b)).on).toBe(false);
  expect((await request.post(`/api/update_team.php?${new URLSearchParams({ t: b.t, teamcheck_on: 'yes' })}`, asUser(b.players[0]))).status()).toBe(200);
  expect((await teamcheck(request, b)).on).toBe(false);
  expect((await request.post(`/api/update_team.php?${new URLSearchParams({ t: b.t, teamcheck_on: '1' })}`, asUser(b.players[0]))).status()).toBe(200);
  expect((await teamcheck(request, b)).on).toBe(true);
  expect(sql(`select teamcheck_on from pok_teams_tbl where id = '${b.t}'`)).toBe('1');
});

test('3x3x3: rounds before the count-from day do not count (setup: 100 days ago); an old stored progress is computed again', async ({ request }) => {
  const b = await board(request, 'TC Count from', 3);
  // three full days, but 130, 120 and 105 days ago: before the count-from day
  for (const back of [130, 120, 105]) {
    for (let i = 0; i < 3; i++) await round(request, b);
    moveRecentRounds(b, back);
  }
  // the stored progress still has the rounds as "today" (moved by SQL afterwards): compute it from the rounds
  sql(`update pok_teams_tbl set teamcheck_progress = null where id = '${b.t}'`);
  expect(await teamcheck(request, b)).toMatchObject({ unlocked: false, progress: { days_done: 0, rounds_today: 0 } });
  // two days after the count-from day count
  for (const back of [5, 0]) {
    for (let i = 0; i < 3; i++) await round(request, b);
    if (back > 0) moveRecentRounds(b, back);
  }
  expect(await teamcheck(request, b)).toMatchObject({ unlocked: false, progress: { days_done: 2, rounds_today: 3 } });

  // a progress stored with an older rule (no "f", or the count-from day without the rule version of "no window"):
  // computed again on the pull
  const today = JSON.parse(sql(`select teamcheck_progress from pok_teams_tbl where id = '${b.t}'`)).day as string;
  sql(`update pok_teams_tbl set teamcheck_progress = '{"day":"${safe(today)}","rounds":3,"days":5}' where id = '${b.t}'`);
  expect(await teamcheck(request, b)).toMatchObject({ unlocked: false, progress: { days_done: 2, rounds_today: 3 } });
  const stored = JSON.parse(sql(`select teamcheck_progress from pok_teams_tbl where id = '${b.t}'`));
  expect(stored).toMatchObject({ days: 2, f: expect.stringMatching(/^\d{4}-\d\d-\d\dr2$/) });
  sql(`update pok_teams_tbl set teamcheck_progress = '{"day":"${safe(today)}","rounds":3,"days":0,"f":"${safe(stored.f.slice(0, 10))}"}' where id = '${b.t}'`);
  expect(await teamcheck(request, b)).toMatchObject({ unlocked: false, progress: { days_done: 2, rounds_today: 3 } });
  // a round that does not count also recomputes an old progress (and does not unlock with it)
  sql(`update pok_teams_tbl set teamcheck_progress = '{"day":"${safe(today)}","rounds":3,"days":5}' where id = '${b.t}'`);
  expect((await request.post(`/api/newround.php?${new URLSearchParams({ t: b.t })}`, asUser(b.players[0]))).ok()).toBeTruthy();
  expect(JSON.parse(sql(`select teamcheck_progress from pok_teams_tbl where id = '${b.t}'`))).toMatchObject({ days: 2 });
  expect((await teamcheck(request, b)).unlocked).toBe(false);
});

test('3x3x3: no window - days older than 60 days (after the count-from day) still count and unlock', async ({ request }) => {
  const b = await board(request, 'TC No window', 3);
  // two full days 95 and 61 days ago (after the count-from day, 100 days ago)
  for (const back of [95, 61]) {
    for (let i = 0; i < 3; i++) await round(request, b);
    moveRecentRounds(b, back);
  }
  sql(`update pok_teams_tbl set teamcheck_progress = null where id = '${b.t}'`); // the stored one has them as "today"
  expect(await teamcheck(request, b)).toMatchObject({ unlocked: false, progress: { days_done: 2, rounds_today: 0 } });
  // today: with a 60-day window the old days would be gone; without, the third round of today unlocks
  for (let i = 0; i < 2; i++) await round(request, b);
  expect(await teamcheck(request, b)).toMatchObject({ unlocked: false, progress: { days_done: 2, rounds_today: 2 } });
  await round(request, b);
  expect(await teamcheck(request, b)).toMatchObject({ unlocked: true, on: true });
});

test('3x3x3: observers do not count - two players and an observer never make a counting round', async ({ request }) => {
  const b = await board(request, 'TC Observer', 2, true);
  for (let i = 0; i < 3; i++) await round(request, b);
  expect((await teamcheck(request, b)).progress).toMatchObject({ days_done: 0, rounds_today: 0 });
  // a third player: the same rounds count
  const c = { ...b, players: [...b.players, await join(request, b.t, 'P3', 'player')] };
  await round(request, c);
  expect((await teamcheck(request, c)).progress).toMatchObject({ days_done: 0, rounds_today: 1 });
  // a locked team without stored progress (e.g. right after the deploy) computes it once in dao.php
  sql(`update pok_teams_tbl set teamcheck_progress = null where id = '${b.t}'`);
  expect((await teamcheck(request, c)).progress).toMatchObject({ days_done: 0, rounds_today: 1 });
  expect(sql(`select teamcheck_progress is not null from pok_teams_tbl where id = '${b.t}'`)).toBe('1');
});

test('locked again in stats.php: dao.php never unlocks, the next counting New round does', async ({ page, request }) => {
  const b = await board(request, 'TC Relock', 3);
  for (const back of [2, 1, 0]) {
    for (let i = 0; i < 3; i++) await round(request, b);
    if (back > 0) moveRecentRounds(b, back);
  }
  expect((await teamcheck(request, b)).unlocked).toBe(true);

  await gotoStats(page, '/stats.php?tab=teamcheck');
  const section = page.locator('section.teamcheck');
  await section.locator('input[name=team]').fill(b.t);
  await section.getByRole('button', { name: 'Choose' }).click();
  await section.getByRole('button', { name: 'Lock again' }).click();
  await expect(page.locator('#tc_msg')).toHaveText('Locked again (until the next counting round of the board).');
  await expect(page.locator('[data-tc="unlocked"]')).toHaveText('locked');

  // pulls compute and store the progress (rule met), but stay locked
  for (let i = 0; i < 2; i++) {
    expect(await teamcheck(request, b)).toMatchObject({ unlocked: false, on: false, progress: { days_done: 3, rounds_today: 3 } });
  }
  expect(sql(`select teamcheck_unlocked_at is null and teamcheck_progress is not null from pok_teams_tbl where id = '${b.t}'`)).toBe('1');
  // a round that does not count (not every card down) keeps it locked
  expect((await request.post(`/api/setc.php?${new URLSearchParams({ t: b.t, cardkey: 'five001' })}`, asUser(b.players[0]))).ok()).toBeTruthy();
  expect((await request.post(`/api/newround.php?${new URLSearchParams({ t: b.t })}`, asUser(b.players[0]))).ok()).toBeTruthy();
  expect((await teamcheck(request, b)).unlocked).toBe(false);
  // the next counting round unlocks again
  await round(request, b);
  expect(await teamcheck(request, b)).toMatchObject({ unlocked: true, on: true });
});

test('stats.php Team-Check: choose a board, unlock, lock again, generate and delete test answers', async ({ page, request }) => {
  const b = await board(request, 'TC Admin', 1);
  await gotoStats(page, '/stats.php?tab=teamcheck');
  const section = page.locator('section.teamcheck');
  await expect(section).toContainText('10 topics, 81 statements');
  await expect(page.locator('#tc_state')).toHaveCount(0);

  // an unknown board: a message, no state
  await section.locator('input[name=team]').fill('no-such-board-aaaaaaaaaaaaaaaa');
  await section.getByRole('button', { name: 'Choose' }).click();
  await expect(page.locator('#tc_msg')).toHaveText('No board with this id.');
  await expect(page.locator('#tc_state')).toHaveCount(0);

  await section.locator('input[name=team]').fill(b.t);
  await section.getByRole('button', { name: 'Choose' }).click();
  await expect(page.locator('#tc_msg')).toHaveText('Board chosen.');
  expect(page.url()).not.toContain(b.t); // the board id never goes into a URL
  await expect(page.locator('[data-tc="unlocked"]')).toHaveText('locked');
  await expect(page.locator('[data-tc="answers"]')).toHaveText('0');
  // only the readable prefix of the board id, nothing of its random part
  const label = await page.locator('#tc_state dd').first().textContent();
  expect(label).toMatch(/…$/);
  expect(b.t).toContain(label!.slice(0, -1));
  expect(label!.length - 1).toBeLessThanOrEqual(b.t.lastIndexOf('-') + 1);

  await section.getByRole('button', { name: 'Unlock now' }).click();
  await expect(page.locator('[data-tc="unlocked"]')).not.toHaveText('locked');
  expect(await teamcheck(request, b)).toMatchObject({ unlocked: true, on: true });

  await section.getByRole('button', { name: 'Lock again' }).click();
  await expect(page.locator('[data-tc="unlocked"]')).toHaveText('locked');
  expect(await teamcheck(request, b)).toMatchObject({ unlocked: false, on: false });

  await section.locator('input[name=answers]').fill('12');
  await section.locator('input[name=persons]').fill('3');
  await section.getByRole('button', { name: 'Generate test answers' }).click();
  await expect(page.locator('#tc_msg')).toContainText('test answers generated');
  const answers = Number(await page.locator('[data-tc="answers"]').textContent());
  expect(answers).toBeGreaterThan(0);
  expect(answers).toBeLessThanOrEqual(12);
  expect(Number(await page.locator('[data-tc="persons"]').textContent())).toBeLessThanOrEqual(3);
  // only known statements, values 3..0 or null, the date only
  expect(sql(`select count(1) from pok_teamcheck_answers_tbl where team_id = '${b.t}'
               and statement_id regexp '^[a-z]+-[0-9]+$' and (value is null or value between 0 and 3)`)).toBe(String(answers));

  await section.getByRole('button', { name: 'Delete answers' }).click();
  await expect(page.locator('#tc_msg')).toHaveText(`${answers} answers deleted.`);
  await expect(page.locator('[data-tc="answers"]')).toHaveText('0');
});

const FUNNEL_KEYS = ['started', 'days_1', 'days_2', 'days_3', 'unlocked', 'unlocked_off', 'unlocked_7d',
  'unlocked_answers', 'unlocked_assessed', 'answers_week', 'persons_week'] as const;
type Funnel = Record<typeof FUNNEL_KEYS[number], number>;

/** the unlock funnel of stats.php (tab Team-Check); a missing row (days_3 is only shown when > 0) counts 0 */
async function funnel(page: Page): Promise<Funnel> {
  await page.goto('/stats.php?tab=teamcheck');
  await expect(page.locator('table.tc-funnel')).toBeVisible();
  const out = {} as Funnel;
  for (const key of FUNNEL_KEYS) {
    const cell = page.locator(`[data-tcf="${key}"]`);
    out[key] = (await cell.count()) === 0 ? 0 : Number((await cell.textContent())!.replace(/\s/g, ''));
  }
  return out;
}

test('stats.php Team-Check: unlock funnel - counts only, by the stored progress of real counting rounds', async ({ page, request }) => {
  // started: 1 counting round; 1 day: 3 rounds today; 2 days: 3 rounds yesterday and 3 today
  const started = await board(request, 'TC Funnel S', 3);
  await round(request, started);
  const day1 = await board(request, 'TC Funnel D1', 3);
  for (let i = 0; i < 3; i++) await round(request, day1);
  const day2 = await board(request, 'TC Funnel D2', 3);
  for (const back of [1, 0]) {
    for (let i = 0; i < 3; i++) await round(request, day2);
    if (back > 0) moveRecentRounds(day2, back);
  }
  // unlocked and switched off
  const off = await board(request, 'TC Funnel Off', 1);
  sql(`update pok_teams_tbl set teamcheck_unlocked_at = current_timestamp, teamcheck_on = 0 where id = '${off.t}'`);
  // a board with rounds but none counting (2 players): not in the funnel
  const two = await board(request, 'TC Funnel Two', 2);
  await round(request, two);

  await gotoStats(page, '/stats.php?tab=teamcheck');
  await expect(page.locator('section.teamcheck')).not.toContainText(started.t); // no board ids, only counts

  // the share of one board: the funnel with its state minus the funnel without it (other tests may run at the same
  // time: compare two reads close together and try again if something else moved)
  // only the keys asked for (the answers of the last days move with every answer of any test: left out unless asked)
  const BOARD_KEYS = FUNNEL_KEYS.filter(key => key !== 'answers_week' && key !== 'persons_week');
  const share = async (without: string, back: string, keys: readonly (keyof Funnel)[] = BOARD_KEYS): Promise<Partial<Funnel>> => {
    const pick = (f: Funnel) => Object.fromEntries(keys.map(key => [key, f[key]]));
    let diff: Partial<Funnel> = {};
    await expect(async () => {
      sql(without);
      const a = await funnel(page);
      sql(back);
      const b = await funnel(page);
      diff = {};
      for (const key of keys) if (b[key] !== a[key]) diff[key] = b[key] - a[key];
      // nothing else moved meanwhile: the same two states read again give the same numbers
      sql(without);
      const a2 = await funnel(page);
      sql(back);
      const b2 = await funnel(page);
      expect(pick(a2)).toEqual(pick(a));
      expect(pick(b2)).toEqual(pick(b));
    }).toPass({ timeout: 30_000 });
    return diff;
  };
  const progressOf = (b: Board) => sql(`select teamcheck_progress from pok_teams_tbl where id = '${b.t}'`);
  const toggle = (b: Board) => {
    const json = progressOf(b);
    expect(json).toMatch(/^\{[0-9A-Za-z":,.-]+\}$/); // safe to put back below
    return share(`update pok_teams_tbl set teamcheck_progress = null where id = '${b.t}'`,
                 `update pok_teams_tbl set teamcheck_progress = '${json}' where id = '${b.t}'`);
  };
  expect(await toggle(started)).toEqual({ started: 1 });
  expect(await toggle(day1)).toEqual({ days_1: 1 });
  expect(await toggle(day2)).toEqual({ days_2: 1 });
  expect(await toggle(two)).toEqual({});
  expect(await share(`update pok_teams_tbl set teamcheck_unlocked_at = null where id = '${off.t}'`,
                     `update pok_teams_tbl set teamcheck_unlocked_at = current_timestamp where id = '${off.t}'`))
    .toEqual({ unlocked: 1, unlocked_off: 1, unlocked_7d: 1 });

  // after the unlock: answers (each its own person unless given), straight into the table
  const content = JSON.parse(readFileSync(joinPath(__dirname, '../../../teamcheck.json'), 'utf8'));
  const statementsOf = (topic: string): string[] =>
    content.probleme.find((p: { id: string }) => p.id === topic).aussagen.map((a: { id: string }) => safe(a.id));
  const hash = () => randomBytes(32).toString('hex');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date()); // Berlin, YYYY-MM-DD
  expect(today).toMatch(/^\d{4}-\d\d-\d\d$/);
  const answersSql = (b: Board, list: { topic: string; value: number | null; daysAgo?: number; person?: string }[]) => {
    const used: Record<string, number> = {};
    const rows = list.map(a => {
      const ids = statementsOf(a.topic);
      const id = ids[(used[a.topic] = (used[a.topic] ?? -1) + 1) % ids.length];
      return `('${b.t}', date_sub('${today}', interval ${a.daysAgo ?? 0} day), '${a.person ?? hash()}', '${id}', ${a.value ?? 'null'})`;
    });
    return `insert into pok_teamcheck_answers_tbl (team_id, answer_date, person_hash, statement_id, value) values ${rows.join(',')}`;
  };
  const insertAnswers = (b: Board, list: Parameters<typeof answersSql>[1]) => sql(answersSql(b, list));
  const unlockToggle = (b: Board) => share(`update pok_teams_tbl set teamcheck_unlocked_at = null where id = '${b.t}'`,
    `update pok_teams_tbl set teamcheck_unlocked_at = current_timestamp where id = '${b.t}'`);
  const unlocked = async (name: string) => {
    const b = await board(request, name, 1);
    sql(`update pok_teams_tbl set teamcheck_unlocked_at = current_timestamp, teamcheck_on = 1 where id = '${b.t}'`);
    return b;
  };
  const many = (topic: string, value: number | null, n: number, daysAgo = 10) =>
    Array.from({ length: n }, () => ({ topic, value, daysAgo }));

  // enough: 9 persons, 3 topics with 3 answers with a value each (old answers: not in the last days)
  const enough = await unlocked('TC Funnel Enough');
  insertAnswers(enough, [...many('ziele', 2, 3), ...many('fokus', 1, 3), ...many('team', 0, 3)]);
  expect(await unlockToggle(enough)).toEqual({ unlocked: 1, unlocked_7d: 1, unlocked_answers: 1, unlocked_assessed: 1 });
  // not enough: 2 topics with values, the third only "makes no sense" - answers, no first assessment
  const thin = await unlocked('TC Funnel Thin');
  insertAnswers(thin, [...many('ziele', 2, 3), ...many('fokus', 1, 3), ...many('team', null, 3)]);
  expect(await unlockToggle(thin)).toEqual({ unlocked: 1, unlocked_7d: 1, unlocked_answers: 1 });
  // not enough: 3 topics, but only 2 persons
  const pair = await unlocked('TC Funnel Pair');
  const [p1, p2] = [hash(), hash()];
  insertAnswers(pair, ['ziele', 'fokus', 'team'].flatMap(topic => [0, 1, 2].map(day =>
    ({ topic, value: 3, daysAgo: 10 + day + (topic === 'ziele' ? 0 : topic === 'fokus' ? 3 : 6), person: day % 2 ? p2 : p1 }))));
  expect(await unlockToggle(pair)).toEqual({ unlocked: 1, unlocked_7d: 1, unlocked_answers: 1 });

  // the last days, all boards (locked ones too): 3 answers of 2 persons today and 6 days ago; 7 days ago is out
  const recent = await board(request, 'TC Funnel Week', 1);
  const [r1, r2] = [hash(), hash()];
  const week = [
    { topic: 'ziele', value: 2, daysAgo: 0, person: r1 }, { topic: 'ziele', value: 1, daysAgo: 0, person: r2 },
    { topic: 'fokus', value: null, daysAgo: 6, person: r1 }, { topic: 'team', value: 3, daysAgo: 7, person: r2 },
  ];
  expect(await share(`delete from pok_teamcheck_answers_tbl where team_id = '${recent.t}'`, answersSql(recent, week), FUNNEL_KEYS))
    .toEqual({ answers_week: 3, persons_week: 2 });
  await expect(page.locator('section.teamcheck')).not.toContainText(recent.t);
});
