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

test('cleanup block: unchanged example sets not in use are deleted; the deck, used and changed ones stay', async ({ request }) => {
  // teams created before the catalog set: the example set on their first load
  const team = async (name: string) => {
    const t = (await (await request.post(`/api/addteam.php?t=${name}`)).json()).id as string;
    expect(t).toMatch(/^[a-z0-9-]+$/); // safe for the SQL below
    sql(`update pok_teams_tbl set example_set_given = 0 where id = '${t}'`);
    const uid = await newMember(request, t, 'Ida');
    const d = await dao(request, t, uid);
    expect(d.custom_sets).toHaveLength(1);
    return { t, uid, set: d.custom_sets[0] as { set_id: number; deck_id: string; cards: { card_key: string }[] } };
  };
  const unused = await team('CleanA');
  const oldValues = await team('CleanB');
  const deck = await team('CleanC');
  const changed = await team('CleanD');
  const used = await team('CleanE');
  sql(`update pok_custom_cards_tbl set numeric_value = elt(position + 1, 1, 2, 3, 5, 8, 13), description = null
        where set_id = ${oldValues.set.set_id}`);
  sql(`update pok_teams_tbl set deck_id = '${deck.set.deck_id}', deck_cards = null where id = '${deck.t}'`);
  sql(`update pok_custom_cards_tbl set heading = 'Doggy' where set_id = ${changed.set.set_id} and position = 2`);
  // used: an item closed with the dog of the set (history)
  const added = await request.post(`/api/topic_item_add.php?t=${used.t}`, asUser(used.uid, { form: { heading: 'Old', ext_id: 'H-1' } }));
  const item = (await added.json()).item_id as number;
  sql(`update pok_topic_items_tbl set status = 'done', position = 0, result_card_key = '${used.set.cards[2].card_key}',
          result_auto = 0, done_date = now() where id = ${item}`);

  const run = () => execFileSync('bash', ['-c',
    `sed -n '/^\\/\\* B-144 example cleanup/,/^\\/\\* end B-144 example cleanup/p' "${REPO}/db_schema_pok_inc.sql"`
    + ` | mysql ${DB_ARGS.join(' ')} --default-character-set=utf8mb4`], { encoding: 'utf8' });
  const deleted = (s: { set_id: number }) => sql(`select concat(deleted, ':', rev) from pok_custom_sets_tbl where id = ${s.set_id}`);
  const revs = [unused, oldValues, deck, changed, used].map(x => Number(sql(`select rev from pok_custom_sets_tbl where id = ${x.set.set_id}`)));
  const out = run();
  expect(out).toContain('unchanged, the deck (kept)');
  expect(out).toContain('unchanged, used in the history (kept)');
  expect(out).toContain('changed (kept)');
  // deleted: rev + 1 at least - the update test of this file runs its block in parallel (fullyParallel) and may give
  // the set with the old values another rev + 1 first; the kept sets are never touched by either block
  const rev = (s: { set_id: number }) => Number(sql(`select rev from pok_custom_sets_tbl where id = ${s.set_id}`));
  const flag = (s: { set_id: number }) => sql(`select deleted from pok_custom_sets_tbl where id = ${s.set_id}`);
  expect(flag(unused.set)).toBe('1');
  expect(rev(unused.set)).toBeGreaterThanOrEqual(revs[0] + 1);
  expect(flag(oldValues.set)).toBe('1');
  expect(rev(oldValues.set)).toBeGreaterThanOrEqual(revs[1] + 1);
  expect(deleted(deck.set)).toBe(`0:${revs[2]}`);
  expect(deleted(changed.set)).toBe(`0:${revs[3]}`);
  expect(deleted(used.set)).toBe(`0:${revs[4]}`);
  // the board: the set is gone from the menu, its cards stay in the database; a free slot again
  expect((await dao(request, unused.t, unused.uid)).custom_sets).toEqual([]);
  expect(sql(`select count(1) from pok_custom_cards_tbl where set_id = ${unused.set.set_id}`)).toBe('6');
  expect((await dao(request, deck.t, deck.uid)).deck.id).toBe(deck.set.deck_id);
  // a second run changes nothing
  const again = run();
  expect(again).toMatch(/b144c_sets_deleted\s+0/);
  expect(deleted(deck.set)).toBe(`0:${revs[2]}`);
  expect(deleted(used.set)).toBe(`0:${revs[4]}`);
});
