import { test, expect, Page } from '@playwright/test';
import { newPlayer, createTeam, joinAsPlayer, pageReady, deckCard, selectedDeckCards, tableCard, asUser, getSid } from './helpers';

/* B-114 (Andreas, 2026-11-30): vote unseen while sharing the screen. The presenter button opens a small own window
 * (the remote, window name "poker-remote-<random id>", same person) with the deck; the board switches to presenter
 * mode (html.pk-presenter): no own pick, its letter keys pick nothing. Only "Exit presenter mode" or Escape on the
 * board bring the normal board back (both close the remote); closing the remote keeps presenter mode (Andreas,
 * 2026-11-30). A reload of the board keeps presenter mode (sessionStorage); "close" goes over a BroadcastChannel. */

const DESKTOP = { width: 1400, height: 900 };

/* opens the remote from the board (openPresenter(), presenter.js – the handler of #presenter_btn) */
async function openRemote(board: Page): Promise<Page> {
  const popup = board.context().waitForEvent('page');
  await board.evaluate(() => (window as unknown as { openPresenter: () => void }).openPresenter());
  const remote = await popup;
  await pageReady(remote);
  return remote;
}

test('the remote votes, the board in presenter mode shows no own pick; closing the remote keeps presenter mode', async ({ browser }) => {
  const board = await newPlayer(browser, { viewport: DESKTOP });
  const url = await createTeam(board, 'Presenter');
  await joinAsPlayer(board, url, 'Pia');
  const bob = await newPlayer(browser, { viewport: DESKTOP });
  await joinAsPlayer(bob, url, 'Bob');

  const remote = await openRemote(board);
  // same board link, no UID in it (B-152); the remote knows itself by its window name
  expect(remote.url()).toBe(url);
  expect(remote.url()).not.toContain('id=');
  // one random id per presenter session, never the team id
  const name = await remote.evaluate(() => window.name);
  expect(name).toMatch(/^poker-remote-[0-9a-f]{16}$/);
  expect(name).not.toContain(new URL(url).searchParams.get('t')!);
  await expect(remote.locator('html')).toHaveClass(/(^|\s)pk-remote(\s|$)/);
  await expect(remote.locator('html')).not.toHaveClass(/pk-presenter/);
  await expect(remote).toHaveTitle('Your cards – Agile Poker');
  // a new board opens "Board settings" by itself, the remote does not
  await expect.poll(() => remote.evaluate(() => (document.getElementById('menu') as HTMLDialogElement).open)).toBe(false);
  await expect(board.locator('html')).toHaveClass(/(^|\s)pk-presenter(\s|$)/);
  await expect(board.locator('html')).not.toHaveClass(/pk-remote/);

  await remote.locator('#remote_vote').evaluate(el => { el.textContent = ''; });
  await remote.evaluate(() => (window as unknown as { updateDao: (b: boolean) => void }).updateDao(false));
  await expect(remote.locator('#remote_vote')).toHaveText('You have not voted yet.');

  // vote in the remote, by click and by letter key (same person, same table seat)
  await deckCard(remote, 'five001').click();
  await expect(deckCard(remote, 'five001')).toHaveClass(/selected/);
  await expect(remote.locator('#remote_vote')).toHaveText('Your vote: 5');
  await remote.keyboard.press('KeyQ'); // the first card of the deck
  await expect(selectedDeckCards(remote)).toHaveCount(1);
  await expect(deckCard(remote, 'five001')).not.toHaveClass(/selected/);
  const picked = await selectedDeckCards(remote).getAttribute('data-card');
  expect(picked).not.toBeNull();

  // the board: the card lies on the table (face down), but no own pick in the deck or the pick line
  await expect(tableCard(board, 'Pia')).toHaveAttribute('data-card', 'done001');
  await expect(deckCard(board, picked!)).toHaveClass(/selected/); // the state is there (hidden by style.css) ...
  await expect(board.locator('#deck_pick')).not.toBeVisible();
  await expect(deckCard(board, picked!)).not.toBeVisible(); // the deck is gone in presenter mode
  await expect(board.locator('#presenter_exit')).toBeVisible();
  await expect(board.locator('#presenter_btn')).not.toBeVisible(); // the header is gone
  await expect(remote.locator('#presenter_btn')).not.toBeVisible();
  await expect(remote.locator('#presenter_exit')).not.toBeVisible();
  // ... but the board's letter keys pick nothing in presenter mode
  await board.keyboard.press('KeyW');
  await board.waitForTimeout(500);
  await expect(selectedDeckCards(remote)).toHaveCount(1);
  await expect(deckCard(remote, picked!)).toHaveClass(/selected/);

  // reveal: Bob plays; the remote says what was revealed
  await deckCard(bob, 'eight01').click();
  await expect(remote.locator('#remote_vote')).toHaveText(/^Cards are revealed\. You voted .+\.$/);

  // closing the remote: the board stays in presenter mode, the deck stays hidden
  await remote.close();
  await board.waitForTimeout(1500);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await expect(deckCard(board, picked!)).not.toBeVisible();
  await expect(board.locator('#presenter_exit')).toBeVisible();
  // Escape ends it: the normal board, its keys play again
  await board.keyboard.press('Escape');
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);
  await expect(deckCard(board, picked!)).toBeVisible();
  await board.keyboard.press('KeyQ');
  await expect(selectedDeckCards(board)).toHaveCount(1);
});

