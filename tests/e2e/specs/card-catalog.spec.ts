import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * B-98 / B-99 (rollout 3, S3): card_catalog.json is consistent with the symbol library (src/cards.svg), the colour
 * tokens (style/cards.css) and the whitelists of the client (script/cards.js). No browser needed.
 */

const ROOT = path.resolve(__dirname, '../../..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

type Card = {
  card_key: string; value: string; symbol?: string; color: string; numeric_value: number | null;
  sort_order: number; heading?: string; description?: string; legacy_index?: number;
};
type Group = { id: string; name: string; style: string; cards: Card[]; variants: { id: string; cards: string[] }[] };

const catalog = JSON.parse(read('card_catalog.json')) as {
  styles: string[]; default_deck: string; default_controls: string[]; controls: Card[]; groups: Group[];
};
const spriteIds = new Set([...read('src/cards.svg').matchAll(/<symbol id="([^"]+)"/g)].map(m => m[1]));
const colorTokens = new Set([...read('style/cards.css').matchAll(/--c-([A-Za-z0-9]+)\s*:/g)].map(m => m[1]));

/* the string literals of a `const NAME = new Set([...])` in script/cards.js */
function clientSet(name: string): Set<string> {
  const m = new RegExp(`const ${name} = new Set\\(\\[([^\\]]*)\\]`).exec(read('script/cards.js'));
  expect(m, `${name} in script/cards.js`).not.toBeNull();
  return new Set([...(m as RegExpExecArray)[1].matchAll(/'([^']+)'/g)].map(x => x[1]));
}

const allCards: Card[] = [...catalog.controls, ...catalog.groups.flatMap(g => g.cards)];

test('every card has a unique short key, a known symbol and colour and valid texts (B-98, B-99)', () => {
  const symbols = clientSet('CARD_SYMBOLS');
  const colors = clientSet('CARD_COLORS');
  const keys = new Set<string>();
  expect(allCards.length).toBeGreaterThan(60);
  for (const card of allCards) {
    const where = `card ${card.card_key}`;
    expect(card.card_key, where).toMatch(/^[a-z0-9]{1,7}$/); // varchar(7), '-' reserved for custom cards
    expect(keys.has(card.card_key), `${where} is unique`).toBe(false);
    keys.add(card.card_key);
    expect(typeof card.value === 'string' && card.value !== '', where).toBe(true);
    // B-144: a card without symbol (Animals) is drawn as its value text (cards.js cardLook(): no symbol for an emoji)
    if (card.symbol !== undefined) {
      expect(spriteIds.has(card.symbol), `${where}: symbol ${card.symbol} in src/cards.svg`).toBe(true);
      expect(symbols.has(card.symbol), `${where}: symbol ${card.symbol} in CARD_SYMBOLS`).toBe(true);
    }
    expect(colorTokens.has(card.color), `${where}: colour ${card.color} in style/cards.css`).toBe(true);
    expect(colors.has(card.color), `${where}: colour ${card.color} in CARD_COLORS`).toBe(true);
    expect(card.numeric_value === null || typeof card.numeric_value === 'number', where).toBe(true);
    expect(Number.isInteger(card.sort_order), where).toBe(true);
    if (card.heading !== undefined) expect(card.heading.length, where).toBeLessThanOrEqual(16);
    if (card.description !== undefined) expect(card.description.length, where).toBeLessThanOrEqual(160);
  }
});

test('every symbol has one way to be shown small: text or drawing (B-99 F6)', () => {
  const symbols = clientSet('CARD_SYMBOLS');
  const text = clientSet('CARD_SMALL_TEXT');
  const drawing = clientSet('CARD_SMALL_DRAWING');
  for (const id of spriteIds) expect(symbols.has(id), `${id} in CARD_SYMBOLS`).toBe(true);
  for (const id of symbols) {
    expect(text.has(id) !== drawing.has(id), `${id}: in exactly one of CARD_SMALL_TEXT / CARD_SMALL_DRAWING`).toBe(true);
  }
  for (const id of [...text, ...drawing]) expect(symbols.has(id), `${id} in CARD_SYMBOLS`).toBe(true);
  // as decided (Andreas, 2026-10-31): coffee, hand, faces and (F7) ? and ! are drawn, numbers and sizes are text
  for (const id of ['s-coffee', 's-hand', 's-face-sad', 's-light-red', 's-stars-3', 's-check', 's-question', 's-exclam']) {
    expect(drawing.has(id), id).toBe(true);
  }
  for (const id of ['s-half', 's-inf', 's-100', 's-xxl']) expect(text.has(id), id).toBe(true);
});

test('groups have a style, variants use their own cards, one symbol at most once per group (B-98)', () => {
  const styles = clientSet('CARD_STYLES');
  const variantIds = new Set<string>();
  for (const group of catalog.groups) {
    expect(catalog.styles).toContain(group.style);
    expect(styles.has(group.style), `${group.id}: style in CARD_STYLES`).toBe(true);
    const own = new Set(group.cards.map(c => c.card_key));
    const groupSymbols = group.cards.map(c => c.symbol).filter(s => s !== undefined);
    expect(new Set(groupSymbols).size, `${group.id}: symbols unique`).toBe(groupSymbols.length);
    expect(group.variants.length).toBeGreaterThan(0);
    for (const variant of group.variants) {
      variantIds.add(variant.id);
      expect(variant.cards.length).toBeGreaterThan(0);
      for (const key of variant.cards) expect(own.has(key), `${variant.id}: ${key} in ${group.id}`).toBe(true);
    }
  }
  expect(variantIds.has(catalog.default_deck)).toBe(true);
  const controls = new Set(catalog.controls.map(c => c.card_key));
  for (const key of catalog.default_controls) expect(controls.has(key)).toBe(true);
});

test('texts per group as decided (B-99, Andreas 2026-10-31)', () => {
  const group = (id: string) => catalog.groups.find(g => g.id === id) as Group;
  for (const id of ['fib', 'numbers', 'tshirt'])
    for (const card of group(id).cards) {
      expect(card.heading, `${id} ${card.card_key}`).toBeUndefined();
      expect(card.description, `${id} ${card.card_key}`).toBeUndefined();
    }
  for (const card of group('emotions').cards) {
    expect(card.heading).toBeUndefined();
    expect(card.description).toMatch(/^[a-z]+$/);
  }
  expect(group('traffic').cards.map(c => c.heading)).toEqual(['green', 'yellow', 'red']);
  expect(group('stars').cards.map(c => c.heading)).toEqual(['0 stars', '1 star', '2 stars', '3 stars', '4 stars', '5 stars']);
  expect(group('judge').cards.map(c => c.heading)).toEqual(
    ['step aside', 'full support', 'minor concerns', 'serious concerns', 'step out', 'need to talk', 'veto']);
  expect(group('delegation').cards.map(c => c.heading)).toEqual(
    ['Tell', 'Sell', 'Consult', 'Agree', 'Advise', 'Inquire', 'Delegate']);
  expect(catalog.controls.map(c => c.heading)).toEqual(['break', 'question', 'important', 'veto', 'shruggie']);
  for (const id of ['judge', 'delegation'])
    for (const card of group(id).cards) expect(card.description, `${id} ${card.card_key}`).toBeTruthy();
  // traffic lights: no descriptions (Andreas: the lights are used for many different formats)
  for (const card of group('traffic').cards) expect(card.description, card.card_key).toBeUndefined();
});

test('shruggie: a control card without value, off by default (B-106)', () => {
  const shrug = catalog.controls.find(c => c.card_key === 'shrug01') as Card;
  expect(shrug).toMatchObject({ symbol: 's-shrug', color: 'vshrug', numeric_value: null, heading: 'shruggie',
    description: "I don't know – and that's fine. Let's find out." });
  expect(shrug.legacy_index).toBeUndefined(); // not in the old cardset_flags
  expect(catalog.default_controls).not.toContain('shrug01');
  expect(clientSet('CARD_SMALL_DRAWING').has('s-shrug')).toBe(true);
});

test('Emotions: variants Short (the six known faces) and Full (all twelve) (B-107)', () => {
  const group = catalog.groups.find(g => g.id === 'emotions') as Group;
  const assessment = ['satis01', 'annoy01', 'sad0001', 'unint01', 'angry01', 'enthu01'];
  const mood = [...assessment, 'curio01', 'confu01', 'worri01', 'surpr01', 'tired01', 'relie01'];
  expect(group.variants.map(v => [v.id, (v as { name?: string }).name, v.cards])).toEqual([
    ['emotions', 'Short', assessment], // id unchanged: stored as pok_teams_tbl.deck_id
    ['mood', 'Full', mood],
  ]);
  expect(group.cards.map(c => c.card_key)).toEqual(mood);
  expect(group.cards.slice(6).map(c => c.description)).toEqual(
    ['curious', 'confused', 'worried', 'surprised', 'tired', 'relieved']);
  for (const card of group.cards.slice(6)) {
    expect(card.symbol).toBe(`s-face-${card.description}`);
    expect(card.legacy_index, card.card_key).toBeUndefined();
  }
  // in catalog order and before the next group (Stars)
  const orders = group.cards.map(c => c.sort_order);
  expect(orders).toEqual([...orders].sort((a, b) => a - b));
  const stars = catalog.groups.find(g => g.id === 'stars') as Group;
  expect(Math.max(...orders)).toBeLessThan(Math.min(...stars.cards.map(c => c.sort_order)));
});

test('Animals (B-144): emoji as text faces with headings, descriptions and the values of the method, a how-to link', () => {
  const group = catalog.groups.find(g => g.id === 'animals') as Group & { howto?: { url: string; label: string } };
  expect(group).toMatchObject({ name: 'Animals', style: 'banner' });
  expect(group.howto).toEqual({ url: expect.stringMatching(/^https:\/\//), label: 'How the Animals set works', lang: 'de' }); // B-171: a German article
  expect(group.cards.map(c => [c.value, c.heading, c.numeric_value, c.color, c.symbol])).toEqual([
    ['🐜', 'Ant', 0, 'brown', undefined], ['🐁', 'Mouse', 0.5, 'red', undefined], ['🐕', 'Dog', 1, 'amber', undefined],
    ['🐎', 'Horse', 3, 'green', undefined], ['🐘', 'Elephant', 999998, 'grey', undefined],
    ['🐋', 'Whale', 999999, 'cyan', undefined]]);
  for (const card of group.cards) expect(card.description, card.card_key).toBeTruthy();
  expect(group.variants.map(v => v.id)).toEqual(['animals']);
});

test('Emotions (B-173): the team assessment as an example of the set, a German article', () => {
  const group = catalog.groups.find(g => g.id === 'emotions') as Group & { howto?: { url: string; label: string } };
  expect(group.howto).toEqual({ url: 'https://www.komplexitaeter.de/methode/team-assessment/', label: 'Example: Team Assessment', lang: 'de' });
});

test('Traffic lights (B-174): the squad health check as an example of the set, a German article', () => {
  const group = catalog.groups.find(g => g.id === 'traffic') as Group & { howto?: { url: string; label: string } };
  expect(group.howto).toEqual({ url: 'https://www.komplexitaeter.de/methode/squad-health-check/', label: 'Example: Squad Health Check', lang: 'de' });
});

test('T-Shape (B-176): five cards 0-4 with texts, no range (perspectives), result_view tshape, variant tshape', () => {
  const group = catalog.groups.find(g => g.id === 'tshape') as Group & { range?: boolean; result_view?: string };
  expect(group).toMatchObject({ name: 'T-Shape', style: 'plain', range: false, result_view: 'tshape' });
  expect(group.cards.map(c => [c.card_key, c.value, c.numeric_value, c.heading])).toEqual([
    ['tshape0', '0', 0, 'new to me'], ['tshape1', '1', 1, 'heard of it'], ['tshape2', '2', 2, 'with help'],
    ['tshape3', '3', 3, 'on my own'], ['tshape4', '4', 4, 'can teach']]);
  expect(group.cards.map(c => c.description)).toEqual(['Never heard of it.',
    "I roughly know what it is, but I couldn't work on it yet – not even with help.", 'If someone helps me, I can pitch in.',
    'I can do it without help.', 'I can guide or train others in it.']);
  for (const card of group.cards) expect(card.legacy_index, card.card_key).toBeUndefined();
  // Delia: a T whose stem fills up with the level; one hue in five clear steps (ts0-ts4), the traffic light is the result's
  expect(group.cards.map(c => [c.symbol, c.color])).toEqual([['s-tshape-0', 'ts0'], ['s-tshape-1', 'ts1'],
    ['s-tshape-2', 'ts2'], ['s-tshape-3', 'ts3'], ['s-tshape-4', 'ts4']]);
  expect((group as Group & { howto?: unknown }).howto).toEqual(
    { url: 'https://www.komplexitaeter.de/methode/team-skills-check/', label: 'Example: Team Skills Check', lang: 'de' });
  expect(group.variants).toEqual([{ id: 'tshape', cards: group.cards.map(c => c.card_key), preset_mapping: 'TShape' }]);
  // the name stands in one place (the group): the variant has none
  expect((group.variants[0] as { name?: string }).name).toBeUndefined();
  const orders = group.cards.map(c => c.sort_order);
  expect(orders).toEqual([...orders].sort((a, b) => a - b));
});

test('table card layouts (B-176): only T-Shape asks for its own layout, a known one; all other sets keep the standard', () => {
  const layouts = clientSet('CARD_LAYOUTS');
  const withLayout = catalog.groups.filter(g => (g as Group & { card_layout?: string }).card_layout !== undefined);
  expect(withLayout.map(g => g.id)).toEqual(['tshape']);
  for (const group of withLayout) {
    expect(layouts.has((group as Group & { card_layout: string }).card_layout), group.id).toBe(true);
  }
});
