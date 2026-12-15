'use strict';
/*
 * B-178: the "Team-Check" box, a teaser for the Team-Navigator on komplexitaeter.de (in German). Docked at the left
 * edge of the window like the review hint (B-177, review_hint.js; same look: classes review-hint / rh-*), folded to a
 * small tab "Team-Check" first; a click unfolds it: a question, two quotes from two different fields of the
 * navigator as links (new tab), "Trifft beides nicht zu" and a small note where the links lead.
 * Who: observers (for a start, Andreas 2026-12-13) with a German browser, the team setting Tips on (show_tips, B-96), not in presenter
 * mode / the presenter window, not on phones / touch layouts (style.css). Only one box at a time: the review hint wins
 * (reviewBlocksTeamCheck() in review_hint.js), the Team-Check shows once it is closed or there is no event (any more).
 * B-180: steps aside while the Team-Check of the board is unlocked and on (the tile of teamcheck_tile.js).
 * A click on a quote or on "Trifft beides nicht zu" hides the box for today (Europe/Berlin, localStorage); × and
 * Escape only fold it.
 * The quotes come from the website (TEAM_CHECK_URL, CORS open), loaded only when the box would show, once per page,
 * with a plain fetch (no apiFetch: no X-Poker-User to a foreign host) and without cookies. A failure or a wrong
 * format: no box, no message. Nothing goes to the website but the link with the quote numbers; no tracking here (the
 * website counts ref=agile-poker). Plain text only (textContent / setAttribute). Reads nothing of other files at the
 * top level.
 */

const TEAM_CHECK_URL = 'https://www.komplexitaeter.de/wp-content/uploads/kx-navigator/quotes.json';
const TEAM_CHECK_HIDDEN_KEY = 'TEAM_CHECK_HIDDEN'; // the day (YYYY-MM-DD, Berlin) the box was answered
const TEAM_CHECK_TZ = 'Europe/Berlin';

const TEAM_CHECK_TEXT = {
    tab: 'Team-Check?',
    tabOpen: 'Team-Check', // unfolded: the question below asks already (Andreas, 2026-12-13)
    open: 'Team-Check öffnen',
    fold: 'Team-Check einklappen',
    question: 'Was hört man in eurem Team häufiger?',
    or: 'oder',
    none: 'Trifft beides nicht zu',
    note: 'Führt zum Team-Navigator auf komplexitaeter.de',
    close: 'Team-Check einklappen',
};

let gTeamCheckJson = null;   // the board state shown last
let gTeamCheckDeferred = false; // the review hint was closed with × on this page: wait for the next new round
let gTeamCheckReady = 0;     // cards on the table in the board state shown last (a new round: from >0 to 0)
let gTeamCheckOpen = false;  // unfolded (this page only)
let gTeamCheckData = null;   // null: not asked yet; a promise while loading; then the checked data or false

/* the browser's first language is German (same rule as reviewGerman()) */
function teamCheckGerman() {
    const langs = Array.isArray(navigator.languages) && navigator.languages.length > 0 ? navigator.languages : [];
    const first = String(langs[0] || navigator.language || '');
    return first.toLowerCase().startsWith('de');
}

/* today in Berlin, YYYY-MM-DD */
function teamCheckToday() {
    const parts = {};
    new Intl.DateTimeFormat('en-GB', { timeZone: TEAM_CHECK_TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(new Date()).forEach(part => { parts[part.type] = part.value; });
    return parts.year + '-' + parts.month + '-' + parts.day;
}

function teamCheckHiddenToday() {
    try {
        return localStorage.getItem(TEAM_CHECK_HIDDEN_KEY) === teamCheckToday();
    } catch (e) {
        return false;
    }
}

/* the quotes file, checked: {link, felder: [{id, zitate}]} with at least two usable fields, else null */
function teamCheckValid(data) {
    if (data === null || typeof data !== 'object') return null;
    const link = data.link;
    if (typeof link !== 'string' || !link.startsWith('https://www.komplexitaeter.de/')) return null;
    if (!Array.isArray(data.felder) || data.felder.length > 50) return null;
    const fields = data.felder.filter(f => f !== null && typeof f === 'object' && typeof f.id === 'string'
        && /^[a-z]+$/.test(f.id) && Array.isArray(f.zitate) && f.zitate.length > 0
        && f.zitate.length <= 50
        && f.zitate.every(q => typeof q === 'string' && q.trim() !== '' && q.length <= 300));
    if (fields.length < 2 || fields.length !== data.felder.length) return null;
    return { link, fields: fields.map(f => ({ id: f.id, quotes: f.zitate.slice() })) };
}

/* loads the quotes once per page; resolves to the checked data or false */
function teamCheckLoad() {
    if (gTeamCheckData === null) {
        gTeamCheckData = fetch(TEAM_CHECK_URL, { credentials: 'omit', cache: 'default', referrerPolicy: 'no-referrer' })
            .then(r => r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status)))
            .then(data => teamCheckValid(data) || false, () => false)
            .then(data => {
                gTeamCheckData = data;
                syncTeamCheck();
                return data;
            });
    }
    return gTeamCheckData;
}

