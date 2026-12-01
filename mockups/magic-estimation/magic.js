/* Magic estimation mockup (B-169). Static, throw-away: no API calls, no analytics. Example data only.
   All texts go through textContent (h()). Simulated people move items on a timer; the "server" is this file.
   Deep links: ?state=start|live|done &mode=light &sim=on|off &max=off|3|5 &freeze=1 (first move stops mid-air) &clean=1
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

/* ---------------------------------------------------------------- data (examples only) */
/* the scale = the value cards of the deck; control cards in their own section */
const BUCKETS = [
    { k: '1', sym: 's-1', c: 'v1' }, { k: '2', sym: 's-2', c: 'v2' }, { k: '3', sym: 's-3', c: 'v3' }, { k: '5', sym: 's-5', c: 'v5' },
    { k: '8', sym: 's-8', c: 'v8' }, { k: '13', sym: 's-13', c: 'v13' }, { k: '21', sym: 's-21', c: 'v21' }
];
const CTRL = [{ k: '?', sym: 's-question', c: 'vq', lbl: 'question' }, { k: '☕', sym: 's-coffee', c: 'vbrk', lbl: 'break' }];
const ORDER = ['rail', ...BUCKETS.map(b => b.k), ...CTRL.map(b => b.k)];
const BK = Object.fromEntries([...BUCKETS, ...CTRL].map(b => [b.k, b]));

/* truth = where the team will roughly end up (the simulation scatters around it) */
const ITEMS = [
    { id: 'TIX-3', t: 'Password reset via email', truth: '3' },
    { id: 'TIX-4', t: 'Show last login on the profile page', truth: '2' },
    { id: 'TIX-5', t: 'Export time entries as CSV', truth: '3' },
    { id: 'TIX-7', t: 'Login with SSO', truth: '5' },
    { id: 'TIX-8', t: 'Dark mode for the admin area', truth: '5' },
    { id: 'TIX-9', t: 'Rate limit for the public API', truth: '8' },
    { id: 'TIX-11', t: 'Invite colleagues by link', truth: '3' },
    { id: 'TIX-12', t: 'As a returning customer I want my saved cart from another device to be merged after login, so that nothing I picked gets lost', truth: '13' },
    { id: 'TIX-14', t: 'Audit log for permission changes', truth: '8' },
    { id: 'TIX-15', t: 'Fix typo in the welcome mail', truth: '1' },
    { id: 'TIX-16', t: 'Multi-currency invoices', truth: '13' },
    { id: 'TIX-18', t: 'Offline mode for the mobile app', truth: '21' }
];
const IT = Object.fromEntries(ITEMS.map(i => [i.id, i]));

const PEOPLE = [
    { id: 'me', n: 'Andreas', c: 'var(--accent)', on: 'var(--on-accent)', me: true },
    { id: 'ben', n: 'Ben', c: 'var(--c-v5)', on: 'var(--on-c-v5)', sim: true, bias: 0 },
    { id: 'chris', n: 'Chris', c: 'var(--c-v3)', on: 'var(--on-c-v3)', sim: true, bias: 1 },
    { id: 'dana', n: 'Dana', c: 'var(--c-v21)', on: 'var(--on-c-v21)', away: true },
    { id: 'emil', n: 'Emil', c: 'var(--c-v1)', on: 'var(--on-c-v1)', sim: true, bias: -1 },
    { id: 'fatma', n: 'Fatma', obs: true }
];
const P = Object.fromEntries(PEOPLE.map(p => [p.id, p]));

