import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { newPlayer, createTeam, joinAsPlayer, addPlayersViaApi, pickCard, teamWithTwoPlayers, openTimerPanel, setTimer, deckCards, setTeamDeck } from './helpers';

/**
 * B-46: The board is one screen-high grid. Only the table scrolls, the deck stays at the bottom.
 * B-68: large screens (from 800px) have a column on the right: round status, topic, spread and at its
 * foot New Round and the timer, next to the deck (side-column.spec.ts); on phones the spread and
 * the round actions sit in a strip right above the deck (the spread only once revealed, no status line).
 * B-52 S1c: the team's note stands on the board above the cards (cut, "more" unfolds it); the column (phones: the
 * strip below the header) shows the active item only.
 * The own timer switch (B-67: in the timer panel) confirms below the switch (R3 review V1, no toast; Invite:
 * invite.spec.ts); the header has no hover hints any more.
 * B-51: without a topic there is no topic bar at all (the topic is set in the menu).
 */
const SMALL = { width: 375, height: 667 };

test('only the table scrolls, deck and New Round stay in view (B-46)', async ({ browser }) => {
  for (const viewport of [{ width: 1280, height: 600 }, SMALL]) {
    const alice = await newPlayer(browser, { viewport });
    const url = await createTeam(alice, 'Layout Grid');
    // B-51: without a topic bar the table has more room, so enough players that it surely overflows;
    // B-49: the cards shrink to fit the table down to --card-min (64px), so even more of them
    await addPlayersViaApi(alice, url, Array.from({ length: 69 }, (_, i) => `P${i + 1}`));
    await joinAsPlayer(alice, url, 'Alice');
    await pickCard(alice, 'three01');
    await expect(alice.locator('#cbox .c')).toHaveCount(70);
    await expect(alice.locator('.topic-bar')).toBeHidden();

    // the page itself does not scroll, the table does
    await expect.poll(() => alice.evaluate(() => document.scrollingElement!.scrollHeight - window.innerHeight))
      .toBeLessThanOrEqual(0);
    // poll: #cbox grows with its height animation (B-41), so the table overflows only after it ends
    await expect.poll(() => alice.locator('#table').evaluate(el => el.scrollHeight - el.clientHeight))
      .toBeGreaterThan(0);

    // deck at the bottom edge, New Round visible next to it (large screens, B-66) or above it
    // (phones, stuck to the bottom of the table); polled, the heights settle only after their animations
    // (B-68: from 800px the deck is a tray floating a little above the bottom edge)
    await expect.poll(async () => {
      const deck = (await alice.locator('#down-container').boundingBox())!;
      const gap = viewport.height - Math.round(deck.y + deck.height);
      return viewport.width >= 800 ? gap >= 0 && gap <= 24 : gap === 0;
    }).toBe(true);
    await expect(alice.locator('#newroundbtn')).toBeVisible();
    await expect.poll(async () => {
      const deck = (await alice.locator('#ctl').boundingBox())!;
      const btn = (await alice.locator('#newroundbtn').boundingBox())!;
      if (viewport.width >= 800) {
        return btn.x >= deck.x + deck.width - 1 && btn.x + btn.width <= viewport.width
          && btn.y + btn.height <= viewport.height;
      }
      return btn.y + btn.height <= deck.y + 1;
    }).toBe(true);
    await alice.context().close();
  }
});

test('phone: the note above the cards shows four lines and unfolds with "more" (B-46, B-52 S1c, B-174)', async ({ browser }) => {
  const alice = await newPlayer(browser, { viewport: SMALL });
  const url = await createTeam(alice, 'Layout Topic');
  await joinAsPlayer(alice, url, 'Alice');
  const t = new URL(url).searchParams.get('t')!;
  const topic = 'First line of a long topic that does not fit\n\nsecond paragraph\n\nthird paragraph\n\nfourth paragraph\n\nfifth paragraph';
  await alice.request.post(`/api/update_topic.php?t=${encodeURIComponent(t)}`, { form: { topic } });
  await alice.reload();

  const note = alice.locator('#board_note_text');
  const more = alice.locator('#board_note_more');
  await expect(note).toBeVisible();
  await expect(alice.locator('.topic-bar')).toBeHidden(); // no item: no strip below the header
  expect((await alice.locator('#board_note').boundingBox())!.y).toBeLessThan((await alice.locator('#cbox').boundingBox())!.y);
  await expect(more).toBeVisible();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  const collapsed = (await note.boundingBox())!.height;

  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(more).toHaveText('less');
  await expect.poll(async () => (await note.boundingBox())!.height).toBeGreaterThan(collapsed * 1.5);

  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(async () => (await note.boundingBox())!.height).toBe(collapsed);
});

