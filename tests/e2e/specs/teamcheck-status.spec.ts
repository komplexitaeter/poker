import { test, expect, APIRequestContext, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asUser, gotoStats } from './helpers';

/**
 * B-180 step 4: status and "who takes part" in api/teamcheck_today.php (api/lib_teamcheck.php teamcheck_status()).
 * collecting until 3 persons and 10 answers (plain counts); a topic from 3 answers with a value, weighted mean
 * (half-life 28 days) >= 2.0 gives "!", at most 3 topics, the strongest first; "makes no sense" (null) counts as an
 * answer but not in the value. Never values in the answer. The answers are written straight into the table.
 */

const DB_ARGS = ['-h127.0.0.1', '-upok_e2e', '-ppok_e2e', 'pok_e2e'];
const content = JSON.parse(readFileSync(join(__dirname, '../../../teamcheck.json'), 'utf8'));
const statementsOf = (topic: string): string[] =>
  content.probleme.find((p: { id: string }) => p.id === topic).aussagen.map((a: { id: string }) => a.id);
const pageOf = (topic: string): string => content.probleme.find((p: { id: string }) => p.id === topic).seite;

function sql(statement: string): string {
  return execFileSync('mysql', [...DB_ARGS, '-N', '-B', '-e', statement],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function safe(value: string): string {
  expect(value).toMatch(/^[A-Za-z0-9_-]+$/); // safe to put into the SQL below
  return value;
}

const person = (t: string) => createHash('sha256').update(randomBytes(32).toString('hex') + t).digest('hex');

async function newBoard(request: APIRequestContext, name: string): Promise<string> {
  const t = safe((await (await request.post(`/api/addteam.php?${new URLSearchParams({ t: name })}`)).json()).id as string);
  sql(`update pok_teams_tbl set teamcheck_unlocked_at = current_timestamp where id = '${t}'`);
  return t;
}

async function today(request: APIRequestContext, t: string, lang = 'en') {
  const res = await request.post(`/api/teamcheck_today.php?${new URLSearchParams({ t })}`, { form: { h: person(t), lang } });
  expect(res.status()).toBe(200);
  return res.json();
}

type Answer = { topic: string; value: number | null; daysAgo?: number; hash?: string };

/** answers of the board; every answer of its own person unless a hash is given (one answer per person and day) */
async function answers(request: APIRequestContext, t: string, list: Answer[]) {
  const day = (await today(request, t)).date as string;
  expect(day).toMatch(/^\d{4}-\d\d-\d\d$/);
  const used: Record<string, number> = {};
  const rows = list.map((a) => {
    const ids = statementsOf(a.topic);
    const id = safe(ids[(used[a.topic] = (used[a.topic] ?? -1) + 1) % ids.length]);
    const hash = a.hash ?? person(t);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    return `('${t}', date_sub('${day}', interval ${a.daysAgo ?? 0} day), '${hash}', '${id}', ${a.value === null ? 'null' : a.value})`;
  });
  sql(`insert into pok_teamcheck_answers_tbl (team_id, answer_date, person_hash, statement_id, value) values ${rows.join(',')}`);
}

const many = (topic: string, value: number | null, n: number, daysAgo = 0): Answer[] =>
  Array.from({ length: n }, () => ({ topic, value, daysAgo }));

test('collecting: one state with progress (persons and valued answers of the 3 strongest topics); "makes no sense" not counted', async ({ request }) => {
  const t = await newBoard(request, 'TCS Collect');
  expect((await today(request, t)).status).toEqual({
    state: 'collecting', progress: 0 });

  const [a, b, c] = [person(t), person(t), person(t)];
  await answers(request, t, [0, 1, 2, 3].flatMap((d) => [
    { topic: 'ziele', value: 3, daysAgo: d, hash: a }, { topic: 'fokus', value: null, daysAgo: d, hash: b }]));
  // 2 persons (67), one topic with 3 valued answers counted (3 of 9: 33)
  expect((await today(request, t)).status).toEqual({ state: 'collecting', progress: 33 });

  // a third person with two old answers (200 days, weight ~0): 3 persons, ziele (3.0) is evaluable: alert at once
  await answers(request, t, [{ topic: 'team', value: 0, daysAgo: 200, hash: c }, { topic: 'team', value: 0, daysAgo: 201, hash: c }]);
  const status = (await today(request, t)).status;
  expect(status.state).toBe('alert');
  expect(status).not.toHaveProperty('progress');
});

test('progress: 2, 1, 1 valued answers with 3 persons gives 44; 2 persons cap it at 67 and nothing is shown yet', async ({ request }) => {
  const t = await newBoard(request, 'TCS Progress');
  await answers(request, t, [...many('ziele', 1, 2), ...many('fokus', 1, 1), ...many('team', 1, 1), ...many('kunde', null, 3)]);
  expect((await today(request, t)).status).toEqual({ state: 'collecting', progress: 44 });

  // two persons only: 3 evaluable topics (one would be "!"), but nothing before 3 persons (privacy); 2 of 3 = 67
  const two = await newBoard(request, 'TCS Progress two');
  const [a, b] = [person(two), person(two)];
  await answers(request, two, [
    ...[0, 1, 2].map((d) => ({ topic: 'ziele', value: 3, daysAgo: d, hash: a })),
    ...[3, 4, 5].map((d) => ({ topic: 'fokus', value: 1, daysAgo: d, hash: a })),
    ...[0, 1, 2].map((d) => ({ topic: 'team', value: 1, daysAgo: d, hash: b })),
  ]);
  expect((await today(request, two)).status).toEqual({ state: 'collecting', progress: 67 });
});

test('calm: enough answers, no topic stands out; never values in the answer', async ({ request }) => {
  const t = await newBoard(request, 'TCS Calm');
  await answers(request, t, [...many('ziele', 1, 4), ...many('fokus', 1, 3), ...many('team', 0, 3), ...many('kunde', 3, 2)]);
  const body = await today(request, t);
  expect(body.status).toEqual({ state: 'calm' });
  expect(JSON.stringify(body.status)).not.toMatch(/mean|value|score|points/);
});

test('alert: at most 3 topics, the strongest first; a topic needs 3 answers with a value; titles and links', async ({ request, page }) => {
  const t = await newBoard(request, 'TCS Alert');
  await answers(request, t, [
    ...many('ziele', 3, 3),                                           // 3.0
    ...many('fokus', 3, 3), ...many('fokus', 2, 3),                   // 2.5
    ...many('team', 2, 4), ...many('team', 3, 1),                     // 2.2
    ...many('kunde', 2, 3),                                           // 2.0: meets the threshold, but 4th
    ...many('lernen', 2, 9), ...many('lernen', 1, 1),                 // 1.9: below
    ...many('sicherheit', 3, 2), ...many('sicherheit', null, 4),      // only 2 with a value: not a topic
  ]);
  const status = (await today(request, t)).status;
  expect(status.state).toBe('alert');
  expect(status.topics.map((x: { id: string }) => x.id)).toEqual(['ziele', 'fokus', 'team']);
  const goals = content.probleme.find((p: { id: string }) => p.id === 'ziele');
  expect(status.topics[0]).toEqual({
    id: 'ziele', title: goals.titel.en ?? goals.titel.de, title_lang: goals.titel.en ? 'en' : 'de',
    url: `${pageOf('ziele')}${pageOf('ziele').includes('?') ? '&' : '?'}ref=agile-poker-teamcheck`, url_lang: goals.seite_lang,
  });
  // German: German titles
  expect((await today(request, t, 'de')).status.topics[0]).toMatchObject({ title: goals.titel.de, title_lang: 'de' });

  expect(JSON.stringify(status)).not.toMatch(/mean|value|score|points/);

  // only the admin sees the values of the topics
  await gotoStats(page, '/stats.php?tab=teamcheck');
  const section = page.locator('section.teamcheck');
  await section.locator('input[name=team]').fill(t);
  await section.getByRole('button', { name: 'Choose' }).click();
  await expect(page.locator('[data-tc="state"]')).toHaveText('alert: ziele, fokus, team');
  await expect(page.locator('[data-tc="participation"]')).toHaveText('33 of 33 answered');
  await expect(page.locator('tr[data-tc-topic]')).toHaveCount(6);
  await expect(page.locator('tr[data-tc-topic="fokus"] td').nth(2)).toHaveText('2.50');
  await expect(page.locator('tr[data-tc-topic="fokus"] [data-tc-col="triggers"]')).toHaveText('!');
  await expect(page.locator('tr[data-tc-topic="fokus"] [data-tc-col="shown"]')).toHaveText('shown');
  // 2.0 triggers, but only the 3 strongest are shown
  await expect(page.locator('tr[data-tc-topic="kunde"] td').nth(2)).toHaveText('2.00');
  await expect(page.locator('tr[data-tc-topic="kunde"] [data-tc-col="triggers"]')).toHaveText('!');
  await expect(page.locator('tr[data-tc-topic="kunde"] [data-tc-col="shown"]')).toHaveText('');
  await expect(page.locator('tr[data-tc-topic="lernen"] [data-tc-col="triggers"]')).toHaveText('');
});

test('topics from 1.5 are always shown: alert ("!") once one reaches 2.0, notice for 1.5 to 1.9, calm below 1.5', async ({ request }) => {
  const t = await newBoard(request, 'TCS Show');
  await answers(request, t, [
    ...many('ziele', 2, 4), ...many('ziele', 3, 1),             // 2.2: triggers
    ...many('fokus', 2, 3), ...many('fokus', 1, 2),             // 1.6: shown with it
    ...many('team', 1, 3), ...many('team', 2, 2),               // 1.4: not shown
  ]);
  const status = (await today(request, t)).status;
  expect(status.state).toBe('alert');
  expect(status.topics.map((x: { id: string }) => x.id)).toEqual(['ziele', 'fokus']);

  // 1.6 to 1.9 only: notice with the topics, the strongest first (Andreas, 2026-12-15)
  const notice = await newBoard(request, 'TCS Show notice');
  await answers(request, notice, [
    ...many('ziele', 2, 4), ...many('ziele', 1, 1),             // 1.8
    ...many('fokus', 2, 3), ...many('fokus', 1, 2),             // 1.6
    ...many('team', 2, 9), ...many('team', 1, 1),               // 1.9
  ]);
  const n = (await today(request, notice)).status;
  expect(n.state).toBe('notice');
  expect(n.topics.map((x: { id: string }) => x.id)).toEqual(['team', 'ziele', 'fokus']);
  expect(JSON.stringify(n)).not.toMatch(/mean|value|score|points/);

  // below 1.5 only: calm, no topics
  const calm = await newBoard(request, 'TCS Show calm');
  await answers(request, calm, [
    ...many('ziele', 1, 3), ...many('ziele', 2, 2),             // 1.4
    ...many('fokus', 1, 5),                                     // 1.0
    ...many('team', 0, 3),                                      // 0.0: the third evaluable topic
  ]);
  expect((await today(request, calm)).status).toEqual({ state: 'calm' });
});

test('calm only from 3 evaluable topics: 10 answers spread thin stay collecting; a topic from 1.5 shows right away', async ({ request }) => {
  const t = await newBoard(request, 'TCS Thin');
  // 10 answers of 10 persons over 8 topics, none with 3 answers
  const thin = ['austausch', 'entscheiden', 'fokus', 'ziele', 'ownership', 'team', 'beziehungen', 'lernen'];
  await answers(request, t, [...thin.map((topic) => ({ topic, value: 1 })), { topic: 'team', value: 1 }, { topic: 'ziele', value: 0 }]);
  expect((await today(request, t)).status).toEqual({
    state: 'collecting', progress: 56 });  // 2 + 2 + 1 of 9
  // "makes no sense" does not make a topic evaluable
  await answers(request, t, many('team', null, 2));
  expect((await today(request, t)).status).toEqual({ state: 'collecting', progress: 56 });
  // two evaluable calm topics: one still missing
  await answers(request, t, [...many('team', 0, 1), ...many('ziele', 1, 1)]);
  expect((await today(request, t)).status).toEqual({ state: 'collecting', progress: 78 });  // 3 + 3 + 1 of 9
  // the third: calm
  await answers(request, t, many('lernen', 1, 2));
  expect((await today(request, t)).status).toEqual({ state: 'calm' });

  // one evaluable topic from 1.5 is shown at once, even with fewer than 3 evaluable topics
  const n = await newBoard(request, 'TCS Thin notice');
  await answers(request, n, [...many('kunde', 2, 2), ...many('kunde', 1, 1), ...many('austausch', 0, 2), ...many('team', 0, 2), ...many('ziele', 0, 2), ...many('fokus', 0, 1)]);
  const status = (await today(request, n)).status;
  expect(status.state).toBe('notice');
  expect(status.topics.map((x: { id: string }) => x.id)).toEqual(['kunde']);
  expect(status).not.toHaveProperty('progress');
});

test('"makes no sense" is not in the value; old answers weigh less (half-life 28 days)', async ({ request }) => {
  const t = await newBoard(request, 'TCS Null');
  await answers(request, t, [
    ...many('ziele', 3, 3), ...many('ziele', null, 6),       // 3 values of 3, the nulls do not pull it down: alert
    ...many('fokus', 1, 3), ...many('fokus', null, 3),       // 1.0: calm
    ...many('team', 3, 3), ...many('team', 0, 3, 140),       // recent 3, old 0 (weight 1/32): alert
    ...many('kunde', 0, 3), ...many('kunde', 3, 3, 140),     // recent 0, old 3: no
  ]);
  const status = (await today(request, t)).status;
  expect(status.topics.map((x: { id: string }) => x.id)).toEqual(['ziele', 'team']);
});

/** stats.php, tab Team-Check: the line "This week" of the board ("who takes part", only for the admin) */
async function adminParticipation(page: Page, t: string): Promise<string> {
  await gotoStats(page, '/stats.php?tab=teamcheck');
  const section = page.locator('section.teamcheck');
  await section.locator('input[name=team]').fill(t);
  await section.getByRole('button', { name: 'Choose' }).click();
  await expect(page.locator('#tc_msg')).toHaveText('Board chosen.');
  return (await page.locator('[data-tc="participation"]').textContent()) ?? '';
}

test('participation only in the admin: different persons this week, people at the board in the last 7 days (at least the answering ones); never in the board answer', async ({ request, page }) => {
  const t = await newBoard(request, 'TCS People');
  for (const [name, type] of [['Ann', 'player'], ['Bob', 'player'], ['Obs', 'observer'], ['Old', 'player']]) {
    const uid = (await (await request.post('/api/uid.php')).json()).id as string;
    expect((await request.post(`/api/name.php?${new URLSearchParams({ t, name, type })}`, asUser(uid))).ok()).toBeTruthy();
  }
  sql(`update pok_players_tbl set last_callback_time = timestampadd(day, -8, current_timestamp) where team_id = '${t}' and name = 'Old'`);
  const a = person(t);
  await answers(request, t, [
    { topic: 'ziele', value: 1, daysAgo: 0, hash: a }, { topic: 'ziele', value: 1, daysAgo: 3, hash: a },
    { topic: 'fokus', value: 2, daysAgo: 6 }, { topic: 'team', value: 2, daysAgo: 7 }, { topic: 'team', value: 2, daysAgo: 20 },
  ]);
  const body = await today(request, t);
  expect(body.status).not.toHaveProperty('participation'); // Andreas, 2026-12-15: not on the board
  expect(JSON.stringify(body)).not.toMatch(/participation|answered_week|active_week/);
  expect(await adminParticipation(page, t)).toBe('2 of 3 answered');

  // more answering persons than people seen at the board (hashes and players cannot be matched): active follows
  await answers(request, t, many('kunde', 2, 4, 1));
  expect(await adminParticipation(page, t)).toBe('6 of 6 answered');
  expect((await today(request, t)).status).not.toHaveProperty('participation');
});
