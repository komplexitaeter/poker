import { test, expect, Page } from '@playwright/test';
import { newPlayer, createTeam, joinAsPlayer, pageReady, deckCard, selectedDeckCards, tableCard } from './helpers';

/* B-114 (Andreas, 2026-11-30): vote unseen while sharing the screen. The presenter button opens a small own window
 * (the remote, window name "poker-remote", same person) with the deck; the board switches to presenter mode
 * (html.pk-presenter): no own pick, its letter keys pick nothing. Closing the remote, "Exit presenter" or Escape on
 * the board bring the normal board back (the last two close the remote). */

const DESKTOP = { width: 1400, height: 900 };

/* opens the remote from the board (openPresenter(), presenter.js – the handler of #presenter_btn) */
async function openRemote(board: Page): Promise<Page> {
  const popup = board.context().waitForEvent('page');
  await board.evaluate(() => (window as unknown as { openPresenter: () => void }).openPresenter());
  const remote = await popup;
  await pageReady(remote);
  return remote;
}

test('the remote votes, the board in presenter mode shows no own pick; closing the remote ends it', async ({ browser }) => {
  const board = await newPlayer(browser, { viewport: DESKTOP });
  const url = await createTeam(board, 'Presenter');
  await joinAsPlayer(board, url, 'Pia');
  const bob = await newPlayer(browser, { viewport: DESKTOP });
  await joinAsPlayer(bob, url, 'Bob');

  const remote = await openRemote(board);
  // same board link, no UID in it (B-152); the remote knows itself by its window name
  expect(remote.url()).toBe(url);
  expect(remote.url()).not.toContain('id=');
  expect(await remote.evaluate(() => window.name)).toBe('poker-remote');
  await expect(remote.locator('html')).toHaveClass(/(^|\s)pk-remote(\s|$)/);
  await expect(remote.locator('html')).not.toHaveClass(/pk-presenter/);
  await expect(remote).toHaveTitle('Your cards – Agile Poker');
  // a new board opens "Board settings" by itself, the remote does not
  await expect.poll(() => remote.evaluate(() => (document.getElementById('menu') as HTMLDialogElement).open)).toBe(false);
  await expect(board.locator('html')).toHaveClass(/(^|\s)pk-presenter(\s|$)/);
  await expect(board.locator('html')).not.toHaveClass(/pk-remote/);

  await remote.locator('#remote_vote').evaluate(el => { el.textContent = ''; });
  await remote.evaluate(() => (window as unknown as { updateDao: (b: boolean) => void }).updateDao(false));
  await expect(remote.locator('#remote_vote')).toHaveText('No card yet');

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

  // closing the remote: the board is normal again (within the 1 s poll)
  await remote.close();
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/, { timeout: 5000 });
  await board.keyboard.press('KeyQ'); // the board plays again
  await expect(selectedDeckCards(board)).toHaveCount(1);
});

test('Escape on the board closes the remote; the remote keeps working without its board', async ({ browser }) => {
  const board = await newPlayer(browser, { viewport: DESKTOP });
  const url = await createTeam(board, 'Presenter Esc');
  await joinAsPlayer(board, url, 'Pia');

  let remote = await openRemote(board);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  const closed = remote.waitForEvent('close');
  await board.keyboard.press('Escape');
  await closed;
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);

  // the real buttons: #presenter_btn opens the remote, "Exit presenter" closes it like Escape
  const popup = board.context().waitForEvent('page');
  await board.locator('#presenter_btn').click();
  remote = await popup;
  await pageReady(remote);
  await expect(board.locator('html')).toHaveClass(/pk-presenter/);
  const closed2 = remote.waitForEvent('close');
  await board.locator('#presenter_exit').click();
  await closed2;
  await expect(board.locator('html')).not.toHaveClass(/pk-presenter/);

  // the board window goes: the remote still votes
  remote = await openRemote(board);
  await board.close();
  await deckCard(remote, 'three01').click();
  await expect(deckCard(remote, 'three01')).toHaveClass(/selected/);
  await remote.reload(); // a reload keeps the remote (window name)
  await pageReady(remote);
  await expect(remote.locator('html')).toHaveClass(/pk-remote/);
  await expect(deckCard(remote, 'three01')).toHaveClass(/selected/);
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
