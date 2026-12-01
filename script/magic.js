/* B-169 step 3: Magic Estimation (silent estimation) on the board. The values of the team's deck lie on the table as
 * buckets (value cards on the scale, control cards in their own section "can't estimate yet"), the open topic items at
 * the edge in backlog order (the next ones open, the rest a stack: only its top item can be taken). Everybody moves
 * items at the same time: with the mouse (pointer events), by click (pick, then a bucket) or with the keys (Enter on an
 * item, arrow keys choose the bucket, Enter puts it there, Escape cancels).
 *
 * Server (api/lib_magic.php): dao.php tells game_mode and magic_rev; the state comes from api/magic_state.php, only
 * when magic_rev changed; the open items from api/get_topics.php when topics_rev changed. Writes:
 *   magic_grab.php    t, item         hold the item (15 s; renewed every MAGIC_RENEW_MS while it is moved),
 *                                     409 {error: item_busy | item_locked}
 *   magic_drop.php    t, item, bucket put it into a bucket (card key) or back to the edge (bucket empty)
 *   magic_release.php t, item         let it go (cancelled)
 *   magic_finish.php  t, write=1|0    {ok, written: [{item_id, key, title, card_key, value, needs_talk}]}; afterwards every open item is at the edge again
 * A drop shows at once (pending) and stays until a state newer than the drop came in; on 409 it goes back.
 * Not yet (later steps): touch dragging, meeples, live movement of the others, the Game tab, presenter.
 * Output of user data (item keys and titles, names) only via textContent. A classic defer script before script.js:
 * on the top level it reads nothing of other files. */

const MAGIC_RENEW_MS = 5000;     // the hold lasts 15 s on the server; renewed while the item is moved
const MAGIC_DRAG_PX = 5;         // the pointer moves this far before a press becomes a drag
const MAGIC_EDGE = '';           // the edge as a bucket key (magic_drop.php: bucket empty)
// a pick (click / keys) that waits this long without a key or click lets the item go; let, so a test can shorten it
let gMagicPickIdleMs = 30000;

const gMagic = {
    on: false,
    json: null,          // the last dao answer in magic mode
    rev: null,           // magic_rev of the state asked for last
    state: null,         // the last answer of magic_state.php
    stateSeq: 0,         // requests of magic_state.php so far
    stateShownSeq: 0,    // the request whose answer is shown
    topicsRev: null,     // topics_rev of the items asked for last
    items: null,         // the open items (get_topics.php open), backlog order
    itemsSeq: 0,
    pending: new Map(),  // item id -> {bucket, seq, done}: own drops not yet in the state
    pendingSeq: 0,
    drag: null,          // a press / drag with the mouse: {id, x, y, on, ghost, dx, dy, target, grab}
    pick: null,          // picked by click or key: {id, grab, target}
    renew: null,         // interval that renews the hold
    pickIdle: null,      // timer: the pick lets go after gMagicPickIdleMs without an action
    results: null,       // the answer of the last own "Finish round": {write, list}
};

function magicOn() {
    return gMagic.on;
}

function magicIsPlayer() {
    return gMagic.json !== null && gMagic.json.player_type === 'PLAYER';
}

function magicEl(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = text;
    return element;
}

function magicIcon(id) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'i');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(ns, 'use');
    use.setAttribute('href', '#i-' + id);
    svg.appendChild(use);
    return svg;
}

function magicTeamParam() {
    return 't=' + encodeURIComponent(t);
}

/* ---------------------------------------------------------------- the data */

/* from updateDom() in script.js (after setTeamDeck: the buckets follow the deck) */
function updateMagic(json) {
    const on = json.game_mode === 'magic';
    const changed = on !== gMagic.on;
    gMagic.on = on;
    document.documentElement.classList.toggle('pk-magic', on);
    const table = document.getElementById('magic');
    const side = document.getElementById('magic_side');
    if (table !== null) table.hidden = !on;
    if (side !== null) side.hidden = !on;
    if (!on) {
        if (changed) magicCancelAll();
        gMagic.json = null;
        return;
    }
    gMagic.json = json;
    if (gMagic.json.player_type !== 'PLAYER' && (gMagic.pick !== null || gMagic.drag !== null)) magicCancelAll();
    if (json.magic_rev !== gMagic.rev || gMagic.state === null) loadMagicState(json.magic_rev);
    const topicsRev = json.topic_items ? json.topic_items.topics_rev : null;
    if (topicsRev !== gMagic.topicsRev || gMagic.items === null) loadMagicItems(topicsRev);
    try {
        renderMagic();
    } catch (e) {
        console.log('magic estimation: render failed', e); // never stops the rest of the board update
    }
}