test('large screen: the note above the cards, New Round at its foot next to the deck (B-46, B-66, B-68)', async ({ browser }) => {
  const alice = await newPlayer(browser, { viewport: { width: 1100, height: 800 } });
  const url = await createTeam(alice, 'Layout Topic Bar');
  await addPlayersViaApi(alice, url, ['Bob']);
  await joinAsPlayer(alice, url, 'Alice');

  // no topic: no topic bar at all, the table starts right below the header (B-51);
  // the topic is set from the header button
  const topicBar = alice.locator('.topic-bar');
  await expect(topicBar).toBeHidden();
  await expect(alice.locator('.topic-edit')).toBeHidden();
  expect(Math.round((await alice.locator('#table').boundingBox())!.y))
    .toBe(Math.round((await alice.locator('header.head').boundingBox())!.y + (await alice.locator('header.head').boundingBox())!.height));
  await alice.locator('#topic_btn').click();
  await expect(alice.locator('#topic_box')).toBeVisible();
  await alice.keyboard.press('Escape');
  await expect(alice.locator('#topic_box')).toBeHidden();

  // B-52 S1c: a long note: on the board above the cards (not in the column), cut to eight lines (B-174); "more"
  // unfolds it up to 40vh (then it scrolls)
  const t = new URL(url).searchParams.get('t')!;
  const topic = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}`).join('\n\n');
  await alice.request.post(`/api/update_topic.php?t=${encodeURIComponent(t)}`, { form: { topic } });
  await alice.reload();
  await expect(alice.locator('#board_note')).toBeVisible();
  await expect(topicBar).toBeHidden();
  const note = (await alice.locator('#board_note').boundingBox())!;
  const table = (await alice.locator('#table').boundingBox())!;
  const head = (await alice.locator('header.head').boundingBox())!;
  expect(note.x).toBeGreaterThanOrEqual(table.x);
  expect(note.x + note.width).toBeLessThanOrEqual(table.x + table.width);
  expect(Math.round(table.y)).toBe(Math.round(head.y + head.height));
  expect(note.y + note.height).toBeLessThanOrEqual((await alice.locator('#cbox').boundingBox())!.y);
  expect(note.height).toBeLessThan(220); // eight lines
  await alice.locator('#board_note_more').click();
  await expect.poll(async () => (await alice.locator('#board_note').boundingBox())!.height).toBeGreaterThan(note.height + 40);
  expect((await alice.locator('#board_note').boundingBox())!.height).toBeLessThanOrEqual(800 * 0.4 + 10);
  expect(await alice.locator('#board_note_text').evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  // the pen opens the menu on the note
  await alice.locator('#board_note_edit').click();
  await expect(alice.locator('#topic_box')).toBeVisible();
  await expect(alice.locator('#topic_txt')).toHaveValue(topic);
  await expect(alice.locator('#topic_txt')).toBeFocused();
  await alice.keyboard.press('Escape');

  // B-66/B-68: New Round sits at the foot of the column, right of the deck, within its height
  await pickCard(alice, 'three01');
  await expect(alice.locator('#newroundbtn')).toBeEnabled();
  const deck = (await alice.locator('#ctl').boundingBox())!;
  const btn = (await alice.locator('#newroundbtn').boundingBox())!;
  expect(btn.x).toBeGreaterThanOrEqual(deck.x + deck.width);
  expect(1100 - (btn.x + btn.width)).toBeLessThan(40);
  expect(btn.y).toBeGreaterThanOrEqual(deck.y);
  expect(btn.y + btn.height).toBeLessThanOrEqual(deck.y + deck.height);

  // no hover hints in the header
  expect(await alice.locator('[data-hint]').count()).toBe(0);
  await alice.context().close();
});

test('timer switch: the own click is confirmed as a toast, others get none; a failed write as an error toast (B-46, B-67, R3)', async ({ browser }) => {
  const { alice, bob } = await teamWithTwoPlayers(browser, 'Layout Timer Toast');
  const aliceToast = alice.locator('#toast');
  const bobToast = bob.locator('#toast');

  await openTimerPanel(alice);
  // R3 (Andreas): no status line in the menu any more, nothing moves
  await expect(alice.locator('#tmr_status')).toHaveCount(0);
  const modeBefore = (await alice.locator('#tmr_mode').boundingBox())!;
  await alice.locator('input[name=tmr_visibility][value="1"]').check();
  await expect(aliceToast).toHaveText('Timer on \u2013 everyone on the board sees it');
  await expect(aliceToast).toHaveClass(/toast-on/);
  await expect(aliceToast).not.toHaveClass(/toast-error/);
  expect(Math.abs((await alice.locator('#tmr_mode').boundingBox())!.y - modeBefore.y)).toBeLessThanOrEqual(1);
  // Bob sees the timer, but no message
  await expect(bob.locator('#timer')).toBeVisible();
  await expect(bobToast).not.toHaveClass(/toast-on/);

  await alice.locator('input[name=tmr_visibility][value="0"]').check();
  await expect(aliceToast).toHaveText('Timer off');
  await expect(bob.locator('#timer')).toBeHidden();
  await expect(bobToast).not.toHaveClass(/toast-on/);

  // a failed write: an error toast with the icon, the switch shows the server's state again
  await alice.route('**/api/timer.php*', route => route.fulfill({ status: 500, body: '' }));
  await alice.locator('input[name=tmr_visibility][value="1"]').check();
  await expect(aliceToast).toHaveText('Not saved \u2013 please try again');
  await expect(aliceToast).toHaveClass(/toast-error/);
  await expect(aliceToast.locator('svg.toast-ico')).toHaveCount(1);
  await expect(alice.locator('input[name=tmr_visibility][value="0"]')).toBeChecked();
  await expect(alice.locator('#timer')).toBeHidden();
  await alice.context().close();
  await bob.context().close();
});

test('round button always there; many deck cards in a narrow window: the deck scrolls, the corner stays (B-67, B-68)', async ({ browser }) => {
  const alice = await newPlayer(browser, { viewport: { width: 1440, height: 900 } });
  const url = await createTeam(alice, 'Layout Corner');
  // Fibonacci Classic plus coffee, ? and ! (15 cards)
  await setTeamDeck(alice, url, 'fib-classic', null, ['break01', 'qstmrk1', 'xclam01']);
  await addPlayersViaApi(alice, url, ['Bob']);
  await joinAsPlayer(alice, url, 'Alice');
  await alice.reload();
  await expect(deckCards(alice)).toHaveCount(15);

  // before the first card: there, but disabled (Andreas)
  const btn = alice.locator('#newroundbtn');
  await expect(btn).toBeVisible();
  await expect(btn).toBeDisabled();
  await expect(btn).toHaveValue('Restart round');

  // the header buttons keep their place when the timer (green dot) is switched on
  const boardBtnX = async () => (await alice.locator('#cset_btn').boundingBox())!.x;
  const before = await boardBtnX();
  await setTimer(alice, true);
  expect(await boardBtnX()).toBe(before);
  await pickCard(alice, 'three01');
  await expect(btn).toBeEnabled();

  const box = async (sel: string) => (await alice.locator(sel).boundingBox())!;
  // B-68: from 800px always the corner on the right edge; the deck's cards shrink to fit, it does
  // not scroll (15 cards at 900px)
  for (const width of [1440, 1100, 900]) {
    await alice.setViewportSize({ width, height: 900 });
    await expect.poll(async () => {
      const deck = await box('#ctl');
      const dock = await box('.dock');
      return dock.x >= deck.x + deck.width - 0.5 && Math.abs(dock.x + dock.width - width) < 1;
    }, { message: `width ${width}` }).toBe(true);
    // the timer above the button
    const timer = await box('#timer');
    const b = await box('#newroundbtn');
    expect(timer.y + timer.height).toBeLessThanOrEqual(b.y);
  }
  expect(await alice.locator('#ctl').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(false);
  await alice.context().close();
});
