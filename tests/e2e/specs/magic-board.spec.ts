import { test, expect, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { newPlayer, createTeam, joinAsPlayer, pageReady, asUser, getSid, setTeamDeck, addPlayersViaApi } from './helpers';

/**
 * B-169 step 3 (frontend): Magic Estimation on the board. In magic mode (html.pk-magic) the table shows the open items
 * at the edge and the deck's values as buckets; items move with the mouse or the keys (grab, drop / release), the other
 * boards follow; "New round" asks what happens with the items that have a clear estimate. Nothing in the UI sets the mode yet (step 6):
 * the test sets game_mode in the database.
 */

const DESKTOP = { width: 1400, height: 900 };
const DB_USER = ['-h127.0.0.1', '-upok_e2e', '-ppok_e2e'];

function sql(statement: string): string {
  return execFileSync('mysql', [...DB_USER, 'pok_e2e', '-N', '-B', '-r', '-e', statement],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function teamOf(url: string): string {
  const t = new URL(url).searchParams.get('t')!;
  expect(t).toMatch(/^[A-Za-z0-9_-]+$/); // safe for the SQL below
  return t;
}

async function addItem(page: Page, t: string, key: string, heading: string): Promise<number> {
  const res = await page.request.post(`/api/topic_item_add.php?t=${encodeURIComponent(t)}`,
    asUser(await getSid(page), { form: { heading, ext_id: key } }));
  expect(res.status(), await res.text()).toBe(200);
  return (await res.json()).item_id as number;
}

/* magic mode for the team (no UI before step 6); the boards follow on their next load */
function magicMode(t: string, limit: number | null = null): void {
  sql(`update pok_teams_tbl set game_mode = 'magic', magic_stroke_limit = ${limit === null ? 'null' : limit},
       magic_rev = magic_rev + 1 where id = '${t}'`);
}

const item = (page: Page, key: string) => page.locator('#magic .mg-item').filter({ has: page.locator('.mg-key', { hasText: new RegExp(`^${key}$`) }) });
const bucket = (page: Page, cardKey: string) => page.locator(`#magic [data-mg-bucket="${cardKey}"]`);
const edge = (page: Page) => page.locator('#magic .mg-rail');

async function dragTo(page: Page, key: string, target: ReturnType<typeof bucket>): Promise<void> {
  // both ends in view first: with buckets of 170 px the target may lie beyond the visible part of the scale, and a
  // board update between locating and measuring would detach the element (boundingBox null)
  await expect(item(page, key)).toBeVisible();
  // the table is built again when the state changes (an own drop just before): try again on a replaced element
  await expect(async () => {
    await target.scrollIntoViewIfNeeded({ timeout: 2000 });
    await item(page, key).scrollIntoViewIfNeeded({ timeout: 2000 });
  }).toPass({ timeout: 10_000 });
  await expect(target).toBeVisible();
  // measure until both stand (a redraw right after an own drop: a moment without a box)
  let from: { x: number; y: number } | null = null;
  let to: { x: number; y: number; width: number; height: number } | null = null;
  await expect.poll(async () => {
    from = await item(page, key).boundingBox();
    to = await target.boundingBox();
    return from !== null && to !== null;
  }).toBe(true);
  from = from!;
  to = to!;
  await page.mouse.move(from.x + 20, from.y + 10);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y + 30, { steps: 4 });
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await expect(target).toHaveClass(/target/);
  await page.mouse.up();
}

/* the view of the scale for this browser: 'columns' is the default (Andreas 2026-12-02), 'lanes' by the switch */
async function inView(page: Page, view: 'lanes' | 'columns'): Promise<Page> {
  // only as the starting view: a switch on the board stays after a reload
  await page.addInitScript(v => { try { if (!localStorage.getItem('MAGIC_VIEW')) localStorage.setItem('MAGIC_VIEW', v); } catch (e) { /* none */ } }, view);
  return page;
}

async function setup(browser: any, name: string, view: 'lanes' | 'columns' = 'lanes') {
  const alice = await inView(await newPlayer(browser, { viewport: DESKTOP }), view);
  const url = await createTeam(alice, name);
  await joinAsPlayer(alice, url, 'Alice');
  const t = teamOf(url);
  await addItem(alice, t, 'TIX-1', 'Password reset via email');
  await addItem(alice, t, 'TIX-2', 'Login with SSO');
  await addItem(alice, t, 'TIX-3', 'Export as CSV');
  return { alice, url, t };
}

test('magic mode: the edge and the scale; mouse and keys move items, the other board follows', async ({ browser }) => {
  const { alice, url, t } = await setup(browser, 'Magic Board');
  const bob = await newPlayer(browser, { viewport: DESKTOP });
  await joinAsPlayer(bob, url, 'Bob');

  // planning poker as before: no magic table
  await expect(alice.locator('#magic')).toBeHidden();
  await expect(alice.locator('html')).not.toHaveClass(/pk-magic/);

  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  await expect(alice.locator('html')).toHaveClass(/pk-magic/);
  await expect(alice.locator('#magic')).toBeVisible();
  await expect(alice.locator('#cbox')).toBeHidden();
  await expect(alice.locator('#ctl')).toBeHidden(); // the deck
  await expect(edge(alice).locator('.mg-item')).toHaveCount(3);
  await expect(edge(alice).locator('.mg-sl')).toHaveText('not estimated · 3');
  // the buckets: the value cards of the deck on the scale, the control cards in their own section
  await expect(bucket(alice, 'five001')).toBeVisible();
  await expect(alice.locator('#magic .mg-controls .mg-bucket').first()).toBeVisible();
  // no info line under the scale (Andreas): the full text of a card is the tooltip of its head
  await expect(alice.locator('#magic_info, #magic .mg-info')).toHaveCount(0);
  await expect(alice.locator('#magic .mg-controls .mg-bucket .mg-bh').first()).toHaveAttribute('title', /\S/);
  await expect(alice.locator('#magic .mg-banner')).toHaveCount(0); // no line on top of the table either
  // no column in magic estimation (round model of 2026-12-02): the table takes the whole width
  await expect(alice.locator('#sidebar')).toBeHidden();
  await expect(alice.locator('#side_rail')).toBeHidden();
  const widths = await alice.evaluate(() => [document.querySelector('#table')!.getBoundingClientRect().right, window.innerWidth]);
  expect(widths[1] - widths[0]).toBeLessThan(20);
  // the letter keys of the deck pick nothing here
  await alice.keyboard.press('KeyQ');

  // mouse: drag TIX-1 into 5
  await dragTo(alice, 'TIX-1', bucket(alice, 'five001'));
  await expect(bucket(alice, 'five001').locator('.mg-item')).toHaveCount(1);
  await expect(item(alice, 'TIX-1')).toHaveAttribute('aria-label', /in bucket 5/);
  // the other board follows (pull, magic_rev)
  await bob.reload(); // Bob's board loaded before the mode changed; afterwards it follows by itself
  await pageReady(bob);
  await expect(bucket(bob, 'five001').locator('.mg-item')).toHaveText(/TIX-1/);

  // moving it on to 8 gives a stroke; Bob sees it without reloading
  await dragTo(alice, 'TIX-1', bucket(alice, 'eight01'));
  await expect(bucket(bob, 'eight01').locator('.mg-item')).toHaveText(/TIX-1/);
  await expect(item(bob, 'TIX-1').locator('.mg-tally')).toHaveCount(1);
  await expect(item(bob, 'TIX-1')).toHaveAttribute('aria-label', /moved 1 time/);

  // keys: Enter picks, the arrows choose the bucket, Enter puts it there
  const order = await alice.locator('#magic [data-mg-bucket]').evaluateAll(els => els.map(el => (el as HTMLElement).dataset.mgBucket));
  expect(order[0]).toBe(''); // the edge first, then the values, then the control cards
  await item(alice, 'TIX-2').focus();
  await alice.keyboard.press('Enter');
  await expect(item(alice, 'TIX-2')).toHaveClass(/picked/);
  await alice.keyboard.press('ArrowRight');
  await alice.keyboard.press('ArrowRight');
  await expect(alice.locator(`#magic [data-mg-bucket="${order[2]}"]`)).toHaveClass(/target/);
  await alice.keyboard.press('Enter');
  await expect(alice.locator(`#magic [data-mg-bucket="${order[2]}"] .mg-item`)).toHaveText(/TIX-2/);
  await expect(bucket(bob, order[2]!).locator('.mg-item')).toHaveText(/TIX-2/);

  // Escape cancels a pick: nothing moves, the item is free again
  await item(alice, 'TIX-3').focus();
  await alice.keyboard.press('Enter');
  await expect(item(alice, 'TIX-3')).toHaveClass(/picked/);
  await alice.keyboard.press('ArrowRight');
  await alice.keyboard.press('Escape');
  await expect(item(alice, 'TIX-3')).not.toHaveClass(/picked/);
  await expect(edge(alice).locator('.mg-item')).toHaveText([/TIX-3/]);
  await expect(alice.locator('html')).toHaveClass(/pk-magic/);

  // click, then a bucket
  await item(alice, 'TIX-3').click();
  await expect(item(alice, 'TIX-3')).toHaveClass(/picked/);
  await bucket(alice, 'three01').click({ position: { x: 8, y: 8 } });
  await expect(bucket(alice, 'three01').locator('.mg-item')).toHaveText(/TIX-3/);
});

test('observers do not move items', async ({ browser }) => {
  const { alice, url, t } = await setup(browser, 'Magic Observer');
  magicMode(t);
  const olga = await newPlayer(browser, { viewport: DESKTOP });
  await olga.goto(url);
  await olga.locator('#nameinput').fill('Olga');
  await olga.locator('#become_observer_btn').click();
  await expect(olga.locator('html')).toHaveClass(/pk-magic/);
  await expect(olga.locator('#magic .mg-banner')).toHaveCount(0); // no line on top any more
  await item(olga, 'TIX-1').click();
  await expect(olga.locator('#toast')).toContainText('only players move items');
  await expect(item(olga, 'TIX-1')).not.toHaveClass(/picked/);
  await item(olga, 'TIX-1').focus();
  await olga.keyboard.press('Enter');
  await expect(item(olga, 'TIX-1')).not.toHaveClass(/picked/);
  await expect(edge(alice).locator('.mg-item')).toHaveCount(3);
});

test('New round: strokes back to 0; the items with a clear estimate close or stay open', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic New Round');
  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  const dialog = alice.locator('#magic_new_round');
  const newRound = alice.locator('#magic_new_round_btn');
  // at the right end of the meeples' row, in one row left of the switch Lanes | Columns: the same height, centred,
  // a fixed width (the lock badge fits in, nothing grows)
  const place = await alice.evaluate(() => {
    const b = document.querySelector('#magic_new_round_btn')!.getBoundingClientRect();
    const v = document.querySelector('#magic .mg-view')!.getBoundingClientRect();
    return { left: b.right <= v.left, sameHeight: Math.abs(b.height - v.height) < 1,
             centred: Math.abs((b.top + b.bottom) / 2 - (v.top + v.bottom) / 2) < 1, width: Math.round(b.width) };
  });
  expect(place).toEqual({ left: true, sameHeight: true, centred: true, width: 200 });

  // nothing to do yet (no estimate, no move, no lock): greyed out, the reason as tooltip, a click opens nothing
  await expect(newRound).toHaveAttribute('aria-disabled', 'true');
  await expect(newRound).toHaveAttribute('title', 'Nothing to finish yet');
  await newRound.click({ force: true }); // Playwright waits for aria-disabled buttons otherwise
  await alice.waitForTimeout(300);
  await expect(dialog).toBeHidden();

  // TIX-2 on a control card first: no clear estimate, no stroke - still nothing to do
  const control = alice.locator('#magic .mg-controls .mg-bucket').first();
  await dragTo(alice, 'TIX-2', control);
  await expect(control.locator('.mg-item')).toHaveText(/TIX-2/);
  await expect(newRound).toHaveAttribute('aria-disabled', 'true');
  // a move to another place is a stroke: something to take back - the plain question
  await dragTo(alice, 'TIX-2', alice.locator('#magic .mg-controls .mg-bucket').nth(1));
  await expect(newRound).toHaveAttribute('aria-disabled', 'false');
  await expect(newRound).not.toHaveAttribute('title', /./);
  await newRound.click();
  await expect(dialog).toBeVisible();
  await expect(alice.locator('#magic_new_round_text')).toHaveText('Start a new round?');
  await expect(dialog.getByRole('button', { name: /^Finish/ })).toBeHidden();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await dragTo(alice, 'TIX-2', control);

  // TIX-1 in 5, moved on to 8 (a stroke); TIX-2 on a control card (no clear estimate)
  await dragTo(alice, 'TIX-1', bucket(alice, 'five001'));
  await dragTo(alice, 'TIX-1', bucket(alice, 'eight01'));
  await expect(item(alice, 'TIX-1')).toHaveAttribute('aria-label', /moved 1 time/);
  await expect(control.locator('.mg-item')).toHaveText(/TIX-2/);

  // Keep on board: the strokes go, everything stays where it is
  await newRound.click();
  await expect(alice.locator('#magic_new_round_text')).toHaveText('You’re starting a new round. What should happen to the 1 estimated item?');
  await dialog.getByRole('button', { name: 'Keep on board' }).click();
  await expect(dialog).toBeHidden();
  await expect(item(alice, 'TIX-1')).not.toHaveAttribute('aria-label', /moved/);
  await expect(bucket(alice, 'eight01').locator('.mg-item')).toHaveText(/TIX-1/);
  expect(sql(`select count(*) from pok_topic_items_tbl where team_id = '${t}' and status = 'open'`)).toBe('3');

  // Close: the clear one is done with its value and leaves the board, the others stay
  await newRound.click();
  await dialog.getByRole('button', { name: 'Finish 1 item' }).click();
  await expect(item(alice, 'TIX-1')).toHaveCount(0);
  await expect(control.locator('.mg-item')).toHaveText(/TIX-2/);
  await expect(edge(alice).locator('.mg-item')).toHaveText([/TIX-3/]);
  expect(sql(`select concat(status, ' ', result_card_key) from pok_topic_items_tbl where team_id = '${t}' and ext_id = 'TIX-1'`))
    .toBe('done eight01');
  // after the round: nothing to do again (TIX-2 on a control card, the strokes back to 0)
  await expect(newRound).toHaveAttribute('aria-disabled', 'true');
  await expect(newRound).toHaveAttribute('title', 'Nothing to finish yet');
});

test('New round: the dialog like "leave this item" (rows with a line below); locked items as a badge on the button', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic New Round Locks');
  magicMode(t, 2);
  await alice.reload();
  await pageReady(alice);
  const dialog = alice.locator('#magic_new_round');
  const newRound = alice.locator('#magic_new_round_btn');
  const badge = newRound.locator('.mg-nr-lock');
  await expect(badge).toBeHidden();
  await expect(newRound).toHaveAttribute('aria-label', 'New round');

  // TIX-1: two bucket changes -> locked at the limit; TIX-2 with a clear estimate
  await dragTo(alice, 'TIX-1', bucket(alice, 'three01'));
  await dragTo(alice, 'TIX-1', bucket(alice, 'five001'));
  await dragTo(alice, 'TIX-1', bucket(alice, 'eight01'));
  await expect(item(alice, 'TIX-1')).toHaveClass(/maxed/);
  await dragTo(alice, 'TIX-2', bucket(alice, 'three01'));
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText('1');
  // the badge fits into the button: it keeps its width and stays on one line
  const box = await newRound.evaluate(el => ({ w: Math.round(el.getBoundingClientRect().width), fits: el.scrollWidth <= el.clientWidth }));
  expect(box).toEqual({ w: 200, fits: true });
  await expect(newRound).toHaveAttribute('aria-label', 'New round, 1 locked item');

  await newRound.click();
  await expect(dialog).toHaveClass(/leave-item/);
  await expect(alice.locator('#magic_new_round_text')).toHaveText('You’re starting a new round. What should happen to the 1 estimated item?');
  await expect(alice.locator('#magic_new_round_locks')).toHaveText('1 locked item can be moved again.');
  await expect(dialog.locator('.leave-opt:visible .leave-opt-t')).toHaveText(['Finish 1 item', 'Keep on board']);
  await expect(dialog.locator('.leave-opt:visible .leave-opt-h')).toHaveText(['Done – the estimates are kept', 'They stay open and can be moved again']);
  await expect(dialog.locator('[data-close="1"]')).toBeFocused();
  await dialog.getByRole('button', { name: 'Keep on board' }).click();
  await expect(dialog).toBeHidden();
  await expect(badge).toBeHidden(); // New round let the locked item move again
  await expect(item(alice, 'TIX-1')).not.toHaveClass(/maxed/);
});