function loadMagicState(rev) {
    gMagic.rev = rev;
    const seq = ++gMagic.stateSeq;
    const pendingUpTo = gMagic.pendingSeq; // drops sent before this request are in its answer (if they went through)
    fetchJsonResult('./api/magic_state.php?' + magicTeamParam(), 8000).then(result => {
        if (result.json === null) {
            if (seq === gMagic.stateSeq) gMagic.rev = null; // the next dao answer asks again
            return;
        }
        if (seq < gMagic.stateShownSeq) return; // a newer state is shown already
        gMagic.stateShownSeq = seq;
        gMagic.state = result.json;
        gMagic.pending.forEach((entry, id) => {
            if (entry.done && entry.seq <= pendingUpTo) gMagic.pending.delete(id);
        });
        renderMagic();
    });
}

function loadMagicItems(rev) {
    gMagic.topicsRev = rev;
    const seq = ++gMagic.itemsSeq;
    fetchJsonResult('./api/get_topics.php?' + magicTeamParam(), 8000).then(result => {
        if (seq !== gMagic.itemsSeq) return;
        if (result.json === null || !Array.isArray(result.json.open)) {
            gMagic.topicsRev = null;
            return;
        }
        gMagic.items = result.json.open;
        renderMagic();
    });
}

/* the buckets of the deck: {values, controls} (card objects of cards.js) */
function magicBuckets() {
    const cards = typeof gDeck === 'object' && gDeck !== null && Array.isArray(gDeck.cards) ? gDeck.cards : [];
    return { values: cards.filter(card => !card.controlCard), controls: cards.filter(card => card.controlCard) };
}

/* every bucket key in order: the edge, the values, the controls (the order of the arrow keys) */
function magicOrder() {
    const b = magicBuckets();
    return [MAGIC_EDGE].concat(b.values.map(card => card.key), b.controls.map(card => card.key));
}

function magicPlace(id) {
    const places = gMagic.state !== null && Array.isArray(gMagic.state.places) ? gMagic.state.places : [];
    return places.find(place => place.item_id === id) || null;
}

/* where an item lies now: a card key of the deck, or MAGIC_EDGE (also for a bucket no longer in the deck) */
function magicWhere(id) {
    const pending = gMagic.pending.get(id);
    const place = magicPlace(id);
    const bucket = pending !== undefined ? pending.bucket : place !== null ? place.bucket : null;
    if (bucket === null || bucket === MAGIC_EDGE) return MAGIC_EDGE;
    return magicOrder().includes(bucket) ? bucket : MAGIC_EDGE;
}

function magicItem(id) {
    return (gMagic.items || []).find(item => item.id === id) || null;
}

function magicKeyOf(item) {
    return item.ext_id ? item.ext_id : '#' + item.id;
}

function magicBucketLabel(key) {
    if (key === MAGIC_EDGE) return 'the edge';
    const card = cardByKey(key);
    if (card === undefined) return key;
    const name = cardName(card);
    return card.heading && card.heading !== name ? name + ' ' + card.heading : name;
}

/* the name of the person moving an item (never in anonymous mode: held_by is null then) */
function magicHolderName(place) {
    if (place === null || place.held_by === null || gMagic.json === null) return 'Someone';
    const people = (gMagic.json.players || []).concat(gMagic.json.observers || []);
    const person = people.find(p => String(p.mkey) === String(place.held_by));
    return person ? person.name : 'Someone';
}

/* may I take it? '' yes, else why not (a short sentence) */
function magicWhyNot(id) {
    const item = magicItem(id);
    const key = item !== null ? magicKeyOf(item) : '';
    if (!magicIsPlayer()) return 'You are observing – only players move items.';
    const place = magicPlace(id);
    if (place !== null && place.locked) return key + ' stays where it is until the round ends – talk about it afterwards.';
    if (place !== null && place.held && !place.held_by_me) return magicHolderName(place) + ' is moving ' + key + ' right now.';
    return '';
}

/* ---------------------------------------------------------------- render */

function magicTally(n, near) {
    const ns = 'http://www.w3.org/2000/svg';
    const groups = Math.ceil(n / 5);
    const w = groups * 15 - 3;
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'mg-tally' + (near ? ' near' : ''));
    svg.setAttribute('viewBox', '0 0 ' + w + ' 11');
    svg.setAttribute('width', String(w));
    svg.setAttribute('height', '11');
    svg.setAttribute('aria-hidden', 'true');
    for (let g = 0; g < groups; g++) {
        const x0 = g * 15 + 1.5;
        const m = Math.min(5, n - g * 5);
        for (let i = 0; i < Math.min(4, m); i++) {
            const p = document.createElementNS(ns, 'path');
            p.setAttribute('d', 'M' + (x0 + i * 3) + ' 1v9');
            svg.appendChild(p);
        }
        if (m === 5) {
            const p = document.createElementNS(ns, 'path');
            p.setAttribute('d', 'M' + (x0 - 1.5) + ' 8.5L' + (x0 + 10.5) + ' 2.5');
            svg.appendChild(p);
        }
    }
    return svg;
}

function magicMiniCard(card) {
    const box = magicEl('span', 'mg-mc');
    setCardColor(box, cardLook(card).color);
    box.appendChild(cardFace(card, 'mini', false)); // the symbol (or the value as text), decorative: the bucket has the label
    return box;
}