/* the positions per state: bucket → items (in order); everything else lies at the edge */
const PRESET = {
    start: { pos: {}, tally: {} },
    live: {
        pos: { '1': ['TIX-15'], '3': ['TIX-3', 'TIX-11', 'TIX-5', 'TIX-8', 'TIX-14', 'TIX-4'], '8': ['TIX-9', 'TIX-16'], '13': ['TIX-12'] },
        tally: { 'TIX-12': 6, 'TIX-14': 3, 'TIX-5': 2, 'TIX-9': 1 }
    },
    done: {
        pos: { '1': ['TIX-15'], '2': ['TIX-4'], '3': ['TIX-3', 'TIX-11', 'TIX-5'], '5': ['TIX-7', 'TIX-8'], '8': ['TIX-9', 'TIX-14'], '13': ['TIX-12'], '?': ['TIX-16'] },
        tally: { 'TIX-12': 6, 'TIX-14': 4, 'TIX-5': 2, 'TIX-9': 1, 'TIX-8': 1, 'TIX-16': 2 }
    }
};

const S = { state: 'live', mode: 'dark', sim: 'on', max: 'off', freeze: false, clean: false,
    pos: {}, tally: {}, moving: {}, picked: null, target: null, flights: new Set(), firstFlight: true };

/* ---------------------------------------------------------------- model */
function reset() {
    const pre = PRESET[S.state] || PRESET.start;
    S.pos = { rail: [] };
    ORDER.forEach(k => { if (k !== 'rail') S.pos[k] = (pre.pos[k] || []).slice(); });
    const placed = new Set(Object.values(pre.pos).flat());
    S.pos.rail = ITEMS.map(i => i.id).filter(id => !placed.has(id));
    S.tally = Object.assign({}, pre.tally);
    S.moving = {}; S.picked = null; S.target = null;
    S.flights.forEach(f => f.cancel()); S.flights.clear();
    $('#fly').replaceChildren();
}
const where = id => ORDER.find(k => S.pos[k].includes(id));
const maxN = () => (S.max === 'off' ? 0 : Number(S.max));
const isMaxed = id => maxN() > 0 && (S.tally[id] || 0) >= maxN();
const isDone = () => S.state === 'done';
function move(id, to, who) {
    const from = where(id);
    if (!to || from === to) return false;
    S.pos[from] = S.pos[from].filter(x => x !== id);
    S.pos[to].push(id);
    if (from !== 'rail') S.tally[id] = (S.tally[id] || 0) + 1; // taken out of a bucket: one more stroke
    announce(P[who].n + ' moved ' + id + ' to ' + label(to) + (isMaxed(id) ? ' – needs discussion' : ''));
    return true;
}
const label = k => (k === 'rail' ? 'the edge' : k === '?' ? '? (question)' : k === '☕' ? '☕ (break)' : k);
function announce(t) { $('#live').textContent = t; }

/* ---------------------------------------------------------------- pieces */
/* tally marks: four strokes and a slash per five */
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
function carrier(p, locked) {
    return h('span', { class: 'carrier', style: `--pc:${p.c};--onpc:${p.on}` }, meeple(), h('span', { class: 'tag' }, p.me ? 'you' : p.n),
        locked ? icon('lock') : null);
}
function itemEl(id, opt) {
    const it = IT[id], o = opt || {}, n = S.tally[id] || 0, maxed = isMaxed(id), at = where(id);
    const mover = S.moving[id];
    const cls = ['item'];
    if (maxed) cls.push('maxed');
    if (mover && !o.flight && S.picked !== id) cls.push('ghosted');
    if (S.picked === id && !o.flight) cls.push('picked');
    if (isDone() && at === 'rail') cls.push('left-open');
    const val = isDone() && BUCKETS.some(b => b.k === at) ? BK[at] : null;
    const state = at === 'rail' ? 'not estimated' : 'in bucket ' + label(at);
    const el = h('div', {
        class: cls.join(' '), 'data-id': id, role: 'button', tabindex: o.flight || isDone() || maxed ? '-1' : '0',
        title: it.id + ' ' + it.t, 'aria-label': `${it.id} ${it.t}, ${state}` + (n ? `, moved ${n} times` : '') + (maxed ? ', needs discussion' : ''),
        'data-by': mover && !o.flight ? (mover === 'me' ? 'you…' : P[mover].n + '…') : null
    },
    h('div', { class: 'k' }, h('span', { class: 'key' }, it.id), n ? tallyEl(n, maxN() && n === maxN() - 1 ? 'near' : '') : null,
        val ? h('span', { class: 'val', style: `--c: var(--c-${val.c}); --onc: var(--on-c-${val.c})` }, val.k) : null),
    h('div', { class: 't' }, it.t),
    maxed ? h('div', { class: 'need' }, icon('lock'), 'needs a talk') : null);
    if (S.picked === id && !o.flight) el.append(carrier(P.me));
    return el;
}

