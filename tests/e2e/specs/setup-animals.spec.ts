import { test, expect } from '@playwright/test';
import { newPlayer, joinAsPlayer, deckCard, tableCard, getSid, asUser } from './helpers';

/* B-144 / B-171: a start link with ?setup=animals or ?setup=magic (e.g. from the method page) creates a board set up with the example set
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

/* B-171: ?setup=magic creates a board that plays Magic Estimation from the start, with the default deck */
test('a board created with ?setup=magic plays Magic Estimation from the start (Fibonacci)', async ({ browser }) => {
  const page = await newPlayer(browser, { viewport: DESKTOP });
  await page.goto('/?setup=magic');
  await expect(page.locator('#setup_note')).toHaveText('Your new board will play Magic Estimation.');
  await page.locator('#teaminput').fill('Magic Start');
  await page.locator('#teambtn').click();
  await page.waitForURL(/\?t=/);
  await joinAsPlayer(page, page.url(), 'Alice');
  await expect(page.locator('html')).toHaveClass(/(^|\s)pk-magic(\s|$)/);
  const t = new URL(page.url()).searchParams.get('t') as string;
  const dao = await (await page.request.get(`/api/dao.php?t=${encodeURIComponent(t)}`, asUser(await getSid(page)))).json();
  expect([dao.game_mode, dao.deck.id, dao.magic_stroke_limit]).toEqual(['magic', 'fib-classic', null]);
});

test('API and old tool link: setup=magic / preset=Magic start in Magic Estimation, other setups unchanged', async ({ request }) => {
  const mode = async (t: string) => {
    const uid = (await (await request.post('/api/uid.php')).json()).id as string;
    await request.post(`/api/name.php?${new URLSearchParams({ t, name: 'Mia', type: 'player' })}`, asUser(uid));
    return (await request.get(`/api/dao.php?t=${encodeURIComponent(t)}`, asUser(uid))).json();
  };
  const t1 = (await (await request.post('/api/addteam.php?t=M1&setup=magic')).json()).id as string;
  expect([(await mode(t1)).game_mode, (await mode(t1)).deck.id]).toEqual(['magic', 'fib-classic']);
  for (const preset of ['Magic', 'magic']) {
    const res = await request.get(`/index.php?${new URLSearchParams({ tool: 'poker', team: 'M2', preset })}`, { maxRedirects: 0 });
    const t = new URL(res.headers()['location']).searchParams.get('t') as string;
    expect((await mode(t)).game_mode).toBe('magic');
  }
  const t3 = (await (await request.post('/api/addteam.php?t=M3&setup=animals')).json()).id as string;
  expect([(await mode(t3)).game_mode, (await mode(t3)).deck.id]).toEqual(['poker', 'animals']);
  const t4 = (await (await request.post('/api/addteam.php?t=M4')).json()).id as string;
  expect((await mode(t4)).game_mode).toBe('poker');
});

