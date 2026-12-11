/* T-Shape mockup (B-176): the board after the reveal with a T instead of the bar chart. Throw-away, no data sent. */
'use strict';

const LEVELS = [
    { short: 'new to me', text: 'Never heard of it.' },
    { short: 'heard of it', text: "I roughly know what it is, but I can't do anything on my own." },
    { short: 'with help', text: 'If someone helps me, I can pitch in.' },
    { short: 'on my own', text: 'I can do it on my own.' },
    { short: 'can teach', text: 'I can guide or train others in it.' },
];
const TEAM = [
    { name: 'Nobody knows what this is', rule: 'everybody: new to me' },
    { name: 'Only with outside help', rule: 'nobody can do it on their own' },
    { name: 'Depends on one person', rule: 'exactly one can do it on their own' },
    { name: 'Well covered, nobody to teach', rule: 'several can do it, nobody can teach' },
    { name: 'Well set up', rule: 'someone can teach, at least half can do it' },
];
const NAMES = ['Lena', 'Jonas', 'Mira', 'Tim', 'Sam', 'Noah', 'Ella', 'Finn', 'Ida'];
const STATES = [
    { key: 'TIX-31', title: 'Tag Manager', cards: [0, 0, 0, 0, 0] },
    { key: 'TIX-32', title: 'Typo3 extensions', cards: [1, 2, 0, 1, 2] },
    { key: 'TIX-33', title: 'Automated tests', cards: [1, 2, 4, 0, 2] },
    { key: 'TIX-34', title: 'Release pipeline', cards: [3, 3, 2, 1, 3] },
    { key: 'TIX-35', title: 'Accessibility', cards: [4, 3, 3, 2, 1] },
];

const q = new URLSearchParams(location.search);
const S = {
    state: Math.min(4, Math.max(0, parseInt(q.get('state') ?? '2', 10) || 0)),
    mode: q.get('mode') === 'light' ? 'light' : 'dark',
    layout: q.get('layout') === 'b' ? 'b' : 'a',
    minTwo: parseInt(q.get('min') ?? '2', 10) || 2,   // level 3: at least this many "on my own" or better
    half: parseInt(q.get('half') ?? '50', 10) || 50,   // level 4: at least this share "on my own" or better
    cards: null,
    title: null, key: null,
};

