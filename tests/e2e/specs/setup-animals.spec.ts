import { test, expect } from '@playwright/test';
import { newPlayer, joinAsPlayer } from './helpers';

/* B-144: a start link with ?setup=animals (e.g. from the method page) creates a board set up with the example set
 * "Animals"; in the deck menu that set links to its method page ("How it works"). */

const DESKTOP = { width: 1280, height: 800 };

test('start page: a known setup shows its line and goes to "Create board"; none or an unknown one: no line', async ({ browser }) => {
  const page = await newPlayer(browser, { viewport: DESKTOP });
  await page.goto('/');
  await expect(page.locator('#teaminput')).toBeVisible();
  await expect(page.locator('#setup_note')).toBeHidden();
  for (const setup of ['nope', 'ANIMALS', 'animals%20x']) {
    await page.goto('/?setup=' + setup);
    await expect(page.locator('#teaminput')).toBeVisible();
    await expect(page.locator('#setup_note')).toBeHidden();
  }

  await page.goto('/?setup=animals');
  await expect(page.locator('#setup_note')).toBeVisible();
  await expect(page.locator('#setup_note')).toHaveText('Your new board will use the Animals card set.');
  await page.locator('#teaminput').fill('Zoo');
  const created = page.waitForRequest(r => r.url().includes('/api/addteam.php'));
  await page.locator('#teambtn').click();
  const url = new URL((await created).url());
  expect(url.searchParams.get('setup')).toBe('animals');
  expect(url.searchParams.get('t')).toBe('Zoo');
  await page.waitForURL(/\?t=/);
  expect(new URL(page.url()).searchParams.get('setup')).toBeNull(); // not carried along
  // the board as usual: the name dialog
  await expect(page.locator('#overlay_name_input')).toHaveClass(/visible/);

  // the next board from the plain start page is plain again (nothing stored)
  await page.goto('/');
  await expect(page.locator('#setup_note')).toBeHidden();
  const plain = page.waitForRequest(r => r.url().includes('/api/addteam.php'));
  await page.locator('#teaminput').fill('Plain');
  await page.locator('#teambtn').click();
  expect(new URL((await plain).url()).searchParams.get('setup')).toBeNull();
});

test('deck menu: the example set "Animals" in use links to its method page; other sets do not', async ({ browser }) => {
  const alice = await newPlayer(browser, { viewport: DESKTOP });
  await alice.goto('/');
  await alice.locator('#teaminput').fill('Zoo Menu');
  await alice.locator('#teambtn').click();
  await alice.waitForURL(/\?t=/);
  await joinAsPlayer(alice, alice.url(), 'Alice');
  await alice.locator('#cset_btn').click();
  await expect(alice.locator('#deck_change')).toContainText('Fibonacci');
  await expect(alice.locator('#deck_howto')).toHaveCount(0);
  await alice.locator('#deck_change').click();
  await alice.locator('#deck_own_sets li').filter({ hasText: 'Animals (Example)' }).locator('.dm-prow-b').click();
  await expect(alice.locator('#deck_change')).toContainText('Animals (Example)');
  const howto = alice.locator('#deck_howto');
  await expect(howto).toBeVisible();
  await expect(howto).toHaveText('How the Animals set works (komplexitaeter.de) →');
  await expect(howto).toHaveAttribute('target', '_blank');
  await expect(howto).toHaveAttribute('href', /^https:\/\//);
});

/* needs the backend of B-144 (api/addteam.php setup=animals, feature/B-144-animals) */
test('a board created with ?setup=animals plays the Animals set from the start', async ({ browser }) => {
  const page = await newPlayer(browser, { viewport: DESKTOP });
  await page.goto('/?setup=animals');
  await page.locator('#teaminput').fill('Zoo Deck');
  await page.locator('#teambtn').click();
  await page.waitForURL(/\?t=/);
  await joinAsPlayer(page, page.url(), 'Alice');
  await page.locator('#cset_btn').click();
  await expect(page.locator('#deck_change')).toContainText('Animals (Example)');
  await expect(page.locator('#deck_howto')).toBeVisible();
});
