import { test, expect, APIRequestContext } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { asUser, newV1Member } from './helpers';

/**
 * B-169 step 3: the API of Magic Estimation (no board UI yet). Game mode through update_team.php, grab / drop /
 * release / new round (api/magic_*.php, new round model of 2026-12-02: every drop writes the value), the guards of the planning poker paths and the clean-up of holds.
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
  await fails(request, ann, 'magic_new_round.php', { close: 1 }, 409, 'wrong_game_mode');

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

  // magic -> poker is never refused: the value is in the item already, the places go
  await ok(request, ann, 'magic_grab.php', { item });
  const dropped = await ok(request, ann, 'magic_drop.php', { item, bucket: card });
  expect(dropped).toEqual({ ok: true, strokes: 0, locked: false });
  await ok(request, ann, 'update_team.php', { game_mode: 'poker' });
  expect((await dao(request, ann)).game_mode).toBe('poker');
  expect(sql(`select count(1) from pok_magic_places_tbl where team_id = '${ann.t}'`)).toBe('0');
  expect(sql(`select concat(status, ':', result_card_key, ':', result_auto) from pok_topic_items_tbl where id = ${item}`))
    .toBe(`open:${card}:0`);
  await ok(request, ann, 'setc.php', { cardkey: card });
  // and back with the card revealed: the round is recorded, the chosen value stays, the item lies in its bucket
  await ok(request, ann, 'update_team.php', { game_mode: 'magic' });
  expect(sql(`select concat(result_card_key, ':', result_auto, ':', rounds_cnt) from pok_topic_items_tbl where id = ${item}`))
    .toBe(`${card}:0:2`); // the second revealed round of the item (the first one at the first switch)
  expect(place(await state(request, ann), item)).toMatchObject({ bucket: card, value: card, strokes: 0, rank: 1 });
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
  await fails(request, stranger, 'magic_new_round.php', { close: 0 }, 403);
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

test('every drop writes the value; strokes and the stroke limit; New round with and without closing', async ({ request }) => {
  const { ann, ben, obs, v1, v2, v3, q } = await magicTeam(request, 'Magic round');
  await ok(request, ann, 'update_team.php', { magic_stroke_limit: 2 });
  const edge = await addItem(request, ann, 'S-1');
  const plain = await addItem(request, ann, 'S-2');
  const talk = await addItem(request, ann, 'S-3');
  const quest = await addItem(request, ann, 'S-4');
  const item = (id: number) => sql(`select concat(status, ':', ifnull(result_card_key, '-'), ':', result_auto, ':', needs_talk)
                                      from pok_topic_items_tbl where id = ${id}`);

  const drop = (who: Seat, id: number, bucket: string) => ok(request, who, 'magic_drop.php', { item: id, bucket });
  expect(await drop(ann, edge, v1)).toEqual({ ok: true, strokes: 0, locked: false }); // first move from the edge: free
  expect(item(edge)).toBe(`open:${v1}:0:0`);                                          // the value at once, still open
  expect(await drop(ben, edge, v1)).toEqual({ ok: true, strokes: 0, locked: false }); // same bucket: no stroke
  expect(await drop(ann, edge, v2)).toEqual({ ok: true, strokes: 1, locked: false });
  expect(item(edge)).toBe(`open:${v2}:0:0`);
  expect(await drop(ben, edge, '')).toEqual({ ok: true, strokes: 2, locked: true }); // back to the edge counts
  expect(item(edge)).toBe('open:-:1:1');                                               // no value, needs a talk
  await fails(request, ann, 'magic_grab.php', { item: edge }, 409, 'item_locked');
  await fails(request, ann, 'magic_drop.php', { item: edge, bucket: v1 }, 409, 'item_locked');
  expect(place(await state(request, obs), edge)).toMatchObject({ bucket: null, value: null, strokes: 2, locked: true, rank: null });

  await drop(ann, plain, v3);
  await drop(ann, talk, v1);
  await drop(ben, talk, v2);
  expect(await drop(ann, talk, v1)).toEqual({ ok: true, strokes: 2, locked: true });
  expect(item(talk)).toBe(`open:${v1}:0:1`);
  await drop(ben, quest, v3);
  await drop(ben, quest, q);                                                           // control card: no value
  expect(item(quest)).toBe('open:-:1:0');
  expect(place(await state(request, ann), quest)).toMatchObject({ bucket: q, value: null, strokes: 1 });

  // New round without closing: strokes 0, no needs-talk marks, everything stays where it lies
  const rev = (await dao(request, ann)).magic_rev;
  expect(await ok(request, obs, 'magic_new_round.php', { close: 0 })).toEqual({ ok: true, closed: 0 });
  let s = await state(request, ann);
  expect(s.magic_rev).toBeGreaterThan(rev);
  expect(s.places.map((p: any) => [p.item_id, p.bucket, p.strokes, p.locked])).toEqual([
    [plain, v3, 0, false], [talk, v1, 0, false], [quest, q, 1 - 1, false]]);
  expect([item(edge), item(plain), item(talk), item(quest)]).toEqual(
    ['open:-:1:0', `open:${v3}:0:0`, `open:${v1}:0:0`, 'open:-:1:0']);

  // New round with closing: clear values only (talk needs a talk again)
  await drop(ann, talk, v2);
  await drop(ben, talk, v1);            // 2 strokes: needs a talk, stays open
  await drop(ann, edge, v2);            // clear value
  const closed = await ok(request, ben, 'magic_new_round.php', { close: 1 });
  expect(closed).toEqual({ ok: true, closed: 2 });
  expect([item(edge), item(plain), item(talk), item(quest)]).toEqual(
    [`done:${v2}:0:0`, `done:${v3}:0:0`, `open:${v1}:0:0`, 'open:-:1:0']);
  s = await state(request, ann);
  expect(s.places.map((p: any) => [p.item_id, p.bucket, p.strokes])).toEqual([[talk, v1, 0], [quest, q, 0]]);
  await fails(request, ann, 'magic_drop.php', { item: plain, bucket: v1 }, 409, 'item_not_open');
  await fails(request, ann, 'magic_new_round.php', { close: 2 }, 400, 'close');
  expect((await post(request, ann, 'magic_finish.php', { write: 1 })).status()).toBe(404); // gone

  // a reopened item keeps its value: it lies in its bucket again, 0 strokes, no needs-talk mark
  await ok(request, ann, 'topic_item_reopen.php', { item: plain });
  expect(item(plain)).toBe(`open:${v3}:0:0`);
  expect(place(await state(request, ann), plain)).toMatchObject({ bucket: v3, value: v3, strokes: 0 });
  expect(await drop(ann, plain, v1)).toEqual({ ok: true, strokes: 1, locked: false }); // from its bucket: a stroke
});

test('initial placement: an item lies where its value is; a value the deck does not know stays at the edge', async ({ request }) => {
  const { ann, v1, v2 } = await magicTeam(request, 'Magic start');
  const known = await addItem(request, ann, 'I-1');
  const unknown = await addItem(request, ann, 'I-2');
  const none = await addItem(request, ann, 'I-3');
  const auto = await addItem(request, ann, 'I-4');
  await ok(request, ann, 'topic_item_result.php', { item: known, card: v2 }); // like a value chosen in Poker
  sql(`update pok_topic_items_tbl set result_card_key = 'xl00001', result_auto = 0 where id = ${unknown};
       update pok_topic_items_tbl set result_card_key = '${v1}', result_auto = 1 where id = ${auto}`);
  let s = await state(request, ann);
  expect(place(s, known)).toMatchObject({ bucket: v2, value: v2, value_text: expect.any(String), strokes: 0, rank: 1 });
  // Andreas: a value of another set stays on the item at the edge, with its text for a tag
  expect(place(s, unknown)).toMatchObject({ bucket: null, value: 'xl00001', value_text: 'XL', rank: null });
  expect(await ok(request, ann, 'magic_new_round.php', { close: 1 })).toEqual({ ok: true, closed: 1 }); // only known
  expect(sql(`select status from pok_topic_items_tbl where id = ${unknown}`)).toBe('open');
  await ok(request, ann, 'topic_item_reopen.php', { item: known });
  expect(place(s, none)).toBeUndefined();
  expect(place(s, auto)).toBeUndefined(); // an automatic proposal is no value
  // dropped behind the item that lay there from the start
  await ok(request, ann, 'magic_drop.php', { item: none, bucket: v2 });
  s = await state(request, ann);
  expect([place(s, known).rank, place(s, none).rank]).toEqual([1, 2]);
  // the unknown value stays until the item is moved
  expect(await ok(request, ann, 'magic_drop.php', { item: unknown, bucket: v1 })).toEqual({ ok: true, strokes: 0, locked: false });
  expect(sql(`select result_card_key from pok_topic_items_tbl where id = ${unknown}`)).toBe(v1);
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
  expect(place(await state(request, ann), onQ)).toBeUndefined(); // back at the edge (no value, no strokes)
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

test('a grab after a new round or a change of the mode leaves no hold behind', async ({ request }) => {
  const { ann, ben, v1 } = await magicTeam(request, 'Magic late grab');
  const item = await addItem(request, ann, 'H-1');
  await ok(request, ben, 'magic_grab.php', { item });
  sql(`update pok_magic_places_tbl set held_until = now(3) - interval 1 second where item_id = ${item}`);
  const other = await addItem(request, ann, 'H-2');
  await ok(request, ann, 'magic_grab.php', { item: other }); // clears expired holds of the team
  expect(sql(`select ifnull(held_by, 'none') from pok_magic_places_tbl where item_id = ${item}`)).toBe('none');
  await ok(request, ann, 'magic_new_round.php', { close: 0 });
  await ok(request, ann, 'update_team.php', { game_mode: 'poker' });
  await fails(request, ben, 'magic_grab.php', { item }, 409, 'wrong_game_mode');
  expect(sql(`select count(1) from pok_magic_places_tbl where team_id = '${ann.t}'`)).toBe('0');
  await ok(request, ann, 'update_team.php', { game_mode: 'magic' });
  await ok(request, ben, 'magic_drop.php', { item, bucket: v1 });
});

test('API v1 / MCP: get_board shows the game and the values, round new_round closes with close', async ({ request }) => {
  const { ann, v1, v2 } = await magicTeam(request, 'Magic mcp');
  const headers = { 'X-Poker-User': ann.uid, 'X-Poker-Team': ann.t };
  const one = await addItem(request, ann, 'P-1');
  const two = await addItem(request, ann, 'P-2');
  await ok(request, ann, 'magic_drop.php', { item: one, bucket: v1 });
  await ok(request, ann, 'magic_drop.php', { item: one, bucket: v2 }); // 1 stroke
  let res = await request.get('/api/v1/board', { headers });
  expect(res.status(), await res.text()).toBe(200);
  const game = (await res.json()).game;
  expect(game).toMatchObject({ mode: 'magic', stroke_limit: null });
  expect(game.items).toEqual([
    { key: 'P-1', heading: 'Item P-1', value: expect.any(String), card_key: v2, bucket: expect.any(String), bucket_key: v2,
      strokes: 1, needs_talk: false },
    { key: 'P-2', heading: 'Item P-2', value: null, card_key: null, bucket: null, bucket_key: null, strokes: 0, needs_talk: false },
  ]);
  res = await request.put('/api/v1/me/card', { headers, data: { card: v1 } });
  expect(res.status()).toBe(409);
  expect((await res.json()).error).toBe('wrong_game_mode');

  res = await request.post('/api/v1/round', { headers, data: { close: true } });
  expect(res.status(), await res.text()).toBe(200);
  expect((await res.json()).message).toBe('New round: all items can be moved again, 1 item finished.');
  expect(sql(`select concat(status, ':', result_card_key) from pok_topic_items_tbl where id = ${one}`)).toBe(`done:${v2}`);
  res = await request.post('/api/v1/round', { headers, data: {} });
  expect((await res.json()).message).toBe('New round: all items can be moved again.');
  expect(sql(`select status from pok_topic_items_tbl where id = ${two}`)).toBe('open');
});

test('magic marker: values from Magic Estimation are marked, other ways of estimating clear the mark', async ({ request }) => {
  const { ann, v1, v2 } = await magicTeam(request, 'Magic marker');
  const one = await addItem(request, ann, 'K-1');
  const two = await addItem(request, ann, 'K-2');
  const by = (id: number) => sql(`select ifnull(estimated_by, '-') from pok_topic_items_tbl where id = ${id}`);
  const listed = async (id: number) => {
    const res = await request.get(`/api/get_topics.php?t=${encodeURIComponent(ann.t)}&done=1`, asUser(ann.uid));
    const lists = await res.json();
    return [...lists.open, ...lists.done].find((i: { id: number }) => i.id === id).estimated_by;
  };
  await ok(request, ann, 'magic_drop.php', { item: one, bucket: v1 });
  expect(by(one)).toBe('magic');
  expect(await listed(one)).toBe('magic');
  await ok(request, ann, 'magic_drop.php', { item: one, bucket: '' });       // no value: no mark
  expect(by(one)).toBe('-');
  await ok(request, ann, 'topic_item_result.php', { item: two, card: v2 }); // chosen in the topics: no mark
  expect(by(two)).toBe('-');
  await ok(request, ann, 'magic_drop.php', { item: two, bucket: v2 });      // the same value, now from the scale
  expect(by(two)).toBe('magic');
  await ok(request, ann, 'magic_new_round.php', { close: 1 });
  expect(sql(`select concat(status, ':', estimated_by) from pok_topic_items_tbl where id = ${two}`)).toBe('done:magic');
  expect(await listed(two)).toBe('magic');
  const v1item = await request.get(`/api/v1/items/K-2`, { headers: { 'X-Poker-User': ann.uid, 'X-Poker-Team': ann.t } });
  expect((await v1item.json()).result.estimated_by).toBe('magic');
  await ok(request, ann, 'topic_item_reopen.php', { item: two });           // reopened: no mark
  expect(by(two)).toBe('-');
  await ok(request, ann, 'update_team.php', { game_mode: 'poker' });
  await ok(request, ann, 'topic_item_next.php', { item: one, mode: 'close_empty' });
  expect(by(one)).toBe('-');
});

test('statistics: every New round of Magic Estimation writes one MAGIC_ROUND row, NEW_ROUND counts stay', async ({ request }) => {
  const { ann, ben, obs, v1 } = await magicTeam(request, 'Magic stats');
  const item = await addItem(request, ann, 'T-1');
  await ok(request, ann, 'magic_drop.php', { item, bucket: v1 });
  const rows = () => sql(`select concat(type_code, ':', players_count, ':', ifnull(deck_id, '-'))
                            from pok_roundstats_tbl where team_id = '${ann.t}' order by id`);
  const before = rows();
  expect(before).not.toContain('MAGIC_ROUND');
  await ok(request, obs, 'magic_new_round.php', { close: 0 });
  await ok(request, ben, 'magic_new_round.php', { close: 1 });
  const res = await request.post('/api/v1/round', { headers: { 'X-Poker-User': ann.uid, 'X-Poker-Team': ann.t }, data: {} });
  expect(res.status(), await res.text()).toBe(200);
  const deck = sql(`select deck_id from pok_teams_tbl where id = '${ann.t}'`);
  const magic = rows().split('\n').filter(r => r.startsWith('MAGIC_ROUND'));
  expect(magic).toEqual([`MAGIC_ROUND:2:${deck}`, `MAGIC_ROUND:2:${deck}`, `MAGIC_ROUND:2:${deck}`]); // Anna, Ben (not Olga)
  expect(sql(`select count(1) from pok_roundstats_tbl where team_id = '${ann.t}' and type_code = 'NEW_ROUND'`))
    .toBe(String(before.split('\n').filter(r => r.startsWith('NEW_ROUND')).length));
  expect(sql(`select count(1) from pok_roundstat_details_tbl d join pok_roundstats_tbl r on r.id = d.roundstat_id
               where r.team_id = '${ann.t}' and r.type_code = 'MAGIC_ROUND'`)).toBe('0');
});
