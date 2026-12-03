import { test, expect, APIRequestContext } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { asUser } from './helpers';

/**
 * B-144: the animals (example set "Animals (Example)") with the values of the method, the setup "animals" for new
 * teams (api/addteam.php setup=animals, index.php?tool=...&preset=Animals) and the update of unchanged existing sets
 * (block "B-144 animals values" in db_schema_pok_inc.sql).
 */

const REPO = join(__dirname, '..', '..', '..');
const DB_ARGS = ['-h127.0.0.1', '-upok_e2e', '-ppok_e2e', 'pok_e2e'];

function sql(statement: string): string {
  return execFileSync('mysql', [...DB_ARGS, '--default-character-set=utf8mb4', '-N', '-B', '-r', '-e', statement],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const NEW_VALUES = [0, 0.5, 1, 3, 999998, 999999];

async function newMember(request: APIRequestContext, t: string, name: string) {
  const uid = (await (await request.post('/api/uid.php')).json()).id as string;
  expect((await request.post(`/api/name.php?${new URLSearchParams({ t, name, type: 'player' })}`, asUser(uid))).ok()).toBeTruthy();
  return uid;
}

async function dao(request: APIRequestContext, t: string, uid: string) {
  return (await request.get(`/api/dao.php?t=${encodeURIComponent(t)}`, asUser(uid))).json();
}

test('addteam.php setup=animals: the example set at once, active as the deck; unknown setups make a normal team', async ({ request }) => {
  const created = await request.post('/api/addteam.php?t=Zoo&setup=Animals');
  const t = (await created.json()).id as string;
  expect(t).toMatch(/^[a-z0-9-]+$/);
  // before any load: the set exists already and is the deck
  expect(sql(`select concat(example_set_given, ':', deck_id = concat('c-', (select id from pok_custom_sets_tbl
                where team_id = '${t}' and name = 'Animals (Example)'))) from pok_teams_tbl where id = '${t}'`)).toBe('1:1');
  const uid = await newMember(request, t, 'Anna');
  const d = await dao(request, t, uid);
  expect(d.custom_sets).toHaveLength(1); // not a second one lazily
  expect(d.custom_sets[0].example).toBe(true);
  expect(d.deck.id).toBe(d.custom_sets[0].deck_id);
  expect(d.needs_setup).toBeFalsy();
  expect(d.custom_sets[0].cards.map((c: { numeric_value: number }) => c.numeric_value)).toEqual(NEW_VALUES);
  expect(d.deck.cards).toEqual(d.custom_sets[0].cards.map((c: { card_key: string }) => c.card_key));

  const plain = (await (await request.post('/api/addteam.php?t=Zoo&setup=unicorns')).json()).id as string;
  const other = await newMember(request, plain, 'Ben');
  const pd = await dao(request, plain, other);
  expect(pd.deck.id).toBe('fib-classic');
  expect(pd.custom_sets).toHaveLength(1); // the example set lazily, as before, not in use
  expect(pd.custom_sets[0].example).toBe(true);
  // renamed it stays the example set; a copy or an own set is none
  sql(`update pok_custom_sets_tbl set name = 'Our animals' where team_id = '${plain}'`);
  expect((await dao(request, plain, other)).custom_sets[0]).toMatchObject({ name: 'Our animals', example: true });
});

test('old tool link: index.php?tool=...&preset=Animals makes the same setup; other presets as before', async ({ request }) => {
  for (const preset of ['Animals', 'animals']) {
    const res = await request.get(`/index.php?${new URLSearchParams({ tool: 'poker', team: 'Safari', text: 'Note', preset })}`,
      { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    const t = new URL(res.headers()['location']).searchParams.get('t') as string;
    const uid = await newMember(request, t, 'Cleo');
    const d = await dao(request, t, uid);
    expect(d.deck.id).toBe(d.custom_sets[0].deck_id);
    expect(d.topic).toBe('Note');
  }
  const res = await request.get(`/index.php?${new URLSearchParams({ tool: 'poker', team: 'Plain', preset: 'xyz' })}`,
    { maxRedirects: 0 });
  const t = new URL(res.headers()['location']).searchParams.get('t') as string;
  expect(sql(`select deck_id from pok_teams_tbl where id = '${t}'`)).toBe('fib-classic');
});

test('the highest animal is the proposal: dog and elephant suggest the elephant', async ({ request }) => {
  const t = (await (await request.post('/api/addteam.php?t=Herd&setup=animals')).json()).id as string;
  const a = await newMember(request, t, 'Anna');
  const b = await newMember(request, t, 'Ben');
  const cards = (await dao(request, t, a)).custom_sets[0].cards as { card_key: string; heading: string }[];
  const key = (name: string) => cards.find(c => c.heading === name)!.card_key;
  expect((await request.post(`/api/setc.php?t=${t}&cardkey=${key('Dog')}`, asUser(a))).ok()).toBeTruthy();
  expect((await request.post(`/api/setc.php?t=${t}&cardkey=${key('Elephant')}`, asUser(b))).ok()).toBeTruthy();
  const board = await (await request.get('/api/v1/board', { headers: { 'X-Poker-User': a, 'X-Poker-Team': t } })).json();
  expect(board.round.state).toBe('revealed');
  expect(board.round.result.suggestion).toBe('🐘');
});

test('update block: unchanged old example sets get the new values (keys stay), changed sets are never touched', async ({ request }) => {
  const old = (await (await request.post('/api/addteam.php?t=Old&setup=animals')).json()).id as string;
  const changed = (await (await request.post('/api/addteam.php?t=Changed&setup=animals')).json()).id as string;
  for (const t of [old, changed]) {
    expect(t).toMatch(/^[a-z0-9-]+$/); // safe for the SQL below
    // as shipped before B-144: values 1, 2, 3, 5, 8, 13, no descriptions
    sql(`update pok_custom_cards_tbl c join pok_custom_sets_tbl s on s.id = c.set_id
            set c.numeric_value = elt(c.position + 1, 1, 2, 3, 5, 8, 13), c.description = null
          where s.team_id = '${t}'`);
  }
  sql(`update pok_custom_cards_tbl c join pok_custom_sets_tbl s on s.id = c.set_id
          set c.heading = 'Doggy' where s.team_id = '${changed}' and c.position = 2`);
  const keys = (t: string) => sql(`select group_concat(c.card_key order by c.position) from pok_custom_cards_tbl c
                                     join pok_custom_sets_tbl s on s.id = c.set_id where s.team_id = '${t}'`);
  const values = (t: string) => sql(`select group_concat(c.numeric_value order by c.position) from pok_custom_cards_tbl c
                                       join pok_custom_sets_tbl s on s.id = c.set_id where s.team_id = '${t}'`);
  const keysBefore = keys(old);
  const revBefore = Number(sql(`select deck_rev from pok_teams_tbl where id = '${old}'`));

  const run = () => execFileSync('bash', ['-c',
    `sed -n '/^\\/\\* B-144 animals values/,/^\\/\\* end B-144 animals values/p' "${REPO}/db_schema_pok_inc.sql"`
    + ` | mysql ${DB_ARGS.join(' ')} --default-character-set=utf8mb4`], { encoding: 'utf8' });
  const out = run();
  expect(out).toContain('unchanged (old values)');
  expect(values(old)).toBe('0.00,0.50,1.00,3.00,999998.00,999999.00');
  expect(keys(old)).toBe(keysBefore);
  expect(sql(`select c.description from pok_custom_cards_tbl c join pok_custom_sets_tbl s on s.id = c.set_id
               where s.team_id = '${old}' and c.position = 5`)).toBe('Far too big – first we need work (spike, mockup, prototype) to find a smaller start.');
  expect(Number(sql(`select deck_rev from pok_teams_tbl where id = '${old}'`))).toBe(revBefore + 1);
  expect(values(changed)).toBe('1.00,2.00,3.00,5.00,8.00,13.00');
  expect(sql(`select count(1) from pok_custom_cards_tbl c join pok_custom_sets_tbl s on s.id = c.set_id
               where s.team_id = '${changed}' and c.description is not null`)).toBe('0');

  // idempotent: a second run changes nothing
  run();
  expect(values(old)).toBe('0.00,0.50,1.00,3.00,999998.00,999999.00');
  expect(Number(sql(`select deck_rev from pok_teams_tbl where id = '${old}'`))).toBe(revBefore + 1);
  expect(values(changed)).toBe('1.00,2.00,3.00,5.00,8.00,13.00');
  // the marker: an old example set (marker 0 like before the column) renamed, with its animals, is marked by the block
  sql(`update pok_custom_sets_tbl set example = 0, name = 'Zoo' where team_id = '${changed}'`);
  run();
  expect(sql(`select example from pok_custom_sets_tbl where team_id = '${changed}'`)).toBe('1');
});
