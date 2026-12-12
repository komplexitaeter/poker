'use strict';
/*
 * B-177: a hint for our "Agile Poker Review" (an open online session, in German). Two places, both only for browsers
 * whose first language is German (reviewGerman()) and only until the next event has ended:
 * - a small card at the bottom left of the deck strip (#review_hint, board.html), in the free room left of the cards
 *   (none: no card). A PLAYER sees it only while alone on the board, an OBSERVER always. Never in presenter mode (the
 *   strip is hidden there), in the presenter window, on phones / touch layouts (style.css). The × keeps it away for
 *   this event (localStorage), the next event may show again.
 * - an announcement on top of "What's new" (reviewAnnouncement(), called by renderNotes() in whats_new.js), also on
 *   phones; it never lights the red dot.
 * Ground rule (Andreas, 2026-12-12): never expose the moderator in front of the team - nothing on the table, no modal,
 * no sound, no animation.
 * The events are a list in release_notes.json ("events": [{id, start, end, url}]); the next one not ended yet is
 * shown, a later event needs only a new entry. The texts come from here (German), date and time in Europe/Berlin.
 * Plain text only (textContent). Reads nothing of other files at the top level.
 */

const REVIEW_TZ = 'Europe/Berlin';
const REVIEW_HIDDEN_KEY = 'REVIEW_HINT_HIDDEN'; // the id of the event whose card was closed with ×
const REVIEW_ROOM_GAP = 12;                     // px between the card and the first card of the deck
const REVIEW_MAX_W = 220;                       // px, the card's width with room enough
const REVIEW_MIN_W = 160;                       // px, narrower: no card at all

const REVIEW_TEXT = {
    title: (weekday, time) => 'Agile Poker Review, ' + weekday + ' ' + time,
    today: time => 'Heute ' + time + ': Agile Poker Review',
    text: 'Was ist neu, was wünscht ihr euch? Offen für alle, online.',
    join: 'Dabei sein →',
    close: 'Hinweis ausblenden',
    label: 'Ankündigung',
    noteTitle: 'Agile Poker Review: Sei dabei',
    noteText: when => 'Wir zeigen live, was sich in Agile Poker getan hat, schauen uns ein, zwei Neuerungen genauer an '
        + 'und sprechen über offene Fragen für die Zukunft. Offen für alle, 45 Minuten, online, auf Deutsch. ' + when + '.',
    noteLink: 'Mehr erfahren und in den Kalender eintragen',
};

let gReviewEvent = null;   // the next event (null: none, not loaded, or not a German browser)
let gReviewJson = null;    // the board state shown last (for a check after the notes arrive or on resize)

/* the browser's first language is German */
function reviewGerman() {
    const langs = Array.isArray(navigator.languages) && navigator.languages.length > 0 ? navigator.languages : [];
    const first = String(langs[0] || navigator.language || '');
    return first.toLowerCase().startsWith('de');
}

/* the next event of release_notes.json that has not ended at now (ms), or null */
function reviewNextEvent(data, now) {
    const events = data !== null && typeof data === 'object' && Array.isArray(data.events) ? data.events : [];
    return events.map(ev => {
        if (ev === null || typeof ev !== 'object') return null;
        const start = Date.parse(ev.start);
        const end = Date.parse(ev.end);
        if (typeof ev.id !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(ev.id) || !isFinite(start) || !isFinite(end)
            || end <= start || typeof ev.url !== 'string' || !/^https:\/\/[^\s]+$/.test(ev.url)) return null;
        return { id: ev.id, start, end, url: ev.url };
    }).filter(ev => ev !== null && ev.end > now).sort((a, b) => a.start - b.start)[0] || null;
}

/* the parts of a moment in Berlin, German names */
function reviewParts(ms, options) {
    const parts = {};
    new Intl.DateTimeFormat('de-DE', { timeZone: REVIEW_TZ, ...options }).formatToParts(new Date(ms))
        .forEach(part => { parts[part.type] = part.value; });
    return parts;
}

