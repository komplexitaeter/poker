'use strict';
/*
 * B-177: a hint for our "Agile Poker Review" (an open online session, in German). Two places, both only for browsers
 * whose first language is German (reviewGerman()) and only until the next event has ended:
 * - a card docked at the left edge of the window, vertically centred, like a tab (#review_hint, board.html; fixed,
 *   below menus and dialogs), only for OBSERVERS (Andreas, 2026-12-12): folded to a small tab with the calendar sheet
 *   (a button: a click unfolds it, a click or Escape folds it). Players never see it.
 *   Never in presenter mode, in the presenter window, on phones / touch layouts (style.css). Only the × keeps it away
 *   for this event (localStorage), the next event may show again.
 * - an announcement card on top of "What's new" (reviewAnnouncement(), called by renderNotes() in whats_new.js), also
 *   on phones; it never lights the red dot.
 * Ground rule (Andreas, 2026-12-12): never expose the moderator in front of the team - nothing on the table, no modal,
 * no sound, no animation.
 * The events are a list in release_notes.json ("events": [{id, start, end, url}]); the next one not ended yet is
 * shown, a later event needs only a new entry. The texts come from here (German), date and time in Europe/Berlin.
 * Plain text only (textContent). Reads nothing of other files at the top level.
 */

const REVIEW_TZ = 'Europe/Berlin';
const REVIEW_HIDDEN_KEY = 'REVIEW_HINT_HIDDEN'; // the id of the event whose card was closed with ×

const REVIEW_TEXT = {
    // Delia: day and time never apart ("Fr. 11 Uhr" on one line): no-break spaces, the text stays the same
    title: (weekday, time) => 'Agile Poker Review, ' + (weekday + ' ' + time).replace(/ /g, '\u00a0'),
    today: time => 'Heute ' + time.replace(/ /g, '\u00a0') + ': Agile Poker Review',
    text: 'Was ist neu, was wünscht ihr euch? Offen für alle, online.',
    join: 'Dabei sein →',
    close: 'Hinweis ausblenden',
    open: 'Agile Poker Review – Hinweis öffnen',
    fold: 'Agile Poker Review – Hinweis einklappen',
    label: 'Ankündigung',
    noteTitle: 'Agile Poker Review: Sei dabei',
    noteText: when => 'Wir zeigen live, was sich in Agile Poker getan hat, schauen uns ein, zwei Neuerungen genauer an '
        + 'und sprechen über offene Fragen für die Zukunft. Offen für alle, 45 Minuten, online, auf Deutsch. ' + when + '.',
    noteLink: 'Mehr erfahren und in den Kalender eintragen',
};

let gReviewEvent = null;   // the next event (null: none, not loaded, or not a German browser)
let gReviewJson = null;    // the board state shown last (for a check after the notes arrive)
let gReviewOpen = false;   // an observer unfolded the tab (this page only)
let gReviewReady = false;  // B-178: the notes have answered (or are never asked): the card's decision is final
let gReviewTimer = null;   // the next moment the texts change without a new board state (see reviewArm())
const REVIEW_MAX_DELAY = 20 * 24 * 3600 * 1000; // below the setTimeout limit (about 24.8 days): longer waits re-arm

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

/* the calendar sheet "JAN" over "15" (decorative: the date is in the texts) */
function reviewCalendar(t) {
    const cal = reviewEl('span', 'rh-cal');
    cal.setAttribute('aria-hidden', 'true');
    cal.append(reviewEl('span', 'rh-cal-m', t.month), reviewEl('span', 'rh-cal-d', t.day));
    return cal;
}

/* the announcement on top of "What's new" (renderNotes() in whats_new.js), or null */
function reviewAnnouncement(data) {
    if (!reviewGerman()) return null;
    const ev = reviewNextEvent(data, Date.now());
    if (ev === null) return null;
    // a card of its own (not .wn-rel: no release, tests count those): the label, the calendar sheet, title, text, link
    const sec = reviewEl('section', 'wn-ann');
    sec.lang = 'de';
    sec.dataset.review = ev.id;
    sec.appendChild(reviewEl('p', 'wn-ann-l', REVIEW_TEXT.label));
    const box = reviewEl('div', 'wn-ann-card');
    const t = reviewCardTexts(ev, Date.now());
    box.appendChild(reviewCalendar(t));
    const body = reviewEl('div', 'wn-ann-body');
    body.appendChild(reviewEl('h4', 'wn-item-t', REVIEW_TEXT.noteTitle));
    body.appendChild(reviewEl('p', 'wn-item-x', REVIEW_TEXT.noteText(reviewLongDate(ev))));
    const links = typeof notesLinks === 'function' ? notesLinks([{ label: REVIEW_TEXT.noteLink, url: ev.url }]) : null;
    if (links !== null) body.appendChild(links);
    box.appendChild(body);
    sec.appendChild(box);
    return sec;
}

/* who may see the card: observers only, as a small tab (Andreas, 2026-12-12); players never */
function reviewForMe(json) {
    return json !== null && typeof json === 'object' && json.player_type === 'OBSERVER';
}

/* B-178: one box at a time at the left edge, this card wins: the Team-Check (team_check.js) waits while the card shows
 * or may still show (an observer before the notes have answered) */