test('Escape on the board closes the remote; closing the board tab closes it too', async ({ browser }) => {
  const board = await newPlayer(browser, { viewport: DESKTOP });
  const url = await createTeam(board, 'Presenter Esc');
  await joinAsPlayer(board, url, 'Pia');

  let remote = await openRemote(board);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  const closed = remote.waitForEvent('close');
  await board.keyboard.press('Escape');
  await closed;
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);

  // the real buttons: #presenter_btn opens the remote, "Exit presenter mode" closes it like Escape
  const popup = board.context().waitForEvent('page');
  await board.locator('#presenter_btn').click();
  remote = await popup;
  await pageReady(remote);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  const closed2 = remote.waitForEvent('close');
  await board.locator('#presenter_exit').click();
  await closed2;
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);

  // a reload of the remote keeps it (window name) and its board; a reload of the board keeps the remote
  remote = await openRemote(board);
  await deckCard(remote, 'three01').click();
  await expect(deckCard(remote, 'three01')).toHaveClass(/selected/);
  await remote.reload();
  await pageReady(remote);
  await expect(remote.locator('html')).toHaveClass(/pk-remote/);
  await expect(deckCard(remote, 'three01')).toHaveClass(/selected/);
  await board.reload();
  await pageReady(board);
  await board.waitForTimeout(2500); // more than the remote's check of its board (1 s)
  expect(remote.isClosed()).toBe(false);

  // the board tab goes: the remote closes itself
  const gone = remote.waitForEvent('close', { timeout: 10_000 });
  await board.close();
  await gone;
});

test('no presenter mode before joining', async ({ browser }) => {
  const board = await newPlayer(browser, { viewport: DESKTOP });
  await createTeam(board, 'Presenter Guest');
  await pageReady(board);
  await board.evaluate(() => (window as unknown as { openPresenter: () => void }).openPresenter());
  await board.waitForTimeout(300);
  expect(board.context().pages()).toHaveLength(1);
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);
});

test('a reload of the board stays in presenter mode; "Exit presenter mode" still closes the remote', async ({ browser }) => {
  const board = await newPlayer(browser, { viewport: DESKTOP });
  const url = await createTeam(board, 'Presenter Reload');
  await joinAsPlayer(board, url, 'Pia');
  const remote = await openRemote(board);
  await deckCard(remote, 'five001').click();
  await expect(deckCard(remote, 'five001')).toHaveClass(/selected/);

  await board.reload();
  // before the board shows, it is in presenter mode already (no flash of the own pick)
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await pageReady(board);
  await expect(deckCard(board, 'five001')).not.toBeVisible();
  await expect(board.locator('#presenter_exit')).toBeVisible();
  // a reload of the remote does not end it either
  await remote.reload();
  await pageReady(remote);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);

  // without the window reference: the remote closes itself on "close"
  const closed = remote.waitForEvent('close');
  await board.locator('#presenter_exit').click();
  await closed;
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);
  await expect(deckCard(board, 'five001')).toBeVisible();
  await board.reload();
  await pageReady(board);
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);
});