function magicItemEl(item, opt = {}) {
    const id = item.id;
    const place = magicPlace(id);
    const strokes = place !== null ? place.strokes : 0;
    const locked = place !== null && place.locked;
    const heldByOther = place !== null && place.held && !place.held_by_me && !gMagic.pending.has(id);
    const at = magicWhere(id);
    const key = magicKeyOf(item);
    const limit = gMagic.state !== null ? gMagic.state.stroke_limit : null;

    const el = magicEl('div', 'mg-item');
    el.dataset.id = String(id);
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    if (locked) el.classList.add('maxed');
    if (opt.pile) el.classList.add('on-pile');
    if (heldByOther) {
        el.classList.add('ghosted');
        el.dataset.by = magicHolderName(place) + '…';
    }
    if (gMagic.pick !== null && gMagic.pick.id === id) el.classList.add('picked');
    if (gMagic.drag !== null && gMagic.drag.on && gMagic.drag.id === id) el.classList.add('lifted');
    el.title = key + ' ' + item.heading;
    el.setAttribute('aria-label', key + ' ' + item.heading + ', ' + (at === MAGIC_EDGE ? 'not estimated' : 'in bucket '
        + magicBucketLabel(at)) + (strokes ? ', moved ' + strokes + (strokes === 1 ? ' time' : ' times') : '')
        + (locked ? ', needs a talk' : '') + (heldByOther ? ', ' + magicHolderName(place) + ' is moving it' : ''));

    const head = magicEl('div', 'mg-k');
    head.appendChild(magicEl('span', 'mg-key', key));
    if (strokes > 0) head.appendChild(magicTally(strokes, limit !== null && strokes === limit - 1));
    el.appendChild(head);
    el.appendChild(magicEl('div', 'mg-t', item.heading));
    if (locked) {
        const need = magicEl('div', 'mg-need');
        need.append(magicIcon('lock'), ' needs a talk');
        el.appendChild(need);
    }
    return el;
}

/* how many items lie open at the edge; the rest is a stack */
function magicOpenAtEdge() {
    return Math.max(3, Math.floor((window.innerHeight - 330) / 76));
}

function magicBucketEl(card, ctrl, ids) {
    const n = ids.length;
    const rich = !ctrl && !!(card.heading || card.info);
    const section = magicEl('section', 'mg-bucket' + (ctrl ? ' ctrl' : '') + (rich ? ' rich' : ''));
    section.dataset.mgBucket = card.key;
    section.setAttribute('aria-label', magicBucketLabel(card.key) + ': ' + n + (n === 1 ? ' item' : ' items'));
    const info = card.heading || card.info ? cardAriaLabel(card, true) : '';
    const bh = magicEl('div', 'mg-bh');
    bh.appendChild(magicMiniCard(card));
    if (ctrl) bh.appendChild(magicEl('span', 'mg-lbl', card.heading || cardName(card)));
    bh.appendChild(magicEl('span', 'mg-cnt' + (n ? '' : ' zero'), String(n)));
    if (info) bh.dataset.info = info;
    section.appendChild(bh);
    if (rich) {
        // rich cards: heading and, as far as there is room, the description; the full text in the info line
        const bt = magicEl('div', 'mg-bt');
        bt.dataset.info = info;
        if (card.heading) bt.appendChild(magicEl('b', null, card.heading));
        if (card.info) bt.appendChild(magicEl('span', null, card.info));
        section.appendChild(bt);
    }
    const drop = magicEl('div', 'mg-drop');
    ids.forEach(id => {
        const item = magicItem(id);
        if (item !== null) drop.appendChild(magicItemEl(item));
    });
    section.appendChild(drop);
    return section;
}

