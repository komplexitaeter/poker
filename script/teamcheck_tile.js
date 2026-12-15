'use strict';
/*
 * B-180 steps 3 and 4: the Team-Check tile at the left edge (BACKLOG.md B-180). Same look and place as the review
 * hint (B-177): classes review-hint / rh-* / tc-*, inside the column .edge-tiles of board.html (this tile on top, the
 * review's JAN 15 below). Folded: the badge symbol, plus a small pink dot while there is a statement for today not
 * answered yet, and a "!" when the answers point at a topic (alert) that was not seen yet in this browser (both can
 * show; unfolding while topics are shown marks that topic set as seen, localStorage TEAMCHECK_SEEN). Unfolded, in this order: the statement of
 * the day (the question, the statement, four answers, "Makes no sense for us" and "Not today"; after an answer the
 * thanks, on a later visit "You already answered today."), the status (collecting / calm / notice or alert with 1-3
 * topic links; the "!" folded only for alert)
 * (who takes part only in the admin of stats.php).
 * Who: everyone at the board (players and observers), all browser languages (texts English, German for German
 * browsers; the statement in the language the server sends, with its lang), once the board is unlocked and the team
 * switch is on (dao "teamcheck"). Never in presenter mode / the presenter window, not on phones / touch layouts
 * (style.css).
 * Pseudonymous: a random secret per browser (localStorage TEAMCHECK_SECRET), the server only gets SHA-256(secret +
 * board id), in the POST body. Plain fetch, NOT apiFetch(): no X-Poker-User, no cookies. Without crypto.subtle no tile.
 * The statement is asked only when the tile first shows, when it is unfolded, on a new day and after the own answer,
 * never with every board state. "Not today" hides the statement (the status stays) for the day the
 * server named (localStorage, only that day's boards, at most 20). Topic links only to TCT_LINK_PREFIX, new tab,
 * rel=noopener and referrerpolicy=origin (the referrer is the app, never the board: privacy statement, Andreas). Plain text only (textContent / setAttribute). Reads nothing of other files at the top level.
 */

const TCT_SECRET_KEY = 'TEAMCHECK_SECRET';
const TCT_SKIP_KEY = 'TEAMCHECK_NOT_TODAY'; // {date, boards: [...]}: "Not today" on these boards on that day only
const TCT_SKIP_MAX = 20;
// {board: signature}: the topic set (shown ids, strongest first) seen unfolded on this board; at most TCT_SKIP_MAX boards
const TCT_SEEN_KEY = 'TEAMCHECK_SEEN';
const TCT_TZ = 'Europe/Berlin';
const TCT_LINK_PREFIX = 'https://www.komplexitaeter.de/';

const TCT_TEXT = {
    en: {
        tab: 'Team-Check',
        open: 'Open Team-Check',
        fold: 'Fold Team-Check',
        question: 'How well does this statement fit your team?',
        answers: [['3', 'Fully true'], ['2', 'Rather true'], ['1', 'Hardly true'], ['0', 'Not true at all']],
        none: 'Makes no sense for us',
        skip: 'Not today',
        thanks: "Thanks! That's enough for today.",
        done: 'You already answered today.',
        full: 'Enough answers for today.',
        failed: 'That did not work. Please try again.',
        dot: 'A statement for today',
        mark: 'A topic stands out',
        // the folded tab with its marks (aria-label): open + the marks shown
        openWith: (marks) => 'Open Team-Check (' + marks.join(', ') + ')',
        // one text for every way to the first assessment, no numbers; the bar shows how far (Andreas, 2026-12-15)
        collecting: 'Not enough answers yet for a first assessment.',
        progress: 'Progress to the first assessment',
        calm: 'Nothing unusual in your answers.',
        alert: 'Something to look at:',
        pageDe: ' (de)',
    },
    de: {
        tab: 'Team-Check',
        open: 'Team-Check öffnen',
        fold: 'Team-Check einklappen',
        question: 'Wie sehr passt dieser Satz zu eurem Team?',
        answers: [['3', 'trifft voll zu'], ['2', 'trifft eher zu'], ['1', 'trifft kaum zu'], ['0', 'trifft gar nicht zu']],
        none: 'ergibt für uns keinen Sinn',
        skip: 'Heute nicht',
        thanks: 'Danke! Für heute genügt das.',
        done: 'Du hast heute schon geantwortet.',
        full: 'Für heute sind genug Antworten da.',
        failed: 'Das hat nicht geklappt. Bitte noch einmal versuchen.',
        dot: 'Ein Satz für heute',
        mark: 'Ein Thema sticht heraus',
        openWith: (marks) => 'Team-Check öffnen (' + marks.join(', ') + ')',
        collecting: 'Noch zu wenige Antworten, um eine erste Einschätzung abgeben zu können.',
        progress: 'Fortschritt bis zur ersten Einschätzung',
        calm: 'Keine Auffälligkeiten in euren Antworten.',
        alert: 'Darauf könntet ihr schauen:',
        pageDe: '',
    },
};

