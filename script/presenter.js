/* B-114: vote unseen while sharing the screen (Andreas, 2026-11-30).
 * The presenter button (#presenter_btn, next to the QR code; computers only) opens a small own window, the remote
 * (window.open, the board link ?t=, same person: the UID comes from localStorage as on any board page, never in the
 * URL). The remote shows the own deck and the own vote (#remote_vote); the board switches to presenter mode at the
 * same time (html.pk-presenter: no menu bar, no controls, no own pick; style.css). Back to the normal board: "Exit
 * presenter mode" (#presenter_exit), Escape on the board or closing the remote; the first two close the remote too.
 *
 * Board and remote share a random id per presenter session (never the team id): the remote's window name is
 * "poker-remote-<id>" (it knows itself by it, also after a reload: html.pk-remote), the board keeps the id in
 * sessionStorage (a reload of the board stays in presenter mode, before the first frame) and both talk over the
 * BroadcastChannel "poker-presenter-<id>" (two boards / teams never disturb each other):
 *   remote → board  "hello" (on load and as answer to "ping"), "bye" (pagehide: closed or reloading)
 *   board → remote  "ping" (after a reload of the board: is the remote still there?), "close" (exit: it closes itself)
 * With its window reference (not after a reload) the board also watches remote.closed (1 s).
 * A "bye" ends presenter mode only when no "hello" follows within PRESENTER_BYE_MS (a reload of the remote); an
 * unanswered "ping" after a reload of the board ends it as well (the remote was closed meanwhile).
 * Closing the board window: the remote just keeps working.
 * Observers (Andreas, 2026-11-30): they have no cards, so the button only switches the board to presenter mode,
 * without a remote ("solo", kept in sessionStorage as PRESENTER_SOLO, no ping after a reload). Becoming an observer
 * in presenter mode closes the remote (the board stays in presenter mode); becoming a player in solo presenter mode
 * ends it (no remote to vote in, and opening one without a click would be blocked).
 * A classic defer script before script.js: on the top level it reads nothing of other files. */

const PRESENTER_WINDOW_PREFIX = 'poker-remote-';
const PRESENTER_CHANNEL_PREFIX = 'poker-presenter-';
const PRESENTER_STORE_KEY = 'PRESENTER_ID';
const PRESENTER_FEATURES = 'popup,width=420,height=560';
const PRESENTER_POLL_MS = 1000;
const PRESENTER_BYE_MS = 2500;   // a reloading remote says "hello" again within this time
const PRESENTER_PING_MS = 4000;  // after a reload of the board: the remote answers within this time, or is gone
const PRESENTER_SOLO = 'solo';     // stored instead of an id: presenter mode without a remote (observers)
const REMOTE_TITLE = 'Your cards – Agile Poker';