test('a pick that waits lets the item go: another player can take it', async ({ browser }) => {
  const { alice, url, t } = await setup(browser, 'Magic Pick Idle');
  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  const bob = await newPlayer(browser, { viewport: DESKTOP });
  await joinAsPlayer(bob, url, 'Bob');
  await expect(bob.locator('html')).toHaveClass(/pk-magic/);

  await alice.evaluate('gMagicPickIdleMs = 1500'); // test hook: 30 s in the app
  await item(alice, 'TIX-1').click();
  await expect(item(alice, 'TIX-1')).toHaveClass(/picked/);
  // Alice holds it: Bob cannot take it (a grab does not notify; the live view of holds comes with step 5)
  await item(bob, 'TIX-1').click();
  await expect(bob.locator('#toast')).toContainText('moving TIX-1 right now');
  await expect(item(bob, 'TIX-1')).not.toHaveClass(/picked/);

  // nothing happens: Alice's pick lets go, Bob can move the item
  await expect(alice.locator('#toast')).toContainText('TIX-1 was put back');
  await expect(item(alice, 'TIX-1')).not.toHaveClass(/picked/);
  await dragTo(bob, 'TIX-1', bucket(bob, 'five001'));
  await expect(bucket(alice, 'five001').locator('.mg-item')).toHaveText(/TIX-1/);
});

test('no active item in magic estimation: no "now" in the items list, no item in the column', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic Items');
  // planning poker: the first item is the active one
  await expect(alice.locator('#topic')).toContainText('Password reset via email');
  await expect(alice.locator('#rail_item')).toHaveAttribute('aria-label', /3 open items/);
  await alice.locator('#topic_btn').click();
  await alice.locator('#topic_tab_open').click();
  await expect(alice.locator('#ti_open .ti-it.now .ti-tag')).toHaveText('now');
  await expect(alice.locator('#topic_panel_open .ti-note')).toHaveText('The top item is shown to everyone.');
  await alice.keyboard.press('Escape');

  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  await expect(alice.locator('html')).toHaveClass(/pk-magic/);
  await expect(alice.locator('#topic')).toBeHidden(); // no item in the column
  await expect(alice.locator('#rail_item')).toBeHidden();
  await expect(alice.locator('#nextitem_btn')).toBeHidden();
  await alice.locator('#topic_btn').click();
  await alice.locator('#topic_tab_open').click();
  await expect(alice.locator('#ti_open .ti-it')).toHaveCount(3);
  await expect(alice.locator('#ti_open .ti-it.now')).toHaveCount(0);
  await expect(alice.locator('#ti_open .ti-tag')).toHaveCount(0);
  await expect(alice.locator('#topic_panel_open .ti-note')).toHaveText('All open items are on the table, in this order.');
});

test('columns: the scale in one row scrolls sideways, the arrows count the buckets beyond', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic Row', 'columns');
  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  // the 12 values of Fibonacci do not fit: one row that scrolls
  await expect(alice.locator('#magic [data-mg-view="columns"]')).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => alice.locator('#magic .mg-scale > .mg-bucket').count()).toBeGreaterThan(8); // drawn
  const tops = await alice.locator('#magic .mg-scale > .mg-bucket').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().top)));
  expect(tops.length).toBeGreaterThan(8);
  expect(new Set(tops).size).toBe(1); // one row
  const hs = alice.locator('#magic .mg-scale-wrap > .mg-hs');
  await expect(hs).toHaveClass(/can-r/);
  await expect(hs).not.toHaveClass(/can-l/);
  const right = hs.locator('.mg-hs-arrow.right');
  await expect(right).toBeVisible();
  expect(Number(await right.locator('.mg-hn').textContent())).toBeGreaterThan(0);
  await right.click();
  await expect(hs).toHaveClass(/can-l/);
  await expect.poll(() => alice.locator('#magic .mg-scale').evaluate(el => el.scrollLeft)).toBeGreaterThan(0);

  // dragging at the right end scrolls the row: an item reaches ∞ (the last bucket)
  await alice.waitForTimeout(800); // the smooth scroll of the arrow has ended
  await alice.locator('#magic .mg-scale').evaluate(el => el.scrollTo({ left: 0, behavior: 'instant' }));
  await expect(hs).not.toHaveClass(/can-l/);
  const from = (await item(alice, 'TIX-1').boundingBox())!;
  const row = (await alice.locator('#magic .mg-scale').boundingBox())!;
  await alice.mouse.move(from.x + 20, from.y + 10);
  await alice.mouse.down();
  await alice.mouse.move(from.x + 40, from.y + 30, { steps: 4 });
  await alice.mouse.move(row.x + row.width - 20, row.y + row.height / 2, { steps: 8 });
  await expect(hs).toHaveClass(/auto-r/);
  await expect(hs).not.toHaveClass(/can-r/, { timeout: 10_000 }); // scrolled to the end
  await alice.mouse.move(row.x + row.width - 30, row.y + row.height / 2, { steps: 2 });
  const last = alice.locator('#magic .mg-scale > .mg-bucket').last();
  await expect(last).toHaveClass(/target/);
  await alice.mouse.up();
  await expect(last.locator('.mg-item')).toHaveText(/TIX-1/);
});

