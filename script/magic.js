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
 *   magic_new_round.php t, close=1|0  (round model of 2026-12-02: every drop writes the value into the item) a new
 *                                     round: strokes and "needs a talk" go; close=1 closes the items with a clear
 *                                     estimate (value bucket, not "needs a talk") -> {ok, closed}
 * A drop shows at once (pending) and stays until a state newer than the drop came in; on 409 it goes back.
 * Step 4: the scale in one row (narrower buckets down to about 116 px, then it scrolls sideways: arrows with the number
 * of buckets beyond, auto-scroll while dragging at its ends; (default view columns since 2026-12-02, lanes (V5) by the switch, per person in localStorage);
 * phones: a list), touch dragging at the grip, the meeples of the people instead of the cards (reactions and the nudge
 * aim at them; anonymous mode: grey meeples without names, no order that tells who is who), the results of the last
 * round for everybody (magic_state.php last_result).
 * Not yet (later steps): live movement of the others, the Game tab, presenter.
 * Output of user data (item keys and titles, names) only via textContent. A classic defer script before script.js:
 * on the top level it reads nothing of other files. */

const MAGIC_RENEW_MS = 5000;     // the hold lasts 15 s on the server; renewed while the item is moved
const MAGIC_DRAG_PX = 5;         // the pointer moves this far before a press becomes a drag
const MAGIC_EDGE = '';           // the edge as a bucket key (magic_drop.php: bucket empty)
// a pick (click / keys) that waits this long without a key or click lets the item go; let, so a test can shorten it
let gMagicPickIdleMs = 30000;
// B-169 (Andreas): the view per person (this browser): 'columns' (default since 2026-12-02: the row of V4, scrolling
// sideways) | 'lanes' (V5: one lane per value, top to bottom). The old zoom (MAGIC_ZOOM, "Fit all") is gone and ignored.
const MAGIC_VIEW_KEY = 'MAGIC_VIEW';
// B-171: the page that explains Magic Estimation (German: only for readers of German, readerReads() in script_deck.js)
const MAGIC_HOWTO = { url: 'https://www.komplexitaeter.de/methode/magic-estimation/', label: 'How Magic Estimation works', lang: 'de' };
const MAGIC_AUTO_EDGE_PX = 56;           // dragging this close to the end of a row (or the table) scrolls it
const MAGIC_AUTO_STEP_PX = 12;
const MAGIC_NARROW = window.matchMedia('(max-width: 799.98px)'); // phones: the scale is a list

function magicStoredView() {
    try {
        return localStorage.getItem(MAGIC_VIEW_KEY) === 'lanes' ? 'lanes' : 'columns';
    } catch (e) {
        return 'columns';
    }
}

function magicLanes() {
    return gMagic.view === 'lanes' && !MAGIC_NARROW.matches;
}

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
    keyboard: false,     // the last input on the table was a key (focus after a rebuild: only then, else no focus ring)
    renderKey: '',       // what the table shows now (renderMagic builds it again only when this changes)
    rowsKey: null,       // deck and view the rows were laid out for: another one starts them at the start
    hsFrame: 0,          // requestAnimationFrame of the pending magicUpdateHs (one per frame while scrolling)
    view: magicStoredView(),
    vsFrame: 0,          // requestAnimationFrame of the pending magicUpdateVs
    auto: null,          // auto-scroll while dragging: {timer, x, y}
    tap: null,           // a touch on the table that may become a tap: {id, bucket, x, y, pointerId, at}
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

/* ---------------------------------------------------------------- the game in "Board settings" (tab "Game") */

/* the tab "Game" (Andreas): on top Poker | Magic Estimation, below only the options of that game - poker:
 * names on revealed cards, sort order, average and median, changed cards; magic: the names at the meeples (the same
 * stored setting) and the strokes per item. */
function updateGameConfig(json) {
    const magic = json.game_mode === 'magic';
    checkRadio('cet_game', magic ? 'magic' : 'poker');
    const hint = document.getElementById('cet_game_hint');
    const text = magic ? 'To estimate many items in one go.'
        : 'Everyone plays a card, the cards are revealed together.';
    if (hint !== null && hint.textContent !== text) hint.textContent = text;
    // the article link explains Magic Estimation: only while that game is chosen (under the Poker text it read as Poker's)
    const howto = document.getElementById('game_howto');
    if (howto !== null && howto.hidden !== !magic) howto.hidden = !magic;
    ['cet_order_by', 'cet_dark_side', 'cet_show_card_changes'].forEach(id => {
        const el = document.getElementById(id);
        if (el !== null && el.hidden !== magic) el.hidden = magic;
    });
    const strokes = document.getElementById('cet_strokes');
    if (strokes !== null && strokes.hidden !== !magic) strokes.hidden = !magic;
    const limit = json.magic_stroke_limit;
    const preset = limit === null || limit === undefined ? '' : limit === 3 || limit === 5 ? String(limit) : null;
    // an own number: no preset checked, the field "Other:" shows it marked (like the timebox)
    if (preset !== null) checkRadio('cet_strokes', preset);
    else document.querySelectorAll('input[name="cet_strokes"]').forEach(radio => { radio.checked = false; });
    syncStrokeField(false);
    const label = document.getElementById('cet_anonymous_label');
    const name = magic ? 'Anonymous' : 'Names on revealed cards';
    if (label !== null && label.textContent !== name) label.textContent = name;
    // the same stored setting, in the words of each game (Andreas): 0 = names shown, 1 = anonymous
    [['0', 'Show names', 'Show names'], ['1', 'Hide names', 'Anonymous']].forEach(([value, magicText, pokerText]) => {
        const span = document.querySelector('input[name="cet_anonymous"][value="' + value + '"] + span');
        const want = magic ? magicText : pokerText;
        if (span !== null && span.textContent !== want) span.textContent = want;
    });
    if (magic) { // no cards in magic estimation: the setting applies at once, no "with the next round"
        const pending = document.getElementById('cet_anonymous_hint');
        if (pending !== null) pending.classList.add('display_none');
    }
}

/* the game of the team. The switch does not move on the click: it follows the board state after the write (no flicker
 * on a failure). Never refused (round model of 2026-12-02: every drop wrote its value, nothing gets lost) */
function changeGameMode(mode) {
    const game = mode === 'magic' ? 'magic' : 'poker';
    const current = gLastJson !== null && gLastJson.game_mode === 'magic' ? 'magic' : 'poker';
    checkRadio('cet_game', current); // back at once, before the next frame: the board state switches it
    if (game === current) return;
    apiWrite('./api/update_team.php?t=' + encodeURIComponent(t) + '&game_mode=' + game).then(response => {
        if (response !== null && response.ok) return;
        checkRadio('cet_game', gLastJson !== null && gLastJson.game_mode === 'magic' ? 'magic' : 'poker');
        showToast('Not saved \u2013 please try again', 3000, 'error');
    });
}

/* the strokes per item at which an item stops ('' = no limit, '3', '5'; an own number comes from the field "Other:") */
function changeStrokeLimit(value) {
    const limit = value === '' ? '' : String(Number(value));
    settingWrite('./api/update_team.php?t=' + encodeURIComponent(t) + '&magic_stroke_limit=' + encodeURIComponent(limit));
}

/* the field "Other:" follows the saved limit: an own number (not 3 or 5) stands in it, marked; else it is empty.
 * While typing it is left alone, unless force (Escape, leaving the field) */
function syncStrokeField(force) {
    const field = document.getElementById('cet_strokes_n');
    const row = document.getElementById('cet_strokes_other');
    if (field === null || row === null) return;
    const limit = gLastJson !== null ? gLastJson.magic_stroke_limit : null;
    const own = Number.isInteger(limit) && limit !== 3 && limit !== 5;
    if (row.dataset.set !== String(own)) row.dataset.set = String(own);
    if (!force && document.activeElement === field) return;
    const want = own ? String(limit) : '';
    if (field.value !== want) field.value = want;
}

/* the own number: saved on Enter or when the field is left, 1..99; anything else (also empty) shows the saved state again */
function saveStrokeNumber() {
    const field = document.getElementById('cet_strokes_n');
    if (field === null) return;
    const value = field.value.trim();
    const n = Number(value);
    if (value === '' || !Number.isInteger(n) || n < 1 || n > 99) {
        syncStrokeField(true);
        return;
    }
    if (gLastJson !== null && gLastJson.magic_stroke_limit === n) return;
    settingWrite('./api/update_team.php?t=' + encodeURIComponent(t) + '&magic_stroke_limit=' + n);
}

/* ---------------------------------------------------------------- the data */