/* ---------------------------------------------------------------- render */
function renderPeople() {
    const who = p => {
        const busy = Object.entries(S.moving).find(([, m]) => m === p.id);
        const el = h('div', { class: 'who' + (p.me ? ' me' : '') + (p.away ? ' away' : '') + (p.obs ? ' obs' : '') + (busy ? ' busy' : ''),
            style: p.c ? `--pc:${p.c}` : null, 'data-who': p.id,
            title: p.n + (p.away ? ' – no connection' : p.obs ? ' – observing' : '') },
        meeple(), h('span', { class: 'nm' }, p.n), h('span', { class: 'st' }, busy ? '→ ' + busy[0] : p.away ? 'away' : ''));
        if (p.bubble) el.append(h('span', { class: 'bubble', style: S.freeze ? 'animation:none' : null }, p.bubble));
        return el;
    };
    $('#people').replaceChildren(
        h('div', { class: 'grp' }, PEOPLE.filter(p => !p.obs).map(who)),
        h('div', { class: 'grp obs-grp' }, h('span', { class: 'sl' }, 'observing'), PEOPLE.filter(p => p.obs).map(who)));
}
function bucketEl(b, ctrl) {
    const ids = S.pos[b.k], n = ids.length;
    return h('section', { class: 'bucket' + (ctrl ? ' ctrl' : '') + (n >= 6 && !ctrl ? ' crowded' : ''), 'data-bucket': b.k,
        'aria-label': `${b.lbl || b.k}: ${n} item${n === 1 ? '' : 's'}` },
    h('div', { class: 'bh' }, miniCard(b), ctrl ? h('span', { class: 'lbl' }, b.lbl) : null, h('span', { class: 'cnt' + (n ? '' : ' zero') }, n)),
    h('div', { class: 'drop' }, ids.map(id => itemEl(id))));
}
function renderBoard() {
    const rail = $('#rail');
    rail.dataset.bucket = 'rail';
    const ids = S.pos.rail;
    $('#railTitle').textContent = isDone() ? 'not estimated · open' : 'not estimated · ' + ids.length;
    $('#drop-rail').replaceChildren(...(ids.length ? ids.map(id => itemEl(id))
        : [h('div', { class: 'empty' }, isDone() ? 'Nothing left open.' : 'All items are on the scale.')]));
    $('#scale').replaceChildren(...BUCKETS.map(b => bucketEl(b)));
    $('#ctrl').replaceChildren(...CTRL.map(b => bucketEl(b, true)));
    const ban = $('#banner');
    ban.className = 'banner';
    if (S.state === 'start') ban.replaceChildren(h('b', null, 'New round.'), ' Drag the items from the edge onto the scale – silently, all at once.');
    else if (S.state === 'live') ban.replaceChildren(h('b', null, 'Silent round'), ' · talk when it’s finished. Taking an item out of a bucket adds a stroke ',
        tallyEl(1), maxN() ? ` – at ${maxN()} it stops for a talk.` : '');
    else {
        const r = results();
        ban.classList.add('done');
        ban.replaceChildren(icon('check'), h('span', null, h('b', null, 'Round finished.'), ` ${r.valued.length} values written to the items in Topics, ${r.open.length} stay open.`));
    }
    if (S.target) $$(`[data-bucket]`).forEach(e => e.classList.toggle('target', e.dataset.bucket === S.target));
}
function results() {
    const valued = [], open = [];
    ORDER.forEach(k => S.pos[k].forEach(id => (BUCKETS.some(b => b.k === k) ? valued : open).push([id, k])));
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
        const sel = h('select', { id: 'maxSel', 'aria-label': 'Strokes per item' },
            ['off', '3', '5'].map(v => h('option', { value: v, selected: S.max === v }, v === 'off' ? 'no limit' : 'stop at ' + v)));
        sel.onchange = () => { S.max = sel.value; render(); };
        kids.push(h('div', { class: 'sec wide-only' },
            h('h2', { class: 'sl' }, 'strokes'),
            h('div', { class: 'setting' }, h('span', null, 'Per item'), sel),
            h('p', { class: 'side-p', style: 'font-size:12px' }, maxN() ? `At ${maxN()} strokes the item stops and waits for a talk.` : 'Each move out of a bucket adds a stroke. Optional: stop an item after a few.')));
        const hot = ITEMS.filter(i => S.tally[i.id]).sort((a, b) => S.tally[b.id] - S.tally[a.id]).slice(0, 5);
        if (hot.length) kids.push(h('div', { class: 'sec wide-only' },
            h('h2', { class: 'sl' }, 'moved most'),
            h('ul', { class: 'list' }, hot.map(i => h('li', { class: isMaxed(i.id) ? 'maxed' : '' },
                h('span', { class: 'key' }, i.id), h('span', { class: 'h', title: i.t }, i.t), tallyEl(S.tally[i.id], isMaxed(i.id) ? 'near' : ''))))));
        kids.push(h('div', { class: 'grow' }));
        kids.push(h('div', { class: 'dock' },
            h('div', { class: 'timer wide-only' }, h('span', null, S.state === 'live' ? 'T−03:12' : 'T−05:00'), h('span', { class: 'muted', style: 'font-size:12px' }, 'timebox')),
            h('button', { class: 'btn primary wide', id: 'btnFinish' }, 'Finish round'),
            h('small', null, 'Each item gets the value of its bucket. Items at the edge stay open.')));
    } else {
        const r = results();
        const row = ([id, k]) => h('li', null, h('span', { class: 'key' }, id), h('span', { class: 'h', title: IT[id].t }, IT[id].t),
            h('span', { class: 'r' + (BUCKETS.some(b => b.k === k) ? '' : ' open') }, BUCKETS.some(b => b.k === k) ? '→ ' + k : k === 'rail' ? 'open' : k + ' open'));
        kids.push(h('h2', { class: 'side-h' }, 'Results'));
        kids.push(h('div', { class: 'sec wide-only' },
            h('h2', { class: 'sl' }, `estimated · ${r.valued.length}`), h('ul', { class: 'list' }, r.valued.map(row))));
        kids.push(h('div', { class: 'sec wide-only' },
            h('h2', { class: 'sl' }, `stay open · ${r.open.length}`), h('ul', { class: 'list' }, r.open.map(row))));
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
    const c = $('#btnCopy'); if (c) c.onclick = () => toast(results().valued.map(([id, k]) => `${id} ${IT[id].t} → ${k}`).join(' · '));
}
function render() {
    const fid = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.id : null;
    document.body.classList.toggle('light-theme', S.mode === 'light');
    document.body.classList.toggle('clean', S.clean);
    document.body.classList.toggle('is-done', isDone());
    document.body.classList.toggle('picking', !!S.picked);
    $('#brand').src = '../../src/' + (S.mode === 'light' ? 'brand_light.svg' : 'brand_dark.svg');
    renderPeople(); renderBoard(); renderSide();
    if (fid) { const e = $(`#table .item[data-id="${fid}"]`); if (e) e.focus({ preventScroll: true }); }
    $$('#mockPanel [data-m]').forEach(g => g.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.val === S[g.dataset.m]))));
}
function finish() {
    S.state = 'done';
    S.flights.forEach(f => f.cancel()); S.flights.clear(); S.moving = {}; S.picked = null; S.target = null;
    $('#fly').replaceChildren();
    render();
}
let toastT;
function toast(t) { const e = $('#toast'); e.textContent = t; e.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { e.hidden = true; }, 3200); }

