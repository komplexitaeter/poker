/* B-114: vote unseen while sharing the screen (Andreas, 2026-11-30).
 * The presenter button (#presenter_btn, next to the QR code; computers only) opens a small own window, the remote
 * (window.open, the board link ?t=, same person: the UID comes from localStorage as on any board page, never in the
 * URL). The remote shows the own deck and the own vote (#remote_vote); the board switches to presenter mode at the
 * same time (html.pk-presenter: no menu bar, no controls, no own pick; style.css). Back to the normal board only by
 * "Exit presenter mode" (#presenter_exit) or Escape on the board; both close the remote too, if it is still open.
 * Closing the remote does not end presenter mode (Andreas, 2026-11-30): the board stays as it is, also after a
 * reload, without a remote (like observers below); nothing on the board shows the own pick in the meantime. In
 * presenter mode #presenter_reopen (bottom left, next to exit) does what #presenter_btn does: it opens the remote again
 * or brings it to the front (openPresenter()). html.pk-solo marks presenter mode without a remote for observers
 * (style.css hides #presenter_reopen then).
 *
 * Board and remote share a random id per presenter session (never the team id): the remote's window name is
 * "poker-remote-<id>" (it knows itself by it, also after a reload: html.pk-remote), the board keeps the id in
 * sessionStorage (a reload of the board stays in presenter mode, before the first frame). Over the BroadcastChannel
 * "poker-presenter-<id>" (two boards / teams never disturb each other) the board sends "close" on exit: the remote
 * closes itself, also when the board has no window reference any more (after its reload).
 * Closing the board tab closes the remote too (Andreas, 2026-11-30): the remote checks window.opener every second
 * (null or closed: it closes itself). A reload of the board keeps the opener (same tab), so the remote stays; so it
 * does when the board tab goes to another page (edge case). A remote without an opener from the start does not close.
 * Observers (Andreas, 2026-11-30): they have no cards, so the button only switches the board to presenter mode,
 * without a remote ("solo", kept in sessionStorage as PRESENTER_SOLO). Becoming an observer in presenter mode closes
 * the remote (the board stays in presenter mode); becoming a player in solo presenter mode ends it while no card from
 * before lies down (no remote to vote in, and opening one without a click would be blocked). A player whose remote
 * was closed keeps the id (not "solo"): presenter mode stays.
 * Magic Estimation (B-169, plan step 6 "Presenter without a remote"): no cards to pick, the players move the items on
 * the shared board - presenter mode is only the tidy board. The button opens no remote (the id is kept, so the remote
 * can be opened again after a switch back to Poker), style.css hides #presenter_reopen (html.pk-magic); a switch to
 * Magic Estimation closes an open remote, the board stays in presenter mode.
 * A classic defer script before script.js: on the top level it reads nothing of other files. */

const PRESENTER_WINDOW_PREFIX = 'poker-remote-';
const PRESENTER_CHANNEL_PREFIX = 'poker-presenter-';
const PRESENTER_STORE_KEY = 'PRESENTER_ID';
const PRESENTER_FEATURES = 'popup,width=420,height=560';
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
document.documentElement.classList.add(...(gIsRemote ? ['pk-remote'] : gPresenterId === null ? []
    : gPresenterId === PRESENTER_SOLO ? ['pk-presenter', 'pk-solo'] : ['pk-presenter']));

let gPresenterWin = null;     // the remote opened by this board (null: none, or the board was reloaded)
let gPresenterChannel = null; // BroadcastChannel from the board to its remote ("close")
let gPresenterSeated = false; // the person is at the table (player or observer), set by updatePresenter()
let gPresenterObserver = false; // ... as an observer (no remote), set by updatePresenter()
let gPresenterMagic = false;  // the team plays Magic Estimation (no remote), set by updatePresenter()

function isRemote() {
    return gIsRemote;
}

function presenterOn() {
    return document.documentElement.classList.contains('pk-presenter');
}

/* the remote stays quiet (nudge sound, title blink) while its board tab is open: the board rings. Without the board
 * it closes itself (remoteWatchOpener), so it rings only when it had no opener from the start. */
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

/* the board's line to its remote */
function boardChannel(id) {
    if (gPresenterChannel !== null) gPresenterChannel.close();
    gPresenterChannel = presenterChannel(id);
}