test('step 4: touch – drag at the grip; a tap picks, a tap on a bucket puts it there', async ({ browser }) => {
  const { alice, url, t } = await setup(browser, 'Magic Touch');
  magicMode(t);
  const phone = await newPlayer(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await joinAsPlayer(phone, url, 'Pat');
  await expect(phone.locator('html')).toHaveClass(/pk-magic/);
  await expect(phone.locator('#magic .mg-view')).toBeHidden(); // phones: no switch (the list)
  // phones: "New round" at the right end of the meeples' row, no column below the table
  await expect(phone.locator('#magic_new_round_btn')).toBeVisible();
  await expect(phone.locator('#sidebar')).toBeHidden();
  const grip = item(phone, 'TIX-1').locator('.mg-grip');
  await expect(grip).toBeVisible();
  const target = bucket(phone, 'one0001');
  await target.scrollIntoViewIfNeeded();
  const g = (await grip.boundingBox())!;
  const b = (await target.boundingBox())!;
  // real touch events (pointerType touch) through the DevTools protocol
  const cdp = await phone.context().newCDPSession(phone);
  const touch = (type: string, x: number, y: number) => cdp.send('Input.dispatchTouchEvent',
    { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] } as any);
  const steps = 10;
  await touch('touchStart', g.x + g.width / 2, g.y + g.height / 2);
  for (let i = 1; i <= steps; i++) {
    await touch('touchMove', g.x + (b.x + 30 - g.x) * i / steps, g.y + (b.y + b.height / 2 - g.y) * i / steps);
  }
  await expect(target).toHaveClass(/target/);
  await touch('touchEnd', 0, 0);
  await expect(target.locator('.mg-item')).toHaveText(/TIX-1/);
  await expect(bucket(alice, 'one0001').locator('.mg-item')).toHaveText(/TIX-1/);

  // a tap on an item picks it, a tap on a bucket puts it there
  await item(phone, 'TIX-2').tap();
  await expect(item(phone, 'TIX-2')).toHaveClass(/picked/);
  await bucket(phone, 'two0001').tap({ position: { x: 8, y: 8 } });
  await expect(bucket(phone, 'two0001').locator('.mg-item')).toHaveText(/TIX-2/);
});

test('step 4: meeples instead of cards; reactions aim at them; anonymous mode: no names, nothing to aim at', async ({ browser }) => {
  const { alice, url, t } = await setup(browser, 'Magic People');
  const bob = await newPlayer(browser, { viewport: DESKTOP });
  await joinAsPlayer(bob, url, 'Bob');
  const olga = await newPlayer(browser, { viewport: DESKTOP });
  await olga.goto(url);
  await olga.locator('#nameinput').fill('Olga');
  await olga.locator('#become_observer_btn').click();
  magicMode(t);
  for (const page of [alice, bob, olga]) { // nothing tells the boards about the mode set in the database
    await page.reload();
    await pageReady(page);
  }
  const people = alice.locator('#magic_people');
  await expect(people.locator('.mg-players .mg-who')).toHaveCount(2);
  await expect(people.locator('.mg-players .mg-who').first()).toHaveClass(/is-me/); // the own one first
  await expect(people.locator('.mg-players .mg-who .mg-nm')).toHaveText(['Alice', 'Bob']);
  await expect(people.locator('.mg-observers .mg-who .mg-nm')).toHaveText(['Olga']);
  await expect(people.locator('.mg-obs-label')).toBeVisible();
  // a nudge at Bob's meeple: Bob's board shakes his own one
  const bobMeeple = people.locator('.mg-players .mg-who').nth(1);
  await bobMeeple.hover();
  await bobMeeple.locator('.nudge').click();
  await expect(bob.locator('#magic_people .mg-who.is-me')).toHaveClass(/is-nudged/);
  // an emoji at Olga lands on her meeple on every board
  const olgaMeeple = people.locator('.mg-observers .mg-who');
  await olgaMeeple.hover();
  await olgaMeeple.locator('.react').click();
  await alice.locator('#react_bar button[data-react]').first().click();
  await expect(olga.locator('#magic_people .mg-who.is-me .react-land')).toHaveCount(1);

  // anonymous mode: the others are meeples without name and without anything to aim at
  sql(`update pok_teams_tbl set anonymous_mode = 1 where id = '${t}'`);
  await alice.reload();
  await pageReady(alice);
  await expect(people.locator('.mg-players .mg-who')).toHaveCount(2);
  await expect(people.locator('.mg-players .mg-who .mg-nm')).toHaveText(['Alice', '']);
  const anon = people.locator('.mg-players .mg-who.mg-anon');
  await expect(anon).toHaveCount(1);
  await expect(anon).toHaveAttribute('data-mkey', '');
  await expect(anon.locator('.react, .nudge')).toHaveCount(0);
  await expect(people.locator('.mg-players')).not.toContainText('Bob');
});

test('the circles below a meeple can be reached with the mouse: the hover stays on the way down', async ({ browser }) => {
  const { alice, url, t } = await setup(browser, 'Magic Hover');
  const bob = await newPlayer(browser, { viewport: DESKTOP });
  await joinAsPlayer(bob, url, 'Bob');
  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  const players = alice.locator('#magic_people .mg-players .mg-who');
  await expect(players).toHaveCount(2);
  for (const [meeple, name] of [[players.nth(1), 'Bob'], [players.first(), 'Alice']] as const) {
    const box = (await meeple.locator('.obs-name').boundingBox())!;
    await alice.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const del = meeple.locator('.delete');
    await expect(del).toHaveCSS('opacity', '1');
    const target = (await del.boundingBox())!;
    // the own meeple has no nudge and no smiley: its trash can sits right below the name (no empty places above it)
    if (name === 'Alice') expect(target.y - (box.y + box.height)).toBeLessThan(target.height);
    else expect(target.y - (box.y + box.height)).toBeGreaterThan(2 * target.height);
    // slowly from the name down to the trash can, as a person moves the mouse (no jump)
    await alice.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
    await expect(del).toHaveCSS('opacity', '1');
    await alice.mouse.down();
    await alice.mouse.up();
    await expect(alice.locator('#rm_confirm')).toBeVisible();
    if (name === 'Bob') await expect(alice.locator('#rm_confirm .rm-name')).toHaveText('Bob');
    await alice.locator('#rm_confirm .rm-cancel').click();
    await expect(alice.locator('#rm_confirm')).toBeHidden();
    await alice.mouse.move(5, 5);
  }
});

test('a player can be taken off the table at the meeple: the trash can asks first; not at nameless meeples', async ({ browser }) => {
  const { alice, url, t } = await setup(browser, 'Magic Remove');
  const bob = await newPlayer(browser, { viewport: DESKTOP });
  await joinAsPlayer(bob, url, 'Bob');
  magicMode(t);
  for (const page of [alice, bob]) {
    await page.reload();
    await pageReady(page);
  }
  const players = alice.locator('#magic_people .mg-players .mg-who');
  await expect(players).toHaveCount(2);
  const me = players.first();
  const bobMeeple = players.nth(1);
  await expect(me.locator('.delete')).toHaveAttribute('aria-label', 'Remove yourself from the table');
  await expect(bobMeeple.locator('.delete')).toHaveAttribute('aria-label', 'Remove Bob from the table');
  await expect(bobMeeple.locator('.delete')).toHaveCSS('opacity', '0'); // like the other circles: on hover / focus
  await bobMeeple.hover();
  await expect(bobMeeple.locator('.delete')).toHaveCSS('opacity', '1');
  await bobMeeple.locator('.delete').click();
  await expect(alice.locator('#rm_confirm')).toBeVisible();
  await expect(alice.locator('#rm_confirm .rm-name')).toHaveText('Bob');
  await alice.locator('#rm_confirm .rm-cancel').click(); // cancel: nothing happens
  await expect(players).toHaveCount(2);
  await bobMeeple.hover();
  await bobMeeple.locator('.delete').click();
  await alice.locator('#rm_confirm .rm-ok').click();
  await expect(players).toHaveCount(1);
  await expect(bob.locator('#overlay_name_input')).toHaveClass(/visible/); // Bob is off the table (can rejoin)

  // anonymous mode: no trash can at the nameless meeples, the own one keeps it
  await bob.locator('#become_player_btn').click();
  await expect(players).toHaveCount(2);
  sql(`update pok_teams_tbl set anonymous_mode = 1 where id = '${t}'`);
  await alice.reload();
  await pageReady(alice);
  await expect(alice.locator('#magic_people .mg-players .mg-who.mg-anon .delete')).toHaveCount(0);
  await expect(alice.locator('#magic_people .mg-players .mg-who.is-me .delete')).toHaveCount(1);
});

test('large screens: the edge is a strip above the scale that scrolls sideways; strip -> bucket -> strip', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic Strip', 'columns'); // the strip: in the columns view
  await alice.setViewportSize({ width: 1280, height: 800 });
  for (let i = 4; i <= 14; i++) await addItem(alice, t, `TIX-${i}`, `Item number ${i}`);
  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  const strip = edge(alice);
  // above the scale, as wide as the scale
  const s = (await strip.boundingBox())!;
  const scale = (await alice.locator('#magic .mg-scale').boundingBox())!;
  expect(s.y + s.height).toBeLessThanOrEqual(scale.y);
  expect(Math.abs(s.x - scale.x)).toBeLessThan(40);
  // one row: 10 open items in backlog order, the rest a stack at the right end
  const tops = await strip.locator('.mg-drop > .mg-item').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().top)));
  expect(tops).toHaveLength(10);
  expect(new Set(tops).size).toBe(1);
  await expect(strip.locator('.mg-sl')).toHaveText('not estimated · 14');
  await expect(strip.locator('.mg-pile-n')).toHaveText('+3 more · backlog order');
  // sideways: arrows with the number beyond
  const hs = strip.locator('.mg-hs');
  await expect(hs).toHaveClass(/can-r/);
  expect(Number(await hs.locator('.mg-hs-arrow.right .mg-hn').textContent())).toBeGreaterThan(0);
  await hs.locator('.mg-hs-arrow.right').click();
  await expect(hs).toHaveClass(/can-l/);

  // strip -> bucket -> strip (back at its backlog place)
  await strip.locator('.mg-drop').evaluate(el => el.scrollTo({ left: 0, behavior: 'instant' }));
  await dragTo(alice, 'TIX-2', bucket(alice, 'three01'));
  await expect(bucket(alice, 'three01').locator('.mg-item')).toHaveText(/TIX-2/);
  await expect(strip.locator('.mg-sl')).toHaveText('not estimated · 13');
  await dragTo(alice, 'TIX-2', strip);
  await expect(strip.locator('.mg-drop > .mg-item').nth(1)).toHaveText(/TIX-2/);
  await expect(strip.locator('.mg-sl')).toHaveText('not estimated · 14');
});