function renderMagic() {
    const root = document.getElementById('magic');
    if (root === null || !gMagic.on) return;
    if (gMagic.items === null || gMagic.state === null) return; // first load: nothing half-built
    const focusedId = document.activeElement instanceof HTMLElement && document.activeElement.closest('#magic .mg-item')
        ? Number(document.activeElement.dataset.id) : null;
    const scrolls = Array.from(root.querySelectorAll('[data-mg-bucket] .mg-drop, .mg-rail .mg-drop'))
        .map(el => [el.closest('[data-mg-bucket]').dataset.mgBucket, el.scrollTop]);

    // the open items by bucket; the edge in backlog order, a bucket in the order the items came in (rank)
    const order = magicOrder();
    const byBucket = new Map(order.map(key => [key, []]));
    gMagic.items.forEach(item => byBucket.get(magicWhere(item.id)).push(item.id));
    order.forEach(key => {
        if (key === MAGIC_EDGE) return;
        const rankOf = id => {
            const pending = gMagic.pending.get(id);
            const place = magicPlace(id);
            if (pending !== undefined && (place === null || place.bucket !== pending.bucket)) return Infinity; // just put there
            return place !== null && place.rank !== null ? place.rank : Infinity;
        };
        byBucket.get(key).sort((a, b) => rankOf(a) - rankOf(b));
    });

    const { values, controls } = magicBuckets();
    const isPlayer = magicIsPlayer();
    const limit = gMagic.state.stroke_limit;

    // the line on top
    const banner = magicEl('p', 'mg-banner');
    banner.setAttribute('role', 'status');
    banner.append(magicEl('b', null, 'Silent round'), ' · talk when it’s finished. Moving an item to another bucket adds a stroke ',
        magicTally(1, false), limit !== null ? ' – at ' + limit + ' it stays put until the end.' : '.');
    if (!isPlayer) {
        const note = magicEl('span', 'mg-obs-note');
        note.append(magicIcon('eye'), 'You are observing – the players move the items.');
        banner.append(' ', note);
    }

    // the edge: the next items open, the rest a stack (take the top one)
    const edgeIds = byBucket.get(MAGIC_EDGE);
    const rail = magicEl('section', 'mg-rail');
    rail.dataset.mgBucket = MAGIC_EDGE;
    rail.setAttribute('aria-label', 'Not estimated: ' + edgeIds.length + (edgeIds.length === 1 ? ' item' : ' items'));
    rail.appendChild(magicEl('h2', 'mg-sl', 'not estimated · ' + edgeIds.length));
    const railDrop = magicEl('div', 'mg-drop');
    const nOpen = magicOpenAtEdge();
    const edgeItems = edgeIds.map(id => magicItem(id));
    if (edgeItems.length === 0) {
        railDrop.appendChild(magicEl('div', 'mg-empty', gMagic.items.length === 0 ? 'No open items. Add items in Topics.'
            : 'All items are on the scale.'));
    } else if (edgeItems.length <= nOpen + 1) {
        edgeItems.forEach(item => railDrop.appendChild(magicItemEl(item)));
    } else {
        edgeItems.slice(0, nOpen).forEach(item => railDrop.appendChild(magicItemEl(item)));
        const rest = edgeItems.slice(nOpen);
        const pile = magicEl('div', 'mg-pile' + (rest.length > 2 ? ' deep' : ''));
        pile.appendChild(magicItemEl(rest[0], { pile: true }));
        pile.appendChild(magicEl('span', 'mg-pile-n', '+' + (rest.length - 1) + ' below · backlog order'));
        railDrop.appendChild(pile);
    }
    rail.appendChild(railDrop);

    const scale = magicEl('section', 'mg-scale');
    scale.setAttribute('aria-label', 'Scale');
    scale.style.setProperty('--n', String(Math.max(1, values.length)));
    values.forEach(card => scale.appendChild(magicBucketEl(card, false, byBucket.get(card.key))));

    const info = magicEl('p', 'mg-info');
    info.id = 'magic_info';
    info.hidden = !values.some(card => card.heading || card.info);
    info.textContent = 'Point at a card to read what it means.';

    const ctrl = magicEl('section', 'mg-controls');
    ctrl.hidden = controls.length === 0;
    ctrl.appendChild(magicEl('h2', 'mg-sl', 'can’t estimate yet'));
    const ctrlRow = magicEl('div', 'mg-ctrl-row');
    controls.forEach(card => ctrlRow.appendChild(magicBucketEl(card, true, byBucket.get(card.key))));
    ctrl.appendChild(ctrlRow);

    const wrap = magicEl('div', 'mg-scale-wrap');
    wrap.append(scale, info, ctrl);
    const field = magicEl('div', 'mg-field');
    field.append(rail, wrap);
    const live = magicEl('div', 'sr-only');
    live.id = 'magic_live';
    live.setAttribute('aria-live', 'polite');
    const oldLive = document.getElementById('magic_live');
    if (oldLive !== null) live.textContent = oldLive.textContent;

    root.replaceChildren(banner, field, live);
    root.classList.toggle('mg-observer', !isPlayer);
    document.documentElement.classList.toggle('mg-picking', gMagic.pick !== null);
    magicFitScale();
    const target = gMagic.drag !== null && gMagic.drag.on ? gMagic.drag.target : gMagic.pick !== null ? gMagic.pick.target : undefined;
    magicShowTarget(target);
    scrolls.forEach(([key, top]) => {
        const el = root.querySelector('[data-mg-bucket="' + CSS.escape(key) + '"] .mg-drop');
        if (el !== null) el.scrollTop = top;
    });
    if (focusedId !== null) {
        const el = root.querySelector('.mg-item[data-id="' + focusedId + '"]');
        if (el !== null) el.focus({ preventScroll: true });
    }
    renderMagicSide(byBucket, values);
}

