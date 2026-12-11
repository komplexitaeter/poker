/* T-Shape mockup (B-176) v3: the board after the reveal with a T instead of the bar chart. Throw-away, no data sent. */
'use strict';

const LEVELS = [
    { short: 'new to me', text: 'Never heard of it.' },
    { short: 'heard of it', text: "I roughly know what it is, but I can't do anything on my own." },
    { short: 'with help', text: 'If someone helps me, I can pitch in.' },
    { short: 'on my own', text: 'I can do it on my own.' },
    { short: 'can teach', text: 'I can guide or train others in it.' },
];
const DEPTH = ['Unknown to us', 'We know what it is', 'We can pitch in with help', 'We can do it', 'We can teach it'];
const NAMES = ['Lena', 'Jonas', 'Mira', 'Tim', 'Sam', 'Noah', 'Ella', 'Finn', 'Ida'];
const STATES = [
    { key: 'TIX-31', title: 'Tag Manager', cards: [0, 0, 0, 0, 0] },
    { key: 'TIX-32', title: 'Typo3 extensions', cards: [1, 2, 0, 1, 2] },
    { key: 'TIX-33', title: 'Automated tests', cards: [4, 2, 2, 1, 0] },
    { key: 'TIX-34', title: 'Release pipeline', cards: [3, 3, 2, 1, 3] },
    { key: 'TIX-35', title: 'Accessibility', cards: [4, 3, 3, 2, 1] },
    { key: 'TIX-36', title: 'Monitoring', cards: [4, 3, 1, 2, 0] },
];

const q = new URLSearchParams(location.search);
const S = {
    state: Math.min(STATES.length - 1, Math.max(0, parseInt(q.get('state') ?? '2', 10) || 0)),
    mode: q.get('mode') === 'light' ? 'light' : 'dark',
    most: parseInt(q.get('most') ?? '50', 10) || 50,    // breadth "Most of us can do it" from this share (%)
    setup: parseInt(q.get('setup') ?? '50', 10) || 50,  // verdict "Well set up" (depth 4) from this share (%)
    cards: null, title: null, key: null,
};

/* ---------- the rules (concept sections 3-4): each bar its own, a verdict from both; n = players with 0-4 ---------- */
function measure(cards) {
    const n = cards.length;
    const depth = Math.max(...cards);
    const wide = cards.filter(c => c >= 3).length;     // breadth: people on their own (3 or 4)
    const help = cards.filter(c => c === 2).length;    // the reserve: with help
    return { n, depth, wide, help };
}
/* breadth: text and colour step 0 (red) … 4 (green) */
function breadth(m) {
    if (m.wide === 0) return { tone: 0, text: 'Nobody on their own' };
    if (m.wide === 1 && m.n > 1) return { tone: 1, text: 'Depends on one person' };
    if (m.wide === m.n) return { tone: 4, text: 'Everyone can do it' };
    if (m.wide * 100 >= S.most * m.n) return { tone: 3, text: 'Most of us can do it' };
    return { tone: 2, text: 'A few can do it' };
}
function verdict(m) {
    if (m.depth === 0) return { tone: 0, text: 'Nobody knows what this is' };
    if (m.depth <= 2) return { tone: 1, text: 'Only with outside help' };
    if (m.wide === 1) return { tone: 2, text: 'Depends on one person' };
    if (m.depth === 3) return { tone: 3, text: 'Well covered, nobody to teach' };
    if (m.wide * 100 >= S.setup * m.n) return { tone: 4, text: 'Well set up' };
    return { tone: 3, text: 'Well covered' };
}

/* ---------- SVG helpers ---------- */
const NS = 'http://www.w3.org/2000/svg';
function el(name, attrs, parent, text) {
    const e = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
}
function h(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
}

/* the card symbol: a T whose stem fills up with the level (0 empty … 4 full); colour from the card (currentColor) */
function cardSymbol(level) {
    const s = el('svg', { viewBox: '0 0 60 72', 'aria-hidden': 'true' });
    const ink = 'var(--cardc-ink)';
    el('rect', { x: 5, y: 6, width: 50, height: 13, rx: 3, fill: 'color-mix(in srgb, currentColor 22%, var(--cardc-face))', stroke: ink, 'stroke-width': 2.2 }, s);
    for (let k = 1; k <= 4; k++) {
        el('rect', { x: 22, y: 19 + (k - 1) * 12, width: 16, height: 12, fill: k <= level ? 'currentColor' : 'var(--cardc-face)', stroke: ink, 'stroke-width': 2.2 }, s);
    }
    if (level === 0) el('path', { d: 'M26 40l8 8M34 40l-8 8', stroke: ink, 'stroke-width': 1.6, 'stroke-linecap': 'round', opacity: .5 }, s);
    return s;
}
function card(level, cls) {
    const c = h('div', cls + ' lv' + level);
    c.title = LEVELS[level].short + ' – ' + LEVELS[level].text;
    c.append(cardSymbol(level), h('span', 'ttl', LEVELS[level].short));
    return c;
}