/* nothing of a drag may stay behind: no item under the pointer, no placeholder, no target */
async function noDragLeft(page: Page): Promise<void> {
  await expect(page.locator('body > .mg-flyer')).toHaveCount(0);
  await expect(page.locator('#magic .mg-item.lifted')).toHaveCount(0);
  await expect(page.locator('#magic .target')).toHaveCount(0);
}

test('every end of a drag clears it: same bucket, Escape, a denied grab, the window losing the focus', async ({ browser }) => {
  const { alice, url, t } = await setup(browser, 'Magic Drag End');
  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  await dragTo(alice, 'TIX-1', bucket(alice, 'five001'));
  await expect(bucket(alice, 'five001').locator('.mg-item')).toHaveText(/TIX-1/);
  await noDragLeft(alice);

  // dropped in the same bucket: nothing changes on the server, the table is not built again - the drag still goes
  await dragTo(alice, 'TIX-1', bucket(alice, 'five001'));
  await noDragLeft(alice);
  await expect(bucket(alice, 'five001').locator('.mg-item')).toHaveCount(1);
  await expect(item(alice, 'TIX-1')).toHaveAttribute('aria-label', /in bucket 5(?!.*moved)/);

  // Escape while dragging: back where it was
  const from = (await item(alice, 'TIX-2').boundingBox())!;
  const to = (await bucket(alice, 'eight01').boundingBox())!;
  await alice.mouse.move(from.x + 20, from.y + 10);
  await alice.mouse.down();
  await alice.mouse.move(from.x + 40, from.y + 30, { steps: 4 });
  await alice.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 });
  await expect(alice.locator('body > .mg-flyer')).toHaveCount(1);
  await alice.keyboard.press('Escape');
  await noDragLeft(alice);
  await alice.mouse.up();
  await expect(bucket(alice, 'eight01').locator('.mg-item')).toHaveCount(0);
  await expect(edge(alice).locator('.mg-item')).toHaveText([/TIX-2/, /TIX-3/]);

  // the window loses the focus while dragging
  await alice.mouse.move(from.x + 20, from.y + 10);
  await alice.mouse.down();
  await alice.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 });
  await expect(alice.locator('body > .mg-flyer')).toHaveCount(1);
  await alice.evaluate(() => window.dispatchEvent(new Event('blur')));
  await noDragLeft(alice);
  await alice.mouse.up();
  await expect(bucket(alice, 'eight01').locator('.mg-item')).toHaveCount(0);

  // a grab that the server refuses (someone else holds it): the drag goes, the item stays
  const bob = await newPlayer(browser, { viewport: DESKTOP });
  await joinAsPlayer(bob, url, 'Bob');
  await expect(bob.locator('html')).toHaveClass(/pk-magic/);
  await item(bob, 'TIX-3').click(); // Bob picks (holds) TIX-3
  await expect(item(bob, 'TIX-3')).toHaveClass(/picked/);
  const f3 = (await item(alice, 'TIX-3').boundingBox())!;
  await alice.mouse.move(f3.x + 20, f3.y + 10);
  await alice.mouse.down();
  await alice.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 });
  await expect(alice.locator('#toast')).toContainText('moving TIX-3');
  await noDragLeft(alice);
  await alice.mouse.up();
  await noDragLeft(alice);
  await expect(bucket(alice, 'eight01').locator('.mg-item')).toHaveCount(0);
});

test('compact buckets: the titles line up, the strokes sit at the right end', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic Compact', 'columns'); // full columns get compact
  for (let i = 4; i <= 9; i++) await addItem(alice, t, `TIX-${i}`, `Item ${i}`); // keys of one width
  magicMode(t);
  await alice.setViewportSize({ width: 1400, height: 600 }); // low: the bucket gets full sooner
  await alice.reload();
  await pageReady(alice);
  // TIX-1 gets a stroke (5 -> 3), then everything into 3
  await dragTo(alice, 'TIX-1', bucket(alice, 'five001'));
  await expect(bucket(alice, 'five001').locator('.mg-item')).toHaveCount(1);
  let n = 0;
  for (const key of ['TIX-1', 'TIX-2', 'TIX-3', 'TIX-4', 'TIX-5', 'TIX-6', 'TIX-7', 'TIX-8', 'TIX-9']) {
    await dragTo(alice, key, bucket(alice, 'three01'));
    await expect(bucket(alice, 'three01').locator('.mg-item')).toHaveCount(++n);
  }
  await expect(bucket(alice, 'three01')).toHaveClass(/crowded/);
  const lefts = await bucket(alice, 'three01').locator('.mg-item .mg-t').evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().left)));
  expect(new Set(lefts).size).toBe(1); // TIX-1 (with a stroke) like the others
});

test('sideways scrolling: wheel steps move the scale evenly (no snapping back); it opens at the start', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic Wheel', 'columns'); // 12 values do not fit side by side
  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  const scale = alice.locator('#magic .mg-scale');
  const left = () => scale.evaluate(el => el.scrollLeft);
  expect(await left()).toBe(0);
  const box = (await scale.boundingBox())!;
  await alice.mouse.move(box.x + 200, box.y + box.height / 2);
  const steps: number[] = [];
  for (let i = 0; i < 8; i++) {
    await alice.mouse.wheel(30, 0);
    await expect.poll(left).toBeGreaterThanOrEqual(30 * (i + 1) - 1);
    steps.push(await left());
  }
  steps.forEach((v, i) => expect(v).toBeGreaterThan(i === 0 ? 0 : steps[i - 1])); // only forward
  await alice.waitForTimeout(600);
  expect(await left()).toBe(steps[steps.length - 1]); // stays where it was put
  await expect(alice.locator('#magic .mg-scale-wrap > .mg-hs')).toHaveClass(/can-l/);

  // another view and back, and a reload: the scale starts at the left again
  await alice.locator('#magic [data-mg-view="lanes"]').click();
  await alice.locator('#magic [data-mg-view="columns"]').click();
  expect(await left()).toBe(0);
  await alice.mouse.move(box.x + 200, box.y + box.height / 2);
  await alice.mouse.wheel(120, 0);
  await expect.poll(left).toBeGreaterThan(0);
  await alice.reload();
  await pageReady(alice);
  await alice.waitForTimeout(500);
  expect(await left()).toBe(0);
  await expect(alice.locator('#magic .mg-scale-wrap > .mg-hs')).not.toHaveClass(/can-l/);
});

test('lanes: one lane per value top to bottom, chips for the lanes beyond, the view is remembered', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic Lanes');
  await alice.setViewportSize({ width: 1280, height: 800 });
  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  await expect(alice.locator('#magic')).toHaveClass(/mg-view-lanes/);
  await expect(alice.locator('#magic [data-mg-view="lanes"]')).toHaveAttribute('aria-checked', 'true');
  // no headings on the table
  await expect(alice.locator('#magic .mg-scale-bar, #magic .mg-controls .mg-sl')).toHaveCount(0);
  // the switch: at the right end of the row with the meeples (no row of its own above the scale)
  const where = () => alice.evaluate(() => {
    const sw = document.querySelector('#magic .mg-view')!.getBoundingClientRect();
    const people = document.querySelector('#magic_people')!.getBoundingClientRect();
    const table = document.querySelector('#magic')!.getBoundingClientRect();
    const scale = document.querySelector('#magic .mg-scale-wrap')!.getBoundingClientRect();
    return { right: table.right - sw.right, overlapsPeople: sw.top < people.bottom && sw.bottom > people.top,
             aboveScale: sw.bottom <= scale.top, x: Math.round(sw.left), y: Math.round(sw.top) };
  });
  const lanesPlace = await where();
  expect(lanesPlace.right).toBeLessThan(20);
  expect(lanesPlace.overlapsPeople).toBe(true);
  expect(lanesPlace.aboveScale).toBe(true);
  // the lanes: one below the other, the smallest value on top; the edge is a column on the left
  const lanes = alice.locator('#magic .mg-scale > .mg-bucket');
  const boxes = await lanes.evaluateAll(els => els.map(el => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; }));
  expect(boxes.length).toBe(12);
  expect(new Set(boxes.map(b => b[0])).size).toBe(1);
  boxes.forEach((b, i) => { if (i > 0) expect(b[1]).toBeGreaterThan(boxes[i - 1][1]); });
  await expect(lanes.first()).toHaveAttribute('data-mg-bucket', 'zero001');
  const rail = (await edge(alice).boundingBox())!;
  const first = (await lanes.first().boundingBox())!;
  expect(rail.x + rail.width).toBeLessThanOrEqual(first.x);
  // not all fit: "▾ N below"; a click pages down, then "▴ N above"
  const wrap = alice.locator('#magic .mg-scale-wrap');
  const below = alice.locator('#magic .mg-vs-more.bottom');
  await expect(below).toBeVisible();
  await expect(below).toHaveText(/^▾ \d+ below$/);
  await expect(alice.locator('#magic .mg-vs-more.top')).toBeHidden();
  await below.click();
  await expect.poll(() => wrap.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await expect(alice.locator('#magic .mg-vs-more.top')).toHaveText(/^▴ \d+ above$/);

  // dragging close to the bottom of the lanes scrolls them: an item reaches ∞ (the last value)
  await wrap.evaluate(el => el.scrollTo({ top: 0, behavior: 'instant' }));
  const from = (await item(alice, 'TIX-1').boundingBox())!;
  const area = (await wrap.boundingBox())!;
  await alice.mouse.move(from.x + 20, from.y + 10);
  await alice.mouse.down();
  await alice.mouse.move(from.x + 60, from.y + 30, { steps: 4 });
  await alice.mouse.move(area.x + area.width / 2, area.y + area.height - 20, { steps: 8 });
  await expect(below).toBeHidden({ timeout: 10_000 }); // scrolled to the end
  const infinity = alice.locator('#magic .mg-scale > .mg-bucket').last();
  const inf = (await infinity.boundingBox())!;
  await alice.mouse.move(inf.x + inf.width / 2, inf.y + inf.height / 2, { steps: 4 });
  await expect(infinity).toHaveClass(/target/);
  await alice.mouse.up();
  await expect(infinity.locator('.mg-item')).toHaveText(/TIX-1/);
  await expect(infinity.locator('.mg-cnt')).toHaveText('1');

  // Columns by the switch; kept for this browser after a reload. The switch stays where it was
  await alice.locator('#magic [data-mg-view="columns"]').click();
  await expect(alice.locator('#magic')).toHaveClass(/mg-view-columns/);
  const columnsPlace = await where();
  expect(columnsPlace.x).toBe(lanesPlace.x);
  expect(columnsPlace.y).toBe(lanesPlace.y);
  const tops = await lanes.evaluateAll(els => els.map(el => Math.round(el.getBoundingClientRect().top)));
  expect(new Set(tops).size).toBe(1); // one row
  await alice.reload();
  await pageReady(alice);
  await expect(alice.locator('#magic')).toHaveClass(/mg-view-columns/);
  await expect(alice.locator('#magic [data-mg-view="columns"]')).toHaveAttribute('aria-checked', 'true');
  // drag in the columns view as well
  await dragTo(alice, 'TIX-2', bucket(alice, 'two0001'));
  await expect(bucket(alice, 'two0001').locator('.mg-item')).toHaveText(/TIX-2/);
  await alice.locator('#magic [data-mg-view="lanes"]').click();
  await expect(alice.locator('#magic')).toHaveClass(/mg-view-lanes/);
  await dragTo(alice, 'TIX-3', bucket(alice, 'one0001'));
  await expect(bucket(alice, 'one0001').locator('.mg-item')).toHaveText(/TIX-3/);
});

