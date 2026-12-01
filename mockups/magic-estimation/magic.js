/* Magic estimation mockup (B-169), V2. Static, throw-away: no API calls, no analytics. Example data only.
   All texts go through textContent (h()). Simulated people move items on a timer; the "server" is this file.
   Deep links: ?state=start|live|many|done|anon|presenter|settings &mode=light &role=player|observer &deck=short|full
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
    full: { name: 'Fibonacci', b: [['0', 's-0', 'v0'], ['½', 's-half', 'vh'], ['1', 's-1', 'v1'], ['2', 's-2', 'v2'], ['3', 's-3', 'v3'],
        ['5', 's-5', 'v5'], ['8', 's-8', 'v8'], ['13', 's-13', 'v13'], ['20', 's-20', 'v20'], ['40', 's-40', 'v40'], ['100', 's-100', 'v100'], ['∞', 's-inf', 'vinf']] }
};
const CTRL = [{ k: '?', sym: 's-question', c: 'vq', lbl: 'question' }, { k: '☕', sym: 's-coffee', c: 'vbrk', lbl: 'break' }];
let BUCKETS = [], ORDER = [], BK = {};
function useDeck(d) {
    BUCKETS = DECKS[d].b.map(([k, sym, c]) => ({ k, sym, c }));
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
let ITEMS = [], IT = {};
function useItems(many) {
    ITEMS = (many ? BASE.concat(MORE) : BASE).map(([id, t, truth], i) => ({ id, t, truth, ix: i }));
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

const S = { state: 'live', mode: 'dark', sim: 'on', max: 'off', role: 'player', deck: null, anon: false, presenter: false, panel: null,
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
    S.tally = Object.assign({}, pre.tally); S.base = {};
    S.moving = {}; S.picked = null; S.target = null;
    S.flights.forEach(f => f.cancel()); S.flights.clear();
    $('#fly').replaceChildren();
}
const where = id => ORDER.find(k => S.pos[k].includes(id));
const maxN = () => (S.max === 'off' ? 0 : Number(S.max));
/* the limit counts from the last unlock (S.base); the strokes themselves stay */
const isMaxed = id => maxN() > 0 && (S.tally[id] || 0) - (S.base[id] || 0) >= maxN();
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
function unlock(id) {
    S.base[id] = S.tally[id] || 0;
    announce(id + ' unlocked');
    toast(`${id} unlocked – it can move again (${maxN()} more strokes).`);
    render();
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
    h('div', { class: 'k' }, h('span', { class: 'grip', 'aria-hidden': 'true' }), h('span', { class: 'key' }, it.id),
        n ? tallyEl(n, maxN() && n - (S.base[id] || 0) === maxN() - 1 ? 'near' : '') : null,
        val ? h('span', { class: 'val', style: `--c: var(--c-${val.c}); --onc: var(--on-c-${val.c})` }, val.k) : null),
    h('div', { class: 't' }, it.t),
    maxed ? h('div', { class: 'need' }, h('span', null, icon('lock'), ' needs a talk'),
        !isDone() && !o.flight ? h('button', { class: 'unlock', 'data-unlock': id, title: 'Unlock: anyone can, after the talk' }, 'unlock') : null) : null);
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
    return h('section', { class: 'bucket' + (ctrl ? ' ctrl' : ''), 'data-bucket': b.k, 'aria-label': `${b.lbl || b.k}: ${n} item${n === 1 ? '' : 's'}` },
        h('div', { class: 'bh' }, miniCard(b), ctrl ? h('span', { class: 'lbl' }, b.lbl) : null, h('span', { class: 'cnt' + (n ? '' : ' zero') }, n)),
        h('div', { class: 'drop' }, ids.map(id => itemEl(id))));
}
/* how many items of the edge lie open; the rest is a stack (backlog order, take from the top) */
function openAtEdge() { return narrow() ? 4 : Math.max(3, Math.floor((innerHeight - 330) / 64)); }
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
        tallyEl(1), maxN() ? ` – at ${maxN()} it waits for a talk. ` : ' ', obsNote);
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
    if (narrow()) { sc.style.removeProperty('--cols'); }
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
}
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
            h('ul', { class: 'list' }, talk.map(i => h('li', { class: 'maxed' }, h('span', { class: 'key' }, i.id), h('span', { class: 'h', title: i.t }, i.t),
                h('button', { class: 'unlock', 'data-unlock': i.id }, 'unlock')))),
            h('p', { class: 'side-p', style: 'font-size:12px' }, 'Talk about it, then anyone can unlock it for another round of moves.')));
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
            h('span', { class: 'r' + (isValue(k) ? '' : ' open') }, isValue(k) ? '→ ' + k : k === 'rail' ? 'open' : k + ' open'));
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
    const c = $('#btnCopy'); if (c) c.onclick = () => toast(results().valued.map(([id, k]) => `${id} → ${k}`).join(' · '));
}
/* board settings (the menu panel ":board"): the mode stays for the board, like the card set */
function renderPanel() {
    const p = $('#panel');
    p.hidden = S.panel !== 'settings';
    if (p.hidden) return;
    const seg = (name, opts, cur, attr) => h('div', { class: 'seg', role: 'radiogroup', 'aria-label': name },
        opts.map(([v, t, sub]) => h('button', { role: 'radio', 'aria-checked': String(v === cur), [attr]: v }, h('b', null, t), sub ? h('small', null, sub) : null)));
    p.replaceChildren(
        h('div', { class: 'p-head' }, icon('board'), h('h2', { id: 'pTitle' }, 'Board settings'), h('button', { class: 'x', id: 'pClose', 'aria-label': 'Close' }, icon('x'))),
        h('div', { class: 'p-body' },
            h('h3', { class: 'sl' }, 'game'),
            seg('Game', [['poker', 'Planning Poker', 'everyone plays a card'], ['magic', 'Magic Estimation', 'sort the items onto the scale']], 'magic', 'data-game'),
            h('p', { class: 'note' }, 'Stays like this for the board until someone changes it – like the card set.'),
            h('h3', { class: 'sl' }, 'card set'),
            h('select', { class: 'sel', id: 'deckSel', 'aria-label': 'Card set' },
                Object.entries(DECKS).map(([k, d]) => h('option', { value: k, selected: BUCKETS.length === d.b.length }, d.name))),
            h('p', { class: 'note' }, 'Each value becomes a bucket; ? and ☕ get their own section.'),
            h('h3', { class: 'sl' }, 'strokes per item'),
            seg('Strokes per item', [['off', 'no limit'], ['3', 'stop at 3'], ['5', 'stop at 5']], S.max, 'data-max'),
            h('p', { class: 'note' }, 'Moving an item to another bucket adds a stroke. At the limit it waits for a talk; anyone can unlock it.'),
            h('h3', { class: 'sl' }, 'anonymous'),
            seg('Anonymous', [['off', 'names'], ['on', 'anonymous', 'no names at the meeples']], S.anon ? 'on' : 'off', 'data-anon')));
    $('#pClose').onclick = () => { S.panel = null; render(); };
    $('#deckSel').onchange = e => { S.deck = e.target.value; reset(); render(); };
    p.querySelectorAll('[data-game]').forEach(b => { b.onclick = () => toast(b.dataset.game === 'poker' ? 'In the app the table turns back into cards (Planning Poker).' : 'Magic estimation is on.'); });
    p.querySelectorAll('[data-max]').forEach(b => { b.onclick = () => { S.max = b.dataset.max; render(); }; });
    p.querySelectorAll('[data-anon]').forEach(b => { b.onclick = () => { S.anon = b.dataset.anon === 'on'; render(); }; });
}
function render() {
    const fid = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.id : null;
    const b = document.body.classList;
    b.toggle('light-theme', S.mode === 'light'); b.toggle('clean', S.clean); b.toggle('is-done', isDone());
    b.toggle('picking', !!S.picked); b.toggle('anon', S.anon); b.toggle('presenter', S.presenter); b.toggle('observer', observing());
    $('#brand').src = '../../src/' + (S.mode === 'light' ? 'brand_light.svg' : 'brand_dark.svg');
    $('#navBoard').classList.toggle('on', S.panel === 'settings');
    renderPeople(); renderBoard(); renderSide(); renderPanel(); fitScale();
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
    const un = e.target.closest('[data-unlock]');
    if (un) { unlock(un.dataset.unlock); e.preventDefault(); return; }
    const put = e.target.closest('[data-put]');
    if (put && S.picked) { dropPicked(put.dataset.put); e.preventDefault(); return; }
    const fl = e.target.closest('.flyer:not(.mine)');
    if (fl) { denied(fl); return; }
    const it = e.target.closest('#table .item');
    if (it) {
        const id = it.dataset.id;
        if (isDone()) return;
        if (observing()) { toast('You are observing – only players move items.'); return; }
        if (isMaxed(id)) { toast(`${id} needs a talk first (${S.tally[id]} strokes). Anyone can unlock it.`); return; }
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
let scrollT = null;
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
    const bottom = narrow() ? innerHeight - $('#sidebar').offsetHeight - 30 : innerHeight - 30;
    const v = e.clientY < 90 ? -12 : e.clientY > bottom ? 12 : 0;
    clearInterval(scrollT);
    if (v) scrollT = setInterval(() => window.scrollBy(0, v), 16);
});
function endDrag(e, cancel) {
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
    return { x: r.left + 6, y, w: Math.max(110, Math.min(r.width - 12, 240)) };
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
    if (m === 'state' || m === 'deck') { reset(); if (S.state !== 'done' && S.state !== 'start') kickOff(); }
    render();
});
$('#mpLink').onclick = e => {
    e.preventDefault();
    const q = new URLSearchParams({ state: S.state, mode: S.mode, role: S.role, max: S.max, sim: S.sim });
    if (S.deck) q.set('deck', S.deck);
    if (S.anon) q.set('anon', '1');
    if (S.presenter) q.set('presenter', '1');
    if (S.panel) q.set('panel', S.panel);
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
if (DECKS[q.get('deck')]) S.deck = q.get('deck');
if (q.get('anon') === '1') S.anon = true;
if (q.get('presenter') === '1') S.presenter = true;
if (q.get('panel') === 'settings') S.panel = 'settings';
S.freeze = q.get('freeze') === '1';
S.clean = q.get('clean') === '1';
reset();
render();
addEventListener('resize', () => render());
PEOPLE.filter(p => p.sim).forEach((p, i) => setTimeout(() => simTurn(p), 1800 + i * 900));
if (S.state !== 'done' && S.state !== 'start') kickOff();
if (q.get('mock')) toggleMock(true);
