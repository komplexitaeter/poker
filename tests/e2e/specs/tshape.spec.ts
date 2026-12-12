import * as fs from 'fs';
import { test, expect, Page, Browser } from '@playwright/test';
import { newPlayer, joinAsPlayer, addPlayersViaApi, asUser, getSid, pickCard, setTeamDeck } from './helpers';

/**
 * B-176 T-shape (tshape.js): a deck whose catalog group has result_view "tshape" shows a T of breadth (people on their
 * own, level 3-4) and depth (highest level) with a verdict instead of the spread after the reveal; no "Let them
 * explain", no estimate row. Coffee and ? do not count. Other decks keep the spread.
 */

const DESKTOP = { width: 1280, height: 900 };

async function setup(browser: Browser, name: string, extra: Record<string, string> = {}) {
  const alice = await newPlayer(browser, { viewport: DESKTOP });
  await alice.goto('/?' + new URLSearchParams({ tool: 'poker', team: name, preset: 'TShape', ...extra }));
  await alice.waitForURL(/\?t=/);
  const url = alice.url();
  const t = new URL(url).searchParams.get('t') as string;
  const ids = await addPlayersViaApi(alice, url, ['Ben', 'Cleo', 'Dan', 'Eve']);
  await joinAsPlayer(alice, url, 'Alice');
  return { alice, url, t, ids };
}

/** the others through the API, Alice in the deck (the last one reveals) */
async function round(page: Page, t: string, ids: string[], others: string[], own: string) {
  for (const [i, card] of others.entries()) {
    const res = await page.request.post(`/api/setc.php?t=${encodeURIComponent(t)}&cardkey=${card}`, asUser(ids[i]));
    expect(res.ok(), await res.text()).toBeTruthy();
  }
  await pickCard(page, own);
  await expect(page.locator('#round_status')).toHaveText('revealed');
}

async function newRound(page: Page, t: string) {
  const res = await page.request.post(`/api/newround.php?${new URLSearchParams({ t })}`, asUser(await getSid(page)));
  expect(res.ok()).toBeTruthy();
  await expect(page.locator('#round_status')).not.toHaveText('revealed');
}

const breadth = (page: Page) => page.locator('#tshape [data-ts="breadth"] b');
const depth = (page: Page) => page.locator('#tshape [data-ts="depth"] b');
const verdict = (page: Page) => page.locator('#tshape [data-ts="verdict"] b');
const levelCount = (page: Page, level: number) => page.locator(`#tshape [data-level="${level}"]`);