test('Board settings, tab "Game": Poker | Magic Estimation with the options of each game', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic Game Tab');
  await alice.locator('#cset_btn').click();
  const gameTab = alice.locator('#cset_box').getByRole('tab', { name: 'Game' });
  await gameTab.click();
  const panel = alice.locator('#cset_panel_results');
  // planning poker: the four options of before
  await expect(panel.locator('input[name="cet_game"][value="poker"]')).toBeChecked();
  await expect(panel.locator('#cet_game .beta-badge')).toHaveText('Beta');
  await expect(panel.locator('#cet_game label span')).toHaveText(['Poker', 'Magic Estimation']); // the game, not "Planning Poker"
  for (const id of ['#cet_anonymous', '#cet_order_by', '#cet_dark_side', '#cet_show_card_changes']) await expect(panel.locator(id)).toBeVisible();
  await expect(panel.locator('#cet_strokes')).toBeHidden();
  await expect(panel.locator('#cet_anonymous legend')).toHaveText('Names on revealed cards');
  await expect(panel.locator('#cet_anonymous label')).toHaveText(['Show names', 'Anonymous']);

  // Magic Estimation: the board switches, the options are the names and the strokes
  await panel.locator('#cet_game label', { hasText: 'Magic Estimation' }).click();
  await expect(alice.locator('html')).toHaveClass(/pk-magic/);
  await expect(panel.locator('input[name="cet_game"][value="magic"]')).toBeChecked();
  for (const id of ['#cet_order_by', '#cet_dark_side', '#cet_show_card_changes']) await expect(panel.locator(id)).toBeHidden();
  await expect(panel.locator('#cet_strokes')).toBeVisible();
  await expect(panel.locator('#cet_anonymous legend')).toHaveText('Anonymous');
  await expect(panel.locator('#cet_anonymous label')).toHaveText(['Show names', 'Hide names']);
  await expect(panel.locator('#cet_game_hint')).toHaveText('To estimate many items in one go.');
  await expect(panel.locator('#cet_strokes legend')).toHaveText('Maximum moves per item');
  await expect(panel.locator('#cet_strokes .hint')).toHaveText('After that, the item is marked “needs a talk”.');
  await expect(panel.locator('input[name="cet_strokes"][value=""]')).toBeChecked();
  await panel.locator('#cet_strokes label', { hasText: /^3$/ }).click();
  await expect.poll(() => sql(`select magic_stroke_limit from pok_teams_tbl where id = '${t}'`)).toBe('3');
  await expect(panel.locator('input[name="cet_strokes"][value="3"]')).toBeChecked();
  // an own number in the field "Other:" like the timebox (1..99): Enter saves it, no preset checked, the field marked;
  // after a reload it shows it
  await expect(panel.locator('#cet_strokes .seg label')).toHaveText(['No limit', '3', '5']);
  await expect(panel.locator('#cet_strokes_n')).toHaveValue('');
  await expect(panel.locator('#cet_strokes_other')).toHaveAttribute('data-set', 'false');
  await panel.locator('#cet_strokes_n').fill('7');
  await panel.locator('#cet_strokes_n').press('Enter');
  await expect.poll(() => sql(`select magic_stroke_limit from pok_teams_tbl where id = '${t}'`)).toBe('7');
  await expect(panel.locator('#cet_strokes_other')).toHaveAttribute('data-set', 'true');
  await expect(panel.locator('input[name="cet_strokes"]:checked')).toHaveCount(0);
  await panel.locator('#cet_strokes_n').fill('0'); // out of range: not saved, the field shows the saved number again
  await panel.locator('#cet_strokes_n').press('Enter');
  await expect(panel.locator('#cet_strokes_n')).toHaveValue('7');
  expect(sql(`select magic_stroke_limit from pok_teams_tbl where id = '${t}'`)).toBe('7');
  await alice.reload();
  await pageReady(alice);
  await alice.locator('#cset_btn').click();
  await gameTab.click();
  await expect(panel.locator('input[name="cet_strokes"]:checked')).toHaveCount(0);
  await expect(panel.locator('#cet_strokes_n')).toHaveValue('7');
  await expect(panel.locator('#cet_strokes_other')).toHaveAttribute('data-set', 'true');
  // a preset again: the field empties
  await panel.locator('#cet_strokes label', { hasText: /^5$/ }).click();
  await expect.poll(() => sql(`select magic_stroke_limit from pok_teams_tbl where id = '${t}'`)).toBe('5');
  await expect(panel.locator('#cet_strokes_n')).toHaveValue('');
  await expect(panel.locator('#cet_strokes_other')).toHaveAttribute('data-set', 'false');
  // the Beta badge: the pink pill above the segment, the same in both states
  const badge = panel.locator('#cet_game .seg-beta');
  await expect(badge).toHaveText('Beta');
  const pill = await badge.evaluate(el => ({ color: getComputedStyle(el).color, position: getComputedStyle(el).position,
    above: el.getBoundingClientRect().top < el.closest('label')!.getBoundingClientRect().top }));
  expect(pill.position).toBe('absolute');
  expect(pill.above).toBe(true);
  await alice.keyboard.press('Escape');

  // back to poker, also with an item on the table: never refused (every drop wrote its value), the item stays open
  await dragTo(alice, 'TIX-1', bucket(alice, 'five001'));
  await expect(bucket(alice, 'five001').locator('.mg-item')).toHaveCount(1);
  await alice.locator('#cset_btn').click();
  await gameTab.click();
  await panel.locator('#cet_game label', { hasText: /^Poker$/ }).click();
  await expect(alice.locator('html')).not.toHaveClass(/pk-magic/);
  await expect(panel.locator('input[name="cet_game"][value="poker"]')).toBeChecked();
  await expect(panel.locator('#cet_order_by')).toBeVisible();
  await expect(panel.locator('#cet_anonymous label')).toHaveText(['Show names', 'Anonymous']); // the poker words again
  await expect(alice.locator('#cbox')).toBeVisible();
});

for (const view of ['lanes', 'columns'] as const) {
  test(`${view}: a click picks calmly (no item under the pointer), a click on a bucket puts it there, Escape and a click beside cancel`, async ({ browser }) => {
    const { alice, t } = await setup(browser, `Magic Click ${view}`, view);
    magicMode(t);
    await alice.reload();
    await pageReady(alice);
    const calm = async () => {
      await expect(alice.locator('body > .mg-flyer')).toHaveCount(0);
      await expect(alice.locator('#magic .mg-item.lifted')).toHaveCount(0);
    };
    const clickItem = async (key: string) => {
      // the item may be redrawn right after a drop (a moment without a box): measure until it stands
      let box: { x: number; y: number } | null = null;
      await expect.poll(async () => (box = await item(alice, key).boundingBox()) !== null).toBe(true);
      await alice.mouse.move(box!.x + 30, box!.y + 12);
      await alice.mouse.down();
      await alice.mouse.up(); // no movement: a click
    };

    // a click: picked, nothing flies, nothing lights up yet
    await clickItem('TIX-1');
    await expect(item(alice, 'TIX-1')).toHaveClass(/picked/);
    await calm();
    await expect(alice.locator('#magic .target')).toHaveCount(0);
    await expect(item(alice, 'TIX-1')).toHaveCSS('transform', 'none');
    // over a bucket it lights up; a click puts the item there
    const five = bucket(alice, 'five001');
    await five.scrollIntoViewIfNeeded();
    const b = (await five.boundingBox())!;
    await alice.mouse.move(b.x + 12, b.y + 12, { steps: 3 });
    await expect(five).toHaveClass(/target/);
    await calm();
    await alice.mouse.down();
    await alice.mouse.up();
    await expect(five.locator('.mg-item')).toHaveText(/TIX-1/);
    await expect(item(alice, 'TIX-1')).not.toHaveClass(/picked/);
    await calm();
    await expect(alice.locator('#magic .target')).toHaveCount(0);

    // a click, then Escape: everything as before
    await clickItem('TIX-2');
    await expect(item(alice, 'TIX-2')).toHaveClass(/picked/);
    await alice.keyboard.press('Escape');
    await expect(item(alice, 'TIX-2')).not.toHaveClass(/picked/);
    await calm();
    await expect(alice.locator('#magic .target')).toHaveCount(0);
    await expect(alice.locator('html')).not.toHaveClass(/mg-picking/);

    // a click, then a click beside (the column): let go
    await clickItem('TIX-3');
    await expect(item(alice, 'TIX-3')).toHaveClass(/picked/);
    await alice.locator('#magic_people').click({ position: { x: 4, y: 4 } }); // beside items and buckets
    await expect(item(alice, 'TIX-3')).not.toHaveClass(/picked/);
    await calm();
    await expect(edge(alice).locator('.mg-item')).toHaveText([/TIX-2/, /TIX-3/]);
  });
}

test('an item with a value the deck does not have: at the edge with a muted tag, never a clear estimate', async ({ browser }) => {
  const { alice, url, t } = await setup(browser, 'Magic Old Value');
  // the deck without 13; TIX-3 was estimated 13 before (e.g. with another deck)
  await setTeamDeck(alice, url, 'fib-classic', ['one0001', 'two0001', 'three01', 'five001', 'eight01', 'twnty01']);
  sql(`update pok_topic_items_tbl set result_card_key = 'thrtn01', result_auto = 0 where team_id = '${t}' and ext_id = 'TIX-3'`);
  sql(`update pok_teams_tbl set topics_rev = topics_rev + 1 where id = '${t}'`);
  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  const tix3 = edge(alice).locator('.mg-item').filter({ hasText: 'TIX-3' });
  await expect(tix3.locator('.mg-old')).toHaveAttribute('title', 'Earlier estimate: 13 (not in this card set)');
  await expect(edge(alice).locator('.mg-old')).toHaveCount(1); // the others have none
  await expect(tix3).toHaveAttribute('aria-label', /earlier estimate 13/);
  // not a clear estimate: nothing to finish, "New round" waits
  await expect(alice.locator('#magic_new_round_btn')).toHaveAttribute('aria-disabled', 'true');
});