function presenterNewId() {
    const bytes = new Uint8Array(8);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function presenterStoredId() {
    try {
        const id = sessionStorage.getItem(PRESENTER_STORE_KEY);
        return id !== null && (id === PRESENTER_SOLO || /^[0-9a-f]{16}$/.test(id)) ? id : null;
    } catch (e) {
        return null;
    }
}

function presenterStoreId(id) {
    try {
        if (id === null) sessionStorage.removeItem(PRESENTER_STORE_KEY);
        else sessionStorage.setItem(PRESENTER_STORE_KEY, id);
    } catch (e) { /* not kept: a reload of the board shows the normal board */ }
}

// the remote marks itself before the first frame (the body is hidden until revealPage() anyway). A window opened by
// window.open gets a copy of the board's sessionStorage: the remote ignores the stored id.
const gRemoteId = window.name.startsWith(PRESENTER_WINDOW_PREFIX) ? window.name.slice(PRESENTER_WINDOW_PREFIX.length) : null;
const gIsRemote = gRemoteId !== null;
// the board: presenter mode survives its reload (sessionStorage of this tab)
let gPresenterId = gIsRemote ? null : presenterStoredId();
document.documentElement.classList.add(...(gIsRemote ? ['pk-remote'] : gPresenterId !== null ? ['pk-presenter'] : []));

let gPresenterWin = null;     // the remote opened by this board (null: none, or the board was reloaded)
let gPresenterPoll = null;    // interval that notices the remote being closed (with the window reference)
let gPresenterChannel = null; // BroadcastChannel between board and remote
let gPresenterBye = null;     // timer: a "bye" without a following "hello" ends presenter mode
let gPresenterSeated = false; // the person is at the table (player or observer), set by updatePresenter()
let gPresenterObserver = false; // ... as an observer (no remote), set by updatePresenter()

function isRemote() {
    return gIsRemote;
}

function presenterOn() {
    return document.documentElement.classList.contains('pk-presenter');
}

/* the remote stays quiet (nudge sound, title blink) while its board window is still open: the board rings */
function remoteQuiet() {
    if (!gIsRemote) return false;
    try {
        return window.opener !== null && !window.opener.closed;
    } catch (e) {
        return false;
    }
}

function presenterChannel(id) {
    if (typeof BroadcastChannel !== 'function') return null;
    try {
        return new BroadcastChannel(PRESENTER_CHANNEL_PREFIX + id);
    } catch (e) {
        return null;
    }
}

function presenterPost(message) {
    if (gPresenterChannel === null) return;
    try { gPresenterChannel.postMessage(message); } catch (e) { /* closed */ }
}

/* the board listens to its remote */
function boardListen(id) {
    if (gPresenterChannel !== null) gPresenterChannel.close();
    gPresenterChannel = presenterChannel(id);
    if (gPresenterChannel === null) return;
    gPresenterChannel.onmessage = event => {
        if (!presenterOn()) return;
        if (event.data === 'hello') {
            clearTimeout(gPresenterBye);
            gPresenterBye = null;
        } else if (event.data === 'bye' && gPresenterWin === null) { // with the reference the poll decides
            clearTimeout(gPresenterBye);
            gPresenterBye = setTimeout(() => leavePresenter(false), PRESENTER_BYE_MS);
        }
    };
}

/* the presenter button: open the remote (in the click, else popup blockers stop it) and switch the board */
function openPresenter() {
    if (gIsRemote || !gPresenterSeated) return;
    if (typeof gTouchQuery !== 'undefined' && gTouchQuery.matches) return; // computers only (Andreas)
    if (gPresenterWin !== null && !gPresenterWin.closed) {
        gPresenterWin.focus();
        return;
    }
    if (gPresenterObserver) { // no cards, no remote: only the board's presenter mode
        presenterSolo();
        return;
    }
    const id = presenterNewId();
    const url = location.pathname + '?t=' + encodeURIComponent(t); // the board link, no UID
    const win = window.open(url, PRESENTER_WINDOW_PREFIX + id, PRESENTER_FEATURES);
    if (win === null) return; // blocked: the board stays as it is
    gPresenterWin = win;
    gPresenterId = id;
    presenterStoreId(id);
    boardListen(id);
    presenterBoard();
    clearInterval(gPresenterPoll);
    gPresenterPoll = setInterval(() => {
        if (gPresenterWin === null || gPresenterWin.closed) leavePresenter(false);
    }, PRESENTER_POLL_MS);
}

/* the board side of presenter mode */
function presenterBoard() {
    if (typeof closeMenu === 'function') closeMenu(false); // dialogs stay shut in presenter mode (style.css)
    document.documentElement.classList.add('pk-presenter');
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); // no focus on a hidden control
}

/* close the remote: by its window reference, else it closes itself on "close" (board reloaded meanwhile) */
function closeRemote() {
    if (gPresenterWin !== null && !gPresenterWin.closed) {
        try { gPresenterWin.close(); } catch (e) { /* already gone */ }
    }
    presenterPost('close');
}

/* presenter mode without a remote (observers): the remote, if any, closes; the board stays in presenter mode */
function presenterSolo() {
    clearInterval(gPresenterPoll);
    gPresenterPoll = null;
    clearTimeout(gPresenterBye);
    gPresenterBye = null;
    closeRemote();
    if (gPresenterChannel !== null) gPresenterChannel.close();
    gPresenterChannel = null;
    gPresenterWin = null;
    gPresenterId = PRESENTER_SOLO;
    presenterStoreId(PRESENTER_SOLO);
    presenterBoard();
}