/* B-171: game=magic on the old tool link (and addteam.php) with any preset: that deck AND Magic Estimation */
test('tool link and addteam.php: game=magic with any preset gives that deck in Magic Estimation; anything else Poker', async ({ request }) => {
  const board = async (t: string) => {
    const uid = (await (await request.post('/api/uid.php')).json()).id as string;
    await request.post(`/api/name.php?${new URLSearchParams({ t, name: 'Gia', type: 'player' })}`, asUser(uid));
    const d = await (await request.get(`/api/dao.php?t=${encodeURIComponent(t)}`, asUser(uid))).json();
    return [d.game_mode, d.deck.id];
  };
  const tool = async (params: Record<string, string>) => {
    const res = await request.get(`/index.php?${new URLSearchParams({ tool: 'x', team: 'Sprint', ...params })}`, { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    return board(new URL(res.headers()['location']).searchParams.get('t') as string);
  };
  expect(await tool({ preset: 'T-shirt', game: 'magic' })).toEqual(['magic', 'tshirt']);
  expect(await tool({ preset: 'Animals', game: 'magic' })).toEqual(['magic', 'animals']);
  expect(await tool({ preset: 'Fibonacci', game: 'MAGIC' })).toEqual(['magic', 'fib-classic']);
  expect(await tool({ preset: 'Magic' })).toEqual(['magic', 'fib-classic']);
  expect(await tool({ preset: 'T-shirt', game: 'foo' })).toEqual(['poker', 'tshirt']);
  expect(await tool({ preset: 'T-shirt' })).toEqual(['poker', 'tshirt']);
  expect(await tool({ game: 'magic' })).toEqual(['magic', 'fib-classic']);
  const add = async (q: string) => board((await (await request.post(`/api/addteam.php?t=Z&${q}`)).json()).id as string);
  expect(await add('setup=animals&game=magic')).toEqual(['magic', 'animals']);
  expect(await add('game=magic')).toEqual(['magic', 'fib-classic']);
  expect(await add('game=poker')).toEqual(['poker', 'fib-classic']);
});

/* B-173: preset=Assessment (tool link) / setup=assessment: emotions deck plus twelve statements as items, the first
 * active; anonymous=1|0 sets the anonymous mode of any new board (mode and toggle, so it survives "New round") */
test('tool link and addteam.php: Assessment brings the emotions deck and 12 items; anonymous=1|0 for any preset', async ({ request }) => {
  const board = async (t: string) => {
    const uid = (await (await request.post('/api/uid.php')).json()).id as string;
    await request.post(`/api/name.php?${new URLSearchParams({ t, name: 'Gia', type: 'player' })}`, asUser(uid));
    const dao = async () => (await request.get(`/api/dao.php?t=${encodeURIComponent(t)}`, asUser(uid))).json();
    const d = await dao();
    const res = await request.get('/api/v1/items', { headers: { 'X-Poker-User': uid, 'X-Poker-Team': t } });
    expect(res.status(), await res.text()).toBe(200);
    const items = (await res.json()).items as { key: string, heading: string, description: string }[];
    const newRound = async () => {
      expect((await request.post(`/api/newround.php?${new URLSearchParams({ t })}`, asUser(uid))).ok()).toBeTruthy();
      return (await dao()).anonymous_mode;
    };
    return { deck: d.deck.id, anonymous: d.anonymous_mode, toggle: d.anonymous_request_toggle, items, newRound };
  };
  const tool = async (params: Record<string, string>) => {
    const res = await request.get(`/index.php?${new URLSearchParams({ tool: 'x', team: 'Retro', ...params })}`, { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    return board(new URL(res.headers()['location']).searchParams.get('t') as string);
  };

  const a = await tool({ preset: 'Assessment' });
  expect(a.deck).toBe('emotions');
  expect(a.anonymous).toBe(0);
  expect(a.items.map(i => i.key)).toEqual(Array.from({ length: 12 }, (_, i) => `TA-${String(i + 1).padStart(2, '0')}`));
  expect(a.items[0]).toMatchObject({ key: 'TA-01', heading: 'Vertrauen',
    description: 'Ich kann hier Fehler und Schwächen zeigen, ohne dass es mir schadet.' });
  expect(a.items[11]).toMatchObject({ key: 'TA-12', heading: 'Experimentieren',
    description: 'Wir probieren regelmäßig Neues aus und schauen hinterher, ob es geholfen hat.' });

  const anon = await tool({ preset: 'assessment', anonymous: '1' });
  expect([anon.deck, anon.anonymous, anon.toggle, anon.items.length]).toEqual(['emotions', 1, 1, 12]);
  expect(await anon.newRound()).toBe(1); // stays anonymous after "New round"

  for (const value of ['0', 'yes', '2']) {
    const b = await tool({ preset: 'Assessment', anonymous: value });
    expect([b.deck, b.anonymous, b.toggle]).toEqual(['emotions', 0, 0]);
  }
  const shirt = await tool({ preset: 'T-shirt', anonymous: '1' });
  expect([shirt.deck, shirt.anonymous, shirt.toggle, shirt.items.length]).toEqual(['tshirt', 1, 1, 0]);

  const add = async (q: string) => board((await (await request.post(`/api/addteam.php?t=Z&${q}`)).json()).id as string);
  const s = await add('setup=assessment&anonymous=1');
  expect([s.deck, s.anonymous, s.toggle, s.items.length, s.items[0].key]).toEqual(['emotions', 1, 1, 12, 'TA-01']);
  const p = await add('anonymous=0');
  expect([p.deck, p.anonymous, p.items.length]).toEqual(['fib-classic', 0, 0]);
});

/* B-173: the assessment brings its note (dao.php "topic") unless the link has its own text=; other presets none */
test('tool link and addteam.php: Assessment sets its default note, text= wins, other presets get none', async ({ request }) => {
  const NOTE = 'Lies die Aussage in Ruhe. Wie geht es dir damit, wenn du an dein Team denkst? '
    + 'Wähle die Karte, die dein Gefühl am besten beschreibt.';
  const note = async (t: string) => {
    const uid = (await (await request.post('/api/uid.php')).json()).id as string;
    await request.post(`/api/name.php?${new URLSearchParams({ t, name: 'Gia', type: 'player' })}`, asUser(uid));
    return (await (await request.get(`/api/dao.php?t=${encodeURIComponent(t)}`, asUser(uid))).json()).topic;
  };
  const tool = async (params: Record<string, string>) => {
    const res = await request.get(`/index.php?${new URLSearchParams({ tool: 'x', team: 'Retro', ...params })}`, { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    return note(new URL(res.headers()['location']).searchParams.get('t') as string);
  };
  expect(await tool({ preset: 'Assessment' })).toBe(NOTE);
  expect(await tool({ preset: 'Assessment', text: 'Eigene Notiz' })).toBe('Eigene Notiz');
  expect(await tool({ preset: 'T-shirt' })).toBe('');
  const add = async (q: string) => note((await (await request.post(`/api/addteam.php?t=Z&${q}`)).json()).id as string);
  expect(await add('setup=assessment')).toBe(NOTE);
  expect(await add('setup=animals')).toBe('');
});

/* B-174: preset=HealthCheck (tool link) / setup=healthcheck: traffic lights plus the ten areas of the Squad Health
 * Check as items, with its note; anonymous=1 works as for any preset */
test('tool link and addteam.php: HealthCheck brings the traffic lights, 10 items and its note', async ({ request }) => {
  const board = async (t: string) => {
    const uid = (await (await request.post('/api/uid.php')).json()).id as string;
    await request.post(`/api/name.php?${new URLSearchParams({ t, name: 'Gia', type: 'player' })}`, asUser(uid));
    const d = await (await request.get(`/api/dao.php?t=${encodeURIComponent(t)}`, asUser(uid))).json();
    const res = await request.get('/api/v1/items', { headers: { 'X-Poker-User': uid, 'X-Poker-Team': t } });
    expect(res.status(), await res.text()).toBe(200);
    const items = (await res.json()).items as { key: string, heading: string, description: string }[];
    return { deck: d.deck.id, anonymous: d.anonymous_mode, note: d.topic, items };
  };
  const tool = async (params: Record<string, string>) => {
    const res = await request.get(`/index.php?${new URLSearchParams({ tool: 'x', team: 'Health', ...params })}`, { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    return board(new URL(res.headers()['location']).searchParams.get('t') as string);
  };
  const h = await tool({ preset: 'HealthCheck' });
  expect([h.deck, h.anonymous]).toEqual(['traffic', 0]);
  // B-174 texts: 4-byte emojis (utf8mb4) come back unchanged from pok_teams_tbl.topic and the items' descriptions
  expect(h.note).toBe('Wie steht es bei uns um dieses Thema? 🟢 läuft gut · 🟡 einiges hakt · '
    + '🔴 braucht dringend Aufmerksamkeit');
  expect(h.items.map(i => i.key)).toEqual(Array.from({ length: 10 }, (_, i) => `SHC-${String(i + 1).padStart(2, '0')}`));
  expect(h.items[0]).toMatchObject({ heading: 'Einfach releasen' });
  expect(h.items[9]).toMatchObject({ heading: 'Mitgestalten' });
  expect(h.items[0].description).toBe('🟢 **Grün:** Neue Versionen bringen wir einfach, sicher und ohne großen '
    + 'Aufwand zu unseren Nutzern.\n🔴 **Rot:** Ein Release ist riskant, mühsam und dauert lange.');
  expect(h.items[9].description).toBe('🟢 **Grün:** Wir entscheiden mit, was wir bauen und wie wir es bauen.\n'
    + '🔴 **Rot:** Wir sind Spielfiguren und setzen nur um, was andere entscheiden.');
  for (const item of h.items) expect(item.description).toMatch(/^🟢 \*\*Grün:\*\* [^\n]+\n🔴 \*\*Rot:\*\* [^\n]+$/u);

  const anon = await tool({ preset: 'healthcheck', anonymous: '1' });
  expect([anon.deck, anon.anonymous, anon.items.length]).toEqual(['traffic', 1, 10]);
  const s = await board((await (await request.post('/api/addteam.php?t=Z&setup=healthcheck')).json()).id as string);
  expect([s.deck, s.items.length, s.items[0].key]).toEqual(['traffic', 10, 'SHC-01']);
});

/* B-176: preset=TShape (tool link) / setup=tshape: the catalog set T-Shape, its note, no items; "Next item" keeps only
 * the distribution (range false = perspectives: no single value, like Emotions) */
test('tool link and addteam.php: TShape brings the T-Shape set and its note, no items; Next item stores no single value', async ({ request }) => {
  const NOTE = 'Add your topics as items. For each topic, pick the card that fits how well you can do it yourself.';
  const board = async (t: string) => {
    const uid = (await (await request.post('/api/uid.php')).json()).id as string;
    await request.post(`/api/name.php?${new URLSearchParams({ t, name: 'Gia', type: 'player' })}`, asUser(uid));
    const d = await (await request.get(`/api/dao.php?t=${encodeURIComponent(t)}`, asUser(uid))).json();
    const headers = { 'X-Poker-User': uid, 'X-Poker-Team': t };
    const items = (await (await request.get('/api/v1/items', { headers })).json()).items as unknown[];
    return { t, uid, headers, deck: d.deck.id, aim: d.deck.aim, note: d.topic, items };
  };
  const tool = async (params: Record<string, string>) => {
    const res = await request.get(`/index.php?${new URLSearchParams({ tool: 'x', team: 'Skills', ...params })}`, { maxRedirects: 0 });
    expect(res.status()).toBe(302);
    return board(new URL(res.headers()['location']).searchParams.get('t') as string);
  };
  const b = await tool({ preset: 'TShape' });
  expect([b.deck, b.aim, b.note, b.items.length]).toEqual(['tshape', 'perspectives', NOTE, 0]);
  expect((await tool({ preset: 'tshape', text: 'Own note' })).note).toBe('Own note');
  const s = await board((await (await request.post('/api/addteam.php?t=Z&setup=tshape')).json()).id as string);
  expect([s.deck, s.note, s.items.length]).toEqual(['tshape', NOTE, 0]);

  // a topic, a revealed round, "Next item": no result card, the votes stay
  const add = await request.post(`/api/topic_item_add.php?t=${encodeURIComponent(b.t)}`,
    asUser(b.uid, { form: { heading: 'Automated tests', ext_id: 'TS-1' } }));
  expect(add.status(), await add.text()).toBe(200);
  const item = (await add.json()).item_id as number;
  expect((await request.post(`/api/setc.php?t=${encodeURIComponent(b.t)}&cardkey=tshape3`, asUser(b.uid))).ok()).toBeTruthy();
  const next = await request.post(`/api/topic_item_next.php?${new URLSearchParams({ t: b.t, item: String(item) })}`, asUser(b.uid));
  expect(next.status(), await next.text()).toBe(200);
  expect((await next.json()).result_card_key).toBeNull();
  const done = await (await request.get('/api/v1/items/TS-1', { headers: b.headers })).json();
  expect(done).toMatchObject({ status: 'done', result: { value: null, card_key: null, votes: [{ card_key: 'tshape3', count: 1 }] } });
});