test('no items yet: the backlog offers "Add item", which opens the item form directly', async ({ browser }) => {
  const alice = await newPlayer(browser, { viewport: DESKTOP });
  const url = await createTeam(alice, 'Magic Empty');
  await joinAsPlayer(alice, url, 'Alice');
  magicMode(teamOf(url));
  await alice.reload();
  await pageReady(alice);
  const add = edge(alice).getByRole('button', { name: 'Add item' });
  await expect(edge(alice).locator('.mg-empty')).toContainText('No items yet.');
  await expect(edge(alice)).not.toContainText('Topics');
  await add.click();
  await expect(alice.locator('#topic_tab_open')).toHaveAttribute('aria-selected', 'true');
  await expect(alice.locator('#ti_heading')).toBeFocused();
});

test('more than ten moves: one bundle, its multiple and the single strokes, the item row does not overflow', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic Tally');
  magicMode(t);
  const id = sql(`select id from pok_topic_items_tbl where team_id = '${t}' and ext_id = 'TIX-1'`);
  sql(`insert into pok_magic_places_tbl (item_id, team_id, bucket_key, strokes) values (${id}, '${t}', null, 13)`);
  sql(`update pok_teams_tbl set magic_rev = magic_rev + 1 where id = '${t}'`);
  await alice.reload();
  await pageReady(alice);
  const tally = item(alice, 'TIX-1').locator('.mg-tally');
  await expect(tally.locator('text')).toHaveText('×2');
  await expect(tally.locator('path')).toHaveCount(5 + 3); // one bundle (four strokes and the slash) and three single strokes
});

test('step 5: the others see an item move live (copy with the meeple), it goes on drop; anonymous: no meeple', async ({ browser }) => {
  const { alice, url, t } = await setup(browser, 'Magic Live');
  const bob = await inView(await newPlayer(browser, { viewport: DESKTOP }), 'lanes'); // the same view as Alice
  await joinAsPlayer(bob, url, 'Bob');
  const olga = await newPlayer(browser, { viewport: DESKTOP });
  await olga.goto(url);
  await olga.locator('#nameinput').fill('Olga');
  await olga.locator('#become_observer_btn').click();
  await inView(olga, 'columns'); // the other orientation: the copy still sits in the bucket, where the item would land
  magicMode(t);
  // what the boards receive over the WebSocket (the relay of poker-msg)
  const frames: Record<string, string[]> = { alice: [], bob: [] };
  for (const [name, page] of [['alice', alice], ['bob', bob]] as const) {
    page.on('websocket', ws => ws.on('framereceived', f => { if (typeof f.payload === 'string' && f.payload.startsWith('drag:')) frames[name].push(f.payload); }));
  }
  for (const page of [alice, bob, olga]) {
    await page.reload();
    await pageReady(page);
  }
  for (const page of [bob, olga]) {
    await expect(bucket(page, 'five001')).toBeVisible();
    await bucket(page, 'five001').scrollIntoViewIfNeeded();
  }

  // Alice drags TIX-1 over 5 and holds it there
  await expect(item(alice, 'TIX-1')).toBeVisible();
  await bucket(alice, 'five001').scrollIntoViewIfNeeded();
  const from = (await item(alice, 'TIX-1').boundingBox())!;
  const to = (await bucket(alice, 'five001').boundingBox())!;
  await alice.mouse.move(from.x + 20, from.y + 10);
  await alice.mouse.down();
  await alice.mouse.move(from.x + 40, from.y + 30, { steps: 4 });
  await alice.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  await expect(bucket(alice, 'five001')).toHaveClass(/target/);

  for (const page of [bob, olga]) { // a player and an observer
    const ghost = page.locator('.mg-ghost');
    await expect(ghost).toHaveCount(1);
    await expect(ghost.locator('.mg-key')).toHaveText('TIX-1');
    await expect(ghost.locator('.mg-ghost-who .mg-mp')).toHaveCount(1); // the mover's meeple
    await expect(ghost.locator('.mg-ghost-name')).toHaveText('Alice');
    const b = (await bucket(page, 'five001').boundingBox())!;
    await expect(async () => {
      const g = (await ghost.boundingBox())!;
      if (page === bob) { // the same view as Alice (lanes): the place under her pointer, the middle of 5
        expect(g.x + Math.min(g.width / 2, 80)).toBeGreaterThan(b.x + b.width / 2 - 12);
        expect(g.x + Math.min(g.width / 2, 80)).toBeLessThan(b.x + b.width / 2 + 12);
        expect(g.y + 14).toBeGreaterThan(b.y + b.height / 2 - 12);
        expect(g.y + 14).toBeLessThan(b.y + b.height / 2 + 12);
      } else { // columns: another orientation, the copy stays inside the bucket
        expect(g.x).toBeGreaterThanOrEqual(b.x - 1);
        expect(g.x).toBeLessThan(b.x + b.width);
        expect(g.y).toBeGreaterThanOrEqual(b.y - 1);
        expect(g.y).toBeLessThan(b.y + b.height);
      }
    }).toPass({ timeout: 5000 });
  }
  await expect(alice.locator('.mg-ghost')).toHaveCount(0); // never an echo of the own move
  // held still longer than the timeout: the copy stays (the position comes again)
  await bob.waitForTimeout(2600);
  await expect(bob.locator('.mg-ghost')).toHaveCount(1);
  // the original on Bob's board shows it is held at once (no state pull needed: a grab notifies nobody)
  await expect(item(bob, 'TIX-1')).toHaveClass(/ghosted/);
  await expect(item(bob, 'TIX-1')).toHaveAttribute('data-by', 'Alice…');
  // Bob cannot take it: the hint, nothing picked
  await item(bob, 'TIX-1').click();
  await expect(bob.locator('#toast')).toContainText('Alice is moving TIX-1 right now');
  await expect(bob.locator('#magic .mg-item.picked')).toHaveCount(0);
  // the server refuses too (a board that did not know yet): the hint, nothing hangs
  await bob.evaluate(() => {
    const w = window as any;
    w.magicGhostsClear();
    const el = Array.from(document.querySelectorAll<HTMLElement>('#magic .mg-item')).find(e => e.querySelector('.mg-key')!.textContent === 'TIX-1')!;
    w.magicTogglePick(Number(el.dataset.id));
  });
  await expect(bob.locator('#toast')).toContainText(/is moving TIX-1 right now/);
  await expect(bob.locator('#magic .mg-item.picked')).toHaveCount(0);
  await expect(bob.locator('html')).not.toHaveClass(/mg-picking/);
  await expect(bob.locator('.mg-ghost')).toHaveCount(1); // the next position of Alice brings the copy back

  await alice.mouse.up();
  await expect(bob.locator('.mg-ghost')).toHaveCount(0);
  await expect(item(bob, 'TIX-1')).not.toHaveClass(/ghosted/);
  await expect(item(bob, 'TIX-1')).not.toHaveAttribute('data-by', /./);
  await expect(olga.locator('.mg-ghost')).toHaveCount(0);
  await expect(bucket(bob, 'five001').locator('.mg-item')).toHaveText(/TIX-1/);
  expect(frames.alice).toHaveLength(0);
  expect(frames.bob.length).toBeGreaterThan(1);
  expect(frames.bob.length).toBeLessThan(60); // throttled
  expect(frames.bob.every(f => /^drag:[1-9][0-9]*:[0-9]+:(1[0-9]{2}:[0-9]+|end)$/.test(f))).toBe(true); // x: 100 + bucket (lanes)
  expect(frames.bob[frames.bob.length - 1]).toMatch(/:end$/);

  // a copy without news goes after about 2 s (a mover that lost the connection)
  const id = await bob.evaluate(() => Number((document.querySelector('#magic .mg-rail .mg-item') as HTMLElement).dataset.id));
  await bob.evaluate(i => (window as any).magicOnDrag(`drag:0:${i}:3:5050`), id);
  await expect(bob.locator('.mg-ghost')).toHaveCount(1);
  await expect(bob.locator('.mg-ghost')).toHaveCount(0, { timeout: 4000 });

  // anonymous mode: who is 0, no meeple and no name at the copy
  sql(`update pok_teams_tbl set anonymous_mode = 1 where id = '${t}'`);
  for (const page of [alice, bob]) {
    await page.reload();
    await pageReady(page);
  }
  frames.bob.length = 0;
  await item(alice, 'TIX-2').focus();
  await alice.keyboard.press('Enter'); // a pick by key: the others see it too
  await alice.keyboard.press('ArrowRight');
  await alice.keyboard.press('ArrowRight');
  const ghost = bob.locator('.mg-ghost');
  await expect(ghost).toHaveCount(1);
  await expect(ghost.locator('.mg-key')).toHaveText('TIX-2');
  await expect(ghost.locator('.mg-ghost-who')).toHaveCount(0);
  await expect(item(bob, 'TIX-2')).toHaveAttribute('data-by', 'Someone…'); // no name in anonymous mode
  await alice.keyboard.press('Escape');
  await expect(ghost).toHaveCount(0);
  await expect(item(bob, 'TIX-2')).not.toHaveClass(/ghosted/);
  expect(frames.bob.length).toBeGreaterThan(0);
  expect(frames.bob.every(f => f.startsWith('drag:0:'))).toBe(true);
});