let gTctJson = null;      // the board state shown last
let gTctOpen = false;     // unfolded (this page only)
let gTctHash = null;      // null: not computed; a promise; then the hash (64 hex) or false (no crypto / storage)
let gTctBoard = null;     // the board the state below belongs to
let gTctDay = null;       // the local Berlin day of the last request (a new day asks again)
let gTctLoading = null;   // the running request (a promise) or null
let gTctRev = null;       // dao teamcheck.rev at the start of the last request (another answer moves it: load again)
// the state from the server: null (not asked / failed) or {date, mode: 'ask'|'thanks'|'done'|'full', statement, status}
let gTctState = null;
let gTctBusy = false;     // an answer is on its way
let gTctFailed = false;   // the last answer failed (network or server): a calm note, the buttons stay

function tctLang() {
    const langs = Array.isArray(navigator.languages) && navigator.languages.length > 0 ? navigator.languages : [];
    const first = String(langs[0] || navigator.language || '');
    return first.toLowerCase().startsWith('de') ? 'de' : 'en';
}

function tctText() {
    return TCT_TEXT[tctLang()];
}

/* today in Berlin, YYYY-MM-DD (the server's day as well) */
function tctToday() {
    const parts = {};
    new Intl.DateTimeFormat('en-GB', { timeZone: TCT_TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
        .formatToParts(new Date()).forEach(part => { parts[part.type] = part.value; });
    return parts.year + '-' + parts.month + '-' + parts.day;
}

/* the browser's secret (created once, 32 random bytes as hex) and SHA-256(secret + board) as hex; false if impossible */
function tctComputeHash(board) {
    const c = window.crypto;
    if (!c || !c.subtle || typeof c.getRandomValues !== 'function' || typeof TextEncoder !== 'function') {
        return Promise.resolve(false);
    }
    let secret = null;
    try {
        secret = localStorage.getItem(TCT_SECRET_KEY);
        if (typeof secret !== 'string' || !/^[0-9a-f]{64}$/.test(secret)) {
            const bytes = new Uint8Array(32);
            c.getRandomValues(bytes);
            secret = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
            localStorage.setItem(TCT_SECRET_KEY, secret);
        }
    } catch (e) {
        return Promise.resolve(false); // no storage: a new secret per page would count one person many times
    }
    return c.subtle.digest('SHA-256', new TextEncoder().encode(secret + board))
        .then(buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join(''), () => false);
}

/* "Not today": {date, boards} of the day, else empty */
function tctSkipped() {
    try {
        const data = JSON.parse(localStorage.getItem(TCT_SKIP_KEY) || 'null');
        if (data === null || typeof data !== 'object' || typeof data.date !== 'string' || !Array.isArray(data.boards)) {
            return { date: '', boards: [] };
        }
        return { date: data.date, boards: data.boards.filter(b => typeof b === 'string').slice(-TCT_SKIP_MAX) };
    } catch (e) {
        return { date: '', boards: [] };
    }
}

/* "Not today" on this board for the server's day (not the browser clock: it may be off) */
function tctSkippedOn(board, date) {
    const s = tctSkipped();
    return s.date === date && s.boards.includes(board);
}

/* everything but the server allows the tile */
function tctWanted(json) {
    if (json === null || typeof json !== 'object') return false;
    if (json.player_type !== 'PLAYER' && json.player_type !== 'OBSERVER') return false;
    const tc = json.teamcheck;
    if (tc === null || typeof tc !== 'object' || tc.unlocked !== true || !tc.on) return false;
    const html = document.documentElement.classList;
    if (html.contains('pk-presenter') || html.contains('pk-remote')) return false;
    if (typeof isRemote === 'function' && isRemote()) return false;
    if (typeof t !== 'string' || t === '') return false;
    // only on large screens with a mouse (style.css hides it elsewhere; no request there either)
    return window.matchMedia('(min-width: 800px) and (hover: hover) and (pointer: fine)').matches;
}

/* POST to one of the pseudonymous endpoints: plain fetch, no X-Poker-User, no cookies */
function tctPost(script, fields) {
    return fetch('./api/' + script + '?t=' + encodeURIComponent(t), {
        method: 'POST',
        body: new URLSearchParams(fields),
        credentials: 'omit',
        cache: 'no-store',
    }).then(r => r.json().catch(() => ({})).then(body => ({ status: r.status, body })));
}

function tctHashFor(board) {
    if (gTctBoard !== board) {
        gTctBoard = board;
        gTctHash = null;
        gTctState = null;
        gTctDay = null;
    }
    if (gTctHash === null) {
        gTctHash = tctComputeHash(board).then(h => {
            if (gTctBoard === board) gTctHash = h;
            return h;
        });
    }
    return Promise.resolve(gTctHash);
}

/* dao teamcheck.rev: a number, or null (locked, off, schema block not run yet) */
function tctRev(json) {
    const tc = json !== null && typeof json === 'object' ? json.teamcheck : null;
    return tc !== null && typeof tc === 'object' && typeof tc.rev === 'number' ? tc.rev : null;
}

/* asks the server for today's statement (once at a time); the tile follows */
function tctLoad() {
    if (gTctLoading !== null) return gTctLoading;
    const board = t;
    gTctDay = tctToday();
    gTctRev = tctRev(gTctJson);
    gTctLoading = tctHashFor(board).then(h => {
        if (!h) return null;
        return tctPost('teamcheck_today.php', { h, lang: tctLang() }).then(res => {
            if (gTctBoard !== board) return null;
            const b = res.body || {};
            if (res.status === 200 && typeof b.date === 'string') {
                const status = b.status !== null && typeof b.status === 'object' ? b.status : null;
                if (b.answered_today === true) {
                    // keep the thanks of the own answer (or the full day) on this page
                    const keep = gTctState !== null && gTctState.date === b.date
                        && (gTctState.mode === 'thanks' || gTctState.mode === 'full');
                    gTctState = { date: b.date, mode: keep ? gTctState.mode : 'done', statement: null, status };
                } else if (b.statement && typeof b.statement.id === 'string' && typeof b.statement.text === 'string') {
                    const full = gTctState !== null && gTctState.date === b.date && gTctState.mode === 'full';
                    gTctState = full ? { ...gTctState, status }
                        : { date: b.date, mode: 'ask', statement: b.statement, status };
                } else {
                    gTctState = null;
                }
            } else {
                gTctState = null; // locked, off (the board state follows), unavailable: no tile
            }
            return null;
        });
    }).catch(() => {
        gTctState = null;
    }).then(() => {
        gTctLoading = null;
        syncTeamcheckTile();
    });
    return gTctLoading;
}

function tctEl(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
}

/* the statement of the day may show: open today and not "Not today" */
function tctAsking() {
    return gTctState !== null && gTctState.mode === 'ask' && !tctSkippedOn(t, gTctState.date);
}

/* the topic links of an alert: only to the website, as links in a list; null without one */
function tctTopics(status, tx) {
    const topics = Array.isArray(status.topics) ? status.topics.slice(0, 3) : [];
    const list = tctEl('ul', 'tct-topics');
    topics.forEach(topic => {
        if (topic === null || typeof topic !== 'object' || typeof topic.title !== 'string' || topic.title === ''
            || typeof topic.url !== 'string' || !topic.url.startsWith(TCT_LINK_PREFIX)) return;
        const item = tctEl('li', 'tct-topic');
        const link = tctEl('a', 'tct-topic-link', topic.title);
        link.setAttribute('href', topic.url);
        link.setAttribute('target', '_blank');
        link.setAttribute('rel', 'noopener');
        link.setAttribute('referrerpolicy', 'origin');
        if (topic.title_lang === 'de' || topic.title_lang === 'en') link.setAttribute('lang', topic.title_lang);
        item.appendChild(link);
        if (tx.pageDe !== '' && topic.url_lang === 'de') item.appendChild(tctEl('span', 'tct-topic-lang', tx.pageDe));
        list.appendChild(item);
    });
    return list.children.length > 0 ? list : null;
}

/* the status ("who takes part" dropped: Andreas, 2026-12-15, "Woche wirkt künstlich"; only in the admin) */
function tctStatus(body, status, tx) {
    if (status === null) return;
    const sec = tctEl('div', 'tct-status');
    if (status.state === 'collecting') {
        sec.appendChild(tctEl('p', 'tct-state tct-collecting', tx.collecting));
        // the way to the first assessment as a bar (no number shown); the value comes from the server, 0..99
        const value = Math.max(0, Math.min(100, Math.round(Number(status.progress) || 0)));
        const bar = tctEl('div', 'tct-progress');
        bar.setAttribute('role', 'progressbar');
        bar.setAttribute('aria-valuemin', '0');
        bar.setAttribute('aria-valuemax', '100');
        bar.setAttribute('aria-valuenow', String(value));
        bar.setAttribute('aria-label', tx.progress); // what the value is about (review Fred)
        bar.style.setProperty('--tct-progress', value + '%');
        bar.appendChild(tctEl('span', 'tct-progress-fill'));
        sec.appendChild(bar);
    } else if (status.state === 'calm') {
        sec.appendChild(tctEl('p', 'tct-state tct-calm', tx.calm));
    } else if (status.state === 'alert' || status.state === 'notice') { // topics from 1.5 always (Andreas)
        const list = tctTopics(status, tx);
        if (list !== null) {
            const box = tctEl('div', 'tct-alert-box'); // display only (Delia): the invitation as a box of its own
            box.appendChild(tctEl('p', 'tct-state tct-alert', tx.alert));
            box.appendChild(list);
            sec.appendChild(box);
        }
    }
    if (sec.children.length > 0) body.appendChild(sec);
}

/* the signature of the topics shown (ids of those with a link, strongest first); '' without one */
function tctTopicSig(status) {
    if (status === null || typeof status !== 'object' || (status.state !== 'alert' && status.state !== 'notice')
        || !Array.isArray(status.topics)) return '';
    return status.topics.slice(0, 3).filter(topic => topic !== null && typeof topic === 'object'
        && typeof topic.id === 'string' && typeof topic.title === 'string' && topic.title !== ''
        && typeof topic.url === 'string' && topic.url.startsWith(TCT_LINK_PREFIX)).map(topic => topic.id).join(',');
}

/* TEAMCHECK_SEEN: {board: signature}, the boards in the order last seen (oldest first) */
function tctSeenAll() {
    try {
        const data = JSON.parse(localStorage.getItem(TCT_SEEN_KEY) || 'null');
        if (data === null || typeof data !== 'object' || Array.isArray(data)) return {};
        const out = {};
        Object.keys(data).forEach(board => { if (typeof data[board] === 'string') out[board] = data[board]; });
        return out;
    } catch (e) {
        return {};
    }
}

/* the topic set shown on this board was seen (unfolded): remember it, at most TCT_SKIP_MAX boards */
function tctMarkSeen(board, sig) {
    const all = tctSeenAll();
    if (sig === '' || all[board] === sig) return;
    delete all[board];
    all[board] = sig; // last
    const boards = Object.keys(all).slice(-TCT_SKIP_MAX);
    const out = {};
    boards.forEach(b => { out[b] = all[b]; });
    try {
        localStorage.setItem(TCT_SEEN_KEY, JSON.stringify(out));
    } catch (e) { /* this page only */ }
}

/* "!" on the folded tab: the answers point at a topic (with at least one link to show), not seen yet in this browser */
function tctAlert() {
    const status = gTctState !== null ? gTctState.status : null;
    if (status === null || status.state !== 'alert') return false;
    const sig = tctTopicSig(status);
    return sig !== '' && tctSeenAll()[t] !== sig;
}

/* the unfolded body for the current state */
function tctFill(box, tx) {
    const body = box.querySelector('.tct-body');
    const state = gTctState;
    const asking = tctAsking();
    const key = JSON.stringify([state.mode, asking, state.statement ? state.statement.id : '', tctLang(), gTctBusy,
        gTctFailed, state.status]);
    if (body.dataset.key === key) return;
    body.dataset.key = key;
    body.replaceChildren();
    if (state.mode !== 'ask') {
        body.appendChild(tctEl('p', 'tct-msg', state.mode === 'thanks' ? tx.thanks
            : state.mode === 'full' ? tx.full : tx.done));
    } else if (asking) {
        body.appendChild(tctEl('p', 'tc-q', tx.question));
        const quote = tctEl('blockquote', 'tct-statement', state.statement.text);
        if (typeof state.statement.lang === 'string' && /^[a-z]{2}$/.test(state.statement.lang)) {
            quote.setAttribute('lang', state.statement.lang);
        }
        body.appendChild(quote);
        const list = tctEl('div', 'tct-answers');
        list.setAttribute('role', 'group');
        list.setAttribute('aria-label', tx.question);
        tx.answers.forEach(([value, label]) => {
            const btn = tctEl('button', 'tct-answer', label);
            btn.type = 'button';
            btn.dataset.value = value;
            btn.disabled = gTctBusy;
            list.appendChild(btn);
        });
        body.appendChild(list);
        const none = tctEl('button', 'tct-none', tx.none);
        none.type = 'button';
        none.dataset.value = 'null';
        none.disabled = gTctBusy;
        body.appendChild(none);
        if (gTctFailed) body.appendChild(tctEl('p', 'tct-msg tct-failed', tx.failed));
        const skip = tctEl('button', 'tct-skip', tx.skip);
        skip.type = 'button';
        body.appendChild(skip);
    }
    tctStatus(body, state.status || null, tx);
}

/* the tile: with every board state shown (updateDom() in script.js) and when the server answered */
function syncTeamcheckTile(json) {
    if (json !== undefined) gTctJson = json;
    const box = document.getElementById('teamcheck_tile');
    if (box === null) return;
    const wanted = tctWanted(gTctJson);
    if (wanted && gTctLoading === null && (gTctBoard !== t || gTctState === null && gTctDay === null
        || gTctDay !== tctToday())) {
        tctLoad(); // first show, or a new day
    } else if (wanted && gTctLoading === null && !gTctBusy && gTctState !== null && gTctBoard === t
        && tctRev(gTctJson) !== null && tctRev(gTctJson) !== gTctRev) {
        tctLoad(); // someone on the board answered: status and "!" live, folded too (one request at a time)
    }
    if (!wanted) {
        // switched off or locked again: ask afresh once it is back
        if (gTctJson && (!gTctJson.teamcheck || !gTctJson.teamcheck.on)) gTctDay = null;
    }
    if (!wanted || gTctState === null || gTctBoard !== t) {
        if (!box.hidden) box.hidden = true;
        if (gTctOpen) gTctOpen = false;
        return;
    }
    const tx = tctText();
    const lang = tctLang();
    if (box.getAttribute('lang') !== lang) box.setAttribute('lang', lang);
    const tab = box.querySelector('.tc-tab');
    box.classList.toggle('rh-open', gTctOpen);
    tab.setAttribute('aria-expanded', gTctOpen ? 'true' : 'false');
    // unfolded with an alert shown: this topic set is seen (no "!" folded until another set comes); a notice is
    // not stored, so the same topics still bring the "!" once they turn into an alert
    if (gTctOpen && gTctState.status && gTctState.status.state === 'alert') tctMarkSeen(t, tctTopicSig(gTctState.status));
    const label = box.querySelector('.tc-tab-t');
    if (label.textContent !== tx.tab) label.textContent = tx.tab;
    const alert = tctAlert();
    const asking = tctAsking();
    box.querySelector('.tct-mark').hidden = !alert; // both can show: "!" (not seen yet) and the dot (today open)
    box.querySelector('.tct-dot').hidden = !asking;
    const marks = [alert ? tx.mark : '', asking ? tx.dot : ''].filter(Boolean);
    tab.setAttribute('aria-label', gTctOpen ? tx.fold : marks.length > 0 ? tx.openWith(marks) : tx.open);
    box.querySelector('.tc-close').setAttribute('aria-label', tx.fold);
    const main = box.querySelector('.tc-main');
    main.hidden = !gTctOpen;
    if (gTctOpen) tctFill(box, tx);
    box.hidden = false;
}

function tctToggle(open) {
    gTctOpen = open;
    if (open) {
        gTctFailed = false;
        tctLoad(); // fresh on unfolding (another window may have answered)
    }
    syncTeamcheckTile();
}

/* an answer: 3..0 or 'null' */
function tctAnswer(value) {
    const state = gTctState;
    if (gTctBusy || state === null || state.mode !== 'ask' || !state.statement) return;
    const board = t;
    gTctBusy = true;
    gTctFailed = false;
    syncTeamcheckTile();
    Promise.resolve(gTctHash).then(h => {
        if (!h) return Promise.reject(new Error('no hash'));
        return tctPost('teamcheck_answer.php', { h, statement_id: state.statement.id, value });
    }).then(res => {
        if (gTctBoard !== board) return;
        const b = res.body || {};
        if (res.status === 200 && b.ok === true) {
            gTctState = { date: typeof b.date === 'string' ? b.date : state.date, mode: 'thanks', statement: null,
                status: state.status };
            tctLoad(); // the status with the own answer
        } else if (res.status === 409 && b.error === 'already_answered') {
            gTctState = { date: state.date, mode: 'done', statement: null, status: state.status };
            tctLoad();
        } else if (res.status === 429) {
            gTctState = { date: state.date, mode: 'full', statement: null, status: state.status };
        } else if (res.status === 409) {
            gTctState = null; // locked or switched off meanwhile: the board state follows
        } else {
            gTctFailed = true;
        }
    }, () => {
        gTctFailed = true;
    }).then(() => {
        gTctBusy = false;
        syncTeamcheckTile();
    });
}

/* "Not today": no statement for the day the server named, on this board; the status stays */
function tctSkip() {
    const date = gTctState !== null && typeof gTctState.date === 'string' ? gTctState.date : tctToday();
    const s = tctSkipped();
    const boards = s.date === date ? s.boards.filter(b => b !== t) : [];
    boards.push(t);
    try {
        localStorage.setItem(TCT_SKIP_KEY, JSON.stringify({ date, boards: boards.slice(-TCT_SKIP_MAX) }));
    } catch (e) { /* this page only */ }
    syncTeamcheckTile();
    const tab = document.querySelector('#teamcheck_tile .tc-tab');
    if (tab !== null) tab.focus(); // the button is gone: the focus to the header of the box
}

document.addEventListener('DOMContentLoaded', () => {
    const box = document.getElementById('teamcheck_tile');
    if (box === null) return;
    const tx = tctText();
    box.setAttribute('lang', tctLang());
    box.querySelector('.tc-tab-t').textContent = tx.tab;
    box.querySelector('.tct-dot').setAttribute('title', tx.dot);
    box.querySelector('.tct-mark').setAttribute('title', tx.mark);
    box.querySelector('.tc-tab').addEventListener('click', () => tctToggle(!gTctOpen));
    box.querySelector('.tc-close').addEventListener('click', event => {
        tctToggle(false);
        if (event.detail === 0) box.querySelector('.tc-tab').focus(); // keyboard only (no focus ring after a mouse click)
    });
    box.querySelector('.tct-body').addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target.closest('button') : null;
        if (target === null) return;
        if (target.classList.contains('tct-skip')) tctSkip();
        else if (target.dataset.value !== undefined) tctAnswer(target.dataset.value);
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !gTctOpen || box.hidden) return;
        if (document.querySelector('dialog[open]') !== null) return;
        tctToggle(false);
        box.querySelector('.tc-tab').focus();
    });
    // a new day without a board state (a lone board): look once a minute, asks only when the day changed
    setInterval(() => { if (gTctDay !== null && gTctDay !== tctToday()) syncTeamcheckTile(); }, 60 * 1000);
});