/* everything but the data allows the box */
function teamCheckWanted(json) {
    if (json === null || typeof json !== 'object') return false;
    if (json.player_type !== 'OBSERVER') return false; // observers only for a start (Andreas, 2026-12-13)
    if (gTeamCheckDeferred) return false; // not right after closing the review hint (teamCheckDefer())
    if (json.show_tips === 0) return false;
    // B-180: the Team-Check tile (teamcheck_tile.js) takes over while the Team-Check is on for the board
    if (json.teamcheck && json.teamcheck.unlocked === true && json.teamcheck.on) return false;
    const html = document.documentElement.classList;
    if (html.contains('pk-presenter') || html.contains('pk-remote')) return false;
    if (typeof isRemote === 'function' && isRemote()) return false;
    if (!teamCheckGerman() || teamCheckHiddenToday()) return false;
    // only on large screens with a mouse (style.css hides it elsewhere; no load there either)
    if (!window.matchMedia('(min-width: 800px) and (hover: hover) and (pointer: fine)').matches) return false;
    // one box at a time: the review hint wins
    return !(typeof reviewBlocksTeamCheck === 'function' && reviewBlocksTeamCheck());
}

/* the link of a quote: {feldA}/{indexA} the upper one, {feldB}/{indexB} the lower one, {gewaehlt} 0 or 1 */
function teamCheckHref(link, a, b, chosen) {
    const values = {
        feldA: encodeURIComponent(a.id), indexA: String(a.index),
        feldB: encodeURIComponent(b.id), indexB: String(b.index),
        gewaehlt: String(chosen),
    };
    return link.replace(/\{(feldA|indexA|feldB|indexB|gewaehlt)\}/g, (m, key) => values[key]);
}

/* two random quotes of two different fields */
function teamCheckPick(data) {
    const i = Math.floor(Math.random() * data.fields.length);
    let j = Math.floor(Math.random() * (data.fields.length - 1));
    if (j >= i) j += 1;
    return [data.fields[i], data.fields[j]].map(f => {
        const index = Math.floor(Math.random() * f.quotes.length);
        return { id: f.id, index, text: f.quotes[index] };
    });
}

function teamCheckFill(data) {
    const box = document.getElementById('team_check');
    const [a, b] = teamCheckPick(data);
    const quotes = box.querySelectorAll('.tc-quote');
    [a, b].forEach((q, n) => {
        quotes[n].textContent = q.text;
        quotes[n].setAttribute('href', teamCheckHref(data.link, a, b, n));
        quotes[n].dataset.field = q.id;
        quotes[n].dataset.index = String(q.index);
    });
}

/* Andreas: after the review hint is closed with ×, the Team-Check does not follow at once but with the next new round,
 * started by anyone ("New round" / "Restart round": the cards on the table go from some to none, syncTeamCheck(); the
 * own click at once, teamCheckRelease() in newRound() of script.js); otherwise on the next page load (only this page's
 * flag, nothing stored). The review event ending by itself shows it at once. */
function teamCheckDefer() {
    gTeamCheckDeferred = true;
    syncTeamCheck();
}

function teamCheckRelease() {
    if (!gTeamCheckDeferred) return;
    gTeamCheckDeferred = false;
    syncTeamCheck();
}