test('step 5: Alice in columns, Bob in lanes: the copy stays inside the bucket Alice points at', async ({ browser }) => {
  const { alice, url, t } = await setup(browser, 'Magic Live Views', 'columns');
  const bob = await inView(await newPlayer(browser, { viewport: DESKTOP }), 'lanes');
  await joinAsPlayer(bob, url, 'Bob');
  magicMode(t);
  const frames: string[] = [];
  bob.on('websocket', ws => ws.on('framereceived', f => { if (typeof f.payload === 'string' && f.payload.startsWith('drag:')) frames.push(f.payload); }));
  for (const page of [alice, bob]) {
    await page.reload();
    await pageReady(page);
  }
  await expect(bucket(bob, 'eight01')).toBeVisible();
  await bucket(bob, 'eight01').scrollIntoViewIfNeeded();
  await bucket(alice, 'eight01').scrollIntoViewIfNeeded();
  const from = (await item(alice, 'TIX-3').boundingBox())!;
  const to = (await bucket(alice, 'eight01').boundingBox())!;
  await alice.mouse.move(from.x + 20, from.y + 10);
  await alice.mouse.down();
  await alice.mouse.move(from.x + 40, from.y + 30, { steps: 4 });
  // low in the column: in Bob's lane that is far along the row, never below the lane
  await alice.mouse.move(to.x + to.width / 2, to.y + to.height * 0.8, { steps: 12 });
  await expect(bucket(alice, 'eight01')).toHaveClass(/target/);
  const ghost = bob.locator('.mg-ghost');
  await expect(ghost).toHaveCount(1);
  const b = (await bucket(bob, 'eight01').boundingBox())!;
  await expect(async () => {
    const g = (await ghost.boundingBox())!;
    expect(g.x).toBeGreaterThanOrEqual(b.x - 1);
    expect(g.x).toBeGreaterThan(b.x + b.width / 3); // along the lane
    expect(g.x).toBeLessThan(b.x + b.width);
    expect(g.y).toBeGreaterThanOrEqual(b.y - 1);
    expect(g.y).toBeLessThan(b.y + b.height);
  }).toPass({ timeout: 5000 });
  expect(frames.some(f => /^drag:[0-9]+:[0-9]+:2[0-9]{2}:[0-9]+$/.test(f))).toBe(true); // x: 200 + bucket (columns)
  await alice.mouse.up();
  await expect(ghost).toHaveCount(0);
});

test('columns: a click picks, then a drag takes over: it lands where it is dropped, nothing stays hanging', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic Click Drag', 'columns');
  magicMode(t);
  await alice.reload();
  await pageReady(alice);

  // click: picked; then press, move and release onto 5
  await item(alice, 'TIX-1').click();
  await expect(item(alice, 'TIX-1')).toHaveClass(/picked/);
  await dragTo(alice, 'TIX-1', bucket(alice, 'five001'));
  await expect(bucket(alice, 'five001').locator('.mg-item')).toHaveText(/TIX-1/);
  await expect(alice.locator('.mg-flyer')).toHaveCount(0);
  await expect(alice.locator('#magic .mg-item.picked, #magic .mg-item.lifted')).toHaveCount(0);
  await expect(alice.locator('html')).not.toHaveClass(/mg-picking/);

  // click, then drag it back to where it lies: nothing moves, nothing stays
  await item(alice, 'TIX-2').click();
  await expect(item(alice, 'TIX-2')).toHaveClass(/picked/);
  await dragTo(alice, 'TIX-2', alice.locator('#magic [data-mg-bucket=""]'));
  await expect(edge(alice).locator('.mg-item')).toHaveCount(2);
  await expect(alice.locator('.mg-flyer')).toHaveCount(0);
  await expect(alice.locator('#magic .mg-item.picked, #magic .mg-item.lifted')).toHaveCount(0);
  await expect(alice.locator('#magic [data-mg-bucket].target')).toHaveCount(0);
  // the item is free again: another drag works at once
  await dragTo(alice, 'TIX-2', bucket(alice, 'eight01'));
  await expect(bucket(alice, 'eight01').locator('.mg-item')).toHaveText(/TIX-2/);
  await expect(alice.locator('.mg-flyer')).toHaveCount(0);
});

test('columns: a vertical mouse wheel over the scale scrolls it sideways; lanes keep the wheel vertical', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic Wheel Y', 'columns');
  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  const scale = alice.locator('#magic .mg-scale');
  const left = () => scale.evaluate(el => el.scrollLeft);
  expect(await left()).toBe(0);
  const box = (await scale.boundingBox())!;
  await alice.mouse.move(box.x + 200, box.y + 40);
  await alice.mouse.wheel(0, 100);
  await expect.poll(left).toBeGreaterThanOrEqual(99);
  await alice.mouse.wheel(0, 100);
  await expect.poll(left).toBeGreaterThanOrEqual(199);
  const there = await left();
  await alice.waitForTimeout(600);
  expect(Math.abs(await left() - there)).toBeLessThan(2); // no snapping back
  await alice.mouse.wheel(0, -100);
  await expect.poll(left).toBeLessThan(there - 90);

  // lanes: the wheel scrolls the lanes down, nothing sideways
  await alice.locator('#magic [data-mg-view="lanes"]').click();
  const wrap = alice.locator('#magic .mg-scale-wrap');
  const wbox = (await wrap.boundingBox())!;
  await alice.mouse.move(wbox.x + wbox.width / 2, wbox.y + 60);
  await alice.mouse.wheel(0, 100);
  await expect.poll(() => wrap.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  expect(await wrap.evaluate(el => el.scrollLeft)).toBe(0);
});

test('the row of people: an open frame lies above the lanes; "// observing" wraps together with the observers', async ({ browser }) => {
  const { alice, url, t } = await setup(browser, 'Magic People Row');
  await addPlayersViaApi(alice, url, ['Ben', 'Chris', 'Dana', 'Emil', 'Fatma', 'Gustav', 'Hanna', 'Ines', 'Jonas', 'Karla', 'Lena', 'Max',
    'Nora', 'Otto', 'Paula', 'Maximilian Kurz']);
  const watcher = `E2EOBS${Date.now().toString(36)}`.slice(0, 16).toUpperCase();
  expect((await alice.request.post(`/api/name.php?type=observer&name=dsfd&t=${encodeURIComponent(t)}`, asUser(watcher))).ok()).toBeTruthy();
  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  const people = alice.locator('#magic_people');
  await expect(people.locator('.mg-players .mg-who')).toHaveCount(17);
  await expect(people.locator('.mg-observers .mg-who')).toHaveCount(1);
  // the label and the first observer always on one line, whatever the width (the row wraps at different places)
  for (const width of [1400, 1280, 1120, 1000, 900, 820]) {
    await alice.setViewportSize({ width, height: 900 });
    const line = await alice.evaluate(() => {
      const label = document.querySelector('#magic .mg-obs-label')!.getBoundingClientRect();
      const first = document.querySelector('#magic .mg-observers > li')!.getBoundingClientRect();
      return Math.abs(label.bottom - first.bottom) < 12;
    });
    expect(line, `width ${width}`).toBe(true);
  }
  // every meeple one slot: the same width and the same gaps, whatever the length of the name
  await alice.setViewportSize(DESKTOP);
  const row = await alice.evaluate(() => {
    const lis = Array.from(document.querySelectorAll('#magic_people .mg-players > .mg-who')).map(li => li.getBoundingClientRect());
    const line = lis.filter(r => Math.abs(r.top - lis[0].top) < 2);
    return { widths: line.map(r => r.width), gaps: line.slice(1).map((r, i) => r.left - line[i].right) };
  });
  const spread = (v: number[]) => Math.max(...v) - Math.min(...v);
  expect(row.gaps.length).toBeGreaterThan(3);
  expect(spread(row.widths), JSON.stringify(row)).toBeLessThan(1);
  expect(spread(row.gaps), JSON.stringify(row)).toBeLessThan(1);
  // a long name ends in "…" (the full one in the title), a normal first name fits
  const seat = (name: string) => people.locator('.mg-players .mg-who').filter({ hasText: name });
  const cut = (name: string) => seat(name).locator('.mg-nm').evaluate(el => el.scrollWidth > el.clientWidth);
  expect(await cut('Maximilian Kurz')).toBe(true);
  await expect(seat('Maximilian Kurz').locator('.obs-name')).toHaveAttribute('title', 'Maximilian Kurz');
  expect(await cut('Gustav')).toBe(false);
  await alice.mouse.move(5, 890);
  // New round and the switch stay at the right end
  await alice.setViewportSize(DESKTOP);
  const right = await alice.evaluate(() => {
    const row = document.querySelector('#magic .mg-top')!.getBoundingClientRect();
    const actions = document.querySelector('#magic .mg-actions')!.getBoundingClientRect();
    return row.right - actions.right < 2;
  });
  expect(right).toBe(true);
  // an open frame lies above the lanes: the trash can of a meeple above the first lane is the topmost element
  for (const n of [1, 4]) {
    const meeple = people.locator('.mg-players .mg-who').nth(n);
    await meeple.hover();
    const del = meeple.locator('.delete');
    await expect(del).toHaveCSS('opacity', '1');
    const onTop = await del.evaluate(el => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return hit !== null && hit.closest('.delete') === el;
    });
    expect(onTop, `meeple ${n}`).toBe(true);
    await alice.mouse.move(5, 890);
  }
});

test('columns are the default view (Andreas 2026-12-02); a chosen view stays for this browser', async ({ browser }) => {
  const alice = await newPlayer(browser, { viewport: DESKTOP }); // nothing chosen yet
  const url = await createTeam(alice, 'Magic Default View');
  await joinAsPlayer(alice, url, 'Alice');
  magicMode(teamOf(url));
  await alice.reload();
  await pageReady(alice);
  await expect(alice.locator('#magic')).toHaveClass(/mg-view-columns/);
  await expect(alice.locator('#magic [data-mg-view="columns"]')).toHaveAttribute('aria-checked', 'true');
  await alice.locator('#magic [data-mg-view="lanes"]').click();
  await alice.reload();
  await pageReady(alice);
  await expect(alice.locator('#magic')).toHaveClass(/mg-view-lanes/);
});

test('after a drop by mouse no focus ring stays on the item; after keys the item keeps the focus', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic Focus');
  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  const ringed = () => alice.evaluate(() => document.querySelectorAll('#magic :focus-visible').length);

  // mouse: drag into 5
  await dragTo(alice, 'TIX-1', bucket(alice, 'five001'));
  await expect(bucket(alice, 'five001').locator('.mg-item')).toHaveText(/TIX-1/);
  await alice.waitForTimeout(500); // the table is built again after the state
  expect(await ringed()).toBe(0);

  // click picks, a click on a bucket puts it there
  await item(alice, 'TIX-2').click();
  await expect(item(alice, 'TIX-2')).toHaveClass(/picked/);
  await bucket(alice, 'eight01').click();
  await expect(bucket(alice, 'eight01').locator('.mg-item')).toHaveText(/TIX-2/);
  await alice.waitForTimeout(500);
  expect(await ringed()).toBe(0);

  // keys: Enter picks, an arrow chooses, Enter puts it there - the item keeps the focus (the next move by keys)
  await item(alice, 'TIX-3').focus();
  await alice.keyboard.press('Enter');
  await alice.keyboard.press('ArrowRight');
  await alice.keyboard.press('Enter');
  await expect(edge(alice).locator('.mg-item')).toHaveCount(0);
  await expect(item(alice, 'TIX-3')).toBeFocused();
});