/* ---------- the rules of concept section 4 ---------- */
function teamLevel(cards) {
    const n = cards.length;
    const max = Math.max(...cards);
    const c3 = cards.filter(c => c >= 3).length;
    if (max === 0) return 0;
    if (c3 === 0) return 1;
    if (c3 < S.minTwo) return 2;
    if (max === 4 && c3 * 100 >= S.half * n) return 4;
    return 3;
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

/* the big T: crossbar = breadth (from the middle outwards), stem = depth (segments 1-4, people per level beside) */
function tShape(cards, big) {
    const n = cards.length;
    const depth = Math.max(...cards);
    const c3 = cards.filter(c => c >= 3).length;
    const share = n === 0 ? 0 : c3 / n;
    const W = 320, X0 = 20, X1 = 300, MID = 160, HALF = 140, BY = 34, BH = 34, SX = 135, SW = 50, SY = BY + BH, SH = 58;
    const s = el('svg', { class: 'tsvg tl' + teamLevel(cards), viewBox: `0 0 ${W} ${SY + 4 * SH + 30}`, role: 'img',
        'aria-label': `T-shape: breadth ${c3} of ${n} can do it on their own, depth up to ${depth} – ${LEVELS[depth].short}` });
    // the scale of the breadth: 100% 50% 0 50% 100% (the workshop template)
    const axis = el('g', { class: 'axis' }, s);
    [[X0, '100%', 'start'], [MID - HALF / 2, '50%', 'middle'], [MID, '0', 'middle'], [MID + HALF / 2, '50%', 'middle'], [X1, '100%', 'end']].forEach(([x, t, a]) => {
        el('text', { x, y: BY - 8, 'text-anchor': a }, axis, t);
        el('line', { class: 'tick', x1: x, x2: x, y1: BY - 4, y2: BY }, axis);
    });
    el('text', { x: X0, y: 10, class: big ? 't-big' : '' }, s, 'Breadth');
    // crossbar
    el('rect', { class: 'track', x: X0, y: BY, width: X1 - X0, height: BH, rx: 6 }, s);
    if (share > 0) el('rect', { class: 'fill', x: MID - share * HALF, y: BY, width: 2 * share * HALF, height: BH, rx: 6 }, s);
    el('line', { x1: MID, x2: MID, y1: BY, y2: BY + BH, stroke: 'var(--line-strong)', 'stroke-dasharray': '2 3' }, s);
    // stem: segments 1 (top) … 4 (bottom)
    for (let k = 1; k <= 4; k++) {
        const y = SY + (k - 1) * SH;
        el('rect', { class: 'seg' + (k <= depth ? ' on' : ''), x: SX, y, width: SW, height: SH }, s);
        el('text', { class: 'seglab' + (k <= depth ? ' on' : ''), x: SX - 8, y: y + SH / 2 + 4, 'text-anchor': 'end' }, s, k + ' ' + LEVELS[k].short);
        const count = cards.filter(c => c === k).length;
        drawDots(s, SX + SW + 10, y + SH / 2, count);
    }
    el('text', { x: X1, y: SY + 4 * SH - 4, 'text-anchor': 'end', class: big ? 't-big' : '' }, s, 'Depth');
    // nobody on level 0 has a segment: a line below the stem
    const c0 = cards.filter(c => c === 0).length;
    const y0 = SY + 4 * SH + 18;
    el('text', { class: 'seglab', x: SX - 8, y: y0 + 4, 'text-anchor': 'end' }, s, '0 new to me');
    drawDots(s, SX + SW + 10, y0, c0, true);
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

function facts(cards) {
    const n = cards.length, depth = Math.max(...cards), c3 = cards.filter(c => c >= 3).length;
    const ul = h('ul', 'facts');
    const a = h('li'); a.append(h('b', null, 'Breadth: '), document.createTextNode(`${c3} of ${n} can do it on their own`));
    const b = h('li'); b.append(h('b', null, 'Depth: '), document.createTextNode(depth === 0 ? 'nobody – new to everyone' : `up to ${depth} – ${LEVELS[depth].short}`));
    ul.append(a, b);
    return ul;
}
function levelBox(cards) {
    const lv = teamLevel(cards);
    const box = h('div', 'level tl' + lv);
    const t = h('div');
    t.append(h('small', null, 'Team level'), h('b', null, TEAM[lv].name), h('small', null, TEAM[lv].rule));
    box.append(h('span', 'n', String(lv)), t);
    return box;
}

/* ---------- render ---------- */
function render() {
    document.body.classList.toggle('light-theme', S.mode === 'light');
    document.body.classList.toggle('vb', S.layout === 'b');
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

    const big = document.getElementById('bigt');
    big.replaceChildren();
    const res = document.getElementById('result_t');
    res.replaceChildren();
    if (S.layout === 'b') {
        const side = h('div');
        side.style.display = 'grid'; side.style.gap = '12px';
        side.append(facts(cards), levelBox(cards));
        big.append(tShape(cards, true), side);
    } else {
        const box = h('div', 'tbox');
        box.append(tShape(cards, false));
        res.append(box, facts(cards), levelBox(cards));
    }

    const deck = document.getElementById('deck');
    deck.replaceChildren();
    for (let lv = 0; lv <= 4; lv++) deck.appendChild(card(lv, 'dkc' + (lv === cards[0] ? ' picked' : '')));
    deck.appendChild(h('span', 'sep'));
    ['☕', '?'].forEach(t => { const c = h('div', 'dkc ctl'); c.textContent = t; deck.appendChild(c); });

    document.querySelectorAll('[data-state]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.state) === S.state && !S.shuffled)));
    document.querySelectorAll('[data-layout]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.layout === S.layout)));
    document.getElementById('m_mode').textContent = S.mode === 'light' ? 'dark' : 'light';
    document.getElementById('m_people_v').textContent = String(cards.length);
    document.getElementById('m_min_v').textContent = String(S.minTwo);
    document.getElementById('m_half_v').textContent = S.half + '%';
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
    document.querySelectorAll('[data-layout]').forEach(b => b.addEventListener('click', () => { S.layout = b.dataset.layout; render(); }));
    document.getElementById('m_mode').addEventListener('click', () => { S.mode = S.mode === 'light' ? 'dark' : 'light'; render(); });
    document.getElementById('m_shuffle').addEventListener('click', shuffle);
    document.getElementById('m_people').addEventListener('input', shuffle);
    document.getElementById('m_min').addEventListener('input', e => { S.minTwo = Number(e.target.value); render(); });
    document.getElementById('m_half').addEventListener('input', e => { S.half = Number(e.target.value); render(); });
    document.getElementById('m_min').value = String(S.minTwo);
    document.getElementById('m_half').value = String(S.half);
    setState(S.state);
});