/* ---------------------------------------------------------------- my own moves: drag (mouse, finger) or pick + drop (click, keys) */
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
    const fl = e.target.closest('.flyer:not(.mine)');
    if (fl) { denied(fl); return; }
    const it = e.target.closest('#table .item');
    if (it) {
        const id = it.dataset.id;
        if (isDone()) return;
        if (isMaxed(id)) { toast(id + ' was moved ' + S.tally[id] + ' times – talk about it first.'); return; }
        if (S.moving[id] && S.moving[id] !== 'me') { toast(P[S.moving[id]].n + ' is moving ' + id + ' right now.'); return; }
        const r = it.getBoundingClientRect();
        drag = { id, x: e.clientX, y: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width, on: false };
        e.preventDefault();
        return;
    }
    const b = e.target.closest('[data-bucket]');
    if (b && S.picked) { dropPicked(b.dataset.bucket); e.preventDefault(); }
});
document.addEventListener('pointermove', e => {
    if (!drag) return;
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
});
document.addEventListener('pointerup', e => {
    if (!drag) return;
    const d = drag; drag = null;
    if (!d.on) { togglePick(d.id); return; }
    d.el.remove();
    delete S.moving[d.id];
    const to = bucketAt(e.clientX, e.clientY);
    S.target = null;
    if (to && canTouch(d.id)) move(d.id, to, 'me');
    render();
});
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
    if (it && (e.key === 'Enter' || e.key === ' ')) { togglePick(it.dataset.id); e.preventDefault(); return; }
    if (e.key === 'm' || e.key === 'M') toggleMock();
    if (e.key === 'Escape') toggleMock(false);
});