test('T-shape: the T instead of the spread, breadth, depth and verdict for three teams (B-176)', async ({ browser }) => {
  const { alice, t, ids } = await setup(browser, 'TShape Rules');
  await expect(alice.locator('#tshape')).toBeHidden(); // before the reveal: nothing

  // 1) depth 2: only with outside help; two "new to me", the coffee does not count (n = 4)
  await round(alice, t, ids, ['tshape0', 'tshape2', 'tshape1', 'break01'], 'tshape0');
  await expect(alice.locator('#tshape')).toBeVisible();
  await expect(alice.locator('#spread')).toHaveClass(/ts-on/); // the T in place of the chart and its notes
  await expect(alice.locator('#spread .spread-chart')).toBeHidden();
  await expect(alice.locator('#spread_note, #spread_est')).toHaveCount(2);
  await expect(alice.locator('#spread_note')).toBeHidden();
  await expect(alice.locator('#spread_est')).toBeHidden();
  await expect(alice.locator('#round_tip')).not.toContainText('Let them explain');
  await expect(breadth(alice)).toHaveText('Nobody on their own');
  // "x of n on their own" once, above the T (not again in the head)
  await expect(alice.locator('#tshape .ts-sub')).toHaveCount(0);
  await expect(alice.locator('#tshape text[data-ts="breadth"]')).toHaveText('0 of 4 can do it alone'); // depth 2: no reserve
  await expect(alice.locator('#tshape [data-ts="reserve"]')).toHaveCount(0);
  await expect(depth(alice)).toHaveText('We can pitch in with help');
  await expect(verdict(alice)).toHaveText('Only with help from outside the team');
  await expect(levelCount(alice, 0)).toHaveAttribute('data-level-count', '2');
  await expect(levelCount(alice, 2)).toHaveAttribute('data-level-count', '1');
  await expect(alice.locator('#tshape [data-ts="stem"]')).toHaveAttribute('data-depth', '2');
  await expect(alice.locator('#tshape [data-ts="bar"]')).toHaveCount(0);

  // 2) one person can teach it, the rest knows a little: depends on one person
  await newRound(alice, t);
  await expect(alice.locator('#tshape')).toBeHidden();
  await round(alice, t, ids, ['tshape4', 'tshape1', 'tshape2', 'tshape0'], 'tshape1');
  await expect(breadth(alice)).toHaveText('Only one of us can do it');
  await expect(depth(alice)).toHaveText('We can teach it');
  await expect(verdict(alice)).toHaveText('Depends on one person');
  await expect(levelCount(alice, 0)).toHaveAttribute('data-level-count', '1');
  await expect(alice.locator('#tshape text[data-ts="breadth"]'))
    .toHaveText('1 of 5 can do it alone · █ 1 more with help');
  await expect(alice.locator('#tshape [data-ts="reserve"]')).toHaveCount(1); // depth 4: the reserve hatched
  // its legend: a hatched block before "1 more with help", hidden from screen readers (Andreas 2026-12-11)
  const legend = alice.locator('#tshape text[data-ts="breadth"] [data-ts="legend"]');
  await expect(legend).toHaveCount(1);
  await expect(legend).toHaveAttribute('aria-hidden', 'true');
  await expect(legend).toHaveAttribute('fill', /^url\(#ts_clip\d+h\)$/);

  // depth 3 with a "with help": nobody can guide them, so no reserve (Andreas 2026-12-11); level 2 keeps its dot
  await newRound(alice, t);
  await round(alice, t, ids, ['tshape3', 'tshape2', 'tshape1', 'tshape0'], 'tshape3');
  await expect(depth(alice)).toHaveText('We can do it');
  await expect(alice.locator('#tshape text[data-ts="breadth"]')).toHaveText('2 of 5 can do it alone');
  await expect(alice.locator('#tshape [data-ts="legend"]')).toHaveCount(0); // no reserve, no legend
  await expect(alice.locator('#tshape [data-ts="reserve"]')).toHaveCount(0);
  await expect(levelCount(alice, 2)).toHaveAttribute('data-level-count', '1');

  // 3) depth 4, three of four on their own (? does not count): well set up, enough of us (2 or more, Andreas 2026-12-11)
  await newRound(alice, t);
  await round(alice, t, ids, ['tshape4', 'tshape3', 'tshape2', 'qstmrk1'], 'tshape3');
  await expect(breadth(alice)).toHaveText('Enough of us can do it');
  await expect(alice.locator('#tshape [data-ts="breadth"] .ts-pt')).toHaveClass(/ts-b4/); // green from 2
  await expect(alice.locator('#tshape text[data-ts="breadth"]')).toHaveText('3 of 4 can do it alone · █ 1 more with help');
  await expect(depth(alice)).toHaveText('We can teach it');
  await expect(verdict(alice)).toHaveText('Well set up');
  await expect(levelCount(alice, 0)).toHaveAttribute('data-level-count', '0');
  await expect(alice.locator('#tshape [data-ts="bar"]')).toHaveCount(1);
  await expect(alice.locator('#tshape [data-ts="none"]')).toHaveCount(0);

  // 4) everybody new to it: the × in the crossing box, as on the card (Andreas 2026-12-12)
  await newRound(alice, t);
  await round(alice, t, ids, ['tshape0', 'tshape0', 'tshape0', 'tshape0'], 'tshape0');
  await expect(verdict(alice)).toHaveText('Nobody knows what this is');
  await expect(alice.locator('#tshape [data-ts="none"]')).toHaveCount(1);
  await expect(alice.locator('#tshape [data-ts="cross"]')).toHaveCount(1);
  await expect(alice.locator('#tshape [data-ts="bar"], #tshape [data-ts="stem"]')).toHaveCount(0);

  // another deck: the spread again, no T
  await newRound(alice, t);
  await setTeamDeck(alice, alice.url(), 'fib-classic');
  await round(alice, t, ids, ['five001', 'eight01', 'five001', 'three01'], 'five001');
  await expect(alice.locator('#spread .spread-chart')).toBeVisible();
  await expect(alice.locator('#spread')).not.toHaveClass(/ts-on/);
  await expect(alice.locator('#tshape')).toBeHidden();
  await expect(alice.locator('#round_tip')).toContainText('Let them explain');
});

test('T-shape in anonymous mode: counts only, no names (B-176)', async ({ browser }) => {
  const { alice, t, ids } = await setup(browser, 'TShape Anon', { anonymous: '1' });
  await round(alice, t, ids, ['tshape3', 'tshape3', 'tshape4', 'tshape0'], 'tshape2');
  await expect(alice.locator('#tshape')).toBeVisible();
  await expect(verdict(alice)).toHaveText('Well set up');
  const text = await alice.locator('#tshape').innerText();
  for (const name of ['Alice', 'Ben', 'Cleo', 'Dan', 'Eve']) expect(text).not.toContain(name);
  await expect(levelCount(alice, 0)).toHaveAttribute('data-level-count', '1');
});

test('T-shape in the collapsed column: the T in mini with the verdict, no mini spread; other decks keep it (B-176)', async ({ browser }) => {
  const { alice, t, ids } = await setup(browser, 'TShape Rail');
  const mini = alice.locator('#rail_tshape');
  await round(alice, t, ids, ['tshape4', 'tshape3', 'tshape2', 'qstmrk1'], 'tshape3');
  // collapsed after the reveal (the column keeps its state per phase)
  await alice.locator('#side_collapse').click();
  await expect(alice.locator('.container')).toHaveClass(/side-collapsed/);
  await alice.mouse.move(400, 400); // off the rail: no overlay by hover
  await expect(mini).toBeVisible();
  await expect(mini).toHaveAttribute('title', 'Overall: Well set up');
  await expect(mini.locator('svg.ts-mini')).toHaveAttribute('aria-label', 'Overall: Well set up');
  await expect(mini.locator('[data-ts="stem"]')).toHaveAttribute('data-depth', '4');
  await expect(mini.locator('[data-ts="bar"]')).toHaveCount(1);
  await expect(mini.locator('[data-ts="verdict"]')).toHaveClass(/ts-v4/);
  await expect(alice.locator('#rail_bars i')).toHaveCount(0); // no mini spread
  await expect(alice.locator('.rail-shown')).toBeHidden();    // and no check

  await newRound(alice, t);
  await round(alice, t, ids, ['tshape0', 'tshape2', 'tshape1', 'break01'], 'tshape0');
  await expect(mini).toHaveAttribute('title', 'Overall: Only with help from outside the team');
  await expect(mini.locator('[data-ts="bar"]')).toHaveCount(0);
  await newRound(alice, t);
  await expect(mini).toBeHidden();

  // another deck: the mini spread again
  await setTeamDeck(alice, alice.url(), 'fib-classic');
  await round(alice, t, ids, ['five001', 'eight01', 'five001', 'three01'], 'five001');
  await expect(alice.locator('.container')).toHaveClass(/side-collapsed/);
  await expect(alice.locator('#rail_bars i').first()).toBeVisible();
  await expect(mini).toBeHidden();
});

test('T-shape done items: the T in mini, the verdict and the T unfolded; the export with the levels (B-176)', async ({ browser }) => {
  const { alice, t, ids } = await setup(browser, 'TShape Done');
  const tq = encodeURIComponent(t);
  const add = (heading: string) => alice.request.post(`/api/topic_item_add.php?t=${tq}`, { form: { heading } });
  const close = async () => {
    await alice.locator('#nextitem_btn').click();
    await expect(alice.locator('#leave_item')).toBeVisible();
    await alice.locator('#leave_item .leave-opt[data-mode="close"]').click();
    await expect(alice.locator('#leave_item')).toBeHidden();
  };

  // 1) the item first, then the round: it counts
  expect((await add('Kubernetes')).ok()).toBeTruthy();
  await round(alice, t, ids, ['tshape4', 'tshape3', 'tshape2', 'tshape3'], 'tshape1');
  await expect(alice.locator('#spread_stale')).toBeHidden();
  await close();

  // 2) S1d: the cards were down before the item came - the hint says so beside the T, the round does not count
  await newRound(alice, t);
  expect((await alice.request.post(`/api/setc.php?t=${tq}&cardkey=tshape3`, asUser(ids[0]))).ok()).toBeTruthy();
  expect((await add('Late item')).ok()).toBeTruthy();
  await round(alice, t, ids.slice(1), ['tshape3', 'tshape3', 'tshape3'], 'tshape3');
  await expect(alice.locator('#tshape')).toBeVisible();
  await expect(alice.locator('#spread_stale')).toBeVisible();
  await expect(alice.locator('#spread_stale')).toContainText('This round started before this item');
  await close();

  await alice.locator('#topic_btn').click();
  await expect(alice.locator('#topic_box')).toBeVisible();
  await alice.locator('#topic_tab_done').click();
  const rows = alice.locator('#ti_done > li');
  await expect(rows).toHaveCount(2);
  const late = rows.filter({ hasText: 'Late item' });
  await expect(late).toContainText('no round');
  await expect(late.locator('.ts-done-sum')).toHaveCount(0);

  const row = rows.filter({ hasText: 'Kubernetes' });
  await expect(row.locator('.ti-rounds')).toHaveText('1 round');
  await expect(row.locator('[data-ts="done-verdict"]')).toHaveText('Well set up');
  await expect(row.locator('.ts-done-sum svg.ts-mini')).toHaveCount(1);
  const button = row.locator('button.ti-hist');
  await expect(button).toHaveAttribute('title', 'Show the T');
  await button.click();
  const view = alice.locator('#topic_box #ti_done li', { hasText: 'Kubernetes' }).locator('.ts-done');
  await expect(view).toBeVisible();
  await expect(view.locator('[data-ts="breadth"] b')).toHaveText('Enough of us can do it');
  await expect(view.locator('[data-ts="depth"] b')).toHaveText('We can teach it');
  await expect(view.locator('[data-ts="verdict"] b')).toHaveText('Well set up');
  await expect(view.locator('text[data-ts="breadth"]')).toHaveText('3 of 5 can do it alone · █ 1 more with help');
  await expect(view.locator('.spread-col')).toHaveCount(0);

  // the export: the verdict with breadth and depth as the result, the votes by level
  const [download] = await Promise.all([alice.waitForEvent('download'), alice.locator('#ti_export_csv').click()]);
  const csv = fs.readFileSync(await download.path() as string, 'utf8');
  expect(csv).toContain('Kubernetes,,Well set up (Breadth: Enough of us can do it; Depth: We can teach it),'
    + '"heard of it ×1, with help ×1, on my own ×2, can teach ×1",1,');
});

/* B-176 API: a closed T-shape item carries tshape (tshape_summary(), api/lib_tshape.php) - the same breadth, depth and
 * verdict as the board (tshape.js) for five distributions; votes_text names the levels */
test('T-shape API: closed items carry breadth, depth and verdict like the board (B-176)', async ({ browser }) => {
  const { alice, t, ids } = await setup(browser, 'TShape API');
  const uid = await getSid(alice);
  const headers = { 'X-Poker-User': uid, 'X-Poker-Team': t };
  const cases: { others: string[]; own: string; verdict: string; tshape: object; votes: string }[] = [
    { others: ['tshape0', 'tshape2', 'tshape1', 'break01'], own: 'tshape0', verdict: 'Only with help from outside the team',
      tshape: { breadth: { count: 0, of: 4, text: 'Nobody on their own' }, with_help: 1,
        depth: { level: 2, text: 'We can pitch in with help' }, new_to_me: 2 },
      votes: 'new to me ×2, heard of it ×1, with help ×1, ☕ ×1' },
    { others: ['tshape4', 'tshape1', 'tshape2', 'tshape0'], own: 'tshape1', verdict: 'Depends on one person',
      tshape: { breadth: { count: 1, of: 5, text: 'Only one of us can do it' }, with_help: 1,
        depth: { level: 4, text: 'We can teach it' }, new_to_me: 1 },
      votes: 'new to me ×1, heard of it ×2, with help ×1, can teach ×1' },
    { others: ['tshape4', 'tshape3', 'tshape2', 'qstmrk1'], own: 'tshape3', verdict: 'Well set up',
      tshape: { breadth: { count: 3, of: 4, text: 'Enough of us can do it' }, depth: { level: 4 } }, votes: '' },
    { others: ['tshape3', 'tshape3', 'tshape1', 'tshape2'], own: 'tshape0', verdict: 'Well covered, but nobody can teach it',
      tshape: { breadth: { count: 2, of: 5, text: 'Enough of us can do it' }, depth: { level: 3, text: 'We can do it' } }, votes: '' },
    // the count, not the share: 2 of 5 on their own are enough (Andreas 2026-12-11)
    { others: ['tshape4', 'tshape3', 'tshape1', 'tshape1'], own: 'tshape0', verdict: 'Well set up',
      tshape: { breadth: { count: 2, of: 5, text: 'Enough of us can do it' }, depth: { level: 4 } }, votes: '' },
  ];
  for (const [i, c] of cases.entries()) {
    const key = `TS-${i + 1}`;
    const add = await alice.request.post(`/api/topic_item_add.php?t=${encodeURIComponent(t)}`,
      asUser(uid, { form: { heading: `Topic ${i + 1}`, ext_id: key } }));
    expect(add.status(), await add.text()).toBe(200);
    const item = (await add.json()).item_id as number;
    await round(alice, t, ids, c.others, c.own);
    // the board (tshape.js)
    await expect(verdict(alice)).toHaveText(c.verdict);
    const board = { breadth: await breadth(alice).textContent(), depth: await depth(alice).textContent() };
    const next = await alice.request.post(`/api/topic_item_next.php?${new URLSearchParams({ t, item: String(item) })}`, asUser(uid));
    expect(next.status(), await next.text()).toBe(200);
    await expect(alice.locator('#round_status')).not.toHaveText('revealed');
    // the API (lib_tshape.php): the same texts
    const result = (await (await alice.request.get(`/api/v1/items/${key}`, { headers })).json()).result;
    expect(result, key).toMatchObject({ value: null, card_key: null, tshape: { ...c.tshape, verdict: c.verdict } });
    expect([result.tshape.breadth.text, result.tshape.depth.text], key).toEqual([board.breadth, board.depth]);
    if (c.votes !== '') expect(result.votes_text, key).toBe(c.votes);
  }
  // MCP items get: the same tshape and the T in words in the text
  const rpc = await alice.request.post('/mcp', { data: { jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'items', arguments: { team_id: t, uid, action: 'get', key: 'TS-2' } } } });
  expect(rpc.status()).toBe(200);
  const mcp = (await rpc.json()).result;
  expect(mcp.isError, JSON.stringify(mcp)).toBeFalsy();
  expect(mcp.structuredContent.result.tshape).toMatchObject({ verdict: 'Depends on one person', depth: { level: 4 } });
  expect(mcp.content[0].text).toContain('T-shape: Depends on one person (breadth: Only one of us can do it, 1 of 5 alone, '
    + '+1 with help; depth: We can teach it)');

  // a normal item: no tshape
  await setTeamDeck(alice, alice.url(), 'fib-classic');
  const add = await alice.request.post(`/api/topic_item_add.php?t=${encodeURIComponent(t)}`,
    asUser(uid, { form: { heading: 'Plain', ext_id: 'PL-1' } }));
  expect(add.status()).toBe(200);
  await round(alice, t, ids, ['five001', 'eight01', 'five001', 'three01'], 'five001');
  const next = await alice.request.post(`/api/topic_item_next.php?${new URLSearchParams({ t, item: String((await add.json()).item_id) })}`, asUser(uid));
  expect(next.status()).toBe(200);
  const plain = (await (await alice.request.get('/api/v1/items/PL-1', { headers })).json()).result;
  expect(plain).toMatchObject({ value: '8', votes_text: '3 ×1, 5 ×3, 8 ×1' });
  expect(plain.tshape).toBeUndefined();
});
