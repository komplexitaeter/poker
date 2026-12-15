import { test, expect, APIRequestContext } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { asUser } from './helpers';

/**
 * B-180 step 3: the statement of the day (api/teamcheck_today.php) and the answer (api/teamcheck_answer.php).
 * Pseudonymous: no X-Poker-User, the person is person_hash = SHA-256 hex of a browser secret and the team. Only on an
 * unlocked board with the switch on; one answer per board, day and person; statements never answered in the team
 * first, stable per person and day.
 */

const DB_ARGS = ['-h127.0.0.1', '-upok_e2e', '-ppok_e2e', 'pok_e2e'];

function sql(statement: string): string {
  return execFileSync('mysql', [...DB_ARGS, '-N', '-B', '-e', statement],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function safe(value: string): string {
  expect(value).toMatch(/^[A-Za-z0-9_-]+$/); // safe to put into the SQL below
  return value;
}

/** what the browser will do: a random secret (kept in localStorage), the hash of secret and team */
function person(t: string): string {
  return createHash('sha256').update(randomBytes(32).toString('hex') + t).digest('hex');
}

async function newBoard(request: APIRequestContext, name: string, unlocked = true): Promise<string> {
  const t = safe((await (await request.post(`/api/addteam.php?${new URLSearchParams({ t: name })}`)).json()).id as string);
  if (unlocked) sql(`update pok_teams_tbl set teamcheck_unlocked_at = current_timestamp where id = '${t}'`);
  return t;
}

const today = (request: APIRequestContext, t: string, h: string, lang = 'en', headers?: Record<string, string>) =>
  request.post(`/api/teamcheck_today.php?${new URLSearchParams({ t })}`, { form: { h, lang }, headers });

const answer = (request: APIRequestContext, t: string, h: string, statement_id: string, value: string) =>
  request.post(`/api/teamcheck_answer.php?${new URLSearchParams({ t })}`, { form: { h, statement_id, value } });

test('locked board or switch off: 409 for the statement and the answer', async ({ request }) => {
  const t = await newBoard(request, 'TCA Locked', false);
  const h = person(t);
  let res = await today(request, t, h);
  expect(res.status()).toBe(409);
  expect(await res.json()).toEqual({ error: 'teamcheck_locked' });
  res = await answer(request, t, h, 'ziele-01', '2');
  expect(res.status()).toBe(409);
  expect(await res.json()).toEqual({ error: 'teamcheck_locked' });

  sql(`update pok_teams_tbl set teamcheck_unlocked_at = current_timestamp, teamcheck_on = 0 where id = '${t}'`);
  res = await today(request, t, h);
  expect(res.status()).toBe(409);
  expect(await res.json()).toEqual({ error: 'teamcheck_off' });
  expect((await answer(request, t, h, 'ziele-01', '2')).status()).toBe(409);
  expect(sql(`select count(1) from pok_teamcheck_answers_tbl where team_id = '${t}'`)).toBe('0');

  // unknown board 403, GET 405
  expect((await today(request, 'no-such-board-xxxxxxxx', h)).status()).toBe(403);
  expect((await request.get(`/api/teamcheck_today.php?${new URLSearchParams({ t })}`)).status()).toBe(405);
});

test('a statement for today, stable on reload; one answer per day; works without X-Poker-User (a sent one is ignored)', async ({ request }) => {
  const t = await newBoard(request, 'TCA Answer');
  const h = person(t);
  const first = await today(request, t, h);
  expect(first.status()).toBe(200);
  const body = await first.json();
  expect(body).toMatchObject({ answered_today: false, statement: { lang: 'en', topic: { lang: 'en' } } });
  // the same statement in German for lang=de (teamcheck.json has both; an empty "en" falls back to German)
  const de = await (await today(request, t, h, 'de')).json();
  expect(de).toMatchObject({ answered_today: false, statement: { id: body.statement.id, lang: 'de', topic: { lang: 'de' } } });
  expect(de.statement.text).not.toBe(body.statement.text);
  expect(body.date).toMatch(/^\d{4}-\d\d-\d\d$/);
  expect(body.statement.id).toMatch(/^[a-z]+-\d+$/);
  expect(body.statement.text.length).toBeGreaterThan(5);
  expect(body.statement.topic.title.length).toBeGreaterThan(2);
  // reload (and a UID header sent by mistake changes nothing)
  expect((await (await today(request, t, h)).json()).statement.id).toBe(body.statement.id);
  const uid = (await (await request.post('/api/uid.php')).json()).id as string;
  expect((await (await today(request, t, h, 'de', asUser(uid).headers)).json()).statement.id).toBe(body.statement.id);

  const res = await answer(request, t, h, body.statement.id, '2');
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ ok: true, date: body.date });
  expect(await (await today(request, t, h)).json()).toMatchObject({ date: body.date, answered_today: true });
  expect(await (await today(request, t, h)).json()).not.toHaveProperty('statement');
  // stored: board, day, hash, statement, value - nothing else
  expect(sql(`select concat_ws(',', answer_date, person_hash, statement_id, value) from pok_teamcheck_answers_tbl where team_id = '${t}'`))
    .toBe(`${body.date},${h},${body.statement.id},2`);

  // a second answer the same day (also to another statement, also "makes no sense"): 409
  let again = await answer(request, t, h, body.statement.id, '3');
  expect(again.status()).toBe(409);
  expect(await again.json()).toEqual({ error: 'already_answered' });
  again = await answer(request, t, h, body.statement.id === 'ziele-01' ? 'ziele-02' : 'ziele-01', 'null');
  expect(again.status()).toBe(409);

  // another person: "makes no sense" is stored as null
  const h2 = person(t);
  const other = (await (await today(request, t, h2)).json()).statement.id as string;
  expect((await answer(request, t, h2, other, 'null')).status()).toBe(200);
  expect(sql(`select value is null from pok_teamcheck_answers_tbl where team_id = '${t}' and person_hash = '${h2}'`)).toBe('1');
});

