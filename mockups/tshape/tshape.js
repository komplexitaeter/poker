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

/* the T: crossbar = breadth, drawn as the team level 0-4 from the middle outwards (marks 0 in the middle, 1-4 to both
 * sides, each mark with its level text as tooltip); stem = depth (segments 1-4, people per level beside) */
function tShape(cards) {
    const n = cards.length;
    const depth = Math.max(...cards);
    const lv = teamLevel(cards);
    const W = 320, X0 = 20, X1 = 300, MID = 160, STEP = 35, BY = 22, BH = 30, SX = 135, SW = 50, SY = BY + BH, SH = 54;
    const s = el('svg', { class: 'tsvg tl' + lv, viewBox: `0 0 ${W} ${SY + 4 * SH + 30}`, role: 'img',
        'aria-label': `T-shape: breadth – team level ${lv}, ${TEAM[lv].name}; depth up to ${depth} – ${LEVELS[depth].short}` });
    // the marks 0-4 above the crossbar, mirrored (0 in the middle, 4 at both ends); the reached one stands out
    const axis = el('g', { class: 'axis' }, s);
    for (let k = 0; k <= 4; k++) {
        (k === 0 ? [MID] : [MID - k * STEP, MID + k * STEP]).forEach(x => {
            const g = el('g', { class: 'mark' + (k === lv ? ' on' : '') + (k <= lv ? ' in' : '') }, axis);
            el('title', {}, g, k + ' ' + TEAM[k].name);
            el('rect', { x: x - 12, y: BY - 20, width: 24, height: 20, fill: 'transparent' }, g);
            el('text', { x, y: BY - 7, 'text-anchor': 'middle' }, g, String(k));
            el('line', { class: 'tick', x1: x, x2: x, y1: BY - 3, y2: BY + BH }, g);
        });
    }
    // crossbar: the track, filled from the middle to the reached level (level 0: only a dot in the middle)
    el('rect', { class: 'track', x: X0, y: BY, width: X1 - X0, height: BH, rx: 6 }, s);
    if (lv > 0) el('rect', { class: 'fill', x: MID - lv * STEP, y: BY, width: 2 * lv * STEP, height: BH, rx: 6 }, s);
    else el('circle', { class: 'fill', cx: MID, cy: BY + BH / 2, r: 6 }, s);
    for (let k = 1; k < 4; k++) [MID - k * STEP, MID + k * STEP].forEach(x =>
        el('line', { class: 'div', x1: x, x2: x, y1: BY + 4, y2: BY + BH - 4 }, s));
    // stem: segments 1 (top) … 4 (bottom)
    for (let k = 1; k <= 4; k++) {
        const y = SY + (k - 1) * SH;
        el('rect', { class: 'seg' + (k <= depth ? ' on' : ''), x: SX, y, width: SW, height: SH }, s);
        el('text', { class: 'seglab' + (k <= depth ? ' on' : ''), x: SX - 8, y: y + SH / 2 + 4, 'text-anchor': 'end' }, s, k + ' ' + LEVELS[k].short);
        drawDots(s, SX + SW + 10, y + SH / 2, cards.filter(c => c === k).length);
    }
    el('text', { class: 'axlab', x: X1, y: SY + 4 * SH - 4, 'text-anchor': 'end' }, s, 'Depth ↓');
    // level 0 has no segment: a line below the stem
    const y0 = SY + 4 * SH + 18;
    el('text', { class: 'seglab', x: SX - 8, y: y0 + 4, 'text-anchor': 'end' }, s, '0 new to me');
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

/* above the T: what the crossbar says – the breadth as the team level, the reached text large */
function breadthHead(cards) {
    const lv = teamLevel(cards);
    const n = cards.length, c3 = cards.filter(c => c >= 3).length;
    const box = h('div', 'bhead tl' + lv);
    const top = h('div', 'bh-k');
    top.append(h('span', null, '↔ Breadth'), h('span', 'bh-of', `${c3} of ${n} on their own`));
    const name = h('div', 'bh-name');
    name.append(h('span', 'n', String(lv)), h('b', null, TEAM[lv].name));
    box.append(top, name);
    return box;
}
function facts(cards) {
    const depth = Math.max(...cards);
    const ul = h('ul', 'facts');
    const b = h('li'); b.append(h('b', null, 'Depth: '), document.createTextNode(depth === 0 ? 'nobody – new to everyone' : `up to ${depth} – ${LEVELS[depth].short}`));
    ul.append(b);
    return ul;
}
/* the five team levels as a small legend, the reached one marked */
function legend(cards) {
    const lv = teamLevel(cards);
    const ol = h('ol', 'legend');
    ol.start = 0;
    TEAM.forEach((t, k) => {
        const li = h('li', 'tl' + k + (k === lv ? ' on' : ''));
        li.title = t.rule;
        li.append(h('span', 'n', String(k)), document.createTextNode(t.name));
        ol.appendChild(li);
    });
    return ol;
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

    const res = document.getElementById('result_t');
    const box = h('div', 'tbox');
    box.append(tShape(cards));
    res.replaceChildren(breadthHead(cards), box, facts(cards), legend(cards));

    const deck = document.getElementById('deck');
    deck.replaceChildren();
    for (let lv = 0; lv <= 4; lv++) deck.appendChild(card(lv, 'dkc' + (lv === cards[0] ? ' picked' : '')));
    deck.appendChild(h('span', 'sep'));
    ['☕', '?'].forEach(t => { const c = h('div', 'dkc ctl'); c.textContent = t; deck.appendChild(c); });

    document.querySelectorAll('[data-state]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.state) === S.state && !S.shuffled)));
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
    document.getElementById('m_mode').addEventListener('click', () => { S.mode = S.mode === 'light' ? 'dark' : 'light'; render(); });
    document.getElementById('m_shuffle').addEventListener('click', shuffle);
    document.getElementById('m_people').addEventListener('input', shuffle);
    document.getElementById('m_min').addEventListener('input', e => { S.minTwo = Number(e.target.value); render(); });
    document.getElementById('m_half').addEventListener('input', e => { S.half = Number(e.target.value); render(); });
    document.getElementById('m_min').value = String(S.minTwo);
    document.getElementById('m_half').value = String(S.half);
    setState(S.state);
});
