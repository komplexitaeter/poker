/* Magic estimation mockup (B-169), V2. Static, throw-away: no API calls, no analytics. Example data only.
   All texts go through textContent (h()). Simulated people move items on a timer; the "server" is this file.
   Deep links: ?state=start|live|many|done|anon|presenter|settings &mode=light &role=player|observer &deck=short|full|delegation|consent
               &game=poker|magic &tab=deck|game|team (settings)
               &max=off|3|5 &sim=on|off &freeze=1 (first move stops mid-air) &clean=1
   (anon, presenter and settings are "live" plus a flag: &anon=1, &presenter=1, &panel=settings.)
   Mockup states: handle on the left edge or key M. */
'use strict';

const $ = q => document.querySelector(q);
const $$ = q => Array.from(document.querySelectorAll(q));
const SVGNS = 'http://www.w3.org/2000/svg';
const SPRITE = '../../src/cards.svg?v=11';
function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) e.setAttribute(k, v === true ? '' : v);
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : String(k));
    return e;
}
function s(tag, attrs, ...kids) {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v);
    kids.forEach(k => e.append(k));
    return e;
}
const icon = id => s('svg', { class: 'i', 'aria-hidden': 'true' }, s('use', { href: '#i-' + id }));
const meeple = () => s('svg', { class: 'mp', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, s('use', { href: '#meeple' }));
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = a => a[Math.floor(Math.random() * a.length)];
const narrow = () => matchMedia('(max-width: 860px)').matches;

/* ---------------------------------------------------------------- data (examples only) */
/* the scale = the value cards of the deck; the control cards ? and ☕ in their own section */
const DECKS = {
    short: { name: 'Fibonacci 1–21', b: [['1', 's-1', 'v1'], ['2', 's-2', 'v2'], ['3', 's-3', 'v3'], ['5', 's-5', 'v5'], ['8', 's-8', 'v8'],
        ['13', 's-13', 'v13'], ['21', 's-21', 'v21']] },
    /* V4: the largest set of the board (17 values) */
    full: { name: 'Fibonacci (all 17)', b: [['0', 's-0', 'v0'], ['½', 's-half', 'vh'], ['1', 's-1', 'v1'], ['2', 's-2', 'v2'], ['3', 's-3', 'v3'],
        ['5', 's-5', 'v5'], ['8', 's-8', 'v8'], ['13', 's-13', 'v13'], ['20', 's-20', 'v20'], ['21', 's-21', 'v21'], ['34', 's-34', 'v34'],
        ['40', 's-40', 'v40'], ['55', 's-55', 'v55'], ['60', 's-60', 'v60'], ['89', 's-89', 'v89'], ['100', 's-100', 'v100'], ['∞', 's-inf', 'vinf']] },
    /* rich cards (card_catalog.json): heading and description per value – the bucket shows them, like the card */
    delegation: { name: 'Delegation Poker', rich: true, b: [
        ['1', 's-1', 'g1', 'Tell', 'I will tell them.'], ['2', 's-2', 'g2', 'Sell', 'I will try and sell it to them.'],
        ['3', 's-3', 'g3', 'Consult', 'I will consult and then decide.'], ['4', 's-4', 'g4', 'Agree', 'We will agree together.'],
        ['5', 's-5', 'g5', 'Advise', 'I will advise but they decide.'], ['6', 's-6', 'g6', 'Inquire', 'I will inquire after they decide.'],
        ['7', 's-7', 'g7', 'Delegate', 'I will fully delegate.']] },
    consent: { name: 'Consent decision', rich: true, b: [
        ['0', 's-0', 'j0', 'step aside', 'The others know this better. I\'ll go with their decision.'],
        ['1', 's-1', 'j1', 'full support', 'I love it. Works perfectly for me!'], ['2', 's-2', 'j2', 'minor concerns', 'Minor concerns, but I fully support it.'],
        ['3', 's-3', 'j3', 'serious concerns', 'Serious concerns, but I can live with it.'],
        ['4', 's-4', 'j4', 'step out', 'Not convinced, but I won\'t block it. Don\'t count on me to drive it.'],
        ['5', 's-5', 'j5', 'need to talk', 'I don\'t get it yet. Please explain it to me.'], ['6', 's-6', 'j6', 'veto', 'I block this. Let me explain why.']] }
};
const CTRL_ALL = [{ k: '☕', sym: 's-coffee', c: 'vbrk', lbl: 'break' }, { k: '?', sym: 's-question', c: 'vq', lbl: 'question' },
    { k: '!', sym: 's-exclam', c: 'vx', lbl: 'important' }, { k: '✋', sym: 's-hand', c: 'vveto', lbl: 'veto' }, { k: '🤷', sym: 's-shrug', c: 'vshrug', lbl: 'shruggie' }];
let CTRL = CTRL_ALL.slice(0, 2);
let BUCKETS = [], ORDER = [], BK = {};
function useDeck(d) {
    CTRL = CTRL_ALL.slice(0, Number(S.ctrl || (d === 'full' ? 5 : 2)));
    BUCKETS = DECKS[d].b.map(([k, sym, c, head, desc]) => ({ k, sym, c, head, desc }));
    S.rich = !!DECKS[d].rich;
    ORDER = ['rail', ...BUCKETS.map(b => b.k), ...CTRL.map(b => b.k)];
    BK = Object.fromEntries([...BUCKETS, ...CTRL].map(b => [b.k, b]));
}
const isValue = k => BUCKETS.some(b => b.k === k);

/* the backlog, in its order (the edge keeps this order). truth = where the team roughly ends up (the simulation scatters around it) */
const BASE = [
    ['TIX-3', 'Password reset via email', '3'], ['TIX-4', 'Show last login on the profile page', '2'], ['TIX-5', 'Export time entries as CSV', '3'],
    ['TIX-7', 'Login with SSO', '5'], ['TIX-8', 'Dark mode for the admin area', '5'], ['TIX-9', 'Rate limit for the public API', '8'],
    ['TIX-11', 'Invite colleagues by link', '3'],
    ['TIX-12', 'As a returning customer I want my saved cart from another device to be merged after login, so that nothing I picked gets lost', '13'],
    ['TIX-14', 'Audit log for permission changes', '8'], ['TIX-15', 'Fix typo in the welcome mail', '1'], ['TIX-16', 'Multi-currency invoices', '13'],
    ['TIX-18', 'Offline mode for the mobile app', '21']
];
const MORE = [
    ['TIX-20', 'Two-factor login with an app', '8'], ['TIX-21', 'Remember the last filter in the report view', '2'],
    ['TIX-22', 'Bulk edit of tags', '5'], ['TIX-23', 'Show the build number in the footer', '½'], ['TIX-24', 'Move the search to Elasticsearch', '40'],
    ['TIX-25', 'Email digest once a week', '5'], ['TIX-26', 'Archive old projects', '3'], ['TIX-27', 'Drag and drop for attachments', '3'],
    ['TIX-28', 'GDPR export of all personal data', '13'], ['TIX-29', 'Replace the date picker', '2'], ['TIX-30', 'New onboarding tour', '8'],
    ['TIX-31', 'Rewrite the billing module', '100'], ['TIX-32', 'Update the privacy page text', '0'], ['TIX-33', 'Slack notifications for comments', '5'],
    ['TIX-34', 'Keyboard shortcuts in the editor', '3'], ['TIX-35', 'Recurring tasks', '13'], ['TIX-36', 'Show who is online', '2'],
    ['TIX-37', 'Import from Trello', '20'], ['TIX-38', 'Mobile push notifications', '8'], ['TIX-39', 'Customer-specific fields', '20']
];
/* decisions for the rich decks (who decides / do we agree?) */
const DECISIONS = [
    ['DEC-1', 'Which CI service we use', '5'], ['DEC-2', 'Hiring a new developer for the team', '3'], ['DEC-3', 'Our working hours and core time', '6'],
    ['DEC-4', 'Moving the release day from Friday to Tuesday', '2'], ['DEC-5', 'Budget for conference tickets up to 1,500 EUR per person', '6'],
    ['DEC-6', 'Switching the whole frontend to a new framework', '1'], ['DEC-7', 'Definition of Done: code review by two people', '4'],
    ['DEC-8', 'Who talks to the customer about the delay', '3'], ['DEC-9', 'Pair programming on all production fixes', '4'], ['DEC-10', 'Team lunch every second Thursday', '7']
];
let ITEMS = [], IT = {};
function useItems(many) {
    ITEMS = (S.rich ? DECISIONS : many ? BASE.concat(MORE) : BASE).map(([id, t, truth], i) => ({ id, t, truth, ix: i }));
    IT = Object.fromEntries(ITEMS.map(i => [i.id, i]));
}
/* the truth on the current deck: the nearest value */
function truthKey(id) {
    const t = IT[id].truth, keys = BUCKETS.map(b => b.k);
    if (keys.includes(t)) return t;
    const num = k => (k === '½' ? 0.5 : k === '∞' ? 999 : Number(k));
    return keys.reduce((a, k) => (Math.abs(num(k) - num(t)) < Math.abs(num(a) - num(t)) ? k : a), keys[0]);
}

const PEOPLE = [
    { id: 'me', n: 'Andreas', c: 'var(--accent)', on: 'var(--on-accent)', me: true },
    { id: 'ben', n: 'Ben', c: 'var(--c-v5)', on: 'var(--on-c-v5)', sim: true, bias: 0 },
    { id: 'chris', n: 'Chris', c: 'var(--c-v3)', on: 'var(--on-c-v3)', sim: true, bias: 1 },
    { id: 'dana', n: 'Dana', c: 'var(--c-v21)', on: 'var(--on-c-v21)', away: true },
    { id: 'emil', n: 'Emil', c: 'var(--c-v1)', on: 'var(--on-c-v1)', sim: true, bias: -1 },
    { id: 'fatma', n: 'Fatma', obs: true }
];
const P = Object.fromEntries(PEOPLE.map(p => [p.id, p]));

/* positions per state: bucket → items (in order of arrival); everything else lies at the edge */
const PRESET = {
    start: { deck: 'short', many: false, pos: {}, tally: {} },
    live: { deck: 'short', many: false,
        pos: { '1': ['TIX-15'], '3': ['TIX-3', 'TIX-11', 'TIX-5', 'TIX-8', 'TIX-14', 'TIX-4'], '8': ['TIX-9', 'TIX-16'], '13': ['TIX-12'] },
        tally: { 'TIX-12': 6, 'TIX-14': 3, 'TIX-5': 2, 'TIX-9': 1 } },
    many: { deck: 'full', many: true,
        pos: { '0': ['TIX-32'], '½': ['TIX-23'], '1': ['TIX-15'], '2': ['TIX-4', 'TIX-21', 'TIX-29'], '3': ['TIX-3', 'TIX-11', 'TIX-5', 'TIX-26', 'TIX-27', 'TIX-34', 'TIX-8'],
            '5': ['TIX-22', 'TIX-25'], '8': ['TIX-9', 'TIX-14', 'TIX-20'], '13': ['TIX-12', 'TIX-16'], '20': [], '40': ['TIX-24'], '100': ['TIX-31'], '?': ['TIX-28'] },
        tally: { 'TIX-12': 4, 'TIX-14': 2, 'TIX-5': 1, 'TIX-24': 3, 'TIX-8': 2 } },
    done: { deck: 'short', many: false, max: '5',
        pos: { '1': ['TIX-15'], '2': ['TIX-4'], '3': ['TIX-3', 'TIX-11', 'TIX-5'], '5': ['TIX-7', 'TIX-8'], '8': ['TIX-9', 'TIX-14'], '13': ['TIX-12'], '?': ['TIX-16'] },
        tally: { 'TIX-12': 6, 'TIX-14': 4, 'TIX-5': 2, 'TIX-9': 1, 'TIX-8': 1, 'TIX-16': 2 } }
};

const S = { lanefill: 'wrap', layout: 'lanes', zoom: 'comfy', ctrl: null, game: 'magic', tab: 'game', rich: false, state: 'live', mode: 'dark', sim: 'on', max: 'off', role: 'player', deck: null, anon: false, presenter: false, panel: null,
    freeze: false, clean: false, pos: {}, tally: {}, base: {}, moving: {}, picked: null, target: null, flights: new Set(), firstFlight: true };

/* ---------------------------------------------------------------- model */
function reset() {
    const pre = PRESET[S.state];
    useDeck(S.deck || pre.deck);
    useItems(pre.many);
    S.pos = {};
    ORDER.forEach(k => { S.pos[k] = k === 'rail' ? [] : (pre.pos[k] || []).filter(id => IT[id]).slice(); });
    const placed = new Set(Object.values(S.pos).flat());
    S.pos.rail = ITEMS.map(i => i.id).filter(id => !placed.has(id));
    S.tally = S.rich ? {} : Object.assign({}, pre.tally);
    S.moving = {}; S.picked = null; S.target = null;
    S.flights.forEach(f => f.cancel()); S.flights.clear();
    $('#fly').replaceChildren();
}
const where = id => ORDER.find(k => S.pos[k].includes(id));
const maxN = () => (S.max === 'off' ? 0 : Number(S.max));
/* at the limit an item stays locked until the round ends; "New round" resets the strokes */
const isMaxed = id => maxN() > 0 && (S.tally[id] || 0) >= maxN();
const isDone = () => S.state === 'done';
const observing = () => S.role === 'observer';
const nameOf = p => (p.me ? 'You' : S.anon ? 'Someone' : p.n);
function move(id, to, who) {
    const from = where(id);
    if (!to || from === to) return false;
    S.pos[from] = S.pos[from].filter(x => x !== id);
    if (to === 'rail') { // back to the edge: into its backlog place
        S.pos.rail.push(id); S.pos.rail.sort((a, b) => IT[a].ix - IT[b].ix);
    } else S.pos[to].push(id);
    if (from !== 'rail') S.tally[id] = (S.tally[id] || 0) + 1; // the bucket changed (also back to the edge): one stroke
    announce(nameOf(P[who]) + ' moved ' + id + ' to ' + label(to) + (isMaxed(id) ? ' – needs a talk' : ''));
    return true;
}
const label = k => (k === 'rail' ? 'the edge' : k === '?' ? '? (question)' : k === '☕' ? '☕ (break)' : k);
function announce(t) { $('#live').textContent = t; }

/* ---------------------------------------------------------------- pieces */
function tallyEl(n, cls) {
    const groups = Math.ceil(n / 5), w = groups * 15 - 3;
    const svg = s('svg', { class: 'tally' + (cls ? ' ' + cls : ''), viewBox: `0 0 ${w} 11`, width: w, height: 11, 'aria-hidden': 'true' });
    for (let g = 0; g < groups; g++) {
        const x0 = g * 15 + 1.5, m = Math.min(5, n - g * 5);
        for (let i = 0; i < Math.min(4, m); i++) svg.append(s('path', { d: `M${x0 + i * 3} 1v9` }));
        if (m === 5) svg.append(s('path', { d: `M${x0 - 1.5} 8.5L${x0 + 10.5} 2.5` }));
    }
    return svg;
}
function miniCard(b) {
    return h('span', { class: 'mc', style: `--c: var(--c-${b.c})` },
        s('svg', { viewBox: '0 0 100 120', role: 'img', 'aria-label': b.lbl || b.k }, s('use', { href: SPRITE + '#' + b.sym })));
}
const colourOf = p => (S.anon && !p.me ? 'var(--anon)' : p.c);
const onColourOf = p => (S.anon && !p.me ? 'var(--on-anon)' : p.on);
function carrier(p, locked) {
    return h('span', { class: 'carrier', style: `--pc:${colourOf(p)};--onpc:${onColourOf(p)}` }, meeple(),
        h('span', { class: 'tag' }, p.me ? 'you' : S.anon ? 'someone' : p.n), locked ? icon('lock') : null);
}
function itemEl(id, opt) {
    const it = IT[id], o = opt || {}, n = S.tally[id] || 0, maxed = isMaxed(id), at = where(id);
    const mover = S.moving[id];
    const cls = ['item'];
    if (maxed) cls.push('maxed');
    if (o.pile) cls.push('on-pile');
    if (mover && !o.flight && S.picked !== id) cls.push('ghosted');
    if (S.picked === id && !o.flight) cls.push('picked');
    if (isDone() && at === 'rail') cls.push('left-open');
    const val = isDone() && isValue(at) ? BK[at] : null;
    const state = at === 'rail' ? 'not estimated' : 'in bucket ' + label(at);
    const el = h('div', {
        class: cls.join(' '), 'data-id': id, role: 'button', tabindex: o.flight || isDone() || maxed ? '-1' : '0',
        title: it.id + ' ' + it.t, 'aria-label': `${it.id} ${it.t}, ${state}` + (n ? `, moved ${n} times` : '') + (maxed ? ', needs a talk' : ''),
        'data-by': mover && !o.flight ? (mover === 'me' ? 'you…' : (S.anon ? 'someone' : P[mover].n) + '…') : null
    },
    h('div', { class: 'k' }, h('span', { class: 'grip', 'aria-hidden': 'true' }), h('span', { class: 'key' }, h('span', { class: 'kp' }, it.id.replace(/[0-9]+$/, '')), h('span', { class: 'kn' }, it.id.match(/[0-9]+$/)[0])),
        n ? tallyEl(n, maxN() && n === maxN() - 1 ? 'near' : '') : null,
        val ? h('span', { class: 'val', style: `--c: var(--c-${val.c}); --onc: var(--on-c-${val.c})` }, val.k) : null),
    h('div', { class: 't' }, it.t),
    maxed ? h('div', { class: 'need' }, h('span', null, icon('lock'), ' needs a talk')) : null);
    if (S.picked === id && !o.flight) el.append(carrier(P.me));
    return el;
}

/* ---------------------------------------------------------------- render */
function renderPeople() {
    const me = Object.assign({}, P.me, { obs: observing() });
    const list = PEOPLE.map(p => (p.me ? me : p));
    const who = p => {
        const busy = !S.anon && Object.entries(S.moving).find(([, m]) => m === p.id);
        const anon = S.anon && !p.me;
        const el = h('div', { class: 'who' + (p.me ? ' me' : '') + (p.away ? ' away' : '') + (p.obs ? ' obs' : '') + (busy ? ' busy' : '') + (anon ? ' anon' : ''),
            style: p.c && !p.obs ? `--pc:${colourOf(p)}` : null, 'data-who': p.id,
            title: anon ? (p.away ? 'no connection' : '') : p.n + (p.away ? ' – no connection' : p.obs ? ' – observing' : '') },
        meeple(), h('span', { class: 'nm' }, anon ? '' : p.n), h('span', { class: 'st' }, busy ? '→ ' + busy[0] : p.away ? 'away' : ''));
        if (p.bubble && !S.anon) el.append(h('span', { class: 'bubble', style: S.freeze ? 'animation:none' : null }, p.bubble));
        return el;
    };
    const pool = h('div', { class: 'pool', 'aria-hidden': 'true' }, S.anonBubbles.map(b => h('span', { class: 'bubble', style: `left:${b.x}px` + (S.freeze ? ';animation:none' : '') }, b.e)));
    $('#people').replaceChildren(
        h('div', { class: 'grp' }, list.filter(p => !p.obs).map(who), S.anon ? pool : null),
        h('div', { class: 'grp obs-grp' }, h('span', { class: 'sl' }, 'observing'), list.filter(p => p.obs).map(who)));
}
function bucketEl(b, ctrl) {
    const ids = S.pos[b.k], n = ids.length;
    const tip = b.head ? `${b.k} · ${b.head}${b.desc ? ' – ' + b.desc : ''}` : null;
    return h('section', { class: 'bucket' + (ctrl ? ' ctrl' : '') + (b.head ? ' rich' : ''), 'data-bucket': b.k,
        'aria-label': `${b.head ? b.k + ' ' + b.head : b.lbl || b.k}: ${n} item${n === 1 ? '' : 's'}` },
    h('div', { class: 'bh', title: tip || b.lbl || null, 'data-info': tip }, miniCard(b), ctrl ? h('span', { class: 'lbl' }, b.lbl) : null, h('span', { class: 'cnt' + (n ? '' : ' zero') }, n)),
    /* rich cards: heading (always) and description (as far as there is room; full text in the info line and the tooltip) */
    b.head ? h('div', { class: 'bt', 'data-info': tip, title: tip }, h('b', null, b.head), b.desc ? h('span', null, b.desc) : null) : null,
    h('div', { class: 'drop' }, ids.map(id => itemEl(id))));
}
/* info line under the scale (like the deck's info line): heading and description of the card under the pointer / focus */
let infoText = null;
function renderInfo() {
    const el = $('#info');
    el.hidden = !S.rich;
    if (!S.rich) return;
    el.textContent = infoText || 'Point at a card to read what it means.';
}
document.addEventListener('pointerover', e => { const t = e.target.closest('[data-info]'); const v = t ? t.dataset.info : null; if (v !== infoText && (v || infoText)) { infoText = v; if (S.rich) renderInfo(); } });
document.addEventListener('focusin', e => { const t = e.target.closest('.bucket'); const i = t && t.querySelector('[data-info]'); if (i) { infoText = i.dataset.info; renderInfo(); } });
const valText = k => (BK[k] && BK[k].head ? `${k} ${BK[k].head}` : k);
/* how many items of the edge lie open; the rest is a stack (backlog order, take from the top) */
function openAtEdge() { return narrow() ? 4 : Math.max(3, Math.floor((innerHeight - 330) / 76)); }
function renderBoard() {
    $('#rail').dataset.bucket = 'rail';
    const ids = S.pos.rail, nOpen = openAtEdge();
    $('#railTitle').textContent = isDone() ? 'not estimated · open' : 'not estimated · ' + ids.length;
    let kids;
    if (!ids.length) kids = [h('div', { class: 'empty' }, isDone() ? 'Nothing left open.' : 'All items are on the scale.')];
    else if (ids.length <= nOpen + 1 || isDone()) kids = ids.map(id => itemEl(id));
    else {
        const rest = ids.slice(nOpen);
        kids = ids.slice(0, nOpen).map(id => itemEl(id));
        kids.push(h('div', { class: 'pile' + (rest.length > 2 ? ' deep' : ''), 'aria-label': `stack: ${rest.length} more items` },
            itemEl(rest[0], { pile: true }),
            h('span', { class: 'pile-n' }, `+${rest.length - 1} below · backlog order`)));
    }
    $('#drop-rail').replaceChildren(...kids);
    $('#scale').replaceChildren(...BUCKETS.map(b => bucketEl(b)));
    $('#scale').style.setProperty('--n', BUCKETS.length);
    $('#ctrl').replaceChildren(...CTRL.map(b => bucketEl(b, true)));
    const ban = $('#banner');
    ban.className = 'banner';
    const put = (...k) => ban.replaceChildren(...k.filter(x => x != null && x !== false));
    const obsNote = observing() ? h('span', { class: 'obs-note' }, icon('eye'), 'You are observing – the players move the items.') : null;
    if (S.state === 'start') put(h('b', null, 'New round.'), ' Drag the items from the edge onto the scale – silently, all at once. ', obsNote);
    else if (!isDone()) put(h('b', null, 'Silent round'), ' · talk when it’s finished. Moving an item to another bucket adds a stroke ',
        tallyEl(1), maxN() ? ` – at ${maxN()} it stays put until the end. ` : ' ', obsNote);
    else {
        const r = results();
        ban.classList.add('done');
        ban.replaceChildren(icon('check'), h('span', null, h('b', null, 'Round finished.'), ` ${r.valued.length} values written to the items in Topics, ${r.open.length} stay open.`));
    }
    if (S.target) $$('[data-bucket]').forEach(e => e.classList.toggle('target', e.dataset.bucket === S.target));
}
/* fit the scale: as many columns as fit (at least ~96 px each), the rows share the height evenly */
function fitScale() {
    const sc = $('#scale');
    if (narrow() || S.layout !== 'wrap') { sc.style.removeProperty('--cols'); }
    else {
        const w = sc.clientWidth, n = BUCKETS.length, maxCols = Math.max(1, Math.floor((w + 8) / (96 + 8)));
        const rows = Math.ceil(n / maxCols);
        sc.style.setProperty('--cols', Math.ceil(n / rows));
    }
    $$('.bucket').forEach(b => {
        const d = b.querySelector('.drop');
        b.classList.remove('crowded', 'scrolls');
        if (narrow()) return;
        if (d.scrollHeight > d.clientHeight + 2) b.classList.add('crowded');
        if (d.scrollHeight > d.clientHeight + 2) b.classList.add('scrolls');
    });
    updateHs(); updateVs();
}
/* V5 lanes: chips at the top / bottom with the number of lanes out of view (click: a page up / down) */
function updateVs() {
    const sw = $('#scaleWrap'), on = S.layout === 'lanes' && !narrow();
    const v = sw.getBoundingClientRect();
    const lanes = $$('#scaleWrap .bucket');
    const above = on ? lanes.filter(b => b.getBoundingClientRect().bottom < v.top + 10).length : 0;
    const below = on ? lanes.filter(b => b.getBoundingClientRect().top > v.bottom - 10).length : 0;
    const t = $('.vs-more.top'), b = $('.vs-more.bottom');
    if (!t.classList.contains('ping')) { t.textContent = above ? '\u25B4 ' + above + ' above' : ''; t.hidden = !above; }
    if (!b.classList.contains('ping')) { b.textContent = below ? '\u25BE ' + below + ' below' : ''; b.hidden = !below; }
}
$('#scaleWrap').addEventListener('scroll', () => updateVs(), { passive: true });
$$('.vs-more').forEach(c => { c.onclick = () => { const sw = $('#scaleWrap'); sw.scrollBy({ top: Number(c.dataset.vdir) * sw.clientHeight * 0.8, behavior: 'smooth' }); }; });
/* V4: the sideways scrolling of the scale and the control cards: soft edges and arrows with the number of buckets beyond */
function updateHs() {
    $$('.hs').forEach(hs => {
        const sc = hs.querySelector('.scale, .ctrl-row');
        const on = S.layout === 'row' && !narrow();
        const l = on && sc.scrollLeft > 2, r = on && sc.scrollLeft + sc.clientWidth < sc.scrollWidth - 2;
        hs.classList.toggle('can-l', l); hs.classList.toggle('can-r', r);
        const box = sc.getBoundingClientRect();
        const hidden = side => Array.from(sc.children).filter(b => { const q = b.getBoundingClientRect(); return side < 0 ? q.left < box.left - q.width / 2 : q.right > box.right + q.width / 2; }).length;
        hs.querySelector('.hs-arrow.left .hn').textContent = l ? hidden(-1) : '';
        hs.querySelector('.hs-arrow.right .hn').textContent = r ? hidden(1) : '';
    });
}
$$('.hs').forEach(hs => {
    const sc = hs.querySelector('.scale, .ctrl-row');
    sc.addEventListener('scroll', updateHs, { passive: true });
    hs.querySelectorAll('.hs-arrow').forEach(a => { a.onclick = () => sc.scrollBy({ left: Number(a.dataset.dir) * sc.clientWidth * 0.8, behavior: 'smooth' }); });
});
$$('[data-zoom]').forEach(b => { b.onclick = () => { S.zoom = b.dataset.zoom; render(); }; });
function results() {
    const valued = [], open = [];
    ORDER.forEach(k => S.pos[k].forEach(id => (isValue(k) ? valued : open).push([id, k])));
    valued.sort((a, b) => IT[a[0]].ix - IT[b[0]].ix);
    return { valued, open };
}
function renderSide() {
    const side = $('#sidebar'), kids = [];
    const placed = ITEMS.length - S.pos.rail.length;
    kids.push(h('div', { class: 'sec wide-only' },
        h('span', null, h('span', { class: 'mode-tag' }, '✦ magic estimation')),
        h('p', { class: 'side-p' }, 'Everyone sorts the items onto the scale at the same time. The value of the bucket becomes the estimate.')));
    if (!isDone()) {
        kids.push(h('div', { class: 'prog' },
            h('div', { class: 'row' }, h('span', null, `${placed}/${ITEMS.length} on the scale`),
                h('span', { class: 'muted' }, S.pos.rail.length ? S.pos.rail.length + ' at the edge' : 'all placed')),
            h('div', { class: 'bar' }, h('i', { style: `width:${Math.round(placed / ITEMS.length * 100)}%` }))));
        /* picked by tap / click / keys: put it somewhere with one more tap (phones: no scrolling to the bucket) */
        if (S.picked) kids.push(h('div', { class: 'sec quick' }, h('h2', { class: 'sl' }, `put ${S.picked} on`),
            h('div', { class: 'quick-row' }, ORDER.filter(k => k !== where(S.picked)).map(k =>
                h('button', { class: 'qb', 'data-put': k, 'aria-label': 'Put on ' + label(k) }, k === 'rail' ? h('span', { class: 'qe' }, 'edge') : miniCard(BK[k]))))));
        const talk = ITEMS.filter(i => isMaxed(i.id));
        if (talk.length) kids.push(h('div', { class: 'sec' }, h('h2', { class: 'sl' }, 'needs a talk'),
            h('ul', { class: 'list' }, talk.map(i => h('li', { class: 'maxed' }, h('span', { class: 'key' }, i.id), h('span', { class: 'h', title: i.t }, i.t)))),
            h('p', { class: 'side-p', style: 'font-size:12px' }, 'Locked until the round ends. They keep the value of their bucket and the mark – talk about them afterwards.')));
        const hot = ITEMS.filter(i => S.tally[i.id] && !isMaxed(i.id)).sort((a, b) => S.tally[b.id] - S.tally[a.id]).slice(0, 4);
        if (hot.length) kids.push(h('div', { class: 'sec wide-only' }, h('h2', { class: 'sl' }, 'moved most'),
            h('ul', { class: 'list' }, hot.map(i => h('li', null, h('span', { class: 'key' }, i.id), h('span', { class: 'h', title: i.t }, i.t), tallyEl(S.tally[i.id]))))));
        kids.push(h('p', { class: 'side-p wide-only cfg', style: 'font-size:12px' }, 'Strokes per item: ', h('b', null, maxN() ? 'stop at ' + maxN() : 'no limit'),
            ' · ', h('a', { href: '#', 'data-open': 'settings' }, 'board settings')));
        kids.push(h('div', { class: 'grow' }));
        kids.push(h('div', { class: 'dock' },
            h('div', { class: 'timer wide-only' }, h('span', null, S.state === 'start' ? 'T−05:00' : 'T−03:12'), h('span', { class: 'muted', style: 'font-size:12px' }, 'timebox')),
            h('button', { class: 'btn primary wide', id: 'btnFinish' }, 'Finish round'),
            h('small', { class: 'wide-only' }, 'Each item gets the value of its bucket. Items at the edge stay open.')));
    } else {
        const r = results();
        const row = ([id, k]) => h('li', { class: isMaxed(id) ? 'maxed' : '' }, h('span', { class: 'key' }, id), h('span', { class: 'h', title: IT[id].t }, IT[id].t),
            isMaxed(id) ? h('span', { class: 'talk', title: 'needs a talk' }, icon('lock')) : null,
            h('span', { class: 'r' + (isValue(k) ? '' : ' open') }, isValue(k) ? '→ ' + valText(k) : k === 'rail' ? 'open' : k + ' open'));
        kids.push(h('h2', { class: 'side-h' }, 'Results'));
        kids.push(h('div', { class: 'sec wide-only' }, h('h2', { class: 'sl' }, `estimated · ${r.valued.length}`), h('ul', { class: 'list' }, r.valued.map(row))));
        kids.push(h('div', { class: 'sec wide-only' }, h('h2', { class: 'sl' }, `stay open · ${r.open.length}`), h('ul', { class: 'list' }, r.open.map(row))));
        if (ITEMS.some(i => isMaxed(i.id))) kids.push(h('p', { class: 'side-p wide-only', style: 'font-size:12px' }, h('span', { class: 'talk' }, icon('lock')),
            ' needs a talk: got the value of its bucket, the mark goes along to Topics.'));
        kids.push(h('p', { class: 'where' }, 'Written to ', h('b', null, 'Topics'), ': every item with a value moves to ', h('b', null, 'Done'),
            '. Items at the edge or on ? / ☕ keep no value and stay in the list.'));
        kids.push(h('div', { class: 'grow' }));
        kids.push(h('div', { class: 'dock' },
            h('button', { class: 'btn wide', id: 'btnCopy' }, icon('copy'), 'Copy results'),
            h('button', { class: 'btn primary wide', id: 'btnNew' }, 'New round')));
    }
    side.replaceChildren(...kids);
    const f = $('#btnFinish'); if (f) f.onclick = finish;
    const n = $('#btnNew'); if (n) n.onclick = () => { S.state = 'start'; reset(); render(); };
    const c = $('#btnCopy'); if (c) c.onclick = () => toast(results().valued.map(([id, k]) => `${id} → ${valText(k)}`).join(' · '));
}
/* board settings, as on the board (menu ":board"): tabs Deck | Game | Team. "Results" becomes "Game": on top the game,
   below only its options. The card set (tab Deck) is for both games; the names setting is the same stored value. */
function renderPanel() {
    const p = $('#panel');
    p.hidden = S.panel !== 'settings';
    if (p.hidden) return;
    const seg = (legend, name, opts, cur, hint) => h('fieldset', { class: 'f' }, h('legend', { class: 'lab' }, legend),
        h('div', { class: 'seg2', role: 'radiogroup', 'aria-label': legend },
            opts.map(([v, t]) => h('button', { role: 'radio', 'aria-checked': String(v === cur), 'data-set': name, 'data-v': v }, t))),
        hint ? (Array.isArray(hint) ? hint : [hint]).map(t => h('p', { class: 'hint' }, t)) : null);
    const tab = (id, t) => h('button', { role: 'tab', 'aria-selected': String(S.tab === id), 'data-tab': id, tabindex: S.tab === id ? '0' : '-1' }, t);
    let body;
    if (S.tab === 'deck') {
        const cur = S.deck || PRESET[S.state].deck;
        body = [h('p', { class: 'hint', style: 'margin:0 0 6px' }, 'The card set is the same for Planning Poker and Magic Estimation.'),
            h('ul', { class: 'dm-list' }, Object.entries(DECKS).map(([k, d]) => h('li', null,
                h('button', { class: 'dm-row', 'aria-pressed': String(k === cur), 'data-deck': k },
                    h('span', { class: 'dm-cards' }, d.b.slice(0, 5).map(([v, sym, c]) => miniCard({ k: v, sym, c }))),
                    h('span', { class: 'dm-name' }, d.name, h('small', null, d.b.map(x => x[0]).join(' · ') + (d.rich ? ' · with titles' : ''))))))),
            h('p', { class: 'hint' }, 'Mockup: the real deck menu stays as it is today (overview, own cards, controls).')];
    } else if (S.tab === 'game') {
        body = [seg('Game', 'game', [['poker', 'Planning Poker'], ['magic', 'Magic Estimation']], S.game,
            S.game === 'magic' ? 'Everyone sorts the items onto the scale at the same time.' : 'Everyone plays a card, the cards are revealed together.')];
        if (S.game === 'poker') body.push(
            seg('Names on revealed cards', 'anon', [['off', 'Show names'], ['on', 'Anonymous']], S.anon ? 'on' : 'off'),
            seg('Sort revealed cards by', 'sort', [['seq', 'Card value'], ['name', 'Player name']], 'seq'),
            seg('Average and median', 'avg', [['0', 'Hide'], ['1', 'Show']], '1', 'A pointer under the spread shows the average, a dashed line the median.'),
            seg('Changed cards', 'chg', [['0', 'Hide'], ['1', 'Show']], '0', 'After a change, the original card stays visible.'));
        else body.push(
            seg('Names at the meeples', 'anon', [['off', 'Show names'], ['on', 'Anonymous']], S.anon ? 'on' : 'off',
                'Anonymous: all meeples look alike. You still see that someone moves a card.'),
            seg('Strokes per item', 'max', [['off', 'No limit'], ['3', '3'], ['5', '5']], S.max,
                ['Moving an item to another bucket adds a stroke.', 'At the limit the item stays where it is until the round ends: it keeps the value of its bucket and is marked “needs a talk”. New round starts with no strokes.']));
        body.push(h('p', { class: 'hint' }, 'Stays like this for the board until someone changes it.'));
    } else {
        body = [h('div', { class: 'f' }, h('label', { class: 'lab', for: 'tn' }, 'Team name'),
            h('div', { class: 'row' }, h('input', { class: 'fld', id: 'tn', value: 'Team Example', maxlength: '40' }), h('button', { class: 'btn-box' }, 'Save'))),
            seg('Tips', 'tips', [['0', 'Off'], ['1', 'On']], '1', 'Short hints for everyone on what to do next (large screens).'),
            seg('Allow AI assistants', 'ai', [['0', 'Off'], ['1', 'On']], '0', 'Members can join or follow this board with an AI assistant (Claude, ChatGPT …). Their board content goes to that AI provider.')];
    }
    p.replaceChildren(
        h('div', { class: 'p-head' }, icon('board'), h('h2', { id: 'pTitle' }, 'Board settings'), h('button', { class: 'x', id: 'pClose', 'aria-label': 'Close' }, icon('x'))),
        h('div', { class: 'm-tabs', role: 'tablist', 'aria-label': 'Board settings' }, tab('deck', 'Deck'), tab('game', 'Game'), tab('team', 'Team')),
        h('div', { class: 'p-body', role: 'tabpanel' }, body));
    $('#pClose').onclick = () => { S.panel = null; render(); };
    p.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { S.tab = b.dataset.tab; render(); }; });
    p.querySelectorAll('[data-deck]').forEach(b => { b.onclick = () => { S.deck = b.dataset.deck; reset(); render(); }; });
    p.querySelectorAll('[data-set]').forEach(b => {
        b.onclick = () => {
            const k = b.dataset.set, v = b.dataset.v;
            if (k === 'game') S.game = v;
            else if (k === 'anon') S.anon = v === 'on';
            else if (k === 'max') S.max = v;
            else return toast('Mockup: unchanged from today.');
            render();
        };
    });
}
function render() {
    const fid = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.id : null;
    const b = document.body.classList;
    b.toggle('light-theme', S.mode === 'light'); b.toggle('clean', S.clean); b.toggle('is-done', isDone());
    b.toggle('picking', !!S.picked); b.toggle('anon', S.anon); b.toggle('presenter', S.presenter); b.toggle('observer', observing());
    $('#brand').src = '../../src/' + (S.mode === 'light' ? 'brand_light.svg' : 'brand_dark.svg');
    $('#navBoard').classList.toggle('on', S.panel === 'settings');
    b.toggle('poker-preview', S.panel === 'settings' && S.game === 'poker');
    b.toggle('layout-row', S.layout === 'row'); b.toggle('layout-lanes', S.layout === 'lanes'); b.toggle('lane-scroll', S.lanefill === 'scroll'); b.toggle('zoom-fit', S.zoom === 'fit'); b.toggle('zoom-comfy', S.zoom !== 'fit');
    $$('[data-zoom]').forEach(z => z.setAttribute('aria-checked', String(z.dataset.zoom === S.zoom)));
    $('#scaleTitle').textContent = 'scale · ' + BUCKETS.length + ' values';
    renderPeople(); renderBoard(); renderSide(); renderPanel(); fitScale();
    renderInfo();
    if (fid) { const e = $(`#table .item[data-id="${fid}"]`); if (e) e.focus({ preventScroll: true }); }
    $$('#mockPanel [data-m]').forEach(g => g.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.val === mockVal(g.dataset.m)))));
}
function finish() {
    S.state = 'done';
    S.flights.forEach(f => f.cancel()); S.flights.clear(); S.moving = {}; S.picked = null; S.target = null;
    $('#fly').replaceChildren();
    render();
}
let toastT;
function toast(t) { const e = $('#toast'); e.textContent = t; e.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { e.hidden = true; }, 3200); }

