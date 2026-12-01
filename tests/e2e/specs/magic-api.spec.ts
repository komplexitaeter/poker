import { test, expect, APIRequestContext } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { asUser, newV1Member } from './helpers';

/**
 * B-169 step 3: the API of Magic Estimation (no board UI yet). Game mode through update_team.php, grab / drop /
 * release / finish (api/magic_*.php), the guards of the planning poker paths and the clean-up of holds.
 */

const DB_USER = ['-h127.0.0.1', '-upok_e2e', '-ppok_e2e'];

function sql(statement: string): string {
  return execFileSync('mysql', [...DB_USER, 'pok_e2e', '-N', '-B', '-r', '-e', statement],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

type Seat = { t: string; uid: string };

async function join(request: APIRequestContext, t: string, name: string, type: 'player' | 'observer'): Promise<Seat> {
  const uid = (await (await request.post('/api/uid.php')).json()).id as string;
  const res = await request.post(`/api/name.php?${new URLSearchParams({ t, name, type })}`, asUser(uid));
  expect(res.ok()).toBeTruthy();
  return { t, uid };
}

function post(request: APIRequestContext, who: Seat, script: string, params: Record<string, string | number> = {}) {
  const q = new URLSearchParams({ t: who.t, ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
  return request.post(`/api/${script}?${q}`, asUser(who.uid));
}

async function ok(request: APIRequestContext, who: Seat, script: string, params: Record<string, string | number> = {}) {
  const res = await post(request, who, script, params);
  expect(res.status(), `${script}: ${await res.text()}`).toBe(200);
  const text = await res.text();
  return text === '' ? null : JSON.parse(text);
}

async function fails(request: APIRequestContext, who: Seat, script: string, params: Record<string, string | number>,
                     status: number, error?: string) {
  const res = await post(request, who, script, params);
  expect(res.status(), `${script}: ${await res.text()}`).toBe(status);
  if (error !== undefined) expect((await res.json()).error).toBe(error);
  return res;
}

async function addItem(request: APIRequestContext, who: Seat, key: string): Promise<number> {
  const res = await request.post(`/api/topic_item_add.php?t=${encodeURIComponent(who.t)}`,
    asUser(who.uid, { form: { heading: `Item ${key}`, ext_id: key } }));
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).item_id as number;
}

async function dao(request: APIRequestContext, who: Seat) {
  return (await request.get(`/api/dao.php?t=${encodeURIComponent(who.t)}`, asUser(who.uid))).json();
}

async function state(request: APIRequestContext, who: Seat) {
  const res = await request.get(`/api/magic_state.php?t=${encodeURIComponent(who.t)}`, asUser(who.uid));
  expect(res.status()).toBe(200);
  return res.json();
}

const place = (s: { places: { item_id: number }[] }, id: number) => s.places.find(p => p.item_id === id) as any;

/** a team in magic mode: two players, one observer, the value cards and a control card of its deck */
async function magicTeam(request: APIRequestContext, name: string) {
  const a = await newV1Member(request, name, 'Anna');
  const ann: Seat = { t: a.t, uid: a.uid };
  expect(ann.t).toMatch(/^[A-Za-z0-9_-]+$/); // safe for the SQL below
  const ben = await join(request, ann.t, 'Ben', 'player');
  const obs = await join(request, ann.t, 'Olga', 'observer');
  await ok(request, ann, 'update_team.php', { game_mode: 'magic' });
  const d = await dao(request, ann);
  const cards: string[] = d.deck.cards;
  const controls: string[] = d.deck.controls;
  expect(cards.length).toBeGreaterThan(3);
  expect(controls).toContain('qstmrk1');
  return { ann, ben, obs, v1: cards[1], v2: cards[2], v3: cards[3], q: 'qstmrk1' };
}

test('game mode: poker by default, magic through the settings; poker paths answer 409 wrong_game_mode', async ({ request }) => {
  const a = await newV1Member(request, 'Magic mode');
  const ann: Seat = { t: a.t, uid: a.uid };
  const item = await addItem(request, ann, 'M-1');
  expect((await dao(request, ann)).game_mode).toBe('poker');
  await fails(request, ann, 'magic_grab.php', { item }, 409, 'wrong_game_mode');
  await fails(request, ann, 'magic_finish.php', { write: 1 }, 409, 'wrong_game_mode');

  // a card down in poker is taken back when the team switches to magic
  const card = (await dao(request, ann)).deck.cards[1] as string;
  await ok(request, ann, 'setc.php', { cardkey: card });
  await ok(request, ann, 'update_team.php', { game_mode: 'magic', magic_stroke_limit: 3 });
  let d = await dao(request, ann);
  expect([d.game_mode, d.magic_stroke_limit, d.selected_card_key]).toEqual(['magic', 3, null]);
  const rev = d.magic_rev;

  await fails(request, ann, 'setc.php', { cardkey: card }, 409);
  expect((await dao(request, ann)).selected_card_key).toBeNull();
  await fails(request, ann, 'topic_item_next.php', { item, mode: 'close' }, 409, 'wrong_game_mode');

  await fails(request, ann, 'update_team.php', { game_mode: 'chess' }, 400, 'game_mode');
  await fails(request, ann, 'update_team.php', { magic_stroke_limit: 0 }, 400, 'magic_stroke_limit');
  await fails(request, ann, 'update_team.php', { magic_stroke_limit: 'x' }, 400, 'magic_stroke_limit');
  await ok(request, ann, 'update_team.php', { magic_stroke_limit: '' });
  d = await dao(request, ann);
  expect(d.magic_stroke_limit).toBeNull();
  expect(d.magic_rev).toBeGreaterThan(rev);

  // magic -> poker only without items on the table
  await ok(request, ann, 'magic_grab.php', { item });
  const dropped = await ok(request, ann, 'magic_drop.php', { item, bucket: card });
  expect(dropped).toEqual({ ok: true, strokes: 0, locked: false });
  await fails(request, ann, 'update_team.php', { game_mode: 'poker' }, 409, 'magic_unfinished');
  await ok(request, ann, 'magic_drop.php', { item, bucket: '' }); // back to the edge
  await ok(request, ann, 'update_team.php', { game_mode: 'poker' });
  expect((await dao(request, ann)).game_mode).toBe('poker');
  expect(sql(`select count(1) from pok_magic_places_tbl where team_id = '${ann.t}'`)).toBe('0');
  await ok(request, ann, 'setc.php', { cardkey: card });
});

test('one person moves an item at a time; observers move nothing', async ({ request }) => {
  const { ann, ben, obs, v1 } = await magicTeam(request, 'Magic grab');
  const item = await addItem(request, ann, 'G-1');

  expect(await ok(request, ann, 'magic_grab.php', { item })).toEqual({ ok: true, hold_ms: 15000 });
  await ok(request, ann, 'magic_grab.php', { item }); // keeps holding it
  const busy = await fails(request, ben, 'magic_grab.php', { item }, 409, 'item_busy');
  expect(JSON.stringify(await busy.json())).not.toContain('Anna');
  await fails(request, ben, 'magic_drop.php', { item, bucket: v1 }, 409, 'item_busy');
  expect(place(await state(request, ben), item)).toMatchObject({ held: true, held_by_me: false });

  await ok(request, ben, 'magic_release.php', { item }); // not his hold: nothing happens
  await fails(request, ben, 'magic_grab.php', { item }, 409, 'item_busy');
  await ok(request, ann, 'magic_release.php', { item });
  await ok(request, ben, 'magic_grab.php', { item });
  expect(await ok(request, ben, 'magic_drop.php', { item, bucket: v1 })).toEqual({ ok: true, strokes: 0, locked: false });
  expect(place(await state(request, ann), item)).toMatchObject({ bucket: v1, held: false, strokes: 0, rank: 1 });

  // an expired hold does not block, and is cleared on the next drop
  await ok(request, ann, 'magic_grab.php', { item });
  sql(`update pok_magic_places_tbl set held_until = now(3) - interval 1 second where item_id = ${item}`);
  await ok(request, ben, 'magic_grab.php', { item });
  const other = await addItem(request, ann, 'G-2');
  sql(`update pok_magic_places_tbl set held_until = now(3) - interval 1 second where item_id = ${item}`);
  await ok(request, ann, 'magic_drop.php', { item: other, bucket: v1 });
  expect(sql(`select ifnull(held_by, 'none') from pok_magic_places_tbl where item_id = ${item}`)).toBe('none');

  // observers and strangers: 403; bad input
  await fails(request, obs, 'magic_grab.php', { item }, 403);
  await fails(request, obs, 'magic_drop.php', { item, bucket: v1 }, 403);
  await fails(request, obs, 'magic_release.php', { item }, 403);
  const stranger: Seat = { t: ann.t, uid: (await (await request.post('/api/uid.php')).json()).id };
  await fails(request, stranger, 'magic_grab.php', { item }, 403);
  await fails(request, stranger, 'magic_finish.php', { write: 0 }, 403);
  await fails(request, ann, 'magic_drop.php', { item, bucket: 'nocard1' }, 400, 'invalid_param');
  await fails(request, ann, 'magic_drop.php', { item, bucket: "x' or 1" }, 400, 'invalid_param');
  await fails(request, ann, 'magic_grab.php', { item: 'abc' }, 400, 'item');
  await fails(request, ann, 'magic_grab.php', { item: 999999999 }, 404, 'item_not_found');
  const foreign = await newV1Member(request, 'Magic foreign');
  const foreignItem = await addItem(request, { t: foreign.t, uid: foreign.uid }, 'F-1');
  await fails(request, ann, 'magic_grab.php', { item: foreignItem }, 404, 'item_not_found');
  await fails(request, ann, 'magic_drop.php', { item: foreignItem, bucket: v1 }, 404, 'item_not_found');
  // a GET does not write
  expect((await request.get(`/api/magic_grab.php?t=${ann.t}&item=${item}`, asUser(ann.uid))).status()).not.toBe(200);
});

test('strokes, the stroke limit and finishing a round with and without writing the values', async ({ request }) => {
  const { ann, ben, obs, v1, v2, v3, q } = await magicTeam(request, 'Magic finish');
  await ok(request, ann, 'update_team.php', { magic_stroke_limit: 2 });
  const edge = await addItem(request, ann, 'S-1');
  const plain = await addItem(request, ann, 'S-2');
  const talk = await addItem(request, ann, 'S-3');
  const quest = await addItem(request, ann, 'S-4');

  const drop = (who: Seat, item: number, bucket: string) => ok(request, who, 'magic_drop.php', { item, bucket });
  expect(await drop(ann, edge, v1)).toEqual({ ok: true, strokes: 0, locked: false }); // first move from the edge: free
  expect(await drop(ben, edge, v1)).toEqual({ ok: true, strokes: 0, locked: false }); // same bucket: no stroke
  expect(await drop(ann, edge, v2)).toEqual({ ok: true, strokes: 1, locked: false });
  expect(await drop(ben, edge, '')).toEqual({ ok: true, strokes: 2, locked: true }); // back to the edge counts
  await fails(request, ann, 'magic_grab.php', { item: edge }, 409, 'item_locked');
  await fails(request, ann, 'magic_drop.php', { item: edge, bucket: v1 }, 409, 'item_locked');
  expect(place(await state(request, obs), edge)).toMatchObject({ bucket: null, strokes: 2, locked: true, rank: null });

  await drop(ann, plain, v3);
  await drop(ann, talk, v1);
  await drop(ben, talk, v2);
  expect(await drop(ann, talk, v1)).toEqual({ ok: true, strokes: 2, locked: true });
  await drop(ben, quest, q);

  // finish without writing: nothing done, every item back at the edge with 0 strokes
  const rev = (await dao(request, ann)).magic_rev;
  expect(await ok(request, obs, 'magic_finish.php', { write: 0 })).toEqual({ ok: true, written: [] });
  let s = await state(request, ann);
  expect(s.places).toEqual([]);
  expect(s.magic_rev).toBeGreaterThan(rev);
  expect(sql(`select count(1) from pok_topic_items_tbl where team_id = '${ann.t}' and status = 'open'`)).toBe('4');

  // the same table again, then finish with writing
  await drop(ann, edge, v2);
  await drop(ann, edge, '');            // 1 stroke, at the edge: stays open
  await drop(ann, plain, v3);
  await drop(ann, talk, v1);
  await drop(ben, talk, v2);
  await drop(ann, talk, v1);            // locked in v1: written with needs_talk
  await drop(ben, quest, q);            // control card: stays open
  const finished = await ok(request, ben, 'magic_finish.php', { write: 1 });
  const d = await dao(request, ann);
  const text = (key: string) => d.deck.cards.includes(key) ? expect.any(String) : key;
  expect(finished.written).toEqual([
    { item_id: plain, key: 'S-2', title: 'Item S-2', card_key: v3, value: text(v3), needs_talk: false },
    { item_id: talk, key: 'S-3', title: 'Item S-3', card_key: v1, value: text(v1), needs_talk: true },
  ]);
  expect(sql(`select concat(id, ':', status, ':', ifnull(result_card_key, '-'), ':', result_auto, ':', needs_talk)
                from pok_topic_items_tbl where team_id = '${ann.t}' order by id`).split('\n')).toEqual([
    `${edge}:open:-:1:0`, `${plain}:done:${v3}:0:0`, `${talk}:done:${v1}:0:1`, `${quest}:open:-:1:0`]);
  s = await state(request, ann);
  expect(s.places).toEqual([]);
  // the next round: the open items can be moved again, strokes start at 0
  expect(await drop(ann, edge, v1)).toEqual({ ok: true, strokes: 0, locked: false });
  await fails(request, ann, 'magic_drop.php', { item: plain, bucket: v1 }, 409, 'item_not_open');
  await fails(request, ann, 'magic_finish.php', { write: 2 }, 400, 'write');

  // Sina: a reopened item starts at the edge with 0 strokes and without the needs-talk mark
  await ok(request, ann, 'topic_item_reopen.php', { item: talk });
  expect(sql(`select needs_talk from pok_topic_items_tbl where id = ${talk}`)).toBe('0');
  expect(place(await state(request, ann), talk)).toBeUndefined();
  expect(await drop(ann, talk, v1)).toEqual({ ok: true, strokes: 0, locked: false });
});

test('clean-up: deleted items, removed control cards and "Delete my data"', async ({ request }) => {
  const { ann, ben, v1, q } = await magicTeam(request, 'Magic clean');
  const gone = await addItem(request, ann, 'C-1');
  const onQ = await addItem(request, ann, 'C-2');
  await ok(request, ann, 'magic_drop.php', { item: gone, bucket: v1 });
  await ok(request, ann, 'magic_drop.php', { item: onQ, bucket: q });

  await ok(request, ann, 'topic_item_delete.php', { item: gone });
  expect(sql(`select count(1) from pok_magic_places_tbl where item_id = ${gone}`)).toBe('0');

  const rev = (await dao(request, ann)).magic_rev;
  await ok(request, ann, 'update_controls.php', { controls: 'break01' });
  expect(place(await state(request, ann), onQ)).toMatchObject({ bucket: null, strokes: 0 });
  expect((await dao(request, ann)).magic_rev).toBeGreaterThan(rev);

  await ok(request, ben, 'magic_grab.php', { item: onQ });
  expect(sql(`select count(1) from pok_magic_places_tbl where held_by = '${ben.uid}'`)).toBe('1');
  await ok(request, ben, 'delete_user.php');
  expect(sql(`select count(1) from pok_magic_places_tbl where held_by = '${ben.uid}'`)).toBe('0');
  await ok(request, ann, 'magic_grab.php', { item: onQ });
});

test('planning poker: finishing or reopening an item drops an old magic place and the needs-talk mark', async ({ request }) => {
  const a = await newV1Member(request, 'Magic leftovers');
  const ann: Seat = { t: a.t, uid: a.uid };
  expect(ann.t).toMatch(/^[A-Za-z0-9_-]+$/); // safe for the SQL below
  const item = await addItem(request, ann, 'L-1');
  // leftovers as from an earlier magic round
  sql(`update pok_topic_items_tbl set needs_talk = 1 where id = ${item};
       insert into pok_magic_places_tbl (item_id, team_id, bucket_key, strokes) values (${item}, '${ann.t}', null, 2)`);
  await ok(request, ann, 'topic_item_next.php', { item, mode: 'close_empty' });
  expect(sql(`select concat(status, ':', needs_talk) from pok_topic_items_tbl where id = ${item}`)).toBe('done:0');
  expect(sql(`select count(1) from pok_magic_places_tbl where item_id = ${item}`)).toBe('0');

  sql(`update pok_topic_items_tbl set needs_talk = 1 where id = ${item};
       insert into pok_magic_places_tbl (item_id, team_id, bucket_key, strokes) values (${item}, '${ann.t}', null, 1)`);
  await ok(request, ann, 'topic_item_reopen.php', { item });
  expect(sql(`select concat(status, ':', needs_talk) from pok_topic_items_tbl where id = ${item}`)).toBe('open:0');
  expect(sql(`select count(1) from pok_magic_places_tbl where item_id = ${item}`)).toBe('0');
});

test('a grab after the round was finished or the mode changed leaves no hold behind', async ({ request }) => {
  const { ann, ben, v1 } = await magicTeam(request, 'Magic late grab');
  const item = await addItem(request, ann, 'H-1');
  await ok(request, ben, 'magic_grab.php', { item });
  sql(`update pok_magic_places_tbl set held_until = now(3) - interval 1 second where item_id = ${item}`);
  const other = await addItem(request, ann, 'H-2');
  await ok(request, ann, 'magic_grab.php', { item: other }); // clears expired holds of the team
  expect(sql(`select ifnull(held_by, 'none') from pok_magic_places_tbl where item_id = ${item}`)).toBe('none');
  await ok(request, ann, 'magic_finish.php', { write: 0 });
  await ok(request, ann, 'update_team.php', { game_mode: 'poker' });
  await fails(request, ben, 'magic_grab.php', { item }, 409, 'wrong_game_mode');
  expect(sql(`select count(1) from pok_magic_places_tbl where team_id = '${ann.t}'`)).toBe('0');
  await ok(request, ann, 'update_team.php', { game_mode: 'magic' });
  await ok(request, ben, 'magic_drop.php', { item, bucket: v1 });
});

test('the last result of "Finish round" for every board, until the next round begins', async ({ request }) => {
  const { ann, ben, obs, v1, v2 } = await magicTeam(request, 'Magic result');
  const one = await addItem(request, ann, 'R-1');
  const two = await addItem(request, ann, 'R-2');
  expect((await state(request, obs)).last_result).toBeNull();
  await ok(request, ann, 'magic_drop.php', { item: one, bucket: v1 });
  await ok(request, ann, 'magic_drop.php', { item: two, bucket: v2 });
  const finished = await ok(request, ben, 'magic_finish.php', { write: 1 });
  const benMkey = sql(`select mkey from pok_players_tbl where team_id = '${ann.t}' and id = '${ben.uid}'`);

  const seen = (await state(request, obs)).last_result;
  expect(seen).toEqual({ by: { mkey: benMkey, name: 'Ben' }, write: true, written: finished.written,
                         at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/) });
  expect(seen.written.map((w: { item_id: number }) => w.item_id)).toEqual([one, two]);
  expect(JSON.stringify(seen)).not.toContain(ben.uid);

  // anonymous mode: nobody named, not even an older result
  await ok(request, ann, 'update_team.php', { anonymous_request_toggle: 1 });
  expect((await state(request, ann)).last_result.by).toBeNull();
  const three = await addItem(request, ann, 'R-3');
  await ok(request, ann, 'magic_drop.php', { item: three, bucket: v1 }); // the next round begins: result gone
  expect((await state(request, obs)).last_result).toBeNull();
  await ok(request, ben, 'magic_finish.php', { write: 0 });
  await ok(request, ann, 'update_team.php', { anonymous_request_toggle: 0 });
  expect((await state(request, obs)).last_result).toEqual({ by: null, write: false, written: [], at: expect.any(String) });

  // a change of the game mode clears it, planning poker shows none
  await ok(request, ann, 'update_team.php', { game_mode: 'poker' });
  expect((await state(request, ann)).last_result).toBeNull();
  expect(sql(`select ifnull(magic_last_result, 'none') from pok_teams_tbl where id = '${ann.t}'`)).toBe('none');
});