/* ---------------------------------------------------------------- the others: simulated moves with their meeple at the card */
function flyerEl(id, p, mine) {
    const el = h('div', { class: 'flyer' + (mine ? ' mine' : ''), style: `--pc:${p.c};--onpc:${p.on}`, 'data-id': id }, itemEl(id, { flight: true }), carrier(p, !mine));
    return el;
}
function denied(fl) {
    const p = P[S.moving[fl.dataset.id]];
    fl.classList.remove('denied'); void fl.offsetWidth; fl.classList.add('denied');
    if (!fl.querySelector('.why')) {
        const w = h('span', { class: 'why' }, (p ? p.n : 'Someone') + ' is moving this one');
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
    return { x: r.left + 6, y, w: Math.max(120, Math.min(r.width - 12, 240)) };
}
function fly(p, id, path) {
    const fromEl = $(`#table .item[data-id="${id}"]`);
    if (!fromEl) return;
    const r0 = fromEl.getBoundingClientRect();
    S.moving[id] = p.id;
    const el = flyerEl(id, p, false);
    $('#fly').append(el);
    render();
    let cur = { x: r0.left, y: r0.top, w: Math.min(r0.width, 240) }, seg = 0, t0 = performance.now() + 380, raf, cancelled = false;
    const freezeMe = S.freeze && S.firstFlight; S.firstFlight = false;
    const place = (x, y, w, rot) => { el.style.width = w + 'px'; el.style.transform = `translate(${x}px, ${y}px) rotate(${rot}deg)`; };
    place(cur.x, cur.y - 4, cur.w, -1.5); // picked up: lifts a little
    let from = cur, to = dropRect(path[0]), dur = rnd(900, 1500);
    const hover = k => $$('.bucket').forEach(b => { const on = b.dataset.bucket === k; b.classList.toggle('hover-by', on); if (on) b.style.setProperty('--pc', p.c); });
    const step = now => {
        if (cancelled) return;
        let t = Math.max(0, Math.min(1, (now - t0) / dur));
        if (freezeMe && seg === path.length - 1 && t > .62) t = .62;
        const e = ease(t), lift = Math.sin(Math.PI * t) * -46;
        place(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e + lift, from.w + (to.w - from.w) * e, -2 + Math.sin(now / 160) * 1.2);
        if (t > .55) hover(path[seg]);
        if (t < 1) { raf = requestAnimationFrame(step); return; }
        if (seg < path.length - 1) { // hesitate over one bucket, then go on
            seg++; from = to; to = dropRect(path[seg]); dur = rnd(500, 800); t0 = now + rnd(350, 650);
            raf = requestAnimationFrame(step); return;
        }
        done();
    };
    const done = () => {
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
    if (S.state !== 'live' || S.sim !== 'on' || (S.freeze && !S.firstFlight)) return;
    if (Object.values(S.moving).includes(p.id)) return;
    const free = ITEMS.map(i => i.id).filter(canTouch);
    if (!free.length) return;
    const atRail = free.filter(id => where(id) === 'rail');
    const id = atRail.length && Math.random() < .7 ? pick(atRail) : pick(free);
    const keys = BUCKETS.map(b => b.k);
    let i = keys.indexOf(IT[id].truth) + (Math.random() < .35 ? p.bias || pick([-1, 1]) : 0);
    i = Math.max(0, Math.min(keys.length - 1, i));
    let to = keys[i];
    if (to === where(id)) to = keys[Math.max(0, Math.min(keys.length - 1, i + pick([-1, 1])))];
    if (to === where(id)) return;
    const path = Math.random() < .35 ? [keys[Math.max(0, Math.min(keys.length - 1, i + pick([-1, 1])))], to] : [to];
    fly(p, id, path);
    if (Math.random() < .25) setTimeout(() => react(pick(PEOPLE.filter(q => !q.away && !q.me))), 900);
}
function react(p, emoji) {
    p.bubble = emoji || pick(['🤔', '👍', '🎉', '👏']);
    renderPeople();
    if (!S.freeze) setTimeout(() => { p.bubble = null; renderPeople(); }, 2800);
}

/* ---------------------------------------------------------------- mockup handle (not part of the app) */
function toggleMock(force) {
    const p = $('#mockPanel'), open = force != null ? force : p.hidden;
    p.hidden = !open; $('#mockHandle').setAttribute('aria-expanded', String(open));
}
$('#mockHandle').onclick = () => toggleMock();
$('#mockPanel').addEventListener('click', e => {
    const b = e.target.closest('[data-m] button'); if (!b) return;
    const m = b.closest('[data-m]').dataset.m;
    S[m] = b.dataset.val;
    if (m === 'state') { reset(); if (S.state === 'live') kickOff(); }
    render();
});
$('#btnMode').onclick = () => { S.mode = S.mode === 'dark' ? 'light' : 'dark'; render(); };
$('#mpLink').onclick = e => {
    e.preventDefault();
    const q = new URLSearchParams();
    ['state', 'mode', 'sim', 'max'].forEach(k => q.set(k, S[k]));
    history.replaceState(null, '', '?' + q.toString());
    toast('URL updated – copy it from the address bar');
};
/* live: Ben takes TIX-7 from the edge right away (with ?freeze=1 he stays in the air for screenshots) */
function kickOff() {
    if (S.sim !== 'on') return;
    setTimeout(() => { if (S.state === 'live' && where('TIX-7') === 'rail') fly(P.ben, 'TIX-7', ['8', '5']); }, 500);
    setTimeout(() => react(P.chris, '🤔'), 300);
}

const q = new URLSearchParams(location.search);
for (const k of ['state', 'mode', 'sim', 'max']) if (q.get(k)) S[k] = q.get(k);
if (!PRESET[S.state]) S.state = 'live';
S.freeze = q.get('freeze') === '1';
S.clean = q.get('clean') === '1';
reset();
render();
PEOPLE.filter(p => p.sim).forEach((p, i) => setTimeout(() => simTurn(p), 1800 + i * 900));
if (S.state === 'live') kickOff();
if (q.get('mock')) toggleMock(true);
