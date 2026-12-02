import { test, expect, APIRequestContext } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { asUser, newV1Member } from './helpers';

/**
 * B-169 step 1: Magic Estimation, reading only. dao.php carries game_mode ('poker' until something sets it),
 * magic_rev and magic_stroke_limit; api/magic_state.php the places of the items in the running round. Nothing writes
 * the magic state yet, so the test sets it up straight in the database. In anonymous mode the API must not tell who
 * moves an item (like B-163).
 */

const DB_USER = ['-h127.0.0.1', '-upok_e2e', '-ppok_e2e'];

function sql(statement: string): string {
  return execFileSync('mysql', [...DB_USER, 'pok_e2e', '-N', '-B', '-r', '-e', statement],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

async function state(request: APIRequestContext, t: string, uid: string) {
  const res = await request.get(`/api/magic_state.php?t=${encodeURIComponent(t)}`, asUser(uid));
  expect(res.status(), await res.text()).toBe(200);
  return res.json();
}

async function addItem(request: APIRequestContext, t: string, uid: string, key: string): Promise<number> {
  const res = await request.post(`/api/topic_item_add.php?t=${encodeURIComponent(t)}`,
    asUser(uid, { form: { heading: `Item ${key}`, ext_id: key } }));
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).item_id as number;
}

test('a new team plays planning poker: dao.php fields and an empty magic state', async ({ request }) => {
  const { t, uid } = await newV1Member(request, 'Magic empty');
  const dao = await (await request.get(`/api/dao.php?t=${encodeURIComponent(t)}`, asUser(uid))).json();
  expect(dao.game_mode).toBe('poker');
  expect(dao.magic_rev).toBe(0);
  expect(dao.magic_stroke_limit).toBeNull();

  expect(await state(request, t, uid)).toEqual({ game_mode: 'poker', magic_rev: 0, stroke_limit: null, places: [] });
});

test('magic_state.php only for members of the team', async ({ request }) => {
  const { t } = await newV1Member(request, 'Magic members');
  const stranger = (await (await request.post('/api/uid.php')).json()).id as string;
  expect((await request.get(`/api/magic_state.php?t=${encodeURIComponent(t)}`, asUser(stranger))).status()).toBe(403);
  expect((await request.get(`/api/magic_state.php?t=${encodeURIComponent(t)}`)).status()).toBe(403);
  expect((await request.get('/api/magic_state.php?t=no-such-team-b169', asUser(stranger))).status()).toBe(403);
});

test('places, ranks, strokes, locks and who holds an item - never who in anonymous mode', async ({ request }) => {
  const anna = await newV1Member(request, 'Magic places');
  const { t } = anna;
  expect(t).toMatch(/^[A-Za-z0-9_-]+$/); // safe for the SQL below
  const ben = (await (await request.post('/api/uid.php')).json()).id as string;
  expect((await request.post(`/api/name.php?${new URLSearchParams({ t, name: 'Ben', type: 'player' })}`, asUser(ben))).ok())
    .toBeTruthy();
  const benMkey = sql(`select mkey from pok_players_tbl where team_id = '${t}' and id = '${ben}'`);

  const a = await addItem(request, t, anna.uid, 'A-1');
  const b = await addItem(request, t, anna.uid, 'B-1');
  const c = await addItem(request, t, anna.uid, 'C-1');
  const d = await addItem(request, t, anna.uid, 'D-1');
  sql(`update pok_teams_tbl set game_mode = 'magic', magic_stroke_limit = 2, magic_rev = 7 where id = '${t}';
       insert into pok_magic_places_tbl (item_id, team_id, bucket_key, strokes, placed_time, held_by, held_until) values
         (${a}, '${t}', 'five001', 0, '2026-12-01 10:00:01.000', '${ben}', now(3) + interval 10 second),
         (${b}, '${t}', 'five001', 2, '2026-12-01 10:00:00.000', '${anna.uid}', now(3) + interval 10 second),
         (${c}, '${t}', null, 1, '2026-12-01 10:00:02.000', '${ben}', now(3) - interval 1 second),
         (${d}, '${t}', 'eight01', 0, '2026-12-01 10:00:03.000', null, null);
       update pok_topic_items_tbl set result_card_key = 'five001', result_auto = 0 where id in (${a}, ${b});
       update pok_topic_items_tbl set status = 'done', position = 0 where id = ${d};`);

  const dao = await (await request.get(`/api/dao.php?t=${encodeURIComponent(t)}`, asUser(anna.uid))).json();
  expect([dao.game_mode, dao.magic_rev, dao.magic_stroke_limit]).toEqual(['magic', 7, 2]);

  const named = await state(request, t, anna.uid);
  expect(named).toEqual({
    game_mode: 'magic', magic_rev: 7, stroke_limit: 2, places: [ // the done item d is left out
      { item_id: a, bucket: 'five001', value: 'five001', value_text: '5', strokes: 0, locked: false, rank: 2, held: true,
        held_by_me: false, held_by: benMkey },
      { item_id: b, bucket: 'five001', value: 'five001', value_text: '5', strokes: 2, locked: true, rank: 1, held: true,
        held_by_me: true, held_by: null },
      { item_id: c, bucket: null, value: null, value_text: null, strokes: 1, locked: false, rank: null, held: false,
        held_by_me: false, held_by: null },
    ],
  });

  sql(`update pok_teams_tbl set anonymous_mode = 1 where id = '${t}'`);
  const anon = await state(request, t, anna.uid);
  expect(anon.places[0]).toMatchObject({ item_id: a, held: true, held_by_me: false, held_by: null });
  expect(anon.places[1]).toMatchObject({ item_id: b, held: true, held_by_me: true, held_by: null });
  const body = JSON.stringify(await state(request, t, ben));
  expect(body).not.toContain(ben);
  expect(body).not.toContain(anna.uid);
  expect(body).not.toContain(`"held_by":"`);
});