/* ---------------------------------------------------------------- my own moves
   mouse: drag the whole item · finger: drag at the grip (the rest of the item scrolls the page; a tap picks it)
   click / tap: pick, then a bucket (or one of the "put on" buttons) · keys: Enter, ← →, Enter, Esc */
const canTouch = id => !isDone() && !S.moving[id] && !isMaxed(id);
let drag = null;
function bucketAt(x, y) {
    const e = document.elementFromPoint(x, y);
    const b = e && e.closest('[data-bucket]');
    return b ? b.dataset.bucket : null;
}
function setTarget(k) {
    S.target = k;
    $$('[data-bucket]').forEach(e => e.classList.toggle('target', e.dataset.bucket === k));
}
document.addEventListener('pointerdown', e => {
    if (e.target.closest('#mockPanel, #mockHandle, #panel, .presenter-bar')) return;
    const put = e.target.closest('[data-put]');
    if (put && S.picked) { dropPicked(put.dataset.put); e.preventDefault(); return; }
    const fl = e.target.closest('.flyer:not(.mine)');
    if (fl) { denied(fl); return; }
    const it = e.target.closest('#table .item');
    if (it) {
        const id = it.dataset.id;
        if (isDone()) return;
        if (observing()) { toast('You are observing – only players move items.'); return; }
        if (isMaxed(id)) { toast(`${id} stays where it is until the round ends (${S.tally[id]} strokes) – talk about it afterwards.`); return; }
        if (S.moving[id] && S.moving[id] !== 'me') { toast((S.anon ? 'Someone' : P[S.moving[id]].n) + ' is moving ' + id + ' right now.'); return; }
        const r = it.getBoundingClientRect();
        const touchBody = e.pointerType === 'touch' && !e.target.closest('.grip');
        drag = { id, x: e.clientX, y: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width, on: false, tapOnly: touchBody };
        if (!touchBody) e.preventDefault();
        return;
    }
    const b = e.target.closest('[data-bucket]');
    if (b && S.picked) { dropPicked(b.dataset.bucket); e.preventDefault(); }
});
let scrollT = null, hsT = null;
function hsAuto(x, y) {
    clearInterval(hsT); $$('.hs').forEach(h2 => h2.classList.remove('auto-l', 'auto-r'));
    $('#vs').classList.remove('auto-t', 'auto-b');
    if (x === null || narrow()) return;
    if (S.layout === 'lanes') { // V5: near the top / bottom of the lanes they scroll along
        const sw = $('#scaleWrap'), r = sw.getBoundingClientRect();
        if (x < r.left || x > r.right) return;
        const v = y < r.top + 48 && y > r.top - 60 ? -1 : y > r.bottom - 48 ? 1 : 0;
        if (!v) return;
        $('#vs').classList.add(v < 0 ? 'auto-t' : 'auto-b');
        hsT = setInterval(() => { sw.scrollTop += v * 12; setTarget(bucketAt(x, y)); }, 16);
        return;
    }
    if (S.layout !== 'row') return;
    const sc = $$('.hs .scale, .hs .ctrl-row').find(el => { const r = el.getBoundingClientRect(); return y >= r.top && y <= r.bottom && x >= r.left - 20 && x <= r.right + 20; });
    if (!sc) return;
    const r = sc.getBoundingClientRect(), v = x < r.left + 56 ? -1 : x > r.right - 56 ? 1 : 0;
    if (!v) return;
    sc.closest('.hs').classList.add(v < 0 ? 'auto-l' : 'auto-r');
    hsT = setInterval(() => { sc.scrollLeft += v * 12; setTarget(bucketAt(x, y)); }, 16);
}
document.addEventListener('pointermove', e => {
    if (!drag || drag.tapOnly) return;
    if (!drag.on) {
        if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5) return;
        drag.on = true;
        if (S.picked) { delete S.moving[S.picked]; S.picked = null; }
        S.moving[drag.id] = 'me';
        drag.el = flyerEl(drag.id, P.me, true);
        drag.el.style.width = Math.min(drag.w, 240) + 'px';
        $('#fly').append(drag.el);
        render();
    }
    drag.el.style.transform = `translate(${e.clientX - Math.min(drag.dx, 200)}px, ${e.clientY - drag.dy}px) rotate(-2deg)`;
    setTarget(bucketAt(e.clientX, e.clientY));
    /* near the top / the bottom bar: the page scrolls along (phones: long list of buckets) */
    /* V4: near the left / right end of the scale (or the control cards) it scrolls sideways */
    hsAuto(e.clientX, e.clientY);
    const bottom = narrow() ? innerHeight - $('#sidebar').offsetHeight - 30 : innerHeight - 30;
    const v = e.clientY < 90 ? -12 : e.clientY > bottom ? 12 : 0;
    clearInterval(scrollT);
    if (v) scrollT = setInterval(() => window.scrollBy(0, v), 16);
});
function endDrag(e, cancel) {
    hsAuto(null);
    clearInterval(scrollT);
    if (!drag) return;
    const d = drag; drag = null;
    if (!d.on) { if (!cancel) togglePick(d.id); return; }
    d.el.remove();
    delete S.moving[d.id];
    const to = cancel ? null : bucketAt(e.clientX, e.clientY);
    S.target = null;
    if (to && canTouch(d.id)) move(d.id, to, 'me');
    render();
}
document.addEventListener('pointerup', e => endDrag(e, false));
document.addEventListener('pointercancel', e => endDrag(e, true)); // the browser took over (scrolling)
function togglePick(id) {
    if (S.picked === id) { delete S.moving[id]; S.picked = null; S.target = null; render(); return; }
    if (S.picked) delete S.moving[S.picked];
    if (!canTouch(id)) return;
    S.picked = id; S.moving[id] = 'me'; S.target = where(id);
    announce(`Picked ${id}. Choose a bucket with the arrow keys or a click, Enter to drop, Escape to cancel.`);
    render();
    const e = $(`#table .item[data-id="${id}"]`); if (e) e.focus({ preventScroll: true });
}
function dropPicked(to) {
    const id = S.picked;
    delete S.moving[id]; S.picked = null; S.target = null;
    move(id, to, 'me');
    render();
    const e = $(`#table .item[data-id="${id}"]`); if (e) { e.focus({ preventScroll: true }); e.scrollIntoView({ block: 'nearest' }); }
}
document.addEventListener('keydown', e => {
    if (e.target.closest('input, textarea, select')) return;
    if (S.picked) {
        const i = ORDER.indexOf(S.target);
        if (['ArrowRight', 'ArrowDown'].includes(e.key)) { setTarget(ORDER[(i + 1) % ORDER.length]); e.preventDefault(); return; }
        if (['ArrowLeft', 'ArrowUp'].includes(e.key)) { setTarget(ORDER[(i - 1 + ORDER.length) % ORDER.length]); e.preventDefault(); return; }
        if (e.key === 'Enter' || e.key === ' ') { dropPicked(S.target); e.preventDefault(); return; }
        if (e.key === 'Escape') { togglePick(S.picked); e.preventDefault(); return; }
    }
    const it = e.target.closest('#table .item');
    if (it && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        if (observing()) { toast('You are observing – only players move items.'); return; }
        togglePick(it.dataset.id); return;
    }
    if (e.key === 'Escape' && S.presenter) { S.presenter = false; render(); return; }
    if (e.key === 'Escape' && S.panel) { S.panel = null; render(); return; }
    if (e.key === 'm' || e.key === 'M') toggleMock();
    if (e.key === 'Escape') toggleMock(false);
});