test('never answered statements first; persons spread over different statements', async ({ request }) => {
  const t = await newBoard(request, 'TCA Pick');
  const ids = JSON.parse(execFileSync('php', ['-r',
    'echo json_encode(array_merge(...array_map(fn($p) => array_column($p["aussagen"], "id"), json_decode(file_get_contents($argv[1]), true)["probleme"])));',
    `${__dirname}/../../../teamcheck.json`], { encoding: 'utf8' })) as string[];
  expect(ids.length).toBeGreaterThan(20);
  // every statement but four was answered on an earlier day
  const fresh = ids.slice(-4);
  const values = ids.slice(0, -4).map((id) => `('${t}', date_sub(curdate(), interval 3 day), sha2('${id}', 256), '${safe(id)}', 2)`);
  sql(`insert into pok_teamcheck_answers_tbl (team_id, answer_date, person_hash, statement_id, value) values ${values.join(',')}`);

  const picks: string[] = [];
  for (let i = 0; i < 8; i++) {
    const id = (await (await today(request, t, person(t))).json()).statement.id as string;
    expect(fresh).toContain(id);
    picks.push(id);
  }
  expect(new Set(picks).size).toBeGreaterThan(1); // 8 persons do not all get the same one

  // someone answers one of them today: the others are preferred for everybody who has not answered yet
  const h = person(t);
  const mine = (await (await today(request, t, h)).json()).statement.id as string;
  expect((await answer(request, t, h, mine, '1')).status()).toBe(200);
  for (let i = 0; i < 8; i++) {
    const id = (await (await today(request, t, person(t))).json()).statement.id as string;
    expect(fresh.filter((f) => f !== mine)).toContain(id);
  }
});

test('invalid hash, statement or value: 400; the daily limit per board: 429', async ({ request }) => {
  const t = await newBoard(request, 'TCA Invalid');
  const h = person(t);
  for (const bad of ['', 'abc', h.toUpperCase(), h + '0', h.slice(0, 63) + 'g']) {
    const res = await today(request, t, bad);
    expect(res.status()).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid', param: 'h' });
    expect((await answer(request, t, bad, 'ziele-01', '2')).status()).toBe(400);
  }
  for (const [statement, value, param] of [
    ['ziele-99', '2', 'statement_id'], ['', '2', 'statement_id'], ['<b>', '2', 'statement_id'],
    ['ziele-01', '4', 'value'], ['ziele-01', '-1', 'value'], ['ziele-01', '', 'value'], ['ziele-01', '2.0', 'value'],
    ['ziele-01', 'none', 'value'],
  ]) {
    const res = await answer(request, t, h, statement, value);
    expect(res.status(), `${statement} ${value}`).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid', param });
  }
  expect(sql(`select count(1) from pok_teamcheck_answers_tbl where team_id = '${t}'`)).toBe('0');

  // 200 answers today already (made up): the next one is refused. "Today" is the Berlin date of the server
  const day = (await (await today(request, t, h)).json()).date as string;
  expect(day).toMatch(/^\d{4}-\d\d-\d\d$/);
  sql(`insert into pok_teamcheck_answers_tbl (team_id, answer_date, person_hash, statement_id, value)
       with recursive n (i) as (select 1 union all select i + 1 from n where i < 200)
       select '${t}', '${day}', sha2(concat('p', i), 256), 'ziele-01', 1 from n`);
  const res = await answer(request, t, h, 'ziele-01', '2');
  expect(res.status()).toBe(429);
  expect(await res.json()).toEqual({ error: 'too_many_answers' });
});