/* the scale: as many columns as fit (about 96 px each), the rows share the height; a full bucket gets compact */
function magicFitScale() {
    const scale = document.querySelector('#magic .mg-scale');
    if (scale === null) return;
    const n = scale.children.length;
    const width = scale.clientWidth;
    if (width > 0 && n > 0) {
        const maxCols = Math.max(1, Math.floor((width + 8) / (96 + 8)));
        const rows = Math.ceil(n / maxCols);
        scale.style.setProperty('--cols', String(Math.ceil(n / rows)));
    }
    document.querySelectorAll('#magic .mg-bucket').forEach(bucket => {
        const drop = bucket.querySelector('.mg-drop');
        bucket.classList.remove('crowded', 'scrolls');
        if (drop.scrollHeight > drop.clientHeight + 2) bucket.classList.add('crowded');
        if (drop.scrollHeight > drop.clientHeight + 2) bucket.classList.add('scrolls');
    });
}

function magicShowTarget(key) {
    document.querySelectorAll('#magic [data-mg-bucket]').forEach(el => {
        el.classList.toggle('target', key !== undefined && el.dataset.mgBucket === key);
    });
}

/* the column: progress, "needs a talk", Finish round, the results of the last own finish */
function renderMagicSide(byBucket, values) {
    const side = document.getElementById('magic_side');
    if (side === null) return;
    const total = gMagic.items.length;
    const atEdge = byBucket.get(MAGIC_EDGE).length;
    const placed = total - atEdge;
    const kids = [];

    const head = magicEl('div', 'mg-sec');
    head.append(magicEl('span', 'mg-mode-tag', '✦ magic estimation'),
        magicEl('p', 'mg-side-p', 'Everyone sorts the items onto the scale at the same time. The value of the bucket becomes the estimate.'));
    kids.push(head);

    const prog = magicEl('div', 'mg-prog');
    const row = magicEl('div', 'mg-row');
    row.append(magicEl('span', null, placed + '/' + total + ' on the scale'),
        magicEl('span', 'mg-muted', atEdge ? atEdge + ' at the edge' : 'all placed'));
    const bar = magicEl('div', 'mg-bar');
    const fill = magicEl('i');
    fill.style.width = (total ? Math.round(placed / total * 100) : 0) + '%';
    bar.appendChild(fill);
    prog.append(row, bar);
    kids.push(prog);

    const talk = gMagic.items.filter(item => {
        const place = magicPlace(item.id);
        return place !== null && place.locked;
    });
    if (talk.length) {
        const sec = magicEl('div', 'mg-sec');
        sec.appendChild(magicEl('h2', 'mg-sl', 'needs a talk'));
        const list = magicEl('ul', 'mg-list');
        talk.forEach(item => {
            const li = magicEl('li', 'maxed');
            li.append(magicEl('span', 'mg-key', magicKeyOf(item)), magicEl('span', 'mg-h', item.heading));
            list.appendChild(li);
        });
        sec.append(list, magicEl('p', 'mg-side-p mg-small', 'Locked until the round ends. They keep the value of their bucket and the mark – talk about them afterwards.'));
        kids.push(sec);
    }

    const finish = magicEl('button', 'btn primary mg-finish-btn', 'Finish round');
    finish.type = 'button';
    finish.id = 'magic_finish_btn';
    finish.addEventListener('click', openMagicFinish);
    const dock = magicEl('div', 'mg-dock');
    dock.append(finish, magicEl('small', null, 'Each item gets the value of its bucket. Items at the edge stay open.'));
    kids.push(dock);

    if (gMagic.results !== null) kids.push(magicResultsEl());
    side.replaceChildren(...kids);
}

function magicResultsEl() {
    const sec = magicEl('div', 'mg-sec mg-results');
    sec.id = 'magic_results';
    const head = magicEl('div', 'mg-row');
    head.appendChild(magicEl('h2', 'mg-sl', gMagic.results.write ? 'last round · written to Topics' : 'last round · not written'));
    const close = magicEl('button', 'icon-btn mg-results-x');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close the results');
    close.appendChild(magicIcon('x'));
    close.addEventListener('click', () => {
        gMagic.results = null;
        renderMagic();
    });
    head.appendChild(close);
    sec.appendChild(head);
    const list = magicEl('ul', 'mg-list');
    gMagic.results.list.forEach(entry => {
        const li = magicEl('li', entry.needs_talk ? 'maxed' : '');
        li.append(magicEl('span', 'mg-key', String(entry.key ?? '')), magicEl('span', 'mg-h', String(entry.title ?? '')));
        if (entry.needs_talk) {
            const lock = magicEl('span', 'mg-talk');
            lock.title = 'needs a talk';
            lock.appendChild(magicIcon('lock'));
            li.appendChild(lock);
        }
        const cardKey = entry.card_key ?? entry.value; // card_key from magic_finish.php (value is the shown text)
        const card = cardKey ? cardByKey(cardKey) : undefined;
        const value = magicEl('span', 'mg-r' + (card === undefined ? ' open' : ''));
        if (card !== undefined) value.append('→ ', magicMiniValue(card));
        else value.textContent = 'open';
        li.appendChild(value);
        list.appendChild(li);
    });
    if (gMagic.results.list.length === 0) list.appendChild(magicEl('li', 'mg-muted', 'No items were on the scale.'));
    sec.appendChild(list);
    return sec;
}