/* the presenter button (#presenter_btn) and, in presenter mode, #presenter_reopen: open the remote (in the click,
 * else popup blockers stop it) and switch the board. A remote that is open comes to the front, one that was closed
 * opens again - never a second one, also after a reload of the board: in presenter mode the remote keeps its id
 * (window name), and window.open('', name) finds a window of that name (this tab opened it, so it is in reach)
 * without loading it again, or opens an empty one, which then loads the board link. */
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
    const reuse = presenterOn() && gPresenterId !== null && gPresenterId !== PRESENTER_SOLO;
    const id = reuse ? gPresenterId : presenterNewId();
    if (gPresenterMagic) { // Magic Estimation: the tidy board only, the remote waits for Poker (#presenter_reopen)
        if (gPresenterId !== id) {
            gPresenterId = id;
            presenterStoreId(id);
            boardChannel(id);
        }
        document.documentElement.classList.remove('pk-solo');
        presenterBoard();
        return;
    }
    const url = new URL(location.pathname + '?t=' + encodeURIComponent(t), location.href).href; // the board link, no UID
    const win = window.open('', PRESENTER_WINDOW_PREFIX + id, PRESENTER_FEATURES);
    if (win === null) return; // blocked: the board stays as it is
    let load;
    try {
        // same origin: an empty new window, or our remote - load it unless it already shows this board (another
        // team's board was opened in this tab meanwhile: its remote must not stay on the old team)
        load = win.location.href === 'about:blank' || win.location.href !== url;
    } catch (e) {
        load = false; // not readable: not ours to load
    }
    if (load) win.location.replace(url);
    else win.focus();
    gPresenterWin = win;
    if (gPresenterId !== id) {
        gPresenterId = id;
        presenterStoreId(id);
        boardChannel(id);
    } else if (gPresenterChannel === null) {
        boardChannel(id);
    }
    document.documentElement.classList.remove('pk-solo');
    presenterBoard();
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

/* presenter mode without a remote (observers): the remote, if any, closes; the board stays in presenter mode.
 * Only an observer gets here, so "solo" means: an observer started it or became one meanwhile (see updatePresenter) */
function presenterSolo() {
    closeRemote();
    if (gPresenterChannel !== null) gPresenterChannel.close();
    gPresenterChannel = null;
    gPresenterWin = null;
    gPresenterId = PRESENTER_SOLO;
    presenterStoreId(PRESENTER_SOLO);
    document.documentElement.classList.add('pk-solo'); // no remote: style.css hides #presenter_reopen
    presenterBoard();
}

/* back to the normal board; withRemote: close the remote too ("Exit presenter mode", Escape) */
function leavePresenter(withRemote = true) {
    if (withRemote) closeRemote();
    if (gPresenterChannel !== null) gPresenterChannel.close();
    gPresenterChannel = null;
    gPresenterWin = null;
    gPresenterId = null;
    presenterStoreId(null);
    document.documentElement.classList.remove('pk-presenter', 'pk-solo');
}

/* the page title of the remote (setPageTitle() in reactions.js); the board keeps its own */
function presenterTitle(title) {
    return gIsRemote ? REMOTE_TITLE : title;
}

/* from updateDom() in script.js: who sits at the table, and the vote in the remote (#remote_vote, textContent) */
function updatePresenter(json) {
    gPresenterSeated = json.player_type === 'PLAYER' || json.player_type === 'OBSERVER';
    gPresenterObserver = json.player_type === 'OBSERVER';
    const wasMagic = gPresenterMagic;
    gPresenterMagic = json.game_mode === 'magic';
    if (!gIsRemote && presenterOn()) {
        const solo = gPresenterId === PRESENTER_SOLO;
        if (!gPresenterSeated) leavePresenter(true); // removed from the table: normal board
        else if (gPresenterObserver && !solo) presenterSolo(); // now an observer: no remote needed
        // now a player: the deck again - unless a card from before lies down (an observer keeps it), the deck would
        // show it on the shared screen; then presenter mode stays until "Exit presenter mode" / Escape. In Magic
        // Estimation there is no deck to go back to: presenter mode stays
        else if (!gPresenterObserver && solo && !gPresenterMagic && !json.selected_card_key) leavePresenter(false);
        // switched to Magic Estimation (or the board loaded so): an open remote closes, the board stays as it is
        else if (gPresenterMagic && !wasMagic && !solo) closeRemote();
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

const REMOTE_OPENER_POLL_MS = 1000;

/* the remote closes itself when its board tab is closed (window.opener null or closed); a background tab may check
 * less often, closing a few seconds later is fine */
function remoteWatchOpener() {
    const gone = () => {
        try {
            return window.opener === null || window.opener.closed;
        } catch (e) {
            return false;
        }
    };
    if (gone()) return; // no board from the start (should not happen): stays open
    const timer = setInterval(() => {
        if (!gone()) return;
        clearInterval(timer);
        window.close();
    }, REMOTE_OPENER_POLL_MS);
}

/* the remote closes itself on "close" (window.close() works: window.open opened it) */
function remoteListen() {
    gPresenterChannel = presenterChannel(gRemoteId);
    if (gPresenterChannel === null) return;
    gPresenterChannel.onmessage = event => {
        if (event.data === 'close') window.close();
    };
}

document.addEventListener('DOMContentLoaded', () => {
    if (gIsRemote) {
        document.title = REMOTE_TITLE;
        remoteWatchOpener();
        remoteListen();
    } else if (gPresenterId !== null && gPresenterId !== PRESENTER_SOLO) {
        boardChannel(gPresenterId); // the board was reloaded in presenter mode: exit still closes its remote
    }
    const btn = document.getElementById('presenter_btn');
    if (btn !== null) btn.addEventListener('click', openPresenter);
    const reopen = document.getElementById('presenter_reopen'); // presenter mode: the header is gone (style.css)
    if (reopen !== null) reopen.addEventListener('click', openPresenter);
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
