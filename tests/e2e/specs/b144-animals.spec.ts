import { test, expect, APIRequestContext } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { asUser } from './helpers';

/**
 * B-144: the animals as the catalog set "Animals" (card_catalog.json) with the values of the method, the setup
 * "animals" for new teams (api/addteam.php setup=animals, index.php?tool=...&preset=Animals: the catalog deck), no
 * example set for new teams, and the update of unchanged existing example sets (block "B-144 animals values").
 */

const REPO = join(__dirname, '..', '..', '..');
const DB_ARGS = ['-h127.0.0.1', '-upok_e2e', '-ppok_e2e', 'pok_e2e'];

function sql(statement: string): string {
  return execFileSync('mysql', [...DB_ARGS, '--default-character-set=utf8mb4', '-N', '-B', '-r', '-e', statement],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function newMember(request: APIRequestContext, t: string, name: string) {
  const uid = (await (await request.post('/api/uid.php')).json()).id as string;
  expect((await request.post(`/api/name.php?${new URLSearchParams({ t, name, type: 'player' })}`, asUser(uid))).ok()).toBeTruthy();
  return uid;
}

async function dao(request: APIRequestContext, t: string, uid: string) {
  return (await request.get(`/api/dao.php?t=${encodeURIComponent(t)}`, asUser(uid))).json();
}

test('addteam.php setup=animals: the catalog set "Animals" is the deck; no example set; unknown setups: normal team', async ({ request }) => {
  const created = await request.post('/api/addteam.php?t=Zoo&setup=Animals');
  const t = (await created.json()).id as string;
  expect(t).toMatch(/^[a-z0-9-]+$/);
  expect(sql(`select concat(deck_id, ':', example_set_given, ':', needs_setup) from pok_teams_tbl where id = '${t}'`))
    .toBe('animals:1:0');
  const uid = await newMember(request, t, 'Anna');
  const d = await dao(request, t, uid);
  expect(d.custom_sets).toEqual([]);
  expect(d.deck).toMatchObject({ id: 'animals', cards: ['ant0001', 'mouse01', 'dog0001', 'horse01', 'eleph01', 'whale01'] });

  const plain = (await (await request.post('/api/addteam.php?t=Zoo&setup=unicorns')).json()).id as string;
  const other = await newMember(request, plain, 'Ben');
  const pd = await dao(request, plain, other);
  expect(pd.deck.id).toBe('fib-classic');
  expect(pd.custom_sets).toEqual([]); // B-144: new teams get no example set
});

test('old tool link: index.php?tool=...&preset=Animals makes the same setup; other presets as before', async ({ request }) => {
  for (const preset of ['Animals', 'animals']) {
    const res = await request.get(`/index.php?${new URLSearchParams({ tool: 'poker', team: 'Safari', text: 'Note', preset })}`,
      { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    const t = new URL(res.headers()['location']).searchParams.get('t') as string;
    const uid = await newMember(request, t, 'Cleo');
    const d = await dao(request, t, uid);
    expect(d.deck.id).toBe('animals');
    expect(d.topic).toBe('Note');
  }
  const res = await request.get(`/index.php?${new URLSearchParams({ tool: 'poker', team: 'Plain', preset: 'xyz' })}`,
    { maxRedirects: 0 });
  const t = new URL(res.headers()['location']).searchParams.get('t') as string;
  expect(sql(`select deck_id from pok_teams_tbl where id = '${t}'`)).toBe('fib-classic');
});

test('the catalog animals: values, texts, the highest animal is the proposal; MCP card_sets shows the how-to link', async ({ request }) => {
  const t = (await (await request.post('/api/addteam.php?t=Herd&setup=animals')).json()).id as string;
  const a = await newMember(request, t, 'Anna');
  const b = await newMember(request, t, 'Ben');
  const headers = { 'X-Poker-User': a, 'X-Poker-Team': t };
  let board = await (await request.get('/api/v1/board', { headers })).json();
  expect(board.deck.name).toBe('Animals');
  expect(board.deck.cards.map((c: { value: string; heading: string; numeric_value: number; symbol: string | null }) =>
    [c.value, c.heading, c.numeric_value, c.symbol])).toEqual([
    ['🐜', 'Ant', 0, null], ['🐁', 'Mouse', 0.5, null], ['🐕', 'Dog', 1, null], ['🐎', 'Horse', 3, null],
    ['🐘', 'Elephant', 999998, null], ['🐋', 'Whale', 999999, null]]);
  expect(board.deck.cards[5].description).toBe('Far too big – first we need work (spike, mockup, prototype) to find a smaller start.');
  expect((await request.post(`/api/setc.php?t=${t}&cardkey=dog0001`, asUser(a))).ok()).toBeTruthy();
  expect((await request.post(`/api/setc.php?t=${t}&cardkey=eleph01`, asUser(b))).ok()).toBeTruthy();
  board = await (await request.get('/api/v1/board', { headers })).json();
  expect(board.round.state).toBe('revealed');
  expect(board.round.result.suggestion).toBe('🐘');

  const rpc = await request.post('/mcp', { headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    data: { jsonrpc: '2.0', id: 1, method: 'tools/call',
            params: { name: 'card_sets', arguments: { action: 'list', team_id: t, uid: a } } } });
  expect(rpc.status(), await rpc.text()).toBe(200);
  const result = (await rpc.json()).result;
  const animals = result.structuredContent.sets.find((s: { id: string }) => s.id === 'animals');
  expect(animals.howto).toEqual({ url: 'https://www.komplexitaeter.de/methode/animal-estimation/', label: 'How the Animals set works', lang: 'de' });
  expect(result.content[0].text).toContain('animals: Animals - ');
  expect(result.content[0].text).toContain('how it works (German): https://www.komplexitaeter.de/methode/animal-estimation/');
  expect(result.structuredContent.sets.find((s: { id: string }) => s.id === 'tshirt').howto).toBeNull(); // no article (yet)
});

test('update block: unchanged old example sets get the new values (keys stay), changed sets are never touched', async ({ request }) => {
  // example sets of teams created before B-144's catalog set (example_set_given 0: the set on the first load)
  const old = (await (await request.post('/api/addteam.php?t=Old')).json()).id as string;
  const changed = (await (await request.post('/api/addteam.php?t=Changed')).json()).id as string;
  for (const t of [old, changed]) {
    expect(t).toMatch(/^[a-z0-9-]+$/); // safe for the SQL below
    sql(`update pok_teams_tbl set example_set_given = 0 where id = '${t}'`);
    expect((await dao(request, t, await newMember(request, t, 'Dora'))).custom_sets).toHaveLength(1);
    // as shipped before B-144: values 1, 2, 3, 5, 8, 13, no descriptions
    sql(`update pok_custom_cards_tbl c join pok_custom_sets_tbl s on s.id = c.set_id
            set c.numeric_value = elt(c.position + 1, 1, 2, 3, 5, 8, 13), c.description = null
          where s.team_id = '${t}'`);
  }
  sql(`update pok_custom_cards_tbl c join pok_custom_sets_tbl s on s.id = c.set_id
          set c.heading = 'Doggy' where s.team_id = '${changed}' and c.position = 2`);
  // the old one is the team's deck: it gets deck_rev + 1 with the update
  sql(`update pok_teams_tbl t join pok_custom_sets_tbl s on s.team_id = t.id
          set t.deck_id = concat('c-', s.id), t.deck_cards = null where t.id = '${old}'`);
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