function magicMiniValue(card) {
    const span = magicEl('span', 'mg-val');
    span.appendChild(cardSmall(card, !card.heading));
    if (card.heading) span.append(' ' + card.heading);
    return span;
}

function magicAnnounce(text) {
    const live = document.getElementById('magic_live');
    if (live !== null) live.textContent = text;
}

/* ---------------------------------------------------------------- moving items */

function magicUrl(script, id, extra = '') {
    return './api/' + script + '?' + magicTeamParam() + '&item=' + encodeURIComponent(String(id)) + extra;
}

/* hold the item on the server: resolves true, or false (busy / locked / no connection; says why) */
function magicGrab(id) {
    return fetchWrite(magicUrl('magic_grab.php', id)).then(response => {
        if (response.ok) return true;
        return response.json().catch(() => ({})).then(body => {
            magicDenied(id, body !== null && typeof body === 'object' ? body.error : '');
            return false;
        });
    }, () => {
        showToast('No connection – the item was not moved.', 3000, 'error');
        return false;
    });
}

function magicDenied(id, error) {
    const item = magicItem(id);
    const key = item !== null ? magicKeyOf(item) : 'This item';
    if (error === 'item_locked') showToast(key + ' stays where it is until the round ends – talk about it afterwards.', 3200);
    else if (error === 'item_busy') showToast('Someone else is moving ' + key + ' right now.', 3200);
    else showToast(key + ' could not be moved. Try again.', 3200, 'error');
    updateDao(false); // show who holds it
}

function magicStartRenew(id) {
    clearInterval(gMagic.renew);
    gMagic.renew = setInterval(() => {
        const holding = (gMagic.drag !== null && gMagic.drag.on && gMagic.drag.id === id) || (gMagic.pick !== null && gMagic.pick.id === id);
        if (!holding) {
            clearInterval(gMagic.renew);
            gMagic.renew = null;
            return;
        }
        if (document.hidden) return; // a hidden page renews nothing (visibilitychange lets the item go)
        fetchWrite(magicUrl('magic_grab.php', id)).catch(() => { /* the next try, or the hold runs out */ });
    }, MAGIC_RENEW_MS);
}

function magicStopRenew() {
    clearInterval(gMagic.renew);
    gMagic.renew = null;
}

/* a pick that waits: after gMagicPickIdleMs without a key or click it lets the item go, so nobody blocks it */
function magicPickActive() {
    clearTimeout(gMagic.pickIdle);
    if (gMagic.pick === null) {
        gMagic.pickIdle = null;
        return;
    }
    const id = gMagic.pick.id;
    gMagic.pickIdle = setTimeout(() => {
        gMagic.pickIdle = null;
        if (gMagic.pick === null || gMagic.pick.id !== id) return;
        const item = magicItem(id);
        magicCancelAll();
        const text = (item !== null ? magicKeyOf(item) : 'The item') + ' was put back – nothing happened for a while.';
        magicAnnounce(text);
        showToast(text, 3200);
    }, gMagicPickIdleMs);
}

/* put the item into a bucket (MAGIC_EDGE: back to the edge) once the hold is there; shown at once */
function magicDrop(id, grab, bucket) {
    magicStopRenew();
    if (bucket === undefined || bucket === magicWhere(id)) { // no move: let it go
        magicRelease(id, grab);
        return;
    }
    const entry = { bucket, seq: ++gMagic.pendingSeq, done: false };
    gMagic.pending.set(id, entry);
    const item = magicItem(id);
    magicAnnounce((item !== null ? magicKeyOf(item) : 'The item') + ' put on ' + magicBucketLabel(bucket) + '.');
    renderMagic();
    grab.then(ok => {
        if (!ok) {
            if (gMagic.pending.get(id) === entry) gMagic.pending.delete(id);
            renderMagic();
            return;
        }
        apiWrite(magicUrl('magic_drop.php', id, '&bucket=' + encodeURIComponent(bucket))).then(response => {
            if (gMagic.pending.get(id) !== entry) return;
            if (response !== null && response.ok) {
                entry.seq = ++gMagic.pendingSeq; // stays until a state asked for after this answer
                entry.done = true;
                return;
            }
            gMagic.pending.delete(id);
            if (response !== null && response.status === 409) {
                response.json().catch(() => ({})).then(body => magicDenied(id, body ? body.error : ''));
            } else {
                showToast('The item was not moved. Try again.', 3000, 'error');
            }
            renderMagic();
        });
    });
}

function magicRelease(id, grab) {
    magicStopRenew();
    if (grab === null) return;
    grab.then(ok => {
        if (ok) apiWrite(magicUrl('magic_release.php', id));
    });
}

/* stop moving (Escape, the mode or the role changed): let the item go */
function magicCancelAll() {
    if (gMagic.drag !== null) {
        const drag = gMagic.drag;
        gMagic.drag = null;
        if (drag.ghost) drag.ghost.remove();
        if (drag.on) magicRelease(drag.id, drag.grab);
    }
    if (gMagic.pick !== null) {
        const pick = gMagic.pick;
        gMagic.pick = null;
        magicRelease(pick.id, pick.grab);
    }
    magicStopRenew();
    clearTimeout(gMagic.pickIdle);
    gMagic.pickIdle = null;
    document.documentElement.classList.remove('mg-picking');
    renderMagic();
}