/* ---------------------------------------------------------------- the others: simulated moves with their meeple at the card */
function flyerEl(id, p, mine) {
    return h('div', { class: 'flyer' + (mine ? ' mine' : ''), style: `--pc:${colourOf(p)};--onpc:${onColourOf(p)}`, 'data-id': id },
        itemEl(id, { flight: true }), carrier(p, !mine));
}
function denied(fl) {
    const m = S.moving[fl.dataset.id];
    fl.classList.remove('denied'); void fl.offsetWidth; fl.classList.add('denied');
    if (!fl.querySelector('.why')) {
        const w = h('span', { class: 'why' }, (m && !S.anon ? P[m].n : 'Someone') + ' is moving this one');
        fl.append(w); setTimeout(() => w.remove(), 1800);
    }
}
const ease = t => (t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
function dropRect(k) {
    const zone = $(`[data-bucket="${k}"] .drop`) || $(`[data-bucket="${k}"]`);
    const r = zone.getBoundingClientRect();
    const items = zone.querySelectorAll('.item');
    const last = items[items.length - 1];
    const y = last ? Math.min(last.getBoundingClientRect().bottom + 6, r.bottom - 40) : r.top + 6;
    if (S.layout === 'lanes' && !narrow() && zone.closest('#scaleWrap')) { // V5: items side by side in the lane, after the last one
        const w = S.zoom === 'fit' ? 140 : 180;
        let x = r.left + 6, y2 = r.top + 4;
        if (last) { const q = last.getBoundingClientRect(); x = q.right + 6; y2 = q.top; if (x + w > r.right) { x = r.left + 6; y2 = q.bottom + 6; } }
        const v = $('#scaleWrap').getBoundingClientRect(); // out of view: the card stops at the edge (others never scroll my view)
        y2 = Math.max(v.top + 4, Math.min(y2, v.bottom - 50));
        return { x, y: y2, w };
    }
    const w = Math.max(110, Math.min(r.width - 12, 240));
    let x = r.left + 6;
    const sc = S.layout === 'row' && !narrow() ? zone.closest('.scale, .ctrl-row') : null;
    if (sc) { // beyond the visible part: the card stops at the edge (others never scroll my view)
        const v = sc.getBoundingClientRect();
        if (x < v.left) x = v.left + 4; else if (x + w > v.right) x = v.right - w - 4;
    }
    return { x, y, w };
}
/* someone moves a card to a bucket out of view: the arrow on that side lights up in their colour */
function pingEdge(k, p) {
    if (S.layout === 'lanes' && !narrow()) { // V5: the chip at the top / bottom lights up in their colour
        const b = $(`[data-bucket="${k}"]`); if (!b) return;
        const v = $('#scaleWrap').getBoundingClientRect(), q = b.getBoundingClientRect();
        const side = q.top > v.bottom - 20 ? 'bottom' : q.bottom < v.top + 20 ? 'top' : null;
        if (!side) return;
        const c = $('.vs-more.' + side);
        c.hidden = false; c.style.setProperty('--pc', colourOf(p));
        c.textContent = (side === 'top' ? '\u25B4 ' : '\u25BE ') + (S.anon ? 'someone' : p.n) + ' \u2192 ' + k;
        c.classList.remove('ping'); void c.offsetWidth; c.classList.add('ping');
        setTimeout(() => { c.classList.remove('ping'); updateVs(); }, 2600);
        return;
    }
    if (S.layout !== 'row' || narrow()) return;
    const b = $(`[data-bucket="${k}"]`); if (!b) return;
    const sc = b.closest('.scale, .ctrl-row'); if (!sc) return;
    const v = sc.getBoundingClientRect(), q = b.getBoundingClientRect();
    const side = q.right > v.right + 4 ? 'right' : q.left < v.left - 4 ? 'left' : null;
    if (!side) return;
    const a = sc.closest('.hs').querySelector('.hs-arrow.' + side);
    a.style.setProperty('--pc', colourOf(p)); a.dataset.who = (S.anon ? 'someone' : p.n) + ' → ' + k;
    a.classList.remove('ping'); void a.offsetWidth; a.classList.add('ping');
    setTimeout(() => a.classList.remove('ping'), 2600);
}
function fly(p, id, path) {
    const fromEl = $(`#table .item[data-id="${id}"]`);
    if (!fromEl) return;
    const r0 = fromEl.getBoundingClientRect();
    S.moving[id] = p.id;
    const el = flyerEl(id, p, false);
    $('#fly').append(el);
    render();
    let from = { x: r0.left, y: r0.top, w: Math.min(r0.width, 240) }, seg = 0, t0 = performance.now() + 380, raf, cancelled = false;
    const freezeMe = S.freeze && S.firstFlight; S.firstFlight = false;
    const place = (x, y, w, rot) => { el.style.width = w + 'px'; el.style.transform = `translate(${x}px, ${y}px) rotate(${rot}deg)`; };
    place(from.x, from.y - 4, from.w, -1.5); // picked up: lifts a little
    let to = dropRect(path[0]), dur = rnd(900, 1500);
    pingEdge(path[path.length - 1], p);
    const hover = k => $$('.bucket').forEach(b => { const on = b.dataset.bucket === k; b.classList.toggle('hover-by', on); if (on) b.style.setProperty('--pc', colourOf(p)); });
    const step = now => {
        if (cancelled) return;
        let t = Math.max(0, Math.min(1, (now - t0) / dur));
        if (freezeMe && seg === path.length - 1 && t > .62) t = .62;
        const e = ease(t), lift = Math.sin(Math.PI * t) * -46;
        place(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e + lift, from.w + (to.w - from.w) * e, -2 + Math.sin(now / 160) * 1.2);
        if (t > .55) hover(path[seg]);
        if (t < 1) { raf = requestAnimationFrame(step); return; }
        if (seg < path.length - 1) { // hesitates over one bucket, then goes on
            seg++; from = to; to = dropRect(path[seg]); dur = rnd(500, 800); t0 = now + rnd(350, 650);
            raf = requestAnimationFrame(step); return;
        }
        hover(null); el.remove(); delete S.moving[id]; S.flights.delete(f);
        if (!isDone()) move(id, path[path.length - 1], p.id);
        render();
    };
    const f = { cancel() { cancelled = true; cancelAnimationFrame(raf); hover(null); el.remove(); } };
    S.flights.add(f);
    raf = requestAnimationFrame(step);
}
function simTurn(p) {
    setTimeout(() => simTurn(p), rnd(2200, 5200));
    if (isDone() || S.state === 'start' || S.sim !== 'on' || (S.freeze && !S.firstFlight)) return;
    if (Object.values(S.moving).includes(p.id)) return;
    const visible = new Set($$('#table .item:not(.ghosted)').map(e => e.dataset.id)); // only what is in reach (open edge, top of the stack, buckets)
    const free = ITEMS.map(i => i.id).filter(id => canTouch(id) && visible.has(id));
    if (!free.length) return;
    const atRail = free.filter(id => where(id) === 'rail');
    const id = atRail.length && Math.random() < .7 ? pick(atRail) : pick(free);
    const keys = BUCKETS.map(b => b.k);
    const clamp = i => keys[Math.max(0, Math.min(keys.length - 1, i))];
    const i = keys.indexOf(truthKey(id)) + (Math.random() < .35 ? p.bias || pick([-1, 1]) : 0);
    let to = clamp(i);
    if (to === where(id)) to = clamp(i + pick([-1, 1]));
    if (to === where(id)) return;
    const path = Math.random() < .35 ? [clamp(keys.indexOf(to) + pick([-1, 1])), to] : [to];
    fly(p, id, path);
    if (Math.random() < .25) setTimeout(() => react(pick(PEOPLE.filter(q => !q.away && !q.me && !q.obs))), 900);
}
S.anonBubbles = [];
function react(p, emoji) {
    const e = emoji || pick(['🤔', '👍', '🎉', '👏']);
    if (S.anon) { // no sender: the reaction rises from the group, not from a head
        const b = { e, x: Math.round(rnd(10, 220)) };
        S.anonBubbles.push(b); renderPeople();
        if (!S.freeze) setTimeout(() => { S.anonBubbles = S.anonBubbles.filter(x => x !== b); renderPeople(); }, 2800);
        return;
    }
    p.bubble = e;
    renderPeople();
    if (!S.freeze) setTimeout(() => { p.bubble = null; renderPeople(); }, 2800);
}

/* ---------------------------------------------------------------- header, presenter, mockup handle */
$('#btnMode').onclick = () => { S.mode = S.mode === 'dark' ? 'light' : 'dark'; render(); };
$('#navBoard').onclick = () => { S.panel = S.panel ? null : 'settings'; render(); };
$('#btnPresenter').onclick = () => { S.presenter = true; S.panel = null; render(); };
$('#presenterExit').onclick = () => { S.presenter = false; render(); };
document.addEventListener('click', e => {
    const o = e.target.closest('[data-open]');
    if (o) { e.preventDefault(); S.panel = o.dataset.open; render(); }
});
function toggleMock(force) {
    const p = $('#mockPanel'), open = force != null ? force : p.hidden;
    p.hidden = !open; $('#mockHandle').setAttribute('aria-expanded', String(open));
}
function mockVal(m) {
    if (m === 'anon') return S.anon ? 'on' : 'off';
    if (m === 'presenter') return S.presenter ? 'on' : 'off';
    if (m === 'panel') return S.panel || 'none';
    if (m === 'deck') return S.deck || PRESET[S.state].deck;
    if (m === 'ctrl') return String(CTRL.length);
    return S[m];
}
$('#mockHandle').onclick = () => toggleMock();
$('#mockPanel').addEventListener('click', e => {
    const b = e.target.closest('[data-m] button'); if (!b) return;
    const m = b.closest('[data-m]').dataset.m, v = b.dataset.val;
    if (m === 'anon') S.anon = v === 'on';
    else if (m === 'presenter') S.presenter = v === 'on';
    else if (m === 'panel') S.panel = v === 'none' ? null : v;
    else S[m] = v;
    if (m === 'state') { S.deck = null; if (PRESET[v].max) S.max = PRESET[v].max; }
    if (m === 'state' || m === 'deck' || m === 'ctrl') { reset(); if (S.state !== 'done' && S.state !== 'start') kickOff(); }
    render();
});
$('#mpLink').onclick = e => {
    e.preventDefault();
    const q = new URLSearchParams({ state: S.state, mode: S.mode, role: S.role, max: S.max, sim: S.sim, lanefill: S.lanefill, layout: S.layout, zoom: S.zoom, ctrl: String(CTRL.length) });
    if (S.deck) q.set('deck', S.deck);
    if (S.anon) q.set('anon', '1');
    if (S.presenter) q.set('presenter', '1');
    if (S.panel) { q.set('panel', S.panel); q.set('game', S.game); q.set('tab', S.tab); }
    history.replaceState(null, '', '?' + q.toString());
    toast('URL updated – copy it from the address bar');
};
/* live: Ben takes the first item from the edge right away (with ?freeze=1 he stays in the air for screenshots) */
function kickOff() {
    if (S.sim !== 'on') return;
    setTimeout(() => {
        const id = S.pos.rail[0];
        if (!isDone() && id) fly(P.ben, id, [truthKey(id) === BUCKETS[BUCKETS.length - 1].k ? BUCKETS[BUCKETS.length - 2].k : BUCKETS[BUCKETS.findIndex(b => b.k === truthKey(id)) + 1].k, truthKey(id)]);
    }, 500);
    setTimeout(() => react(P.chris, '🤔'), 300);
}

const q = new URLSearchParams(location.search);
let st = q.get('state') || 'live';
if (st === 'anon') { S.anon = true; st = 'live'; }
if (st === 'presenter') { S.presenter = true; st = 'live'; }
if (st === 'settings') { S.panel = 'settings'; st = 'live'; if (!q.get('max')) S.max = '3'; }
S.state = PRESET[st] ? st : 'live';
if (PRESET[S.state].max) S.max = PRESET[S.state].max;
for (const k of ['mode', 'sim', 'max', 'role']) if (q.get(k)) S[k] = q.get(k);
if (['wrap', 'scroll'].includes(q.get('lanefill'))) S.lanefill = q.get('lanefill');
if (['lanes', 'row', 'wrap'].includes(q.get('layout'))) S.layout = q.get('layout');
if (['fit', 'comfy'].includes(q.get('zoom'))) S.zoom = q.get('zoom');
if (['2', '5'].includes(q.get('ctrl'))) S.ctrl = q.get('ctrl');
if (DECKS[q.get('deck')]) S.deck = q.get('deck');
if (q.get('anon') === '1') S.anon = true;
if (q.get('presenter') === '1') S.presenter = true;
if (q.get('panel') === 'settings') S.panel = 'settings';
if (['poker', 'magic'].includes(q.get('game'))) S.game = q.get('game');
if (['deck', 'game', 'team'].includes(q.get('tab'))) S.tab = q.get('tab');
S.freeze = q.get('freeze') === '1';
S.clean = q.get('clean') === '1';
reset();
render();
addEventListener('resize', () => render());
PEOPLE.filter(p => p.sim).forEach((p, i) => setTimeout(() => simTurn(p), 1800 + i * 900));
if (S.state !== 'done' && S.state !== 'start') kickOff();
if (q.get('mock')) toggleMock(true);
if (q.get('demo') === 'edge') setTimeout(demoEdge, 900);
$('#demoEdge').onclick = () => { toggleMock(false); demoEdge(); };

/* V4 demo: I carry the first item of the edge to the last bucket; at the right end the scale scrolls along */
function demoEdge() {
    if (S.layout === 'lanes') return demoLanes();
    const id = S.pos.rail.find(x => !S.moving[x]); if (!id || S.layout !== 'row' || narrow()) return toast('Demo: one-row layout on a large screen only.');
    const target = BUCKETS[BUCKETS.length - 1].k, sc = $('#scale'), hs = $('#hsScale');
    const fromEl = $(`#table .item[data-id="${id}"]`), r0 = fromEl.getBoundingClientRect();
    S.moving[id] = 'me';
    const el = flyerEl(id, P.me, true); $('#fly').append(el); render();
    const place = (x, y, w) => { el.style.width = w + 'px'; el.style.transform = `translate(${x}px, ${y}px) rotate(${-2 + Math.sin(performance.now() / 160) * 1.2}deg)`; };
    const anim = (a, b, dur) => new Promise(res => { const t0 = performance.now(); const st = now => { const t = Math.min(1, (now - t0) / dur), e = ease(t);
        place(a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e - Math.sin(Math.PI * t) * 30, a.w + (b.w - a.w) * e); if (t < 1) requestAnimationFrame(st); else res(); }; requestAnimationFrame(st); });
    const v = sc.getBoundingClientRect(), edge = { x: v.right - 150, y: v.top + 140, w: 130 };
    (async () => {
        await anim({ x: r0.left, y: r0.top, w: Math.min(r0.width, 240) }, edge, 1100);
        hs.classList.add('auto-r');
        await new Promise(res => { const st = () => { const before = sc.scrollLeft; sc.scrollLeft += 9; setTarget(bucketAt(edge.x + 140, edge.y + 20)); place(edge.x, edge.y, edge.w);
            if (sc.scrollLeft === before || (S.freeze && sc.scrollLeft > (sc.scrollWidth - sc.clientWidth) / 2)) res(); else requestAnimationFrame(st); }; requestAnimationFrame(st); });
        if (S.freeze) return; // screenshots: stays at the edge while the scale scrolls
        hs.classList.remove('auto-r');
        await anim(edge, dropRect(target), 500);
        el.remove(); delete S.moving[id]; S.target = null; move(id, target, 'me'); render();
    })();
}

/* V5 demo: I carry the first item of the edge down to the last value; at the bottom the lanes scroll along */
function demoLanes() {
    const id = S.pos.rail.find(x => !S.moving[x]); if (!id || narrow()) return toast('Demo: large screens only.');
    const target = BUCKETS[BUCKETS.length - 1].k, sw = $('#scaleWrap'), vs = $('#vs');
    const fromEl = $(`#table .item[data-id="${id}"]`), r0 = fromEl.getBoundingClientRect();
    S.moving[id] = 'me';
    const el = flyerEl(id, P.me, true); $('#fly').append(el); render();
    const place = (x, y, w) => { el.style.width = w + 'px'; el.style.transform = `translate(${x}px, ${y}px) rotate(${-2 + Math.sin(performance.now() / 160) * 1.2}deg)`; };
    const anim = (a, b, dur) => new Promise(res => { const t0 = performance.now(); const st = now => { const t = Math.min(1, (now - t0) / dur), e = ease(t);
        place(a.x + (b.x - a.x) * e, a.y + (b.y - a.y) * e - Math.sin(Math.PI * t) * 24, a.w + (b.w - a.w) * e); if (t < 1) requestAnimationFrame(st); else res(); }; requestAnimationFrame(st); });
    const v = sw.getBoundingClientRect(), edge = { x: v.left + 280, y: v.bottom - 56, w: 180 };
    (async () => {
        await anim({ x: r0.left, y: r0.top, w: Math.min(r0.width, 240) }, edge, 1100);
        vs.classList.add('auto-b');
        await new Promise(res => { const st = () => { const before = sw.scrollTop; sw.scrollTop += 7; setTarget(bucketAt(edge.x + 40, edge.y + 20)); place(edge.x, edge.y, edge.w); updateVs();
            if (sw.scrollTop === before || (S.freeze && sw.scrollTop > (sw.scrollHeight - sw.clientHeight) / 2)) res(); else requestAnimationFrame(st); }; requestAnimationFrame(st); });
        if (S.freeze) return; // screenshots: stays at the bottom while the lanes scroll
        vs.classList.remove('auto-b');
        await anim(edge, dropRect(target), 500);
        el.remove(); delete S.moving[id]; S.target = null; move(id, target, 'me'); render();
    })();
}