/* "11 Uhr" or "11:30 Uhr" */
function reviewTime(ms) {
    const p = reviewParts(ms, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return Number(p.hour) + (p.minute === '00' ? '' : ':' + p.minute) + ' Uhr';
}

function reviewDay(ms) {
    const p = reviewParts(ms, { year: 'numeric', month: '2-digit', day: '2-digit' });
    return p.year + '-' + p.month + '-' + p.day;
}

/* the texts of the card for an event at now */
function reviewCardTexts(ev, now) {
    const time = reviewTime(ev.start);
    const month = reviewParts(ev.start, { month: 'short' }).month.replace('.', '').toUpperCase(); // "JAN"
    const day = reviewParts(ev.start, { day: 'numeric' }).day;                                      // "15"
    const short = reviewParts(ev.start, { weekday: 'short' }).weekday.replace('.', '');
    const weekday = short + '.';                                                                     // "Fr."
    const title = reviewDay(now) === reviewDay(ev.start) ? REVIEW_TEXT.today(time) : REVIEW_TEXT.title(weekday, time);
    return { month, day, title };
}

/* "Freitag, 15. Januar 2027, 11:00 Uhr" */
function reviewLongDate(ev) {
    const date = new Intl.DateTimeFormat('de-DE', { timeZone: REVIEW_TZ, weekday: 'long', day: 'numeric', month: 'long',
        year: 'numeric' }).format(new Date(ev.start));
    const t = reviewParts(ev.start, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    return date + ', ' + t.hour + ':' + t.minute + ' Uhr';
}

function reviewHiddenFor(id) {
    try {
        return localStorage.getItem(REVIEW_HIDDEN_KEY) === id;
    } catch (e) {
        return false;
    }
}

function reviewEl(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
}

/* the announcement on top of "What's new" (renderNotes() in whats_new.js), or null */
function reviewAnnouncement(data) {
    if (!reviewGerman()) return null;
    const ev = reviewNextEvent(data, Date.now());
    if (ev === null) return null;
    const sec = reviewEl('section', 'wn-ann'); // not .wn-rel: no release (tests count those)
    sec.lang = 'de';
    sec.dataset.review = ev.id;
    const h = reviewEl('h3', 'wn-rel-h');
    h.appendChild(reviewEl('span', 'wn-rel-n', REVIEW_TEXT.label));
    sec.appendChild(h);
    const ul = reviewEl('ul', 'wn-items');
    const li = reviewEl('li', 'wn-item');
    const head = reviewEl('div', 'wn-item-h');
    head.appendChild(reviewEl('h4', 'wn-item-t', REVIEW_TEXT.noteTitle));
    li.appendChild(head);
    li.appendChild(reviewEl('p', 'wn-item-x', REVIEW_TEXT.noteText(reviewLongDate(ev))));
    const links = typeof notesLinks === 'function' ? notesLinks([{ label: REVIEW_TEXT.noteLink, url: ev.url }]) : null;
    if (links !== null) li.appendChild(links);
    ul.appendChild(li);
    sec.appendChild(ul);
    return sec;
}

/* the room (px) left of the deck's cards for the card: the deck is centred in the strip; a scrolling deck has none */
function reviewRoom(card) {
    const strip = document.getElementById('down-container');
    const ctl = document.getElementById('ctl');
    const first = ctl !== null ? ctl.firstElementChild : null;
    if (strip === null || first === null || strip.classList.contains('more-left')) return 0;
    return first.getBoundingClientRect().left - strip.getBoundingClientRect().left - card.offsetLeft - REVIEW_ROOM_GAP;
}

/* fitted into the room: up to REVIEW_MAX_W wide; when the strip is too low for all of it, without the middle line
 * (rh-short); false when it does not fit at all (narrower than REVIEW_MIN_W or still too high) */
function reviewFit(card) {
    if (getComputedStyle(card).display === 'none') return false; // phones, touch layouts (style.css)
    const room = reviewRoom(card);
    if (room < REVIEW_MIN_W) return false;
    card.style.width = Math.min(REVIEW_MAX_W, Math.floor(room)) + 'px';
    card.classList.remove('rh-short');
    if (card.scrollHeight > card.clientHeight + 1) card.classList.add('rh-short');
    return card.scrollHeight <= card.clientHeight + 1;
}

/* who may see the card: a player while alone on the board (no other person present), an observer always */
function reviewForMe(json) {
    if (json === null || typeof json !== 'object') return false;
    if (json.player_type === 'OBSERVER') return true;
    if (json.player_type !== 'PLAYER') return false;
    const players = Array.isArray(json.players) ? json.players.filter(p => p && p.away !== true).length : 0;
    const observers = Array.isArray(json.observers) ? json.observers.length : 0;
    return players + observers <= 1;
}

/* the card: with every board state shown (updateDom() in script.js), on resize and once the notes are there */
function syncReviewHint(json) {
    if (json !== undefined) gReviewJson = json;
    const card = document.getElementById('review_hint');
    if (card === null) return;
    const now = Date.now();
    const ev = gReviewEvent !== null && gReviewEvent.end > now ? gReviewEvent : null;
    const presenter = document.documentElement.classList.contains('pk-presenter')
        || document.documentElement.classList.contains('pk-remote');
    const show = ev !== null && !presenter && !reviewHiddenFor(ev.id) && reviewForMe(gReviewJson);
    if (!show) {
        if (!card.hidden) card.hidden = true;
        return;
    }
    const t = reviewCardTexts(ev, now);
    card.dataset.review = ev.id;
    card.querySelector('.rh-cal-m').textContent = t.month;
    card.querySelector('.rh-cal-d').textContent = t.day;
    card.querySelector('.rh-t').textContent = t.title;
    const link = card.querySelector('.rh-link');
    if (link.getAttribute('href') !== ev.url) link.setAttribute('href', ev.url);
    // shown first (hidden from sight while measured), then kept only with room left of the cards
    card.classList.add('rh-measure');
    card.hidden = false;
    const fits = reviewFit(card);
    card.classList.remove('rh-measure');
    card.hidden = !fits;
}

function reviewClose() {
    const card = document.getElementById('review_hint');
    if (card === null) return;
    try { localStorage.setItem(REVIEW_HIDDEN_KEY, card.dataset.review || ''); } catch (e) { /* only for this page */ }
    if (gReviewEvent !== null) gReviewEvent = { ...gReviewEvent, end: 0 }; // gone for this page in any case
    card.hidden = true;
}

document.addEventListener('DOMContentLoaded', () => {
    const card = document.getElementById('review_hint');
    if (card === null) return;
    card.querySelector('.rh-t').textContent = '';
    card.querySelector('.rh-x').textContent = REVIEW_TEXT.text;
    card.querySelector('.rh-link-t').textContent = REVIEW_TEXT.join;
    card.querySelector('.rh-close').setAttribute('aria-label', REVIEW_TEXT.close);
    card.querySelector('.rh-close').addEventListener('click', reviewClose);
    // the notes only for German browsers, not in the presenter window (once per page, shared with "What's new")
    if (!reviewGerman() || (typeof isRemote === 'function' && isRemote()) || typeof notesData !== 'function') return;
    notesData().then(data => {
        gReviewEvent = reviewNextEvent(data, Date.now());
        syncReviewHint();
    }, () => { /* no notes, no card */ });
    window.addEventListener('resize', () => syncReviewHint());
});