test('columns: only a mouse wheel scrolls sideways, a trackpad swipe keeps its direction; no lit ends while wheeling', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic Trackpad', 'columns');
  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  const scale = alice.locator('#magic .mg-scale');
  const left = () => scale.evaluate(el => el.scrollLeft);
  expect(await left()).toBe(0);

  // a trackpad: many small, fractional steps (one gesture, even with a bigger step inside) - not caught, not mapped
  const caught = await scale.evaluate(async el => {
    let n = 0;
    for (const dy of [1.5, 3.25, 6.5, 12.75, 60, 18.5, 9.25, 4.5, 2, 0.75]) {
      const ev = new WheelEvent('wheel', { deltaY: dy, deltaMode: 0, bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      if (ev.defaultPrevented) n++;
      await new Promise(r => setTimeout(r, 16));
    }
    return n;
  });
  expect(caught).toBe(0);
  await alice.waitForTimeout(400);
  expect(await left()).toBe(0);

  // a mouse wheel: whole steps of 100 - sideways, and the ends do not light up (only when dragging to an end)
  const box = (await scale.boundingBox())!;
  await alice.mouse.move(box.x + 200, box.y + 40);
  const hs = alice.locator('#magic .mg-scale-wrap > .mg-hs');
  await alice.mouse.wheel(0, 100);
  await expect(hs).not.toHaveClass(/auto-[lr]/);
  await expect.poll(left).toBeGreaterThanOrEqual(99);
  await alice.mouse.wheel(0, 100);
  await expect(hs).not.toHaveClass(/auto-[lr]/);
  await expect.poll(left).toBeGreaterThanOrEqual(199);
  await alice.waitForTimeout(500);
  await expect(hs).not.toHaveClass(/auto-[lr]|wheeling/);
});

/* hotfix (Andreas, live): a quick drag must land where it is released - also when it ends before the first pointermove
 * was handled (Chrome coalesces moves: then it looked like a click, the item was picked and seemed to fall back), and
 * when the grab answers only after the drop */
test('a quick drag lands where it is released: 10 flicks, a slow grab, a release without any move before', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic Flick', 'columns');
  magicMode(t);
  await alice.route(/magic_grab\.php/, async route => { await new Promise(r => setTimeout(r, 400)); await route.continue(); });
  await alice.reload();
  await pageReady(alice);
  const targets = ['three01', 'eight01', 'five001', 'thrtn01', 'two0001'];
  for (let i = 0; i < 10; i++) {
    const to = targets[i % targets.length];
    await expect(item(alice, 'TIX-1')).toBeVisible();
    let from = null as { x: number; y: number } | null;
    let b = null as { x: number; y: number; width: number; height: number } | null;
    await expect(async () => { // the table may be drawn again after the last drop: measure until both stand
      await bucket(alice, to).scrollIntoViewIfNeeded({ timeout: 2000 });
      from = await item(alice, 'TIX-1').boundingBox();
      b = await bucket(alice, to).boundingBox();
      expect(from !== null && b !== null).toBe(true);
    }).toPass({ timeout: 10_000 });
    await alice.mouse.move(from!.x + 20, from!.y + 10);
    await alice.mouse.down();
    const dropped = alice.waitForResponse(r => r.url().includes('magic_drop.php') && r.url().includes('bucket=' + to));
    await alice.mouse.move(b!.x + b!.width / 2, b!.y + b!.height / 2, { steps: 1 });
    await alice.mouse.up();
    await expect(bucket(alice, to).locator('.mg-item')).toHaveText(/TIX-1/);
    expect((await dropped).status()).toBe(200); // after the slow grab, the server took it
  }
  await alice.unroute(/magic_grab\.php/);
  // pressed on the item and released over 8 without a pointermove in between (a flick Chrome reports so)
  await expect(item(alice, 'TIX-2')).toBeVisible();
  let from = null as { x: number; y: number } | null;
  let b = null as { x: number; y: number; width: number; height: number } | null;
  await expect(async () => { // both ends in view (elementFromPoint), measured after the last redraw
    await bucket(alice, 'eight01').scrollIntoViewIfNeeded({ timeout: 2000 });
    await item(alice, 'TIX-2').scrollIntoViewIfNeeded({ timeout: 2000 });
    from = await item(alice, 'TIX-2').boundingBox();
    b = await bucket(alice, 'eight01').boundingBox();
    expect(from !== null && b !== null).toBe(true);
    const ok = await alice.evaluate(([fx, fy, tx, ty]) => !!document.elementFromPoint(fx, fy)?.closest('#magic .mg-item')
      && (document.elementFromPoint(tx, ty)?.closest('#magic [data-mg-bucket]') as HTMLElement | null)?.dataset.mgBucket === 'eight01',
      [from!.x + 20, from!.y + 10, b!.x + b!.width / 2, b!.y + b!.height / 2]);
    expect(ok).toBe(true);
  }).toPass({ timeout: 10_000 });
  const flickDropped = alice.waitForResponse(r => r.url().includes('magic_drop.php') && r.url().includes('bucket=eight01'));
  await alice.evaluate(([fx, fy, tx, ty]) => {
    const el = document.elementFromPoint(fx, fy)!;
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', button: 0, clientX: fx, clientY: fy, isPrimary: true }));
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', button: 0, clientX: tx, clientY: ty, isPrimary: true }));
  }, [from!.x + 20, from!.y + 10, b!.x + b!.width / 2, b!.y + b!.height / 2]);
  await expect(bucket(alice, 'eight01').locator('.mg-item').filter({ hasText: 'TIX-2' })).toHaveCount(1);
  await expect(alice.locator('#magic .mg-item.picked')).toHaveCount(0);
  expect((await flickDropped).status()).toBe(200);
  await alice.reload(); // the server has them too
  await pageReady(alice);
  await expect(bucket(alice, 'eight01').locator('.mg-item').filter({ hasText: 'TIX-2' })).toHaveCount(1);
  await expect(bucket(alice, 'two0001').locator('.mg-item').filter({ hasText: 'TIX-1' })).toHaveCount(1);
});

/* hotfix (Andreas, live, Chrome): the target lit up, but the item went back - Chrome can end a drag with pointercancel or
 * a lost pointer capture (e.g. it starts its own drag and drop). Then the item goes into the bucket it was over; a
 * native drag never starts on the table */
test('a drag that the browser cancels lands in the bucket it was over; no native drag on the table', async ({ browser }) => {
  const { alice, t } = await setup(browser, 'Magic Cancel', 'columns');
  magicMode(t);
  await alice.reload();
  await pageReady(alice);
  for (const [i, end] of (['pointercancel', 'lostpointercapture'] as const).entries()) {
    const key = i === 0 ? 'TIX-1' : 'TIX-2';
    const to = i === 0 ? 'five001' : 'eight01';
    let from = null as { x: number; y: number } | null;
    let b = null as { x: number; y: number; width: number; height: number } | null;
    await expect(async () => {
      await bucket(alice, to).scrollIntoViewIfNeeded({ timeout: 2000 });
      from = await item(alice, key).boundingBox();
      b = await bucket(alice, to).boundingBox();
      expect(from !== null && b !== null).toBe(true);
    }).toPass({ timeout: 10_000 });
    const dropped = alice.waitForResponse(r => r.url().includes('magic_drop.php') && r.url().includes('bucket=' + to));
    const prevented = await alice.evaluate(([fx, fy, tx, ty, kind]) => {
      const o = (x: number, y: number) => ({ bubbles: true, cancelable: true, pointerId: 11, pointerType: 'mouse', button: 0, clientX: x, clientY: y, isPrimary: true });
      const el = document.elementFromPoint(fx, fy)!;
      el.dispatchEvent(new PointerEvent('pointerdown', o(fx, fy)));
      document.dispatchEvent(new PointerEvent('pointermove', o(fx + 20, fy + 10))); // the drag starts
      document.dispatchEvent(new PointerEvent('pointermove', o(tx, ty)));           // over the target: it lights up
      const lit = document.querySelector('#magic [data-mg-bucket].target') as HTMLElement | null;
      const drag = new DragEvent('dragstart', { bubbles: true, cancelable: true });
      el.dispatchEvent(drag);
      if (kind === 'pointercancel') document.dispatchEvent(new PointerEvent('pointercancel', o(tx, ty)));
      else document.getElementById('magic')!.dispatchEvent(new PointerEvent('lostpointercapture', o(tx, ty)));
      return { lit: lit?.dataset.mgBucket, dragPrevented: drag.defaultPrevented };
    }, [from!.x + 20, from!.y + 10, b!.x + b!.width / 2, b!.y + 60, end] as const);
    expect(prevented).toEqual({ lit: to, dragPrevented: true });
    await expect(bucket(alice, to).locator('.mg-item').filter({ hasText: key })).toHaveCount(1);
    expect((await dropped).status()).toBe(200);
    await expect(alice.locator('body > .mg-flyer')).toHaveCount(0);
  }
  await alice.reload(); // the server has them
  await pageReady(alice);
  await expect(bucket(alice, 'five001').locator('.mg-item').filter({ hasText: 'TIX-1' })).toHaveCount(1);
  await expect(bucket(alice, 'eight01').locator('.mg-item').filter({ hasText: 'TIX-2' })).toHaveCount(1);
});

/* B-171: Board settings -> Game links to the (German) page about Magic Estimation - only for readers of German */
test('Game tab: "How Magic Estimation works" for German readers while Magic Estimation is chosen, none for others', async ({ browser }) => {
  for (const [locale, shown] of [['de-DE', true], ['en-US', false]] as const) {
    const page = await newPlayer(browser, { viewport: DESKTOP, locale });
    const url = await createTeam(page, 'Magic Howto ' + locale);
    await joinAsPlayer(page, url, 'Alice');
    await page.locator('#cset_btn').click();
    await page.locator('#cset_tab_results').click();
    await expect(page.locator('#cet_game')).toBeVisible();
    const link = page.locator('#game_howto');
    if (!shown) {
      await expect(link).toHaveCount(0);
      continue;
    }
    await expect(link).toBeHidden(); // Poker chosen: the link would read as Poker's
    await page.locator('#cet_game label', { hasText: 'Magic Estimation' }).click();
    await expect(page.locator('html')).toHaveClass(/pk-magic/);
    await expect(link).toBeVisible();
    await expect(link).toHaveText('How Magic Estimation works');
    await expect(link).toHaveAttribute('href', 'https://www.komplexitaeter.de/methode/magic-estimation/');
    await expect(link).toHaveAttribute('title', 'Opens komplexitaeter.de');
    await expect(link).toHaveAttribute('target', '_blank');
    expect(await link.locator('use').evaluateAll(us => us.map(u => u.getAttribute('href')))).toEqual(['#i-book', '#i-external']);
    await expect(page.locator('#game_howto')).toHaveCount(1); // its own id: the deck tab keeps its own link
    await expect(page.locator('#cet_game #deck_howto')).toHaveCount(0);
  }
});