/* the T: one outline (crossbar wide, stem in the middle right below it, both the same thickness, no gap); the fills lie
 * inside it. Crossbar = breadth (share of the team on their own, from the middle outwards, plus a hatched reserve for the
 * people with help); stem = depth (filled down to the highest level). Labels outside the T. */
let gPat = 0;
function tShape(cards) {
    const m = measure(cards), b = breadth(m);
    const W = 320, X0 = 16, X1 = 304, MID = 160, HALF = (X1 - X0) / 2, BY = 54, TH = 46, SW = TH, SX = MID - SW / 2, SY = BY + TH, SEG = 44;
    const SB = SY + 4 * SEG;
    const s = el('svg', { class: 'tsvg', viewBox: `0 0 ${W} ${SB + 6}`, role: 'img',
        'aria-label': `T-shape. Breadth: ${b.text}, ${m.wide} of ${m.n} on their own. Depth: ${DEPTH[m.depth]}.` });
    const id = 'tclip' + (++gPat);
    const outline = `M${X0 + 8} ${BY}H${X1 - 8}a8 8 0 0 1 8 8V${SY - 8 + 8}H${SX + SW}V${SB - 8}a8 8 0 0 1-8 8H${SX + 8}a8 8 0 0 1-8-8V${SY}H${X0}V${BY + 8}a8 8 0 0 1 8-8z`;
    const defs = el('defs', {}, s);
    el('path', { d: outline }, el('clipPath', { id }, defs));
    const pat = el('pattern', { id: id + 'h', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)', class: 'b' + b.tone }, defs);
    el('rect', { width: 6, height: 6, class: 'res-bg' }, pat);
    el('line', { x1: 0, y1: 0, x2: 0, y2: 6, class: 'res-ln' }, pat);
    // the empty T
    el('path', { d: outline, class: 'tbody' }, s);
    const g = el('g', { 'clip-path': `url(#${id})` }, s);
    // stem: depth, from the bottom of the crossbar down to the highest level (in its colour)
    if (m.depth > 0) el('rect', { class: 'fill d' + m.depth, x: SX, y: SY, width: SW, height: m.depth * SEG }, g);
    for (let k = 1; k < 4; k++) el('line', { class: 'sdiv', x1: SX, x2: SX + SW, y1: SY + k * SEG, y2: SY + k * SEG }, g);
    // crossbar: breadth, share from the middle outwards, the reserve (with help) hatched beyond it
    const w = m.n ? m.wide / m.n * HALF : 0, r = m.n ? m.help / m.n * HALF : 0;
    if (r > 0) el('rect', { x: MID - w - r, y: BY, width: 2 * (w + r), height: TH, fill: `url(#${id}h)`, class: 'res b' + b.tone }, g);
    if (w > 0) el('rect', { class: 'fill b' + b.tone, x: MID - w, y: BY, width: 2 * w, height: TH }, g);
    el('path', { d: outline, class: 'tline' }, s);
    // labels outside: breadth above the crossbar, levels left of the stem, people per level right of it
    el('text', { class: 'blab', x: MID, y: 13, 'text-anchor': 'middle' }, s, `${m.wide} of ${m.n} on their own` + (m.help ? ` · +${m.help} with help` : ''));
    for (let k = 1; k <= 4; k++) {
        const y = SY + (k - 1) * SEG + SEG / 2;
        el('text', { class: 'seglab' + (k <= m.depth ? ' on' : ''), x: SX - 10, y: y + 4, 'text-anchor': 'end' }, s, k + ' ' + LEVELS[k].short);
        drawDots(s, SX + SW + 10, y, cards.filter(c => c === k).length);
    }
    // Level 0 sits above the crossbar: whoever played 0 is still outside the T.
    const y0 = BY - 16;
    el('text', { class: 'seglab', x: SX - 10, y: y0 + 4, 'text-anchor': 'end' }, s, '0 new to me');
    drawDots(s, SX + SW + 10, y0, cards.filter(c => c === 0).length, true);
    return s;
}
function drawDots(s, x, y, count, hollow) {
    if (count === 0) { el('text', { x, y: y + 4 }, s, '–'); return; }
    const shown = Math.min(count, 6);
    for (let i = 0; i < shown; i++) {
        el('circle', { class: 'dot', cx: x + 4 + i * 11, cy: y, r: 4, ...(hollow ? { fill: 'none', stroke: 'var(--text)', 'stroke-width': 1.3 } : {}) }, s);
    }
    el('text', { class: 'cnt', x: x + 4 + shown * 11 + 2, y: y + 4 }, s, String(count));
}

/* the head: one line per bar, each with its colour dot */
function headLines(cards) {
    const m = measure(cards), b = breadth(m);
    const box = h('div', 'thead');
    const l1 = h('div', 'tl-row');
    l1.append(h('span', 'dot b' + b.tone), h('span', 'k', '↔ Breadth: '), h('b', null, b.text), h('span', 'sub', ` (${m.wide} of ${m.n} on their own)`));
    const l2 = h('div', 'tl-row');
    l2.append(h('span', 'dot d' + m.depth), h('span', 'k', '↕ Depth: '), h('b', null, DEPTH[m.depth]));
    box.append(l1, l2);
    return box;
}
function verdictLine(cards) {
    const v = verdict(measure(cards));
    const d = h('div', 'verdict v' + v.tone);
    d.append(h('span', 'k', 'Overall'), h('b', null, v.text));
    return d;
}

/* ---------- render ---------- */
function render() {
    document.body.classList.toggle('light-theme', S.mode === 'light');
    document.getElementById('brand').src = '../../src/brand_' + (S.mode === 'light' ? 'light' : 'dark') + '.svg';
    const cards = S.cards;
    document.getElementById('item_key').textContent = S.key;
    document.getElementById('item_title').textContent = S.title;

    const seats = document.getElementById('cards');
    seats.replaceChildren();
    cards.forEach((lv, i) => {
        const seat = h('div', 'seat' + (i === 0 ? ' me' : ''));
        seat.append(h('span', 'nm', NAMES[i]), card(lv, 'pc'));
        seats.appendChild(seat);
    });

    const box = h('div', 'tbox');
    box.append(tShape(cards));
    document.getElementById('result_t').replaceChildren(headLines(cards), box, verdictLine(cards));

    const deck = document.getElementById('deck');
    deck.replaceChildren();
    for (let lv = 0; lv <= 4; lv++) deck.appendChild(card(lv, 'dkc' + (lv === cards[0] ? ' picked' : '')));
    deck.appendChild(h('span', 'sep'));
    ['☕', '?'].forEach(t => { const c = h('div', 'dkc ctl'); c.textContent = t; deck.appendChild(c); });

    document.querySelectorAll('[data-state]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.state) === S.state && !S.shuffled)));
    document.getElementById('m_mode').textContent = S.mode === 'light' ? 'dark' : 'light';
    document.getElementById('m_people_v').textContent = String(cards.length);
    document.getElementById('m_most_v').textContent = S.most + '%';
    document.getElementById('m_setup_v').textContent = S.setup + '%';
}

function setState(k) {
    S.state = k; S.shuffled = false;
    S.cards = STATES[k].cards.slice(); S.title = STATES[k].title; S.key = STATES[k].key;
    render();
}
function shuffle() {
    const n = Number(document.getElementById('m_people').value);
    S.cards = Array.from({ length: n }, () => Math.floor(Math.random() * 5));
    S.shuffled = true; S.title = 'Shuffled: try the rules'; S.key = 'TIX-??';
    render();
}

document.addEventListener('DOMContentLoaded', () => {
    if (q.get('clean') === '1') document.body.classList.add('clean');
    document.querySelectorAll('[data-state]').forEach(b => b.addEventListener('click', () => setState(Number(b.dataset.state))));
    document.getElementById('m_mode').addEventListener('click', () => { S.mode = S.mode === 'light' ? 'dark' : 'light'; render(); });
    document.getElementById('m_shuffle').addEventListener('click', shuffle);
    document.getElementById('m_people').addEventListener('input', shuffle);
    document.getElementById('m_most').addEventListener('input', e => { S.most = Number(e.target.value); render(); });
    document.getElementById('m_setup').addEventListener('input', e => { S.setup = Number(e.target.value); render(); });
    document.getElementById('m_most').value = String(S.most);
    document.getElementById('m_setup').value = String(S.setup);
    setState(S.state);
});