test('after a reload of the board, closing the remote keeps presenter mode; Escape ends it', async ({ browser }) => {
  const board = await newPlayer(browser, { viewport: DESKTOP });
  const url = await createTeam(board, 'Presenter Bye');
  await joinAsPlayer(board, url, 'Pia');
  const remote = await openRemote(board);
  await board.reload();
  await pageReady(board);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await remote.close();
  await board.waitForTimeout(1500);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await board.reload();
  await pageReady(board);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await expect(deckCard(board, 'five001')).not.toBeVisible();
  await board.keyboard.press('Escape');
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);
  await expect(deckCard(board, 'five001')).toBeVisible();
});

test('Escape with the column overlay open closes the overlay only', async ({ browser }) => {
  const board = await newPlayer(browser, { viewport: DESKTOP });
  const url = await createTeam(board, 'Presenter Peek');
  await joinAsPlayer(board, url, 'Pia');
  await board.locator('#side_collapse').click();
  await expect(board.locator('.container')).toHaveClass(/side-collapsed/);
  await board.mouse.move(200, 300);
  const remote = await openRemote(board);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await board.locator('#rail_count').hover();
  await expect(board.locator('.container')).toHaveClass(/side-peek/);
  await board.keyboard.press('Escape');
  await expect(board.locator('.container')).not.toHaveClass(/side-peek/);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  expect(remote.isClosed()).toBe(false);
  // the next Escape ends presenter mode
  const closed = remote.waitForEvent('close');
  await board.keyboard.press('Escape');
  await closed;
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);
});

/* the role changes elsewhere (another device, an AI assistant): name.php as the same person */
async function setRole(page: Page, url: string, name: string, type: 'player' | 'observer'): Promise<void> {
  const t = new URL(url).searchParams.get('t')!;
  const res = await page.request.post(`/api/name.php?type=${type}&name=${encodeURIComponent(name)}&t=${encodeURIComponent(t)}`,
    asUser(await getSid(page)));
  expect(res.ok()).toBeTruthy();
}

test('observers: presenter mode without a remote, kept on reload, Escape ends it; becoming a player ends it', async ({ browser }) => {
  const board = await newPlayer(browser, { viewport: DESKTOP });
  const url = await createTeam(board, 'Presenter Observer');
  await board.locator('#nameinput').fill('Olga');
  await board.locator('#become_observer_btn').click();
  await expect(board.locator('#overlay_name_input')).toHaveClass(/hidden/);

  await board.locator('#presenter_btn').click();
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await board.waitForTimeout(500);
  expect(board.context().pages()).toHaveLength(1); // no remote window
  await expect(board.locator('#presenter_exit')).toBeVisible();
  await expect(board.locator('html')).toHaveClass(/(^|\s)pk-solo(\s|$)/); // no reopen button (style.css)
  await expect(board.locator('#presenter_reopen')).not.toBeVisible();
  await expect(board.locator('#presenter_exit')).toBeVisible();
  await board.evaluate(() => (window as unknown as { openPresenter: () => void }).openPresenter());
  await board.waitForTimeout(300);
  expect(board.context().pages()).toHaveLength(1); // still none

  // a reload stays in presenter mode
  await board.reload();
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await pageReady(board);
  await board.waitForTimeout(1000);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await expect(board.locator('html')).toHaveClass(/pk-solo/);
  await board.keyboard.press('Escape');
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter|pk-solo/);
  await board.reload();
  await pageReady(board);
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);

  // in presenter mode, Olga becomes a player elsewhere: the board ends presenter mode (she needs her deck)
  await board.locator('#presenter_btn').click();
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await setRole(board, url, 'Olga', 'player');
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);
  await expect(deckCard(board, 'five001')).toBeVisible();
});

test('a player who becomes an observer in presenter mode: the remote closes, the board stays in presenter mode', async ({ browser }) => {
  const board = await newPlayer(browser, { viewport: DESKTOP });
  const url = await createTeam(board, 'Presenter Role');
  await joinAsPlayer(board, url, 'Pia');
  const remote = await openRemote(board);
  const closed = remote.waitForEvent('close');
  await setRole(board, url, 'Pia', 'observer');
  await closed;
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await expect(board.locator('html')).toHaveClass(/pk-solo/);
  // a reload keeps it, now without a remote
  await board.reload();
  await pageReady(board);
  await board.waitForTimeout(1000);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await board.locator('#presenter_exit').click();
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);
});

/* #presenter_reopen (bottom left in presenter mode) calls openPresenter() like #presenter_btn */
const reopen = (board: Page) => board.locator('#presenter_reopen').click();