function reviewBlocksTeamCheck() {
    if (!reviewForMe(gReviewJson)) return false;
    const card = document.getElementById('review_hint');
    return !gReviewReady || (card !== null && !card.hidden);
}

/* the card: with every board state shown (updateDom() in script.js) and once the notes are there: the tab of an
 * observer, unfolded on request */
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
        if (typeof syncTeamCheck === 'function') syncTeamCheck(); // B-178
        return;
    }
    const observer = gReviewJson.player_type === 'OBSERVER';
    const open = !observer || gReviewOpen;
    const t = reviewCardTexts(ev, now);
    card.dataset.review = ev.id;
    card.querySelectorAll('.rh-cal-m').forEach(el => { el.textContent = t.month; });
    card.querySelectorAll('.rh-cal-d').forEach(el => { el.textContent = t.day; });
    card.querySelector('.rh-t').textContent = t.title;
    const link = card.querySelector('.rh-link');
    if (link.getAttribute('href') !== ev.url) link.setAttribute('href', ev.url);
    card.classList.toggle('rh-observer', observer);
    card.classList.toggle('rh-open', open);
    const tab = card.querySelector('.rh-tab');
    tab.hidden = !observer;
    tab.setAttribute('aria-expanded', open ? 'true' : 'false');
    tab.setAttribute('aria-label', open ? REVIEW_TEXT.fold : REVIEW_TEXT.open);
    card.querySelector('.rh-cal-static').hidden = observer;
    card.querySelector('.rh-main').hidden = !open;
    card.hidden = false;
    if (typeof syncTeamCheck === 'function') syncTeamCheck(); // B-178: hides it
}

/* midnight in Berlin at the start of the event day (ms) */
function reviewMidnight(ev) {
    const p = reviewParts(ev.start, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    return ev.start - ((Number(p.hour) * 60 + Number(p.minute)) * 60 + Number(p.second)) * 1000 - ev.start % 1000;
}

/* Sina: a lone board gets no pulls, so the card must change by itself: the title "Heute ..." from midnight of the
 * event day, card and announcement gone at the end. One timer, armed for the next of these moments */
function reviewArm() {
    if (gReviewTimer !== null) clearTimeout(gReviewTimer);
    gReviewTimer = null;
    const ev = gReviewEvent;
    const now = Date.now();
    if (ev === null || ev.end <= now) return;
    let at = ev.end;
    if (reviewDay(now) !== reviewDay(ev.start)) {
        const midnight = reviewMidnight(ev);
        // a day with a clock change could put the computed midnight an hour off: then look again in an hour
        at = midnight > now ? midnight : Math.min(now + 3600 * 1000, ev.end);
    }
    gReviewTimer = setTimeout(reviewTick, Math.min(Math.max(at - now, 0) + 50, REVIEW_MAX_DELAY));
}

function reviewTick() {
    gReviewTimer = null;
    syncReviewHint();
    const dialog = document.getElementById('whats_new');
    if (dialog !== null && dialog.open && typeof notesData === 'function' && typeof renderNotes === 'function') {
        notesData().then(data => renderNotes(data), () => { /* the shown notes stay */ });
    }
    reviewArm();
}

/* an observer folds / unfolds the tab */
function reviewToggle(open) {
    gReviewOpen = open;
    syncReviewHint();
}

function reviewClose() {
    const card = document.getElementById('review_hint');
    if (card === null) return;
    try { localStorage.setItem(REVIEW_HIDDEN_KEY, card.dataset.review || ''); } catch (e) { /* only for this page */ }
    if (gReviewEvent !== null) gReviewEvent = { ...gReviewEvent, end: 0 }; // gone for this page in any case
    card.hidden = true;
    // B-178: the Team-Check follows with the own next "New round" (teamCheckDefer() in team_check.js), not at once
    if (typeof teamCheckDefer === 'function') teamCheckDefer();
}

document.addEventListener('DOMContentLoaded', () => {
    const card = document.getElementById('review_hint');
    if (card === null) return;
    card.querySelector('.rh-t').textContent = '';
    card.querySelector('.rh-x').textContent = REVIEW_TEXT.text;
    card.querySelector('.rh-link-t').textContent = REVIEW_TEXT.join;
    card.querySelector('.rh-close').setAttribute('aria-label', REVIEW_TEXT.close);
    card.querySelector('.rh-close').addEventListener('click', reviewClose);
    card.querySelector('.rh-tab').addEventListener('click', () => reviewToggle(!gReviewOpen));
    // Escape folds an unfolded tab, unless a dialog or the menu has the key
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !gReviewOpen || card.hidden || !card.classList.contains('rh-observer')) return;
        if (document.querySelector('dialog[open]') !== null) return;
        reviewToggle(false);
        card.querySelector('.rh-tab').focus();
    });
    // the notes only for German browsers, not in the presenter window (once per page, shared with "What's new")
    if (!reviewGerman() || (typeof isRemote === 'function' && isRemote()) || typeof notesData !== 'function') {
        gReviewReady = true;
        return;
    }
    notesData().then(data => {
        gReviewEvent = reviewNextEvent(data, Date.now());
        gReviewReady = true;
        syncReviewHint();
        reviewArm();
    }, () => {
        gReviewReady = true; // no notes, no card
        syncReviewHint();
    });
});