/* back to the normal board; withRemote: close the remote too ("Exit presenter mode", Escape) */
function leavePresenter(withRemote = true) {
    clearInterval(gPresenterPoll);
    gPresenterPoll = null;
    clearTimeout(gPresenterBye);
    gPresenterBye = null;
    if (withRemote) closeRemote();
    if (gPresenterChannel !== null) gPresenterChannel.close();
    gPresenterChannel = null;
    gPresenterWin = null;
    gPresenterId = null;
    presenterStoreId(null);
    document.documentElement.classList.remove('pk-presenter');
}

/* the page title of the remote (setPageTitle() in reactions.js); the board keeps its own */
function presenterTitle(title) {
    return gIsRemote ? REMOTE_TITLE : title;
}

/* from updateDom() in script.js: who sits at the table, and the vote in the remote (#remote_vote, textContent) */
function updatePresenter(json) {
    gPresenterSeated = json.player_type === 'PLAYER' || json.player_type === 'OBSERVER';
    gPresenterObserver = json.player_type === 'OBSERVER';
    if (!gIsRemote && presenterOn()) {
        const solo = gPresenterId === PRESENTER_SOLO;
        if (!gPresenterSeated) leavePresenter(true); // removed from the table: normal board
        else if (gPresenterObserver && !solo) presenterSolo(); // now an observer: no remote needed
        // now a player: the deck again - unless a card from before lies down (an observer keeps it), the deck would
        // show it on the shared screen; then presenter mode stays until "Exit presenter mode" / Escape
        else if (!gPresenterObserver && solo && !json.selected_card_key) leavePresenter(false);
    }
    const line = document.getElementById('remote_vote');
    if (line === null) return;
    const text = remoteVoteText(json);
    if (line.textContent !== text) line.textContent = text;
}

/* the remote shows its deck only to players; an observer sees it only when the role changed elsewhere while its board
 * window was gone (the board closes its remote on that change) */
function remoteVoteText(json) {
    if (json.player_type !== 'PLAYER') return 'You are an observer, so you have no cards.';
    const key = json.selected_card_key;
    const card = key ? (typeof cardByKey === 'function' ? cardByKey(key) : undefined) : undefined;
    const name = card !== undefined ? cardAriaLabel(card, false) : (key || '');
    if (json.all_players_ready) {
        return name !== '' ? 'Cards are revealed. You voted ' + name + '.' : 'Cards are revealed. You did not vote.';
    }
    return name !== '' ? 'Your vote: ' + name : 'You have not voted yet.';
}

/* the remote: says hello, answers pings, says bye when it goes, closes itself on "close" */
function remoteListen() {
    gPresenterChannel = presenterChannel(gRemoteId);
    if (gPresenterChannel === null) return;
    gPresenterChannel.onmessage = event => {
        if (event.data === 'ping') presenterPost('hello');
        else if (event.data === 'close') window.close();
    };
    window.addEventListener('pagehide', () => presenterPost('bye'));
    window.addEventListener('pageshow', () => presenterPost('hello')); // also back from the bfcache
}

document.addEventListener('DOMContentLoaded', () => {
    if (gIsRemote) {
        document.title = REMOTE_TITLE;
        remoteListen();
    } else if (gPresenterId !== null && gPresenterId !== PRESENTER_SOLO) {
        // the board was reloaded in presenter mode: is its remote still there?
        boardListen(gPresenterId);
        presenterPost('ping');
        gPresenterBye = setTimeout(() => leavePresenter(false), PRESENTER_PING_MS);
    }
    const btn = document.getElementById('presenter_btn');
    if (btn !== null) btn.addEventListener('click', openPresenter);
    const exit = document.getElementById('presenter_exit');
    if (exit !== null) exit.addEventListener('click', () => leavePresenter(true));
    // Escape on the board in presenter mode: back (not when something else handled it, a dialog is open or the
    // column overlay is open: Escape closes that first, sidebar.js)
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !presenterOn() || event.defaultPrevented) return;
        if (document.querySelector('dialog[open]') !== null) return;
        if (typeof gSide !== 'undefined' && gSide.peek) return;
        event.preventDefault();
        leavePresenter(true);
    });
});