/* pick an item by click or key (Enter): it waits for a bucket */
function magicTogglePick(id) {
    if (gMagic.pick !== null && gMagic.pick.id === id) {
        magicCancelAll();
        magicAnnounce('Cancelled.');
        return;
    }
    if (gMagic.pick !== null) magicCancelAll();
    const why = magicWhyNot(id);
    if (why !== '') {
        showToast(why, 3200);
        return;
    }
    gMagic.pick = { id, grab: magicGrab(id), target: magicWhere(id) };
    magicStartRenew(id);
    magicPickActive();
    gMagic.pick.grab.then(ok => {
        if (!ok && gMagic.pick !== null && gMagic.pick.id === id) {
            gMagic.pick = null;
            magicStopRenew();
            document.documentElement.classList.remove('mg-picking');
            renderMagic();
        }
    });
    const item = magicItem(id);
    magicAnnounce((item !== null ? magicKeyOf(item) : 'Item') + ' picked. Arrow keys choose a bucket, Enter puts it there, Escape cancels.');
    renderMagic();
}

function magicPutPicked(bucket) {
    const pick = gMagic.pick;
    if (pick === null) return;
    gMagic.pick = null;
    magicPickActive(); // no pick: the timer stops
    document.documentElement.classList.remove('mg-picking');
    magicDrop(pick.id, pick.grab, bucket);
    renderMagic();
}

function magicMovePickTarget(step) {
    const pick = gMagic.pick;
    if (pick === null) return;
    const order = magicOrder();
    let i = order.indexOf(pick.target);
    if (i < 0) i = 0;
    i = Math.max(0, Math.min(order.length - 1, i + step));
    pick.target = order[i];
    magicPickActive();
    magicShowTarget(pick.target);
    magicAnnounce(magicBucketLabel(pick.target));
}

function magicBucketAt(x, y) {
    const el = document.elementFromPoint(x, y);
    const bucket = el instanceof Element ? el.closest('#magic [data-mg-bucket]') : null;
    return bucket === null ? undefined : bucket.dataset.mgBucket;
}

function magicOnPointerDown(event) {
    if (!gMagic.on || event.button !== 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target === null) return;
    const itemEl = target.closest('#magic .mg-item');
    if (itemEl === null) {
        // picked: a press on a bucket (not on an item) puts it there
        const bucket = target.closest('#magic [data-mg-bucket]');
        if (bucket !== null && gMagic.pick !== null) {
            event.preventDefault();
            magicPutPicked(bucket.dataset.mgBucket);
        }
        return;
    }
    if (event.pointerType === 'touch') return; // B-169 step 4: touch dragging; a tap picks (click)
    const id = Number(itemEl.dataset.id);
    event.preventDefault(); // no text selection
    itemEl.focus({ preventScroll: true });
    const rect = itemEl.getBoundingClientRect();
    gMagic.drag = { id, x: event.clientX, y: event.clientY, dx: event.clientX - rect.left, dy: event.clientY - rect.top,
        w: rect.width, on: false, ghost: null, target: undefined, grab: null, pointerId: event.pointerId };
}

function magicOnPointerMove(event) {
    const drag = gMagic.drag;
    if (drag === null || event.pointerId !== drag.pointerId) return;
    if (!drag.on) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < MAGIC_DRAG_PX) return;
        const why = magicWhyNot(drag.id);
        if (why !== '') {
            gMagic.drag = null;
            showToast(why, 3200);
            return;
        }
        if (gMagic.pick !== null) magicCancelAll();
        drag.on = true;
        drag.grab = magicGrab(drag.id);
        magicStartRenew(drag.id);
        const source = document.querySelector('#magic .mg-item[data-id="' + drag.id + '"]');
        const ghost = magicEl('div', 'mg-flyer');
        ghost.setAttribute('aria-hidden', 'true');
        if (source !== null) {
            const copy = source.cloneNode(true);
            copy.removeAttribute('tabindex');
            copy.removeAttribute('role');
            copy.classList.remove('picked');
            ghost.appendChild(copy);
            source.classList.add('lifted');
        }
        ghost.style.width = drag.w + 'px';
        document.body.appendChild(ghost);
        drag.ghost = ghost;
        drag.grab.then(ok => {
            if (ok || gMagic.drag !== drag) return;
            gMagic.drag = null; // denied while still dragging: it goes back
            ghost.remove();
            magicStopRenew();
            renderMagic();
        });
    }
    drag.ghost.style.transform = 'translate(' + (event.clientX - drag.dx) + 'px, ' + (event.clientY - drag.dy) + 'px) rotate(-1.5deg)';
    const key = magicBucketAt(event.clientX, event.clientY);
    if (key !== drag.target) {
        drag.target = key;
        magicShowTarget(key);
    }
}

