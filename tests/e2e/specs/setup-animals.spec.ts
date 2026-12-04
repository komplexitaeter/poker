import { test, expect } from '@playwright/test';
import { newPlayer, joinAsPlayer, deckCard, tableCard } from './helpers';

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

test('deck menu: a catalog set with a page that explains it ("howto") links to it below its cards; others do not', async ({ browser }) => {
  const alice = await newPlayer(browser, { viewport: DESKTOP, locale: 'de-DE' }); // the articles are German (B-171)
  await alice.goto('/');
  await alice.locator('#teaminput').fill('Zoo Menu');
  await alice.locator('#teambtn').click();
  await alice.waitForURL(/\?t=/);
  await joinAsPlayer(alice, alice.url(), 'Alice');
  await alice.locator('#cset_btn').click();
  await expect(alice.locator('#deck_change')).toContainText('Fibonacci');
  await expect(alice.locator('#deck_howto')).toHaveText('How estimation poker works'); // the Fibonacci group has its article too
  await alice.locator('#deck_change').click();
  await alice.locator('#deck_menu .dm-prow-b').filter({ hasText: /^Animals/ }).click();
  await expect(alice.locator('#deck_change')).toContainText('Animals');
  const howto = alice.locator('#deck_howto');
  await expect(howto).toBeVisible();
  await expect(howto).toHaveText('How the Animals set works');
  await expect(howto).toHaveAttribute('target', '_blank');
  await expect(howto).toHaveAttribute('href', /^https:\/\//);
  await expect(howto).toHaveAttribute('title', 'Opens komplexitaeter.de');
  // the last thing in the Deck tab: below the special cards, with a gap
  const gap = await alice.evaluate(() => {
    const link = document.getElementById('deck_howto')!.getBoundingClientRect();
    const controls = document.getElementById('deck_controls')!.getBoundingClientRect();
    return link.top - controls.bottom;
  });
  expect(gap).toBeGreaterThanOrEqual(12);
  await expect(alice.locator('#deck_menu > :last-child')).toHaveId('deck_howto');
});

test('a board created with ?setup=animals plays the catalog set "Animals" from the start; its emoji cards render', async ({ browser }) => {
  const page = await newPlayer(browser, { viewport: DESKTOP, locale: 'de-DE' }); // the articles are German (B-171)
  await page.goto('/?setup=animals');
  await page.locator('#teaminput').fill('Zoo Deck');
  await page.locator('#teambtn').click();
  await page.waitForURL(/\?t=/);
  await joinAsPlayer(page, page.url(), 'Alice');
  // the deck: the six animals as their emoji (text faces, no empty symbol)
  for (const [key, face] of [['ant0001', '🐜'], ['mouse01', '🐁'], ['dog0001', '🐕'], ['horse01', '🐎'], ['eleph01', '🐘'], ['whale01', '🐋']]) {
    await expect(deckCard(page, key)).toContainText(face);
  }
  // played and revealed (one player): the table card shows the animal
  await deckCard(page, 'dog0001').click();
  await expect(tableCard(page, 'Alice')).toContainText('🐕');
  // the deck menu: the fan of mini cards and the switches
  await page.locator('#cset_btn').click();
  await expect(page.locator('#deck_change')).toContainText('Animals');
  await expect(page.locator('#deck_change .dm-fan')).toContainText('🐕'); // the fan shows the first cards
  await expect(page.locator('#deck_cards [data-card="ant0001"]')).toContainText('🐜');
  await expect(page.locator('#deck_howto')).toBeVisible();
  await page.keyboard.press('Escape');
  // Magic Estimation: the mini cards at the heads of the lanes
  await page.evaluate(() => (window as any).changeGameMode('magic'));
  await expect(page.locator('html')).toHaveClass(/pk-magic/);
  await expect(page.locator('#magic [data-mg-bucket="horse01"]')).toContainText('🐎');
});

/* B-171: the method articles are German - only readers of German get the link (browser languages, de-AT counts) */
test('deck menu: the German article links only for German readers', async ({ browser }) => {
  for (const [locale, shown] of [['en-US', false], ['de-AT', true]] as const) {
    const page = await newPlayer(browser, { viewport: DESKTOP, locale });
    await page.goto('/?setup=animals');
    await page.locator('#teaminput').fill('Zoo ' + locale);
    await page.locator('#teambtn').click();
    await page.waitForURL(/\?t=/);
    await joinAsPlayer(page, page.url(), 'Alice');
    await page.locator('#cset_btn').click();
    await expect(page.locator('#deck_change')).toContainText('Animals');
    await expect(page.locator('#deck_cards')).toBeVisible();
    await expect(page.locator('#deck_howto')).toHaveCount(shown ? 1 : 0);
  }
});