/* the box: with every board state shown (updateDom() in script.js), when the quotes arrive and when the review hint
 * changes (review_hint.js) */
function syncTeamCheck(json) {
    if (json !== undefined && json !== null && typeof json === 'object') {
        const ready = Number(json.ready_players_count) || 0;
        if (gTeamCheckDeferred && gTeamCheckReady > 0 && ready === 0) gTeamCheckDeferred = false; // a new round
        gTeamCheckReady = ready;
    }
    if (json !== undefined) gTeamCheckJson = json;
    const box = document.getElementById('team_check');
    if (box === null) return;
    const wanted = teamCheckWanted(gTeamCheckJson);
    if (wanted && gTeamCheckData === null) teamCheckLoad();
    const data = gTeamCheckData !== null && typeof gTeamCheckData === 'object' && !(gTeamCheckData instanceof Promise)
        ? gTeamCheckData : null;
    if (!wanted || data === null) {
        if (!box.hidden) box.hidden = true;
        if (gTeamCheckOpen) gTeamCheckOpen = false;
        return;
    }
    const tab = box.querySelector('.tc-tab');
    box.classList.toggle('rh-open', gTeamCheckOpen);
    tab.setAttribute('aria-expanded', gTeamCheckOpen ? 'true' : 'false');
    tab.setAttribute('aria-label', gTeamCheckOpen ? TEAM_CHECK_TEXT.fold : TEAM_CHECK_TEXT.open);
    box.querySelector('.tc-main').hidden = !gTeamCheckOpen;
    const label = box.querySelector('.tc-tab-t');
    const labelText = gTeamCheckOpen ? TEAM_CHECK_TEXT.tabOpen : TEAM_CHECK_TEXT.tab;
    if (label.textContent !== labelText) label.textContent = labelText;
    box.hidden = false;
}

function teamCheckToggle(open) {
    if (open && !gTeamCheckOpen && gTeamCheckData && !(gTeamCheckData instanceof Promise)) teamCheckFill(gTeamCheckData);
    gTeamCheckOpen = open;
    syncTeamCheck();
}

/* answered (a quote or "Trifft beides nicht zu"): gone for today */
function teamCheckDone() {
    try { localStorage.setItem(TEAM_CHECK_HIDDEN_KEY, teamCheckToday()); } catch (e) { /* only for this page */ }
    gTeamCheckOpen = false;
    const box = document.getElementById('team_check');
    if (box !== null) box.hidden = true;
}

document.addEventListener('DOMContentLoaded', () => {
    const box = document.getElementById('team_check');
    if (box === null) return;
    box.querySelector('.tc-tab-t').textContent = TEAM_CHECK_TEXT.tab;
    box.querySelector('.tc-q').textContent = TEAM_CHECK_TEXT.question;
    box.querySelector('.tc-or').textContent = TEAM_CHECK_TEXT.or;
    box.querySelector('.tc-none').textContent = TEAM_CHECK_TEXT.none;
    box.querySelector('.tc-note').textContent = TEAM_CHECK_TEXT.note;
    box.querySelector('.tc-close').setAttribute('aria-label', TEAM_CHECK_TEXT.close);
    box.querySelector('.tc-tab').addEventListener('click', () => teamCheckToggle(!gTeamCheckOpen));
    box.querySelector('.tc-close').addEventListener('click', event => {
        teamCheckToggle(false);
        // focus back on the tab only for the keyboard (detail 0): after a mouse click a focused tab would show its
        // focus ring (Safari) and keep the text slid out
        if (event.detail === 0) box.querySelector('.tc-tab').focus();
    });
    // the link opens in the new tab first (default action), then the box goes
    box.querySelectorAll('.tc-quote').forEach(a => a.addEventListener('click', () => setTimeout(teamCheckDone, 0)));
    box.querySelector('.tc-none').addEventListener('click', teamCheckDone);
    // Escape folds an unfolded box, unless a dialog has the key
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !gTeamCheckOpen || box.hidden) return;
        if (document.querySelector('dialog[open]') !== null) return;
        teamCheckToggle(false);
        box.querySelector('.tc-tab').focus();
    });
});