function magicOnPointerUp(event) {
    const drag = gMagic.drag;
    if (drag === null || event.pointerId !== drag.pointerId) return;
    gMagic.drag = null;
    if (!drag.on) { // a click: pick it (or put it back down)
        magicTogglePick(drag.id);
        return;
    }
    drag.ghost.remove();
    magicShowTarget(undefined);
    const key = event.type === 'pointercancel' ? undefined : magicBucketAt(event.clientX, event.clientY);
    magicDrop(drag.id, drag.grab, key);
    renderMagic();
}

function magicOnKeyDown(event) {
    if (!gMagic.on) return;
    const target = event.target instanceof Element ? event.target : null;
    if (event.key === 'Escape' && (gMagic.pick !== null || gMagic.drag !== null)) {
        event.preventDefault();
        event.stopPropagation(); // not presenter mode, not the column overlay
        magicCancelAll();
        magicAnnounce('Cancelled.');
        return;
    }
    const itemEl = target !== null ? target.closest('#magic .mg-item') : null;
    if (itemEl === null) return;
    const id = Number(itemEl.dataset.id);
    if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (gMagic.pick !== null && gMagic.pick.id === id) magicPutPicked(gMagic.pick.target);
        else magicTogglePick(id);
    } else if (gMagic.pick !== null && gMagic.pick.id === id && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault();
        magicMovePickTarget(event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1);
    }
}

/* the info line under the scale: the full text of the card under the pointer or the focus */
function magicShowInfo(event) {
    const line = document.getElementById('magic_info');
    if (line === null || line.hidden) return;
    const target = event.target instanceof Element ? event.target : null;
    let source = target !== null ? target.closest('#magic [data-info]') : null;
    if (source === null && target !== null && event.type === 'focusin') {
        const bucket = target.closest('#magic .mg-bucket');
        source = bucket !== null ? bucket.querySelector('[data-info]') : null;
    }
    if (source !== null) line.textContent = source.dataset.info;
}

/* ---------------------------------------------------------------- finish the round */

function openMagicFinish() {
    if (gMagic.pick !== null || gMagic.drag !== null) magicCancelAll();
    const dialog = document.getElementById('magic_finish');
    if (dialog === null) return;
    if (!dialog.open) dialog.showModal();
}

function magicFinish(write) {
    const dialog = document.getElementById('magic_finish');
    if (dialog !== null && dialog.open) dialog.close();
    apiWrite('./api/magic_finish.php?' + magicTeamParam() + '&write=' + (write ? '1' : '0')).then(response => {
        if (response === null || !response.ok) {
            showToast('The round was not finished. Try again.', 3000, 'error');
            return;
        }
        response.json().catch(() => null).then(body => {
            const list = body !== null && typeof body === 'object' && Array.isArray(body.written) ? body.written : [];
            gMagic.results = { write, list };
            gMagic.pending.clear();
            renderMagic();
            const panel = document.getElementById('magic_results');
            if (panel !== null) panel.scrollIntoView({ block: 'nearest' });
        });
    });
}

document.addEventListener('DOMContentLoaded', () => {
    const root = document.getElementById('magic');
    if (root !== null) {
        root.addEventListener('pointerdown', magicOnPointerDown);
        root.addEventListener('keydown', magicOnKeyDown);
        root.addEventListener('pointerover', magicShowInfo);
        root.addEventListener('focusin', magicShowInfo);
        root.addEventListener('click', event => {
            // touch: a tap picks an item (no dragging yet, step 4), a tap on a bucket puts it there
            if (!(event.target instanceof Element) || event.pointerType !== 'touch') return;
            const itemEl = event.target.closest('#magic .mg-item');
            if (itemEl !== null) magicTogglePick(Number(itemEl.dataset.id));
        });
    }
    document.addEventListener('pointermove', magicOnPointerMove);
    document.addEventListener('pointerup', magicOnPointerUp);
    document.addEventListener('pointercancel', magicOnPointerUp);
    // Escape while moving: before the other Escape handlers (presenter mode, column overlay)
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && gMagic.on && (gMagic.pick !== null || gMagic.drag !== null)) magicOnKeyDown(event);
    }, true);
    window.addEventListener('resize', () => { if (gMagic.on) magicFitScale(); });
    // the page goes to the background: a pick or a drag lets the item go (no hold renewed from a hidden page)
    document.addEventListener('visibilitychange', () => {
        if (document.hidden && (gMagic.pick !== null || gMagic.drag !== null)) magicCancelAll();
    });
    const dialog = document.getElementById('magic_finish');
    if (dialog !== null) {
        dialog.querySelectorAll('[data-write]').forEach(button => {
            button.addEventListener('click', () => magicFinish(button.dataset.write === '1'));
        });
        const cancel = dialog.querySelector('[data-cancel]');
        if (cancel !== null) cancel.addEventListener('click', () => dialog.close());
    }
});
