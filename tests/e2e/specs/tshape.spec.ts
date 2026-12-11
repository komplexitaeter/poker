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
  await expect(alice.locator('#tshape text[data-ts="breadth"]')).toHaveText('0 of 4 can do it alone · 1 more with help');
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
  await expect(breadth(alice)).toHaveText('Depends on one person');
  await expect(depth(alice)).toHaveText('We can teach it');
  await expect(verdict(alice)).toHaveText('Depends on one person');
  await expect(levelCount(alice, 0)).toHaveAttribute('data-level-count', '1');
  await expect(alice.locator('#tshape text[data-ts="breadth"]'))
    .toHaveText('1 of 5 can do it alone · 1 more with help');

  // 3) depth 4, three of four on their own (from half; ? does not count): well set up, most of us
  await newRound(alice, t);
  await round(alice, t, ids, ['tshape4', 'tshape3', 'tshape2', 'qstmrk1'], 'tshape3');
  await expect(breadth(alice)).toHaveText('Most of us can do it');
  await expect(alice.locator('#tshape text[data-ts="breadth"]')).toHaveText('3 of 4 can do it alone · 1 more with help');
  await expect(depth(alice)).toHaveText('We can teach it');
  await expect(verdict(alice)).toHaveText('Well set up');
  await expect(levelCount(alice, 0)).toHaveAttribute('data-level-count', '0');
  await expect(alice.locator('#tshape [data-ts="bar"]')).toHaveCount(1);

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