/* from updateDom() in script.js (after setTeamDeck: the buckets follow the deck) */
function updateMagic(json) {
    const on = json.game_mode === 'magic';
    updateGameConfig(json);
    const changed = on !== gMagic.on;
    gMagic.on = on;
    document.documentElement.classList.toggle('pk-magic', on);
    const table = document.getElementById('magic');
    if (table !== null) table.hidden = !on;
    magicPlaceTimer(on);
    if (!on) {
        magicGhostsClear();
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
        renderMagicPeople(json);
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

/* who else holds the item: '' nobody. The state says so after a pull; the drag messages of poker-msg (live movement,
 * step 5) say it at once - a grab does not notify the others (Andreas, staging: the original stayed fully visible) */
function magicHeldByOther(id) {
    if (gMagic.pending.has(id)) return '';
    const place = magicPlace(id);
    if (place !== null && place.held && !place.held_by_me) return magicHolderName(place);
    const own = (gMagic.pick !== null && gMagic.pick.id === id) || (gMagic.drag !== null && gMagic.drag.on && gMagic.drag.id === id);
    const live = gMagicGhosts.get(id);
    return live !== undefined && !own ? live.name : '';
}

/* the item on the table shows who holds it, without building the table again (a drag message, its end) */
function magicMarkHeld(id) {
    const el = document.querySelector('#magic .mg-item[data-id="' + id + '"]');
    if (el === null) return;
    const holder = magicHeldByOther(id);
    el.classList.toggle('ghosted', holder !== '');
    if (holder !== '') el.dataset.by = holder + '…';
    else delete el.dataset.by;
}

/* may I take it? '' yes, else why not (a short sentence) */
function magicWhyNot(id) {
    const item = magicItem(id);
    const key = item !== null ? magicKeyOf(item) : '';
    if (!magicIsPlayer()) return 'You are observing – only players move items.';
    const place = magicPlace(id);
    if (place !== null && place.locked) return key + ' stays where it is until the round ends – talk about it afterwards.';
    const holder = magicHeldByOther(id);
    if (holder !== '') return holder + ' is moving ' + key + ' right now.';
    return '';
}

/* ---------------------------------------------------------------- render */

function magicTally(n, near) {
    const ns = 'http://www.w3.org/2000/svg';
    // more than two bundles (no limit set, Andreas): one bundle, "×" its multiple and the single strokes after it
    // (13 = 卌×2 |||), the row never overflows
    const many = n > 10;
    const groups = many ? 1 : Math.ceil(n / 5);
    const label = many ? '\u00d7' + Math.floor(n / 5) : '';
    const rest = many ? n % 5 : 0;
    const restX = 16 + label.length * 6 + 3;
    const w = many ? restX + (rest > 0 ? rest * 3 : -3) : groups * 15 - 3;
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'mg-tally' + (near ? ' near' : ''));
    svg.setAttribute('viewBox', '0 0 ' + w + ' 11');
    svg.setAttribute('width', String(w));
    svg.setAttribute('height', '11');
    svg.setAttribute('aria-hidden', 'true');
    for (let g = 0; g < groups; g++) {
        const x0 = g * 15 + 1.5;
        const m = many ? 5 : Math.min(5, n - g * 5);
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
    if (many) {
        const text = document.createElementNS(ns, 'text');
        text.setAttribute('x', '16');
        text.setAttribute('y', '10');
        text.textContent = label;
        svg.appendChild(text);
        for (let i = 0; i < rest; i++) {
            const p = document.createElementNS(ns, 'path');
            p.setAttribute('d', 'M' + (restX + i * 3) + ' 1v9');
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
    const holder = magicHeldByOther(id);
    const heldByOther = holder !== '';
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
        el.dataset.by = holder + '…';
    }
    if (gMagic.pick !== null && gMagic.pick.id === id) el.classList.add('picked');
    if (gMagic.drag !== null && gMagic.drag.on && gMagic.drag.id === id) el.classList.add('lifted');
    el.title = key + ' ' + item.heading;
    el.setAttribute('aria-label', key + ' ' + item.heading + ', ' + (at === MAGIC_EDGE ? 'not estimated' : 'in bucket '
        + magicBucketLabel(at)) + (strokes ? ', moved ' + strokes + (strokes === 1 ? ' time' : ' times') : '')
        + (locked ? ', needs a talk' : '') + (heldByOther ? ', ' + holder + ' is moving it' : ''));

    const head = magicEl('div', 'mg-k');
    const grip = magicEl('span', 'mg-grip'); // touch: dragging starts here, the rest of the item scrolls the page
    grip.setAttribute('aria-hidden', 'true');
    // the key in two parts: very narrow buckets show only the number part (Delia, step 4 polish)
    const keyEl = magicEl('span', 'mg-key');
    const split = /^(.*?)(\d+)$/.exec(key);
    if (split !== null && split[1] !== '') keyEl.append(magicEl('span', 'mg-kp', split[1]), magicEl('span', 'mg-kn', split[2]));
    else keyEl.textContent = key;
    head.append(grip, keyEl);
    if (strokes > 0) head.appendChild(magicTally(strokes, limit !== null && strokes === limit - 1));
    // at the edge with a value the deck does not have (Andreas): the item keeps it, a small muted tag shows it
    const old = at === MAGIC_EDGE ? magicOldValue(item, place) : undefined;
    if (old !== undefined) {
        const tag = magicEl('span', 'mg-old');
        tag.title = 'Earlier estimate: ' + cardAriaLabel(old, false) + ' (not in this card set)';
        tag.appendChild(cardSmall(old, true));
        head.appendChild(tag);
        el.setAttribute('aria-label', el.getAttribute('aria-label') + ', earlier estimate ' + cardAriaLabel(old, false));
    }
    el.appendChild(head);
    el.appendChild(magicEl('div', 'mg-t', item.heading));
    if (locked) {
        const need = magicEl('div', 'mg-need');
        need.append(magicIcon('lock'), ' needs a talk');
        el.appendChild(need);
    }
    return el;
}

/* no open items (Andreas: "Add items in Topics" nobody understands): a button that opens the item form directly,
 * like "+ Add item" below the note (the menu opens through data-open, the form after it) */
function magicEmptyAdd() {
    const box = magicEl('div', 'mg-empty');
    box.appendChild(magicEl('span', null, 'No items yet.'));
    const add = magicEl('button', 'ti-add mg-empty-add');
    add.type = 'button';
    add.dataset.open = 'topic';
    add.append(magicIcon('plus'), 'Add item');
    add.addEventListener('click', () => requestAnimationFrame(() => {
        showMenuTab(document.getElementById('topic_box'), 'open');
        openTopicEditor('new');
    }));
    box.appendChild(add);
    return box;
}

/* the value an item keeps that is not on the scale of the current deck (the card, or undefined): the item's value from
 * the magic state (place.value) or its result (get_topics.php result_card_key); a value of the deck puts it into its
 * bucket instead, a control card is no value */
function magicOldValue(item, place) {
    const key = place !== null && typeof place.value === 'string' && place.value !== '' ? place.value : item.result_card_key;
    if (typeof key !== 'string' || key === '') return undefined;
    if (magicBuckets().values.some(card => card.key === key)) return undefined;
    const card = cardByKey(key);
    if (card === undefined || card.controlCard) return undefined;
    return card;
}

/* how many items lie open at the edge; the rest is a stack (only its top item can be taken, backlog order).
 * Large screens: the edge is a strip above the scale that scrolls sideways (like the scale): MAGIC_EDGE_OPEN items to
 * choose from, the stack at its right end keeps a long backlog out of the way (Andreas: take from the top). */
const MAGIC_EDGE_OPEN = 10;
function magicOpenAtEdge() {
    return MAGIC_NARROW.matches ? 4 : MAGIC_EDGE_OPEN;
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
    if (info) bh.title = info; // the full text of the card as a tooltip (no info line, Andreas)
    section.appendChild(bh);
    if (rich) {
        // rich cards: heading and, as far as there is room, the description; the full text as the tooltip
        const bt = magicEl('div', 'mg-bt');
        bt.title = info;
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

/* the parts of #magic that stay (the people) and the part that is built again on every render (#magic_body) */
function magicSkeleton() {
    const root = document.getElementById('magic');
    if (root === null) return null;
    let body = document.getElementById('magic_body');
    if (body === null) {
        const people = magicEl('div', 'observers mg-people');
        people.id = 'magic_people';
        people.setAttribute('role', 'group');
        people.setAttribute('aria-label', 'People at the table');
        const players = magicEl('ul', 'obs-list mg-players');
        const label = magicEl('h2', 'obs-label mg-obs-label', 'observing');
        const observers = magicEl('ul', 'obs-list mg-observers');
        // "// observing" and the observers wrap together (the label never stays alone at the end of a line)
        const watching = magicEl('div', 'mg-obs-group');
        watching.append(label, observers);
        people.append(players, watching);
        // the view of the scale: always at the right end of the row with the meeples, in both views (Andreas)
        const viewSwitch = magicEl('div', 'mg-view');
        viewSwitch.setAttribute('role', 'radiogroup');
        viewSwitch.setAttribute('aria-label', 'View of the scale');
        [['lanes', 'Lanes', 'One lane per value, top to bottom'], ['columns', 'Columns', 'One column per value, side by side']].forEach(([value, text, tip]) => {
            const button = magicEl('button');
            button.type = 'button';
            button.setAttribute('role', 'radio');
            button.setAttribute('aria-checked', String(gMagic.view === value));
            button.setAttribute('aria-label', text);
            button.dataset.mgView = value;
            button.title = tip;
            button.appendChild(magicIcon(value));
            viewSwitch.appendChild(button);
        });
        // "New round" at the right end of the row, above the switch (Andreas); the timer beside it (magicPlaceTimer).
        // Everybody may start it, observers too (like "New round" of poker)
        const newRound = magicEl('button', 'btn mg-new-round');
        newRound.type = 'button';
        newRound.id = 'magic_new_round_btn';
        // the locked items (at the move limit, "needs a talk") as a small badge: New round lets them move again
        const lockBadge = magicEl('span', 'mg-nr-lock');
        lockBadge.hidden = true;
        lockBadge.setAttribute('aria-hidden', 'true');
        lockBadge.append(magicIcon('lock'), magicEl('span', 'mg-nr-lock-n'));
        newRound.append(magicEl('span', 'mg-nr-label', 'New round'), lockBadge);
        newRound.addEventListener('click', () => {
            if (newRound.getAttribute('aria-disabled') !== 'true') openMagicNewRound();
        });
        const round = magicEl('div', 'mg-round');
        round.appendChild(newRound);
        const actions = magicEl('div', 'mg-actions');
        actions.append(round, viewSwitch);
        const top = magicEl('div', 'mg-top');
        top.append(people, actions);
        body = magicEl('div', 'mg-body');
        body.id = 'magic_body';
        root.replaceChildren(top, body);
    }
    return { root, body };
}

function renderMagic() {
    const parts = magicSkeleton();
    if (parts === null || !gMagic.on) return;
    if (gMagic.items === null || gMagic.state === null) return; // first load: nothing half-built
    magicSyncNewRoundBtn();
    // only when something it shows changed: every dao load (pulls, heartbeats, own writes) calls this, and building the
    // table again would replace the elements under the pointer, the focus and a drag for nothing
    const json = gMagic.json || {};
    const key = JSON.stringify([gMagic.state, gMagic.items, [...gMagic.pending].map(([id, e]) => [id, e.bucket]),
        gMagic.pick !== null ? gMagic.pick.id : null, gMagic.drag !== null && gMagic.drag.on ? gMagic.drag.id : null,
        gMagic.view, typeof gDeck === 'object' && gDeck !== null ? gDeck.rev : null, magicIsPlayer(),
        MAGIC_NARROW.matches, json.anonymous_mode,
        (Array.isArray(json.players) ? json.players : []).concat(Array.isArray(json.observers) ? json.observers : []).map(p => [p.mkey, p.name])]);
    if (key === gMagic.renderKey && document.getElementById('magic_body').childElementCount > 0) return;
    gMagic.renderKey = key;
    const { root, body } = parts;
    const focusedId = document.activeElement instanceof HTMLElement && document.activeElement.closest('#magic .mg-item')
        ? Number(document.activeElement.dataset.id) : null;
    const scrolls = Array.from(root.querySelectorAll('[data-mg-bucket] .mg-drop, .mg-rail .mg-drop'))
        .map(el => [el.closest('[data-mg-bucket]').dataset.mgBucket, el.scrollTop]);
    // the rows keep where the user scrolled them - not on the first build, nor after another deck or view: then they
    // start at the left / top (Andreas: the scale opened at "1" with "‹ 2" hidden)
    const rowsKey = JSON.stringify([typeof gDeck === 'object' && gDeck !== null ? gDeck.rev : null, gMagic.view]);
    const keepRows = gMagic.rowsKey === rowsKey;
    gMagic.rowsKey = rowsKey;
    const sideways = keepRows ? Array.from(root.querySelectorAll('.mg-hs-sc')).map(el => [el.dataset.mgRow, el.scrollLeft]) : [];
    const oldWrap = root.querySelector('.mg-scale-wrap');
    const wrapTop = keepRows && oldWrap !== null ? oldWrap.scrollTop : 0;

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

    // no line on top and no column (Andreas: room for the table)
    // the edge: the next items open, the rest a stack (take the top one)
    const edgeIds = byBucket.get(MAGIC_EDGE);
    const rail = magicEl('section', 'mg-rail');
    rail.dataset.mgBucket = MAGIC_EDGE;
    rail.setAttribute('aria-label', 'Not estimated: ' + edgeIds.length + (edgeIds.length === 1 ? ' item' : ' items'));
    rail.appendChild(magicEl('h2', 'mg-sl', 'not estimated · ' + edgeIds.length));
    // lanes: a column on the left; columns: a strip above the scale that scrolls sideways (the columns need the width)
    const railDrop = magicEl('div', 'mg-drop mg-hs-sc');
    railDrop.dataset.mgRow = 'edge';
    const nOpen = magicOpenAtEdge();
    const edgeItems = edgeIds.map(id => magicItem(id));
    if (edgeItems.length === 0) {
        if (gMagic.items.length === 0) railDrop.appendChild(magicEmptyAdd());
        else railDrop.appendChild(magicEl('div', 'mg-empty', 'All items are on the scale.'));
    } else if (edgeItems.length <= nOpen + 1) {
        edgeItems.forEach(item => railDrop.appendChild(magicItemEl(item)));
    } else {
        edgeItems.slice(0, nOpen).forEach(item => railDrop.appendChild(magicItemEl(item)));
        const rest = edgeItems.slice(nOpen);
        const pile = magicEl('div', 'mg-pile' + (rest.length > 2 ? ' deep' : ''));
        pile.appendChild(magicItemEl(rest[0], { pile: true }));
        pile.appendChild(magicEl('span', 'mg-pile-n', '+' + (rest.length - 1) + ' more \u00b7 backlog order'));
        railDrop.appendChild(pile);
    }
    rail.appendChild(magicHs(railDrop, 'items not estimated'));

    // the scale. Lanes: one lane per value, from the smallest on top; the part below the switch scrolls up and down
    // (chips "▾ 3 below", magicUpdateVs). Columns: one row, left to right; it scrolls sideways (arrows, magicUpdateHs)
    const scale = magicEl('section', 'mg-scale mg-hs-sc');
    scale.dataset.mgRow = 'scale';
    scale.setAttribute('aria-label', 'Scale');
    scale.style.setProperty('--n', String(Math.max(1, values.length)));
    values.forEach(card => scale.appendChild(magicBucketEl(card, false, byBucket.get(card.key))));
    root.querySelectorAll('.mg-view [data-mg-view]').forEach(button => { // the switch stays at the meeples (magicSkeleton)
        setAttrIfChanged(button, 'aria-checked', String(gMagic.view === button.dataset.mgView));
    });
    const scaleHs = magicHs(scale, 'scale');

    const ctrl = magicEl('section', 'mg-controls');
    ctrl.hidden = controls.length === 0;
    ctrl.setAttribute('aria-label', 'Can\u2019t estimate yet'); // no heading on the table (Andreas): a line sets it apart
    const ctrlRow = magicEl('div', 'mg-ctrl-row mg-hs-sc');
    ctrlRow.dataset.mgRow = 'ctrl';
    controls.forEach(card => ctrlRow.appendChild(magicBucketEl(card, true, byBucket.get(card.key))));
    ctrl.appendChild(magicHs(ctrlRow, 'control cards'));

    const wrap = magicEl('div', 'mg-scale-wrap');
    wrap.append(scaleHs, ctrl);
    // the part with the scale: the switch, the (lanes: vertically scrolling) scale and the chips with the lanes beyond
    const vs = magicEl('div', 'mg-vs');
    const chips = [[-1, 'top', 'Scroll up'], [1, 'bottom', 'Scroll down']].map(([dir, side, label]) => {
        const chip = magicEl('button', 'mg-vs-more ' + side);
        chip.type = 'button';
        chip.dataset.vdir = String(dir);
        chip.setAttribute('aria-label', label);
        chip.hidden = true;
        return chip;
    });
    vs.append(wrap, ...chips);
    const field = magicEl('div', 'mg-field');
    field.append(rail, vs);
    const live = magicEl('div', 'sr-only');
    live.id = 'magic_live';
    live.setAttribute('aria-live', 'polite');
    const oldLive = document.getElementById('magic_live');
    if (oldLive !== null) live.textContent = oldLive.textContent;

    body.replaceChildren(field, live);
    root.classList.toggle('mg-observer', !isPlayer);
    root.classList.toggle('mg-view-lanes', gMagic.view === 'lanes');
    root.classList.toggle('mg-view-columns', gMagic.view !== 'lanes');
    document.documentElement.classList.toggle('mg-picking', gMagic.pick !== null);
    root.querySelectorAll('.mg-hs-sc').forEach(el => { el.scrollLeft = 0; }); // a browser restoring a position: not here
    sideways.forEach(([row, left]) => {
        const el = root.querySelector('.mg-hs-sc[data-mg-row="' + row + '"]');
        if (el !== null) el.scrollLeft = left;
    });
    root.querySelectorAll('.mg-hs-sc').forEach(el => el.addEventListener('scroll', magicScheduleHs, { passive: true }));
    wrap.scrollTop = wrapTop;
    wrap.addEventListener('scroll', magicScheduleVs, { passive: true });
    magicFitScale();
    const target = gMagic.drag !== null && gMagic.drag.on ? gMagic.drag.target : gMagic.pick !== null ? gMagic.pick.target : undefined;
    magicShowTarget(target);
    scrolls.forEach(([key, top]) => {
        const el = root.querySelector('[data-mg-bucket="' + CSS.escape(key) + '"] .mg-drop');
        if (el !== null) el.scrollTop = top;
    });
    // the focus comes back only for the keys (a move by keys goes on from there); after the mouse or a finger a focus by
    // script would show the ring until the next click (Andreas, staging)
    if (focusedId !== null && gMagic.keyboard) {
        const el = root.querySelector('.mg-item[data-id="' + focusedId + '"]');
        if (el !== null) el.focus({ preventScroll: true });
    }
}

/* a sideways scrolling row with its arrows ("‹ 3": three buckets beyond; a click scrolls on) */
function magicHs(scroller, what) {
    const hs = magicEl('div', 'mg-hs');
    hs.appendChild(scroller);
    [[-1, 'left'], [1, 'right']].forEach(([dir, side]) => {
        const arrow = magicEl('button', 'mg-hs-arrow ' + side);
        arrow.type = 'button';
        arrow.tabIndex = -1; // the keys move through the buckets anyway; the arrows are for the pointer
        arrow.dataset.dir = String(dir);
        arrow.setAttribute('aria-label', 'Scroll the ' + what + ' to the ' + side);
        const chevron = magicEl('span', 'mg-ch', dir < 0 ? '\u2039' : '\u203a');
        const n = magicEl('span', 'mg-hn');
        if (dir < 0) arrow.append(chevron, n); else arrow.append(n, chevron);
        hs.appendChild(arrow);
    });
    return hs;
}

/* while a row scrolls: the arrows at most once per frame (a scroll event comes many times per frame on a trackpad) */
function magicScheduleHs() {
    if (gMagic.hsFrame !== 0) return;
    gMagic.hsFrame = requestAnimationFrame(() => {
        gMagic.hsFrame = 0;
        magicUpdateHs();
    });
}

/* the arrows of the sideways rows: shown while there is more on that side, with the number of buckets beyond.
 * First everything is read, then only what changed is written (no layout in between, nothing while nothing changes) */
function magicUpdateHs() {
    const on = !MAGIC_NARROW.matches;
    const rows = Array.from(document.querySelectorAll('#magic .mg-hs')).map(hs => {
        const sc = hs.querySelector('.mg-hs-sc');
        const left = on && sc.scrollLeft > 2;
        const right = on && sc.scrollLeft + sc.clientWidth < sc.scrollWidth - 2;
        let nLeft = 0;
        let nRight = 0;
        if (left || right) {
            const box = sc.getBoundingClientRect();
            Array.from(sc.children).forEach(b => {
                const r = b.getBoundingClientRect();
                if (r.left < box.left - r.width / 2) nLeft++;
                else if (r.right > box.right + r.width / 2) nRight++;
            });
        }
        return { hs, left, right, nLeft: left ? String(nLeft) : '', nRight: right ? String(nRight) : '' };
    });
    rows.forEach(({ hs, left, right, nLeft, nRight }) => {
        if (hs.classList.contains('can-l') !== left) hs.classList.toggle('can-l', left);
        if (hs.classList.contains('can-r') !== right) hs.classList.toggle('can-r', right);
        const l = hs.querySelector('.mg-hs-arrow.left .mg-hn');
        const r = hs.querySelector('.mg-hs-arrow.right .mg-hn');
        if (l.textContent !== nLeft) l.textContent = nLeft;
        if (r.textContent !== nRight) r.textContent = nRight;
    });
}

function magicSetView(view) {
    gMagic.view = view === 'lanes' ? 'lanes' : 'columns';
    try { localStorage.setItem(MAGIC_VIEW_KEY, gMagic.view); } catch (e) { /* this page only */ }
    renderMagic();
}

/* lanes: the chips "▴ 2 above" / "▾ 3 below" with the lanes out of view (a click scrolls a page on); once per frame */
function magicScheduleVs() {
    if (gMagic.vsFrame !== 0) return;
    gMagic.vsFrame = requestAnimationFrame(() => {
        gMagic.vsFrame = 0;
        magicUpdateVs();
    });
}

function magicUpdateVs() {
    const wrap = document.querySelector('#magic .mg-scale-wrap');
    const top = document.querySelector('#magic .mg-vs-more.top');
    const bottom = document.querySelector('#magic .mg-vs-more.bottom');
    if (wrap === null || top === null || bottom === null) return;
    let above = 0;
    let below = 0;
    if (magicLanes()) {
        const v = wrap.getBoundingClientRect();
        wrap.querySelectorAll('.mg-bucket').forEach(b => {
            const r = b.getBoundingClientRect();
            if (r.bottom < v.top + 10) above++;
            else if (r.top > v.bottom - 10) below++;
        });
    }
    const tText = above ? '\u25b4 ' + above + ' above' : '';
    const bText = below ? '\u25be ' + below + ' below' : '';
    if (top.textContent !== tText) top.textContent = tText;
    if (bottom.textContent !== bText) bottom.textContent = bText;
    if (top.hidden !== !above) top.hidden = !above;
    if (bottom.hidden !== !below) bottom.hidden = !below;
}

/* dragging close to the end of a sideways row scrolls it; on phones close to the top / bottom of the table */
function magicAutoScroll(x, y) {
    if (gMagic.auto !== null) {
        gMagic.auto.x = x;
        gMagic.auto.y = y;
    }
    const step = magicAutoStep(x, y);
    document.querySelectorAll('#magic .mg-hs').forEach(hs => hs.classList.remove('auto-l', 'auto-r'));
    if (step === null) {
        magicStopAutoScroll();
        return;
    }
    if (step.el.closest('.mg-hs') !== null) step.el.closest('.mg-hs').classList.add(step.dx < 0 ? 'auto-l' : 'auto-r');
    if (gMagic.auto !== null) return;
    gMagic.auto = { x, y, timer: setInterval(() => {
        const auto = gMagic.auto;
        const now = auto === null ? null : magicAutoStep(auto.x, auto.y);
        if (now === null || gMagic.drag === null) { magicStopAutoScroll(); return; }
        now.el.scrollLeft += now.dx;
        now.el.scrollTop += now.dy;
        const key = magicBucketAt(auto.x, auto.y);
        if (key !== gMagic.drag.target) {
            gMagic.drag.target = key;
            magicShowTarget(key);
        }
        magicUpdateHs();
    }, 16) };
}

function magicAutoStep(x, y) {
    if (magicLanes()) { // lanes: close to the top / bottom of the lanes they scroll along
        const wrap = document.querySelector('#magic .mg-scale-wrap');
        if (wrap !== null) {
            const r = wrap.getBoundingClientRect();
            if (x >= r.left && x <= r.right && y >= r.top - 40 && y <= r.bottom + 40) {
                const dy = y < r.top + MAGIC_AUTO_EDGE_PX ? -MAGIC_AUTO_STEP_PX : y > r.bottom - MAGIC_AUTO_EDGE_PX ? MAGIC_AUTO_STEP_PX : 0;
                const can = dy < 0 ? wrap.scrollTop > 0 : wrap.scrollTop + wrap.clientHeight < wrap.scrollHeight;
                if (dy !== 0 && can) return { el: wrap, dx: 0, dy };
            }
        }
    }
    if (!MAGIC_NARROW.matches) {
        for (const sc of document.querySelectorAll('#magic .mg-hs-sc')) {
            const r = sc.getBoundingClientRect();
            if (y < r.top || y > r.bottom || x < r.left - 20 || x > r.right + 20) continue;
            const dx = x < r.left + MAGIC_AUTO_EDGE_PX ? -MAGIC_AUTO_STEP_PX : x > r.right - MAGIC_AUTO_EDGE_PX ? MAGIC_AUTO_STEP_PX : 0;
            const can = dx < 0 ? sc.scrollLeft > 0 : sc.scrollLeft + sc.clientWidth < sc.scrollWidth;
            if (dx !== 0 && can) return { el: sc, dx, dy: 0 };
        }
    }
    const table = document.getElementById('table');
    if (table !== null && table.scrollHeight > table.clientHeight) {
        const r = table.getBoundingClientRect();
        const dy = y < r.top + MAGIC_AUTO_EDGE_PX ? -MAGIC_AUTO_STEP_PX : y > r.bottom - MAGIC_AUTO_EDGE_PX ? MAGIC_AUTO_STEP_PX : 0;
        if (dy !== 0) return { el: table, dx: 0, dy };
    }
    return null;
}

function magicStopAutoScroll() {
    if (gMagic.auto !== null) clearInterval(gMagic.auto.timer);
    gMagic.auto = null;
    document.querySelectorAll('#magic .mg-hs').forEach(hs => hs.classList.remove('auto-l', 'auto-r'));
}

/* ---------------------------------------------------------------- the people */

/* the meeples instead of the cards: the players (own first), then the observers. They are holders of the table
 * interaction like the observers of the poker board (li.obs with data-mkey: nudge, smiley, flights land on them).
 * Anonymous mode: the other players are grey meeples without a name and without data-mkey (nothing to aim at), in a
 * neutral order - present before away, nothing else - so the order tells nothing about who is who (Sina). */
function renderMagicPeople(json) {
    const parts = magicSkeleton();
    if (parts === null) return;
    const anonymous = json.anonymous_mode === 1;
    const ownMkey = String(json.mkey);
    const ownCard = String(json.card_mkey ?? json.mkey);
    let players = (Array.isArray(json.players) ? json.players : []).map(p => ({
        name: String(p.name), mkey: String(p.mkey), away: p.away === true, viaAi: p.via_ai === true,
        me: String(p.mkey) === ownCard || String(p.mkey) === ownMkey,
    }));
    const me = players.filter(p => p.me);
    const others = players.filter(p => !p.me);
    if (anonymous) others.sort((a, b) => Number(a.away) - Number(b.away));
    players = me.concat(others);
    const observers = (Array.isArray(json.observers) ? json.observers : []).map(o => ({
        name: String(o.name), mkey: o.mkey === null || o.mkey === undefined ? '' : String(o.mkey), away: false,
        viaAi: o.via_ai === true, me: String(o.mkey) === ownMkey,
    }));
    let anonIndex = 0;
    magicSyncPeople(parts.root.querySelector('.mg-players'), players, p => {
        const hide = anonymous && !p.me;
        return { key: p.me ? 'me' : hide ? 'a' + anonIndex++ : 'p' + p.mkey, hide };
    }, true);
    magicSyncPeople(parts.root.querySelector('.mg-observers'), observers, o => ({ key: o.me ? 'me' : 'o' + (o.mkey || o.name), hide: false }), false);
    const label = parts.root.querySelector('.mg-obs-label');
    label.hidden = observers.length === 0;
}

const MAGIC_PALETTE = ['v5', 'v3', 'v1', 'v21', 'v89', 'v13'];
function magicHash(text) {
    let h = 0;
    for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
    return h;
}

function magicSyncPeople(list, people, keyOf, isPlayer) {
    const existing = new Map(Array.from(list.children).map(li => [li.dataset.okey, li]));
    let next = list.firstElementChild;
    people.forEach(person => {
        const { key, hide } = keyOf(person);
        let li = existing.get(key);
        if (li === undefined) {
            li = magicEl('li', 'obs mg-who' + (isPlayer ? ' mg-player' : ''));
            li.dataset.okey = key;
            const tag = magicEl('span', 'obs-name');
            if (isPlayer) {
                const mp = magicIcon('meeple');
                mp.setAttribute('class', 'mg-mp');
                tag.appendChild(mp);
            }
            tag.appendChild(magicEl('span', 'mg-nm'));
            li.appendChild(tag);
        }
        existing.delete(key);
        const name = hide ? '' : person.name;
        const nm = li.querySelector('.mg-nm');
        if (nm.textContent !== name) nm.textContent = name;
        li.dataset.mkey = hide ? '' : person.mkey; // the own one too: a nudge for me shakes it (no circles on it)
        li.classList.toggle('is-me', person.me);
        li.classList.toggle('mg-anon', hide);
        li.classList.toggle('mg-away', person.away);
        li.classList.toggle('via-ai', person.viaAi && !hide);
        // a fixed colour per person (from the mkey, not the position): nobody changes colour when someone comes or goes
        if (hide || person.me || person.mkey === '') li.style.removeProperty('--mg-pc'); // me: accent (CSS)
        else li.style.setProperty('--mg-pc', 'var(--c-' + MAGIC_PALETTE[magicHash(String(person.mkey)) % MAGIC_PALETTE.length] + ')');
        const tag = li.querySelector('.obs-name');
        const what = hide ? 'Someone' : person.name;
        setAttrIfChanged(tag, 'aria-label', what + (person.me ? ' (you)' : '') + (person.away ? ', away' : ''));
        setAttrIfChanged(tag, 'title', person.away ? what + ' \u2013 away' : hide ? 'Someone' : what);
        // the trash can of a player (the same remove as at a card: onTableClick asks first, delete.php): also at the own
        // one ("Remove yourself"); not at the nameless meeples of anonymous mode (nothing to aim at, like their circles)
        const del = magicSyncDelete(li, isPlayer && !hide && person.mkey !== '', what, person.away, person.me);
        syncReactButton(li, !person.me && !hide && person.mkey !== '', what, del);
        if (li !== next) list.insertBefore(li, next);
        else next = li.nextElementSibling;
    });
    existing.forEach(li => li.remove());
}

/* the trash can at a player's meeple (button.delete like at a card, after the nudge and the smiley); null when not wanted */
function magicSyncDelete(li, wanted, name, away, isMe) {
    let del = li.querySelector(':scope > .delete');
    if (!wanted) {
        if (del !== null) {
            if (gPop !== null && gPop.opener === del) closePopover(false);
            del.remove();
        }
        return null;
    }
    if (del === null) {
        del = document.createElement('button');
        del.type = 'button';
        del.className = 'delete';
        del.title = 'Remove from the table';
        del.appendChild(deleteIcon());
        li.appendChild(del);
    }
    setAttrIfChanged(del, 'aria-label', deleteLabel(name, away, isMe));
    return del;
}

/* a full bucket gets compact (one line per item), then it scrolls; the arrows of the rows follow */
function magicFitScale() {
    document.querySelectorAll('#magic .mg-bucket').forEach(bucket => {
        const drop = bucket.querySelector('.mg-drop');
        bucket.classList.remove('crowded', 'scrolls');
        if (drop.scrollHeight > drop.clientHeight + 2) bucket.classList.add('crowded');
        if (drop.scrollHeight > drop.clientHeight + 2) bucket.classList.add('scrolls');
    });
    magicUpdateHs();
    magicUpdateVs();
}

function magicShowTarget(key) {
    document.querySelectorAll('#magic [data-mg-bucket]').forEach(el => {
        el.classList.toggle('target', key !== undefined && el.dataset.mgBucket === key);
    });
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
/* B-169 hotfix: localStorage MAGIC_DEBUG = '1' logs the end of every move and the answers to the console (Andreas can
 * look in the browser's developer tools); off by default */
let gMagicDebug = false;
try { gMagicDebug = localStorage.getItem('MAGIC_DEBUG') === '1'; } catch (e) { /* no storage: off */ }
function magicDebug(...parts) {
    if (gMagicDebug) console.log('[magic]', ...parts);
}

function magicDrop(id, grab, bucket) {
    magicStopRenew();
    magicDebug('drop', 'item', id, 'to', bucket, 'lies in', magicWhere(id));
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
        magicDebug('grab', 'item', id, ok ? 'ok' : 'refused');
        if (!ok) {
            if (gMagic.pending.get(id) === entry) gMagic.pending.delete(id);
            renderMagic();
            return;
        }
        apiWrite(magicUrl('magic_drop.php', id, '&bucket=' + encodeURIComponent(bucket))).then(response => {
            magicDebug('drop answer', 'item', id, 'to', bucket, response === null ? 'no answer' : response.status);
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
/* the end of every drag (drop, same bucket, cancel, Esc, 409, pointercancel, lost capture, window blur): the item
 * under the pointer, the placeholder and the target go, whether the table is built again or not (renderMagic only
 * builds it when what it shows changed, B-169 render key) */
function magicCleanDrag(drag) {
    magicStopAutoScroll();
    if (drag !== null && drag.on) magicLiveEnd(); // the others' ghost goes
    if (drag !== null && drag.ghost) drag.ghost.remove();
    document.querySelectorAll('body > .mg-flyer').forEach(el => el.remove());
    document.querySelectorAll('#magic .mg-item.lifted').forEach(el => el.classList.remove('lifted'));
    magicShowTarget(gMagic.pick !== null ? gMagic.pick.target : undefined);
}

function magicCancelAll() {
    if (gMagic.drag !== null) {
        const drag = gMagic.drag;
        gMagic.drag = null;
        magicCleanDrag(drag);
        if (drag.on) magicRelease(drag.id, drag.grab);
    }
    magicCleanDrag(null);
    if (gMagic.pick !== null) {
        const pick = gMagic.pick;
        gMagic.pick = null;
        magicRelease(pick.id, pick.grab);
        magicLiveEnd();
    }
    magicStopRenew();
    clearTimeout(gMagic.pickIdle);
    gMagic.pickIdle = null;
    document.documentElement.classList.remove('mg-picking');
    renderMagic();
}

/* a drag starts while an item is picked: the pick ends without touching the drag; the same item keeps its hold
 * (the drag grabs it again, which renews it), another one is let go */
function magicPickToDrag(id) {
    const pick = gMagic.pick;
    gMagic.pick = null;
    magicPickActive(); // no pick: the timer stops
    document.documentElement.classList.remove('mg-picking');
    magicShowTarget(undefined);
    document.querySelectorAll('#magic .mg-item.picked').forEach(el => el.classList.remove('picked'));
    if (pick.id !== id) {
        magicRelease(pick.id, pick.grab);
        magicLiveEnd();
    }
}

/* after a drop by mouse or finger: no item keeps the focus (and so no focus ring) */
function magicBlurItem() {
    if (gMagic.keyboard) return;
    const el = document.activeElement;
    if (el instanceof HTMLElement && el.closest('#magic .mg-item') !== null) el.blur();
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
    // no target yet: nothing lights up until the pointer is over a bucket or an arrow key chooses one (Andreas: a click
    // looked like a drag - the own bucket lit up as the target)
    gMagic.pick = { id, grab: magicGrab(id), target: undefined, ok: false };
    magicStartRenew(id);
    magicPickActive();
    gMagic.pick.grab.then(ok => {
        if (ok && gMagic.pick !== null && gMagic.pick.id === id) {
            // the others see it only once it is ours (a refused pick showed a copy for a moment)
            gMagic.pick.ok = true;
            magicLiveMove(id, gMagic.pick.target !== undefined ? gMagic.pick.target : magicWhere(id), 0.5, 0.5);
        }
        if (!ok && gMagic.pick !== null && gMagic.pick.id === id) {
            gMagic.pick = null;
            magicLiveEnd();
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
    magicLiveEnd();
    document.documentElement.classList.remove('mg-picking');
    magicDrop(pick.id, pick.grab, bucket);
    magicBlurItem();
    renderMagic();
}

function magicMovePickTarget(step) {
    const pick = gMagic.pick;
    if (pick === null) return;
    const order = magicOrder();
    // the first arrow key starts from where the item lies
    let i = order.indexOf(pick.target === undefined ? magicWhere(pick.id) : pick.target);
    if (i < 0) i = 0;
    i = Math.max(0, Math.min(order.length - 1, i + step));
    pick.target = order[i];
    magicPickActive();
    if (pick.ok) magicLiveMove(pick.id, pick.target, 0.5, 0.5);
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
    // touch outside the grip: a tap (decided on pointerup, by ids - the table may be built again meanwhile, so the
    // browser's click can get lost) picks an item or puts the picked one into a bucket; a swipe scrolls
    if (event.pointerType === 'touch' && target.closest('.mg-grip') === null) {
        const bucket = target.closest('#magic [data-mg-bucket]');
        gMagic.tap = { id: itemEl !== null ? Number(itemEl.dataset.id) : null,
            bucket: bucket !== null ? bucket.dataset.mgBucket : undefined, x: event.clientX, y: event.clientY,
            pointerId: event.pointerId, at: performance.now() };
        return;
    }
    if (itemEl === null) {
        // picked: a press on a bucket (not on an item) puts it there
        const bucket = target.closest('#magic [data-mg-bucket]');
        if (bucket !== null && gMagic.pick !== null) {
            event.preventDefault();
            magicPutPicked(bucket.dataset.mgBucket);
        }
        return;
    }
    // touch: a drag starts at the grip (the rest of the item scrolls the page, a tap picks it, see above)
    const touch = event.pointerType === 'touch';
    const id = Number(itemEl.dataset.id);
    if (gMagic.drag !== null) magicCancelAll(); // an old drag whose end never came (e.g. released outside the window)
    event.preventDefault(); // no text selection, no scrolling from the grip
    if (!touch) itemEl.focus({ preventScroll: true });
    const rect = itemEl.getBoundingClientRect();
    gMagic.drag = { id, x: event.clientX, y: event.clientY, dx: event.clientX - rect.left, dy: event.clientY - rect.top,
        w: rect.width, on: false, ghost: null, target: undefined, grab: null, pointerId: event.pointerId, touch };
}

function magicOnPointerMove(event) {
    const drag = gMagic.drag;
    if (drag === null && gMagic.pick !== null && event.pointerType === 'mouse') {
        // picked by a click: the bucket under the pointer lights up (a click puts the item there)
        const key = magicBucketAt(event.clientX, event.clientY);
        if (key !== gMagic.pick.target && key !== undefined) {
            gMagic.pick.target = key;
            magicShowTarget(key);
            magicPickActive();
        }
        if (gMagic.pick.ok) magicLiveAt(gMagic.pick.id, event.clientX, event.clientY);
        return;
    }
    if (drag === null || event.pointerId !== drag.pointerId) return;
    if (!drag.on) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < MAGIC_DRAG_PX) return;
        const why = magicWhyNot(drag.id);
        if (why !== '') {
            gMagic.drag = null;
            showToast(why, 3200);
            return;
        }
        // picked by a click before: the pick ends, the drag takes over (magicCancelAll would end this drag too and
        // leave its copy hanging - Andreas, staging)
        if (gMagic.pick !== null) magicPickToDrag(drag.id);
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
        ghost.style.width = Math.min(drag.w, 240) + 'px';
        document.body.appendChild(ghost);
        drag.ghost = ghost;
        // the pointer belongs to the table until it is released, also outside the window (pointerup always comes,
        // or lostpointercapture: magicOnLostCapture)
        const root = document.getElementById('magic');
        try { if (root !== null) root.setPointerCapture(drag.pointerId); } catch (e) { /* pointer gone already */ }
        drag.grab.then(ok => {
            if (ok || gMagic.drag !== drag) return;
            gMagic.drag = null; // denied while still dragging: it goes back
            magicCleanDrag(drag);
            magicStopRenew();
            renderMagic();
        });
    }
    drag.ghost.style.transform = 'translate(' + (event.clientX - Math.min(drag.dx, 200)) + 'px, ' + (event.clientY - drag.dy) + 'px) rotate(-1.5deg)';
    const key = magicBucketAt(event.clientX, event.clientY);
    if (key !== drag.target) {
        drag.target = key;
        magicShowTarget(key);
    }
    magicLiveAt(drag.id, event.clientX, event.clientY);
    magicAutoScroll(event.clientX, event.clientY);
}

function magicOnPointerUp(event) {
    const tap = gMagic.tap;
    if (tap !== null && event.pointerId === tap.pointerId) {
        gMagic.tap = null;
        const still = Math.hypot(event.clientX - tap.x, event.clientY - tap.y) < 10 && performance.now() - tap.at < 700;
        if (event.type === 'pointerup' && still) {
            if (tap.id !== null) magicTogglePick(tap.id);
            else if (tap.bucket !== undefined && gMagic.pick !== null) magicPutPicked(tap.bucket);
        }
        return;
    }
    const drag = gMagic.drag;
    if (drag === null || event.pointerId !== drag.pointerId) return;
    gMagic.drag = null;
    magicStopAutoScroll();
    if (!drag.on) {
        // a quick flick (B-169 hotfix, Andreas): released far from where it was pressed, but no pointermove crossed
        // MAGIC_DRAG_PX before (Chrome coalesces moves; a fast drag can end before the first one is handled). It is a
        // drop at the release point, not a click - else the item was picked and seemed to fall back
        if (event.type === 'pointerup' && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= MAGIC_DRAG_PX) {
            magicFlickDrop(drag, magicBucketAt(event.clientX, event.clientY));
            return;
        }
        // a click: pick it (or put it back down); a tap on the grip: the click event does that
        if (!drag.touch) magicTogglePick(drag.id);
        return;
    }
    // pointercancel (Chrome: e.g. the browser took the gesture over) after a real move with a mouse: the bucket the
    // item was over and that lit up is where it goes (Andreas, live: the target lit up, the item went back) - a finger
    // that the browser takes over for scrolling still cancels
    const key = event.type !== 'pointercancel' ? magicBucketAt(event.clientX, event.clientY)
        : drag.touch ? undefined : drag.target;
    magicDebug('end', event.type, 'item', drag.id, 'to', key, 'over', drag.target);
    magicCleanDrag(drag);
    magicDrop(drag.id, drag.grab, key);
    magicBlurItem();
    renderMagic();
}

/* a drag that was over before it started (magicOnPointerUp): grab and drop in one go, as a drag would */
function magicFlickDrop(drag, key) {
    if (key === undefined || key === magicWhere(drag.id)) return; // beside the buckets or the same one: nothing moves
    const why = magicWhyNot(drag.id);
    if (why !== '') {
        showToast(why, 3200);
        return;
    }
    if (gMagic.pick !== null) magicPickToDrag(drag.id);
    magicDrop(drag.id, magicGrab(drag.id), key);
    magicBlurItem();
    renderMagic();
}

/* the capture of a drag got lost without a pointerup (e.g. the element went away): the drag ends, nothing moves */
function magicOnLostCapture(event) {
    const drag = gMagic.drag;
    if (event.target !== event.currentTarget) return; // the implicit capture of a touch moving over to the table
    if (drag === null || event.pointerId !== drag.pointerId || !drag.on) return;
    magicDebug('lost capture', 'item', drag.id, 'over', drag.target);
    if (!drag.touch && drag.target !== undefined) { // a mouse: like pointercancel, into the bucket it was over
        gMagic.drag = null;
        magicStopAutoScroll();
        magicCleanDrag(drag);
        magicDrop(drag.id, drag.grab, drag.target);
        magicBlurItem();
        renderMagic();
        return;
    }
    magicCancelAll();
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

/* ---------------------------------------------------------------- a new round (round model of 2026-12-02) */

/* the items with a clear estimate: in a bucket with a value (not a control card), not "needs a talk" */
function magicClearCount() {
    if (gMagic.items === null) return 0;
    const values = new Set(magicBuckets().values.map(card => card.key));
    return gMagic.items.filter(item => {
        const at = magicWhere(item.id);
        const place = magicPlace(item.id);
        return values.has(at) && !(place !== null && place.locked);
    }).length;
}

/* the items that are locked (move limit reached, "needs a talk"); New round lets them move again */
function magicLockedCount() {
    if (gMagic.items === null) return 0;
    return gMagic.items.filter(item => {
        const place = magicPlace(item.id);
        return place !== null && place.locked;
    }).length;
}

/* "New round" shows the locked items as a small lock badge ("New round 🔒3"); it follows the state live */
function magicSyncNewRoundBtn() {
    const button = document.getElementById('magic_new_round_btn');
    if (button === null) return;
    const m = magicLockedCount();
    const badge = button.querySelector('.mg-nr-lock');
    if (badge !== null) {
        if (badge.hidden !== (m === 0)) badge.hidden = m === 0;
        const count = badge.querySelector('.mg-nr-lock-n');
        if (count !== null && count.textContent !== String(m)) count.textContent = String(m);
    }
    setAttrIfChanged(button, 'aria-label', m === 0 ? 'New round' : 'New round, ' + m + (m === 1 ? ' locked item' : ' locked items'));
    // nothing to do yet (no clear estimate, no move, no lock): greyed out with the reason as tooltip (Andreas).
    // aria-disabled, not disabled: a disabled button gets no hover in some browsers, so no tooltip
    const idle = m === 0 && !magicNewRoundUseful();
    setAttrIfChanged(button, 'aria-disabled', idle ? 'true' : 'false');
    if (idle) setAttrIfChanged(button, 'title', 'Nothing to finish yet');
    else if (button.hasAttribute('title')) button.removeAttribute('title');
}

/* does "New round" change anything: an item with a clear estimate or with moves (strokes); locks: magicLockedCount */
function magicNewRoundUseful() {
    if (magicClearCount() > 0) return true;
    return (gMagic.items || []).some(item => {
        const place = magicPlace(item.id);
        return place !== null && place.strokes > 0;
    });
}

/* "New round": always takes the strokes and "needs a talk" back; asks what happens with the clear ones */
function openMagicNewRound() {
    if (gMagic.pick !== null || gMagic.drag !== null) magicCancelAll();
    const dialog = document.getElementById('magic_new_round');
    if (dialog === null) return;
    const n = magicClearCount();
    const m = magicLockedCount();
    dialog.dataset.clear = String(n);
    document.getElementById('magic_new_round_text').textContent = n === 0 ? 'Start a new round?'
        : 'You\u2019re starting a new round. What should happen to the ' + n + (n === 1 ? ' estimated item?' : ' estimated items?');
    const locks = document.getElementById('magic_new_round_locks');
    locks.hidden = m === 0;
    locks.querySelector('span').textContent = m === 1 ? '1 locked item can be moved again.' : m + ' locked items can be moved again.';
    const finish = dialog.querySelector('[data-close="1"]');
    const keep = dialog.querySelector('[data-close="0"]');
    finish.hidden = n === 0;
    finish.querySelector('.leave-opt-t').textContent = 'Finish ' + n + (n === 1 ? ' item' : ' items'); // "Close" read like "close the dialog" (Rita)
    keep.querySelector('.leave-opt-t').textContent = n === 0 ? 'New round' : 'Keep on board';
    keep.querySelector('.leave-opt-h').textContent = n === 0 ? 'The items stay on the board' : 'They stay open and can be moved again';
    keep.classList.toggle('primary', n === 0); // the first choice is the suggestion, as in "How do you want to leave this item?"
    if (!dialog.open) dialog.showModal();
    const first = n === 0 ? keep : finish;
    first.focus();
}

function magicNewRound(close) {
    const dialog = document.getElementById('magic_new_round');
    if (dialog !== null && dialog.open) dialog.close();
    apiWrite('./api/magic_new_round.php?' + magicTeamParam() + '&close=' + (close ? '1' : '0')).then(response => {
        if (response === null || !response.ok) showToast('Couldn\u2019t start a new round. Please try again.', 3000, 'error');
    });
}

/* the timer has no column in magic estimation: it sits beside "New round" (moved back when the board plays poker) */
let gMagicTimerHome = null;
function magicPlaceTimer(on) {
    const timer = document.getElementById('timer');
    if (timer === null) return;
    if (gMagicTimerHome === null) gMagicTimerHome = { parent: timer.parentElement, next: timer.nextElementSibling };
    const slot = on ? magicSkeleton() !== null && document.querySelector('#magic .mg-round') : null;
    if (on && slot) {
        if (timer.parentElement !== slot) slot.insertBefore(timer, slot.firstChild);
    } else if (timer.parentElement !== gMagicTimerHome.parent) {
        gMagicTimerHome.parent.insertBefore(timer, gMagicTimerHome.next);
    }
}

/* ---------------------------------------------------------------- live movement (B-169 step 5) ----------------
 * While someone moves an item (drag with mouse or finger, a pick by click or keys) the others see a see-through copy
 * of it gliding, with the mover's meeple (anonymous mode: none). Over poker-msg (relay of poker-msg #19, display only,
 * the drop still goes through the API): "drag:<who>:<item>:<x>:<y>" and "drag:<who>:<item>:end", digits only.
 * The position is layout independent: x = the bucket's index in magicOrder() (0 = the edge; the same deck on every
 * board), y = the place in that bucket as fx * 100 + fy (0..99 each, per cent of its width / height) - lanes, columns
 * and phones draw it in their own bucket. x also carries the sender's view (+ 100 * (magicLiveView() + 1): 0 lanes, 1 columns,
 * 2 phone list; Andreas): a board in another orientation swaps the place (magicGhostFrame). x below 100 (a board from
 * before): the place as it is. who = the own mkey, 0 in anonymous mode (the relay would tell the mkey).
 * Sending: at most every MAGIC_LIVE_MS, the last position again every MAGIC_LIVE_BEAT_MS while it is held still (the
 * others drop a copy after MAGIC_LIVE_GONE_MS without a message), "end" at once when it ends. Poker-msg never echoes
 * to the sender. Receiving: no rebuild of the table, one requestAnimationFrame loop eases the copies to their place. */
const MAGIC_LIVE_MS = 80;        // ~12 per second (poker-msg admits 15 moves per second and connection)
const MAGIC_LIVE_BEAT_MS = 700;
const MAGIC_LIVE_GONE_MS = 2000;
const MAGIC_DRAG_MSG = /^drag:([0-9]{1,10}):([0-9]{1,10}):(?:([0-9]{1,4}):([0-9]{1,4})|end)$/;
const gMagicLive = { item: null, x: 0, y: 0, sentAt: 0, timer: null, beat: null, dirty: false };
const gMagicGhosts = new Map(); // item id -> {el, who, key, fx, fy, cx, cy, at}
let gMagicGhostFrame = 0;

/* the view of this board for the others: 0 lanes, 1 columns, 2 the list on phones */
function magicLiveView() {
    return MAGIC_NARROW.matches ? 2 : magicLanes() ? 0 : 1;
}

function magicLiveWho() {
    if (gLastJson === null || gLastJson.anonymous_mode === 1) return '0';
    const mkey = String(gLastJson.mkey ?? '');
    return /^[0-9]{1,10}$/.test(mkey) ? mkey : '0';
}

function magicLiveSend(text) {
    if (typeof gConn === 'undefined' || gConn === null || gConn.readyState !== WebSocket.OPEN) return;
    try { gConn.send(text); } catch (e) { /* the next one */ }
}

/* the item is at bucket key, at fx / fy (0..1) of it */
function magicLiveMove(id, key, fx, fy) {
    const index = magicOrder().indexOf(key === undefined ? MAGIC_EDGE : key);
    if (index < 0 || index > 99 || !Number.isInteger(id)) return;
    const pos = Math.max(0, Math.min(99, Math.round(fx * 99))) * 100 + Math.max(0, Math.min(99, Math.round(fy * 99)));
    if (gMagicLive.item !== id) {
        magicLiveEnd();
        gMagicLive.item = id;
        gMagicLive.beat = setInterval(() => { gMagicLive.dirty = true; magicLiveFlush(); }, MAGIC_LIVE_BEAT_MS);
    }
    if (gMagicLive.x === index && gMagicLive.y === pos && !gMagicLive.dirty && gMagicLive.sentAt !== 0) return;
    gMagicLive.x = index + 100 * (magicLiveView() + 1);
    gMagicLive.y = pos;
    gMagicLive.dirty = true;
    magicLiveFlush();
}

/* the bucket under the pointer and the place in it; nothing beside the buckets (the last place stays) */
function magicLiveAt(id, x, y) {
    const el = document.elementFromPoint(x, y);
    const bucket = el instanceof Element ? el.closest('#magic [data-mg-bucket]') : null;
    if (bucket === null) return;
    const r = bucket.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    magicLiveMove(id, bucket.dataset.mgBucket, (x - r.left) / r.width, (y - r.top) / r.height);
}

function magicLiveFlush() {
    if (gMagicLive.item === null || !gMagicLive.dirty) return;
    const wait = MAGIC_LIVE_MS - (performance.now() - gMagicLive.sentAt);
    if (wait > 0) {
        if (gMagicLive.timer === null) gMagicLive.timer = setTimeout(() => { gMagicLive.timer = null; magicLiveFlush(); }, wait);
        return;
    }
    gMagicLive.dirty = false;
    gMagicLive.sentAt = performance.now();
    magicLiveSend('drag:' + magicLiveWho() + ':' + gMagicLive.item + ':' + gMagicLive.x + ':' + gMagicLive.y);
}

/* the move ended (drop, cancel, refused): the others' copy goes */
function magicLiveEnd() {
    if (gMagicLive.item === null) return;
    const id = gMagicLive.item;
    clearTimeout(gMagicLive.timer);
    clearInterval(gMagicLive.beat);
    Object.assign(gMagicLive, { item: null, sentAt: 0, timer: null, beat: null, dirty: false });
    magicLiveSend('drag:' + magicLiveWho() + ':' + id + ':end');
}

/* a drag message of someone else (connection.js) */
function magicOnDrag(text) {
    const m = MAGIC_DRAG_MSG.exec(text);
    if (m === null || !gMagic.on) return;
    const id = Number(m[2]);
    if (m[3] === undefined) { magicGhostRemove(id); return; }
    if (document.visibilityState !== 'visible') return;
    const x = Number(m[3]);
    const key = magicOrder()[x % 100];
    const view = x >= 100 ? Math.floor(x / 100) - 1 : null;
    if (key === undefined) return;
    const pos = Number(m[4]);
    let ghost = gMagicGhosts.get(id);
    if (ghost === undefined) {
        ghost = { el: magicGhostEl(id, m[1]), who: m[1], cx: null, cy: null };
        if (ghost.el === null) return;
        const name = ghost.el.querySelector('.mg-ghost-name');
        ghost.name = name !== null && name.textContent !== '' ? name.textContent : 'Someone'; // anonymous: nobody named
        document.body.appendChild(ghost.el);
        gMagicGhosts.set(id, ghost);
        magicMarkHeld(id); // the original: held (until the end, the timeout; a rebuild asks magicHeldByOther)
    }
    Object.assign(ghost, { key, view, fx: Math.floor(pos / 100) / 99, fy: (pos % 100) / 99, at: performance.now() });
    if (gMagicGhostFrame === 0) gMagicGhostFrame = requestAnimationFrame(magicGhostFrame);
}

/* the see-through copy of the item and, unless anonymous (who 0), the mover's meeple with name and colour */
function magicGhostEl(id, who) {
    const item = magicItem(id);
    if (item === null) return null;
    const ghost = magicEl('div', 'mg-ghost');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.dataset.id = String(id);
    const copy = magicItemEl(item);
    copy.removeAttribute('tabindex');
    copy.removeAttribute('role');
    copy.classList.remove('picked', 'lifted', 'ghosted');
    delete copy.dataset.id; // only the item on the table answers to its id
    ghost.appendChild(copy);
    const source = document.querySelector('#magic .mg-item[data-id="' + id + '"]');
    ghost.style.width = Math.min(source !== null && source.offsetWidth > 0 ? source.offsetWidth : 160, 240) + 'px';
    // the receiver checks the mode too (a stale board right after switching, or a client that sends its mkey anyway;
    // "who" is what the sender claims - display only)
    if (who !== '0' && gLastJson !== null && gLastJson.anonymous_mode !== 1) {
        const seat = Array.from(document.querySelectorAll('#magic_people .mg-who')).find(li => li.dataset.mkey === who) || null;
        const tag = magicEl('span', 'mg-ghost-who');
        if (seat !== null && seat.style.getPropertyValue('--mg-pc')) ghost.style.setProperty('--mg-pc', seat.style.getPropertyValue('--mg-pc'));
        const mp = magicIcon('meeple');
        mp.setAttribute('class', 'mg-mp');
        tag.append(mp, magicEl('span', 'mg-ghost-name', seat !== null ? seat.querySelector('.mg-nm').textContent : ''));
        ghost.appendChild(tag);
    }
    return ghost;
}

function magicGhostRemove(id) {
    const ghost = gMagicGhosts.get(id);
    if (ghost === undefined) return;
    gMagicGhosts.delete(id);
    ghost.el.remove();
    magicMarkHeld(id);
}

function magicGhostsClear() {
    Array.from(gMagicGhosts.keys()).forEach(magicGhostRemove);
}

/* one frame for all copies: their place follows the bucket (scrolling, another layout), eased towards it */
function magicGhostFrame() {
    gMagicGhostFrame = 0;
    const now = performance.now();
    gMagicGhosts.forEach((ghost, id) => {
        const bucket = document.querySelector('#magic [data-mg-bucket="' + CSS.escape(ghost.key) + '"]');
        if (now - ghost.at > MAGIC_LIVE_GONE_MS || bucket === null || !gMagic.on) { magicGhostRemove(id); return; }
        const r = bucket.getBoundingClientRect();
        // not in view (scrolled away inside the lanes / the row): the copy hides until its bucket is back
        const box = (bucket.closest('.mg-scale-wrap, .mg-hs-sc, .mg-rail') || bucket).getBoundingClientRect();
        const visible = r.bottom > box.top && r.top < box.bottom && r.right > box.left && r.left < box.right;
        ghost.el.classList.toggle('out', !visible);
        const w = ghost.el.offsetWidth || 160;
        // another orientation on the sender's board (lanes run sideways, columns and the phone list downwards): the
        // place along its row of items maps onto the row here (fx and fy swap), kept inside the bucket
        const swap = ghost.view !== null && (ghost.view === 0) !== (magicLiveView() === 0);
        const fx = swap ? ghost.fy : ghost.fx;
        const fy = swap ? ghost.fx : ghost.fy;
        const tx = Math.max(r.left, Math.min(r.left + fx * r.width - Math.min(w / 2, 80), r.right - Math.min(w, 80)));
        const ty = Math.max(r.top, Math.min(r.top + fy * r.height - 14, r.bottom - 28));
        if (ghost.cx === null) { ghost.cx = tx; ghost.cy = ty; }
        ghost.cx += (tx - ghost.cx) * 0.3;
        ghost.cy += (ty - ghost.cy) * 0.3;
        ghost.el.style.transform = 'translate(' + ghost.cx.toFixed(1) + 'px, ' + ghost.cy.toFixed(1) + 'px)';
    });
    if (gMagicGhosts.size > 0) gMagicGhostFrame = requestAnimationFrame(magicGhostFrame);
}

/* a horizontal trackpad swipe that a scale cannot take any more (at its end, or outside a scale) must not become the
 * browser's back/forward gesture: CSS overscroll-behavior alone does not stop it everywhere (Safari, repeated swipes) */
function magicStopSwipeBack(event) {
    // only a clearly sideways swipe: a mostly vertical (or diagonal) one scrolls the page and the buckets as usual,
    // the sideways noise of a vertical trackpad swipe must never stop it
    if (Math.abs(event.deltaX) <= 1.5 * Math.abs(event.deltaY)) return;
    const target = event.target instanceof Element ? event.target : null;
    const scroller = target !== null ? target.closest('.mg-scale, .mg-ctrl-row, .mg-rail .mg-drop') : null;
    if (scroller !== null) {
        const max = scroller.scrollWidth - scroller.clientWidth;
        const canLeft = scroller.scrollLeft > 0;
        const canRight = scroller.scrollLeft < max - 1;
        if ((event.deltaX < 0 && canLeft) || (event.deltaX > 0 && canRight)) return; // it still scrolls itself
    }
    event.preventDefault();
}

/* columns view: a plain vertical mouse wheel over a row that scrolls sideways (the scale, the control cards, the edge
 * strip) moves it sideways (Andreas). An inner list that can still scroll that way (a full bucket) keeps the wheel; a
 * row at its end gives it back to the page (scrolling on, nothing caught). Eased in frames, without snapping while it
 * runs (snap points would pull small steps back); a sideways swipe stays with the browser (magicStopSwipeBack).
 * Only a mouse wheel: trackpad gestures keep their direction (magicWheelIsMouse). */
const gMagicWheel = { el: null, to: 0, frame: 0, done: null, mouse: false, lastAt: -Infinity };
const MAGIC_WHEEL_GESTURE_MS = 200; // wheel events closer than this belong to one gesture (one decision)

/* a mouse wheel, not a trackpad (Andreas: a vertical two-finger swipe must scroll the page as usual)? Decided at the
 * first event of a gesture and kept for it, so one gesture is never split. A mouse wheel: line or page steps, or whole
 * steps of at least 50 px straight down or up. Anything else - small or fractional deltas, any sideways part - is a
 * trackpad (when unsure: not mapped) */
function magicWheelIsMouse(event) {
    const now = performance.now();
    if (now - gMagicWheel.lastAt > MAGIC_WHEEL_GESTURE_MS) {
        gMagicWheel.mouse = event.deltaMode !== 0
            || (event.deltaX === 0 && Number.isInteger(event.deltaY) && Math.abs(event.deltaY) >= 50);
    } else if (event.deltaX !== 0 && event.deltaMode === 0) {
        gMagicWheel.mouse = false; // a sideways part within the gesture: a trackpad after all
    }
    gMagicWheel.lastAt = now;
    return gMagicWheel.mouse;
}

function magicWheelSideways(event) {
    if (event.ctrlKey || event.defaultPrevented || !gMagic.on || magicLanes() || MAGIC_NARROW.matches) return;
    if (!magicWheelIsMouse(event)) return;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    const target = event.target instanceof Element ? event.target : null;
    const row = target !== null ? target.closest('#magic .mg-hs-sc') : null;
    if (row === null) return;
    for (let el = target; el !== null && el !== row; el = el.parentElement) {
        const oy = getComputedStyle(el).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight > el.clientHeight + 1
            && (event.deltaY < 0 ? el.scrollTop > 0 : el.scrollTop < el.scrollHeight - el.clientHeight - 1)) return;
    }
    const max = row.scrollWidth - row.clientWidth;
    if (max <= 1) return;
    const from = gMagicWheel.el === row && gMagicWheel.frame !== 0 ? gMagicWheel.to : row.scrollLeft;
    if (event.deltaY < 0 ? from <= 0 : from >= max - 1) return; // at its end: the page scrolls
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? row.clientWidth : 1;
    const to = Math.max(0, Math.min(max, from + event.deltaY * unit));
    const hs = row.closest('.mg-hs');
    clearTimeout(gMagicWheel.done);
    // no snapping while it moves; its own class: auto-l / auto-r light the ends up (only for dragging to an end)
    if (hs !== null) hs.classList.add('wheeling');
    gMagicWheel.done = setTimeout(() => { if (hs !== null) hs.classList.remove('wheeling'); }, 400);
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        row.scrollLeft = to;
        return;
    }
    if (gMagicWheel.el !== row) {
        cancelAnimationFrame(gMagicWheel.frame);
        gMagicWheel.frame = 0;
    }
    gMagicWheel.el = row;
    gMagicWheel.to = to;
    if (gMagicWheel.frame === 0) gMagicWheel.frame = requestAnimationFrame(magicWheelFrame);
}

function magicWheelFrame() {
    const row = gMagicWheel.el;
    const left = row.scrollLeft;
    const step = (gMagicWheel.to - left) * 0.3;
    if (!row.isConnected || Math.abs(gMagicWheel.to - left) < 1) {
        if (row.isConnected) row.scrollLeft = gMagicWheel.to;
        gMagicWheel.frame = 0;
        return;
    }
    row.scrollLeft = left + (Math.abs(step) < 1 ? Math.sign(step) : step);
    if (row.scrollLeft === left) { gMagicWheel.frame = 0; return; } // it cannot go on (end, or the row changed)
    gMagicWheel.frame = requestAnimationFrame(magicWheelFrame);
}

/* B-171: Board settings -> Game, below the choice of the game: the link to the page about Magic Estimation, like the
 * deck menu's links (dmHowto); none for readers of other languages */
function magicPlaceHowto() {
    const hint = document.getElementById('cet_game_hint');
    if (hint === null || document.getElementById('game_howto') !== null || typeof dmHowto !== 'function') return;
    const link = dmHowto(dmHowtoFor(MAGIC_HOWTO));
    if (link === null) return;
    link.id = 'game_howto';
    link.hidden = !(gLastJson !== null && gLastJson.game_mode === 'magic');
    hint.after(link);
}

document.addEventListener('DOMContentLoaded', () => {
    magicPlaceHowto();
    const root = document.getElementById('magic');
    if (root !== null) {
        root.addEventListener('pointerdown', magicOnPointerDown);
        root.addEventListener('lostpointercapture', magicOnLostCapture);
        // no native drag and drop of anything on the table (text, the tally, an image): Chrome would end our drag
        // with pointercancel (B-169 hotfix)
        root.addEventListener('dragstart', event => {
            magicDebug('dragstart prevented');
            event.preventDefault();
        });
        root.addEventListener('wheel', magicStopSwipeBack, { passive: false });
        root.addEventListener('wheel', magicWheelSideways, { passive: false });
        root.addEventListener('keydown', magicOnKeyDown);
        // what moved last: keys keep the focus on the item, the mouse and fingers let it go after a drop (magicBlurItem)
        root.addEventListener('keydown', () => { gMagic.keyboard = true; }, true);
        document.addEventListener('pointerdown', () => { gMagic.keyboard = false; }, true);
        root.addEventListener('click', event => {
            if (!(event.target instanceof Element)) return;
            const view = event.target.closest('#magic [data-mg-view]');
            if (view !== null) { magicSetView(view.dataset.mgView); return; }
            const chip = event.target.closest('#magic .mg-vs-more');
            if (chip !== null) {
                const wrap = document.querySelector('#magic .mg-scale-wrap');
                const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
                if (wrap !== null) wrap.scrollBy({ top: Number(chip.dataset.vdir) * wrap.clientHeight * 0.8, behavior });
                return;
            }
            const arrow = event.target.closest('#magic .mg-hs-arrow');
            if (arrow !== null) {
                const sc = arrow.closest('.mg-hs').querySelector('.mg-hs-sc');
                const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
                sc.scrollBy({ left: Number(arrow.dataset.dir) * sc.clientWidth * 0.8, behavior });
                return;
            }
        });
    }
    document.addEventListener('pointermove', magicOnPointerMove);
    document.addEventListener('pointerup', magicOnPointerUp);
    document.addEventListener('pointercancel', magicOnPointerUp);
    // Escape while moving: before the other Escape handlers (presenter mode, column overlay)
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && gMagic.on && (gMagic.pick !== null || gMagic.drag !== null)) magicOnKeyDown(event);
    }, true);
    window.addEventListener('resize', () => {
        if (!gMagic.on) return;
        magicFitScale();
    });
    // the page goes to the background: a pick or a drag lets the item go (no hold renewed from a hidden page)
    // picked: a press beside the items and the buckets (another part of the page) lets it go; scrolling the scale (arrows,
    // chips, the view switch) keeps it
    document.addEventListener('pointerdown', event => {
        if (gMagic.pick === null || !(event.target instanceof Element)) return;
        if (event.target.closest('#magic [data-mg-bucket], #magic .mg-item, #magic .mg-hs-arrow, #magic .mg-vs-more, #magic .mg-view, dialog, .tbl-pop') !== null) return;
        magicCancelAll();
        magicAnnounce('Cancelled.');
    }, true);
    // the window loses the focus while dragging (another window, alt-tab): the drag ends, nothing moves
    window.addEventListener('blur', () => {
        if (gMagic.drag !== null && gMagic.drag.on) magicCancelAll();
    });
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) magicGhostsClear(); // nothing is played late
        if (document.hidden && (gMagic.pick !== null || gMagic.drag !== null)) magicCancelAll();
    });
    const strokesField = document.getElementById('cet_strokes_n');
    if (strokesField !== null) {
        strokesField.addEventListener('blur', saveStrokeNumber);
        strokesField.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                strokesField.blur();
            } else if (event.key === 'Escape') { // drop the input; preventDefault keeps the menu open
                event.preventDefault();
                syncStrokeField(true);
                strokesField.blur();
            }
        });
    }
    const dialog = document.getElementById('magic_new_round');
    if (dialog !== null) {
        dialog.querySelectorAll('[data-close]').forEach(button => {
            button.addEventListener('click', () => magicNewRound(button.dataset.close === '1'));
        });
        const cancel = dialog.querySelector('[data-cancel]');
        if (cancel !== null) cancel.addEventListener('click', () => dialog.close());
        // a click beside the box (on the backdrop) cancels, like "How do you want to leave this item?"
        dialog.addEventListener('click', event => {
            if (event.target !== dialog) return;
            const r = dialog.getBoundingClientRect();
            if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) dialog.close();
        });
    }
});