test('the presenter button opens a closed remote again and never a second one, also after a reload of the board', async ({ browser }) => {
  const board = await newPlayer(browser, { viewport: DESKTOP });
  const url = await createTeam(board, 'Presenter Reopen');
  await joinAsPlayer(board, url, 'Pia');
  let remote = await openRemote(board);
  const name = await remote.evaluate(() => window.name);
  await expect(board.locator('html')).not.toHaveClass(/pk-solo/);
  await expect(board.locator('#presenter_reopen')).toBeVisible();

  // open: no second window, the remote is not loaded again
  await remote.evaluate(() => { (window as unknown as { pkMark: number }).pkMark = 1; });
  await reopen(board);
  await board.waitForTimeout(500);
  expect(board.context().pages()).toHaveLength(2);
  expect(await remote.evaluate(() => (window as unknown as { pkMark?: number }).pkMark)).toBe(1);

  // closed: it opens again, with the same window name, on the board link
  await remote.close();
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  const popup = board.context().waitForEvent('page');
  await reopen(board);
  remote = await popup;
  await pageReady(remote);
  expect(remote.url()).toBe(url);
  expect(await remote.evaluate(() => window.name)).toBe(name);
  await expect(remote.locator('html')).toHaveClass(/pk-remote/);
  await deckCard(remote, 'five001').click();
  await expect(remote.locator('#remote_vote')).toHaveText('Cards are revealed. You voted 5.'); // Pia plays alone

  // after a reload of the board (no window reference): the open remote is found by its name, not opened twice
  await board.reload();
  await pageReady(board);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await remote.evaluate(() => { (window as unknown as { pkMark: number }).pkMark = 2; });
  await reopen(board);
  await board.waitForTimeout(500);
  expect(board.context().pages()).toHaveLength(2);
  expect(await remote.evaluate(() => (window as unknown as { pkMark?: number }).pkMark)).toBe(2);

  // exit closes it as before
  const closed = remote.waitForEvent('close');
  await board.keyboard.press('Escape');
  await closed;
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);
});

/* B-169: Magic Estimation has no cards to pick - presenter mode is the tidy board only, without a remote */
async function gameMode(board: Page, mode: 'magic' | 'poker'): Promise<void> {
  await board.evaluate(m => (window as any).changeGameMode(m), mode); // the switch in "Board settings", tab "Game"
  if (mode === 'magic') await expect(board.locator('html')).toHaveClass(/pk-magic/);
  else await expect(board.locator('html')).not.toHaveClass(/pk-magic/);
}

test('Magic Estimation: presenter mode without a remote; a switch to it closes the remote, back to Poker it can open again', async ({ browser }) => {
  const board = await newPlayer(browser, { viewport: DESKTOP });
  const url = await createTeam(board, 'Presenter Magic');
  await joinAsPlayer(board, url, 'Pia');
  await gameMode(board, 'magic');
  const pages = () => board.context().pages().length;
  const before = pages();

  // the presenter button: the tidy board, no remote window, no button to open one
  await board.evaluate(() => (window as unknown as { openPresenter: () => void }).openPresenter());
  await expect(board.locator('html')).toHaveClass(/(^|\s)pk-presenter(\s|$)/);
  await board.waitForTimeout(800);
  expect(pages()).toBe(before);
  await expect(board.locator('#presenter_exit')).toBeVisible();
  await expect(board.locator('#presenter_reopen')).toBeHidden();
  await expect(board.locator('#magic')).toBeVisible();
  // a reload keeps it so
  await board.reload();
  await pageReady(board);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await expect(board.locator('#presenter_reopen')).toBeHidden();
  expect(pages()).toBe(before);

  // back to Poker: presenter mode stays, the remote can be opened
  await gameMode(board, 'poker');
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await expect(board.locator('#presenter_reopen')).toBeVisible();
  const popup = board.context().waitForEvent('page');
  await board.locator('#presenter_reopen').click();
  const remote = await popup;
  await pageReady(remote);
  await expect(remote.locator('html')).toHaveClass(/pk-remote/);

  // to Magic Estimation again: the remote closes, the board stays in presenter mode
  await gameMode(board, 'magic');
  await expect.poll(() => remote.isClosed()).toBe(true);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  await expect(board.locator('#presenter_reopen')).toBeHidden();

  await board.keyboard.press('Escape');
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);
});
