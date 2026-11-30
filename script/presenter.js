/* B-114: vote unseen while sharing the screen (Andreas, 2026-11-30).
 * The presenter button (#presenter_btn, next to the QR code; computers only) opens a small own window, the remote
 * (window.open, same board URL, same person: the UID comes from localStorage as on any board page, never in the URL).
 * The remote shows the own deck and the own vote (#remote_vote); the board switches to presenter mode at the same
 * time (html.pk-presenter: no menu bar, no controls, no own pick; style.css). Back to the normal board: "Exit
 * presenter" (#presenter_exit), Escape on the board or closing the remote; the first two close the remote as well.
 * The remote knows itself by its window name (survives a reload): html.pk-remote (style.css shows the deck, the vote
 * and the topic only). After a reload of the board the window reference is gone: the board is normal again, the
 * remote keeps working; so it does when the board window is closed.
 * A classic defer script before script.js: on the top level it reads nothing of other files. */

const PRESENTER_WINDOW = 'poker-remote';
const PRESENTER_FEATURES = 'popup,width=420,height=560';
const PRESENTER_POLL_MS = 1000;
const REMOTE_TITLE = 'Your cards – Agile Poker';

// the remote marks itself before the first frame (the body is hidden until revealPage() anyway)
const gIsRemote = window.name === PRESENTER_WINDOW;
if (gIsRemote) document.documentElement.classList.add('pk-remote');

let gPresenterWin = null;     // the remote opened by this board (null: none, or the board was reloaded)
let gPresenterPoll = null;    // interval that notices the remote being closed
let gPresenterSeated = false; // the person is at the table (player or observer), set by updatePresenter()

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

/* the presenter button: open the remote (in the click, else popup blockers stop it) and switch the board */
function openPresenter() {
    if (gIsRemote || !gPresenterSeated) return;
    if (typeof gTouchQuery !== 'undefined' && gTouchQuery.matches) return; // computers only (Andreas)
    if (gPresenterWin !== null && !gPresenterWin.closed) {
        gPresenterWin.focus();
        return;
    }
    const url = location.origin + location.pathname + location.search; // the board link (?t=), no UID
    const win = window.open(url, PRESENTER_WINDOW, PRESENTER_FEATURES);
    if (win === null) return; // blocked: the board stays as it is
    gPresenterWin = win;
    document.documentElement.classList.add('pk-presenter');
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); // no focus on a hidden control
    clearInterval(gPresenterPoll);
    gPresenterPoll = setInterval(() => {
        if (gPresenterWin === null || gPresenterWin.closed) leavePresenter(false);
    }, PRESENTER_POLL_MS);
}

/* back to the normal board; closeRemote: close the remote too ("Exit presenter", Escape) */
function leavePresenter(closeRemote = true) {
    clearInterval(gPresenterPoll);
    gPresenterPoll = null;
    if (closeRemote && gPresenterWin !== null && !gPresenterWin.closed) {
        try { gPresenterWin.close(); } catch (e) { /* already gone */ }
    }
    gPresenterWin = null;
    document.documentElement.classList.remove('pk-presenter');
}

/* the page title of the remote (setPageTitle() in reactions.js); the board keeps its own */
function presenterTitle(title) {
    return gIsRemote ? REMOTE_TITLE : title;
}

/* from updateDom() in script.js: who sits at the table, and the vote in the remote (#remote_vote, textContent) */
function updatePresenter(json) {
    gPresenterSeated = json.player_type === 'PLAYER' || json.player_type === 'OBSERVER';
    if (!gPresenterSeated && presenterOn()) leavePresenter(true); // removed from the table: normal board
    const line = document.getElementById('remote_vote');
    if (line === null) return;
    const text = remoteVoteText(json);
    if (line.textContent !== text) line.textContent = text;
}

function remoteVoteText(json) {
    if (json.player_type !== 'PLAYER') return 'You are watching. Observers have no cards.';
    const key = json.selected_card_key;
    const card = key ? (typeof cardByKey === 'function' ? cardByKey(key) : undefined) : undefined;
    const name = card !== undefined ? cardAriaLabel(card, false) : (key || '');
    if (json.all_players_ready) {
        return name !== '' ? 'Cards are revealed. You voted ' + name + '.' : 'Cards are revealed. You did not vote.';
    }
    return name !== '' ? 'Your vote: ' + name : 'No card yet';
}

document.addEventListener('DOMContentLoaded', () => {
    if (gIsRemote) document.title = REMOTE_TITLE;
    const btn = document.getElementById('presenter_btn');
    if (btn !== null) btn.addEventListener('click', openPresenter);
    const exit = document.getElementById('presenter_exit');
    if (exit !== null) exit.addEventListener('click', () => leavePresenter(true));
    // Escape on the board in presenter mode: back (not when something else handled it or a dialog is open)
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !presenterOn() || event.defaultPrevented) return;
        if (document.querySelector('dialog[open]') !== null) return;
        event.preventDefault();
        leavePresenter(true);
    });
});
