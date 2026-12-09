let gTopicChangePending = false;

/* B-51: the menu (#menu, a <dialog>, board.html). One section (section.menu_sec[data-sec])
 * is visible at a time. Large screens: a non-modal side panel (show()), it stays put and a click on the
 * table does not close it. Phones (breakpoint as in style.css): a modal bottom sheet (showModal()) that
 * starts at the index (#menu_btn) and has a back button. Openers carry data-open="<section>", the close
 * button data-close (one delegated click listener below).
 * B-74: a click outside the side panel closes it (like Escape) and still does what it does there (pick a
 * card, another header button switches the section). Not for clicks in overlays (QR, delete user, name)
 * or on the toast.
 * Per section: the header button (aria-expanded), the field focused when the user opens it, analytics. */
const gMenuSections = {
    index:         {btn: 'menu_btn'},
    topic:         {btn: 'topic_btn',         event: 'OPEN_TOPIC_BOX',         focus: 'topic_txt'},
    cset:          {btn: 'cset_btn',          event: 'OPEN_SETUP_BOX',         focus: 'deck_change'}, // R3 F5: "Card set ... change"
    timer:         {btn: 'timer_btn',         event: 'OPEN_TIMER_BOX',         focus: 'tmr_visibility'}, // B-67: the checked radio
    user_settings: {btn: 'user_settings_btn', event: 'OPEN_USER_SETTINGS_BOX', focus: 'cet_usr_name'},
    feedback:      {btn: 'feedback_btn',      event: 'OPEN_FEEDBACK_BOX',      focus: 'feedback_txt'} // B-165: phones: the heading (openMenu)
};
const gPhoneQuery = window.matchMedia('(max-width: 799.98px)');
let gMenuOpener = null; // gets the focus back when the menu closes

function getMenu() {
    return document.getElementById('menu');
}

/* B-89: opens the menu dialog as the phone sheet (modal) or the panel; the flag is for isModalOpen() */
function showMenuDialog(menu, modal) {
    menu.dataset.modal = modal ? '1' : '0';
    if (modal) menu.showModal(); else menu.show();
}

/* B-89: true when the dialog is open and modal. ':modal' throws in browsers without it (Safari < 15.6,
 * Firefox < 103); there the flag set by showMenuDialog() decides. */
function isModalOpen(dialog) {
    if (dialog === null || !dialog.open) return false;
    try {
        return dialog.matches(':modal');
    } catch (e) {
        return dialog.dataset.modal === '1';
    }
}

/* the section shown in the open menu, or null when it is closed */
function openMenuSection() {
    let menu = getMenu();
    if (menu === null || !menu.open) return null;
    let sec = menu.querySelector('section.menu_sec:not([hidden])');
    return sec === null ? null : sec.getAttribute('data-sec');
}

/* fills the fields of a section with the current values when it is opened */
function prepareMenuSection(sec) {
    if (sec === 'cset') {
        showCsetTab('deck');
        resetDeckMenu(); // R3 F5: the deck tab starts at its overview (script_deck.js)
        document.getElementById('cet_team_name').value = document.getElementById('team_name').innerText;
        document.getElementById('cet_change_name').disabled = true;
    }
    if (sec === 'timer') updateTimerConfig(true); // B-67: fresh from the last server state
    if (sec === 'feedback') prepareFeedbackPanel(); // B-165: list loaded anew, filter Open
    if (sec === 'user_settings') {
        document.getElementById('cet_usr_name').value = gUserName;
        document.getElementById('cet_change_user').disabled = true;
        prepareApiKeys(); // B-150: the own API keys in this team (api_keys.js)
    }
    if (sec === 'topic') {
        document.getElementById('topic_reset').disabled = !gTopicChangePending;
        document.getElementById('topic_save').disabled = !gTopicChangePending;
        if (!gTopicChangePending) document.getElementById('topic_txt').value = gTopic;
        prepareTopicMenu(); // B-52 S1b: the note field, below it the items (topics.js; loads the lists if needed)
    }
}

/* Tabs in a menu section (board settings: Deck | Results | Team; topics: Note | Items | Done).
 * The tab buttons carry role="tab" and data-tab, the panels role="tabpanel" and data-tab as well; the
 * selected tab has aria-selected="true" and is the only one in the tab order, the other panels are
 * hidden. box: the section element; focusTab: move the focus to the tab. */
function showMenuTab(box, name, focusTab = false) {
    if (box === null) return;
    let tab = box.querySelector('[role="tab"][data-tab="' + name + '"]');
    if (tab === null || tab.getAttribute('aria-disabled') === 'true') return; // B-52: e.g. "Done 0"
    box.querySelectorAll('[role="tab"]').forEach(t => {
        let selected = t === tab;
        t.setAttribute('aria-selected', selected ? 'true' : 'false');
        t.tabIndex = selected ? 0 : -1;
    });
    box.querySelectorAll('[role="tabpanel"]').forEach(p => { p.hidden = p.getAttribute('data-tab') !== name; });
    if (focusTab) tab.focus();
    if (box.id === 'topic_box') onTopicTab(name); // B-52 S1c: Note | Items | Done (topics.js; loads Done lazily)
}

function showCsetTab(name, focusTab = false) {
    showMenuTab(document.getElementById('cset_box'), name, focusTab);
}

/* aria-expanded of the openers outside the menu: the header button of the open section, the menu
 * button (phones) while the menu is open */
function updateMenuExpanded() {
    let sec = openMenuSection();
    document.querySelectorAll('[data-open][aria-expanded]').forEach(btn => {
        if (btn.closest('#menu') !== null) return;
        let expanded = sec !== null && (btn.id === 'menu_btn' || btn.getAttribute('data-open') === sec);
        btn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    });
}

/* sec: index, topic, cset, timer, user_settings, feedback; opener: the element that gets the focus back on
 * close (null: none). focusField: false when the board opens the menu by itself (needs_setup). */
function openMenu(sec, opener = null, focusField = true) {
    let menu = getMenu();
    if (menu === null) return;
    let section = menu.querySelector('section.menu_sec[data-sec="' + sec + '"]');
    if (section === null) return;
    let previousSec = openMenuSection();
    let previousFocus = document.activeElement;

    prepareMenuSection(sec);
    menu.querySelectorAll('section.menu_sec').forEach(s => { s.hidden = s !== section; });
    document.getElementById('menu_title').textContent = section.getAttribute('data-title');

    if (!menu.open) {
        gMenuOpener = opener;
        showMenuDialog(menu, gPhoneQuery.matches);
    } else if (opener !== null && !menu.contains(opener)) {
        gMenuOpener = opener; // another header button while the panel is open
    }
    updateMenuExpanded();

    if (focusField) {
        let field = gMenuSections[sec].focus;
        // B-165: on phones and touch tablets the keyboard would cover the panel (and the list): the heading instead
        if (sec === 'feedback' && (gPhoneQuery.matches || window.matchMedia('(pointer: coarse)').matches)) field = 'fb_ask_title';
        if (field) {
            let element = sec === 'topic' ? topicMenuFocus() : document.getElementById(field); // B-52 S1
            if (element === null) element = section.querySelector('button, input, [tabindex]') || section; // R3 F5: deck not loaded yet
            // a radio group (fieldset): its checked radio, as the arrow keys move from there
            if (element.tagName === 'FIELDSET') element = element.querySelector('input:checked') || element.querySelector('input');
            if (sec === 'topic' && element.id === 'topic_txt') element.select();
            else focusQuietly(element);
        } else if (sec === 'index') {
            // back from a section: the focus on its entry, otherwise on the first entry
            let entry = previousSec !== null && menu.querySelector('#menu_index [data-open="' + previousSec + '"]');
            focusQuietly(entry || menu.querySelector('#menu_index [data-open]'));
        }
    } else if (previousFocus !== null && previousFocus !== document.body && !menu.contains(previousFocus)) {
        previousFocus.focus({preventScroll: true}); // show() moves the focus into the dialog
    } else if (menu.contains(document.activeElement)) {
        document.activeElement.blur();
    }

    if (sec === 'feedback') markFeedbackSeen(); // B-57
    if (gMenuSections[sec].event) measureEvent(gMenuSections[sec].event);
    // B-164 funnel: the feedback panel opened while the dot of an unseen release is shown (whats_new.js)
    if (sec === 'feedback' && typeof gNotesDot !== 'undefined' && gNotesDot === true) measureEvent('OPEN_FEEDBACK_DOT');
}

/* B-57: a red dot on the feedback menu (header button, phone menu button and index entry) until the user has
 * opened the feedback panel once. Stored per user on the server: pok_user_tbl.hide_teaser = 1 means "seen"
 * (the column of the former teaser, reused). Board only; the start page has no user profile (gFeedbackDot
 * stays null). true: dot shown, false: seen - a pull update (updateDom) never brings the dot back.
 * B-164: the same dot also stands for an unseen "What's new" (gNotesDot, whats_new.js); opening the feedback panel
 * does not clear that one, only opening the notes does. */
let gFeedbackDot = null;

function updateFeedbackDot(seen) {
    if (gFeedbackDot === false) return;
    gFeedbackDot = !seen;
    renderFeedbackDot();
}

function renderFeedbackDot() {
    // B-164: also while a release the browser has not opened yet is out (gNotesDot, whats_new.js)
    let on = gFeedbackDot === true || (typeof gNotesDot !== 'undefined' && gNotesDot === true);
    document.body.classList.toggle('fb-new', on);
    let labels = {feedback_btn: 'Feedback', menu_btn: 'Menu'};
    for (let id in labels) {
        let btn = document.getElementById(id);
        if (btn !== null) btn.setAttribute('aria-label', labels[id] + (on ? ' \u2013 new' : ''));
    }
    let entry = document.querySelector('#menu_index [data-open="feedback"]');
    if (entry !== null) {
        if (on) entry.setAttribute('aria-label', 'Feedback \u2013 new: Report bugs, vote on ideas');
        else entry.removeAttribute('aria-label');
    }
}

function markFeedbackSeen() {
    if (gFeedbackDot !== true) return;
    gFeedbackDot = false;
    renderFeedbackDot();
    apiFetch('./api/update_user.php?hide_teaser=1', {method: 'POST'}).catch(() => {});
}

/* restoreFocus: false when something else takes the focus (overlay) or the opener is gone */
function closeMenu(restoreFocus = true) {
    let menu = getMenu();
    if (menu === null || !menu.open) return;
    let toast = document.getElementById('toast');
    if (toast !== null && menu.contains(toast)) document.body.appendChild(toast);
    menu.close();
    updateMenuExpanded();
    if (restoreFocus && gMenuOpener !== null && gMenuOpener.isConnected) focusQuietly(gMenuOpener);
    gMenuOpener = null;
}

/* The breakpoint changes while the menu is open: the panel (show()) and the sheet (showModal()) are
 * the same dialog, so it is reopened in the other mode with the same section. Fields, the tab in
 * board settings and the focus stay (no prepareMenuSection()). The index exists on phones only:
 * an index open at the switch to the large layout closes the menu. */
function switchMenuLayout() {
    let menu = getMenu();
    let sec = openMenuSection();
    if (sec === null) return;
    // R3 (Andreas): another modal dialog above the menu (card set editor): reopening the menu would put it into the
    // top layer above that dialog. The menu switches when the dialog closes (initMenu(), close listener).
    if (otherModalOpen(menu)) return;
    if (sec === 'index' && !gPhoneQuery.matches) {
        closeMenu(false);
        return;
    }
    if (isModalOpen(menu) === gPhoneQuery.matches) return;

    let focused = menu.contains(document.activeElement) ? document.activeElement : null;
    let toast = document.getElementById('toast');
    if (toast !== null && menu.contains(toast)) document.body.appendChild(toast);
    let opener = gMenuOpener;
    menu.close();
    showMenuDialog(menu, gPhoneQuery.matches);
    gMenuOpener = opener;
    if (focused !== null && focused.isConnected) focused.focus({preventScroll: true});
    else if (menu.contains(document.activeElement)) document.activeElement.blur();
    updateMenuExpanded();
}

/* true when a modal dialog other than the menu is open (e.g. the card set editor, script_custom.js) */
function otherModalOpen(menu) {
    return Array.from(document.querySelectorAll('dialog[open]')).some(dialog => {
        if (dialog === menu) return false;
        try {
            return dialog.matches(':modal');
        } catch (e) {
            return true; // no :modal (old browsers): an open dialog besides the menu is the editor's
        }
    });
}

/* B-74: true when the event did not happen in the menu, an overlay (QR, delete user, name), another dialog,
 * the toast, the light/dark switch (Andreas: look at the open panel in the other mode) or the sidebar's grip at the
 * panel's edge (B-113: resizing it with the menu open keeps the menu open). composedPath(): the
 * target may be gone from the page by now (re-rendered by its handler). */
function isOutsideMenu(event) {
    return !event.composedPath().some(el => el instanceof Element
        && (el.id === 'menu' || el.id === 'toast' || el.id === 'cmode_btn' || el.id === 'rotate_hint' || el.id === 'conn_hint' || el.id === 'side_grip' || el.tagName === 'DIALOG'
            || el.classList.contains('overlay')));
}

/* B-74: the last press (pointerdown) started outside the menu; a text selection dragged from the panel
 * out to the table ends in a click on a common ancestor and must not close it */
let gMenuPressOutside = false;

function initMenu() {
    let menu = getMenu();
    if (menu === null) return;

    document.addEventListener('pointerdown', function (event) {
        gMenuPressOutside = isOutsideMenu(event);
    }, true);

    document.addEventListener('click', function (event) {
        let target = event.target;
        if (!(target instanceof Element)) return;

        let closer = target.closest('[data-close]');
        if (closer !== null && menu.contains(closer)) {
            closeMenu();
            return;
        }

        let opener = target.closest('[data-open]');
        if (opener !== null) {
            let sec = opener.getAttribute('data-open');
            // a header button of the open section closes the menu
            if (!menu.contains(opener) && opener.hasAttribute('aria-expanded') && openMenuSection() !== null
                && (opener.id === 'menu_btn' || openMenuSection() === sec)) {
                if (event.detail === 0) {
                    closeMenu(); // keyboard (Enter/Space): the focus goes back to the button, ring visible
                } else {
                    // mouse/touch: no programmatic focus, it would show the focus ring (Safari focuses
                    // nothing on a click, so the focus would come from a field in the panel)
                    if (menu.contains(document.activeElement)) document.activeElement.blur();
                    closeMenu(false);
                }
            } else {
                openMenu(sec, opener);
            }
            return;
        }

        // B-74: large screens: a mouse click or tap outside the panel closes it; the click goes on to its
        // target (handled above for header buttons). No programmatic focus (no ring after a mouse click).
        if (menu.open && !isModalOpen(menu) && event.detail > 0 && gMenuPressOutside
            && isOutsideMenu(event)) {
            if (menu.contains(document.activeElement)) document.activeElement.blur();
            closeMenu(false);
            return;
        }

        // phones: a tap on the backdrop (the dialog itself, outside its box) closes the sheet
        if (target === menu && isModalOpen(menu)) {
            let r = menu.getBoundingClientRect();
            if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) {
                closeMenu();
            }
        }
    });

    // tabs in menu sections (board settings, topics): click, arrow keys, Home and End
    // (focus follows the selection). All sections (B-89: no ':has()', it throws in older browsers);
    // the handlers do nothing outside a tab.
    menu.querySelectorAll('section.menu_sec').forEach(box => {
        box.addEventListener('click', function (event) {
            let tab = event.target.closest('[role="tab"][data-tab]');
            if (tab !== null) showMenuTab(box, tab.getAttribute('data-tab'));
        });
        box.addEventListener('keydown', function (event) {
            let tab = event.target.closest('[role="tab"][data-tab]');
            if (tab === null) return;
            // B-52: a disabled tab (aria-disabled, e.g. "Done 0") is skipped
            let tabs = Array.from(box.querySelectorAll('[role="tab"][data-tab]:not([aria-disabled="true"])'));
            let i = tabs.indexOf(tab);
            if (i < 0) return;
            if (event.key === 'ArrowRight') i = (i + 1) % tabs.length;
            else if (event.key === 'ArrowLeft') i = (i - 1 + tabs.length) % tabs.length;
            else if (event.key === 'Home') i = 0;
            else if (event.key === 'End') i = tabs.length - 1;
            else return;
            event.preventDefault();
            showMenuTab(box, tabs[i].getAttribute('data-tab'), true);
        });
    });

    // Escape: modal (phones) via the cancel event, non-modal (large screens) via keydown
    menu.addEventListener('cancel', function (event) {
        event.preventDefault();
        closeMenu();
    });
    document.addEventListener('keydown', function (event) {
        if (event.key !== 'Escape' || event.defaultPrevented || !menu.open || isModalOpen(menu)) return;
        if (otherModalOpen(menu)) return; // B-52 S1c: a dialog above the panel (leave item) closes first
        if (typeof connHintVisible === 'function' && connHintVisible()) return; // B-86: the panel is inert
        event.preventDefault();
        closeMenu();
    });

    gPhoneQuery.addEventListener('change', switchMenuLayout);
    // a modal dialog above the menu closed: catch up on a breakpoint change meanwhile (close does not bubble)
    document.addEventListener('close', function (event) {
        if (event.target !== menu && event.target instanceof HTMLDialogElement) switchMenuLayout();
    }, true);
}

document.addEventListener('DOMContentLoaded', initMenu);

// B-51: "Average pointer" Hide/Show (radio group); R3 review V8: no lock, no red flash any more
function updateJediBtn() {
    checkRadio('cet_dark_side', gLastJson.show_avg === 1 ? '1' : '0');
}

function pushJediBtn(showAvg) {
    let url = './api/update_show_avg.php?show_avg=' + (showAvg === '1' ? '1' : '0') + '&t=' + encodeURIComponent(t);
    settingWrite(url);
}

/* B-57, B-165: "Tell the makers" on top of the feedback panel. The type (chips Bug | Idea | Other, values BUG |
 * FEATURE | OTHER, Other preset) sets the placeholder of the text; with a bug the technical context (no team id, no
 * names) goes along. An empty text is not sent. */
function feedbackType() {
    let radio = document.querySelector('input[name="fb_type"]:checked');
    return radio === null ? 'OTHER' : radio.value;
}

function setFeedbackType(type) {
    checkRadio('fb_type', type);
    let radio = document.querySelector('input[name="fb_type"]:checked');
    let txt = document.getElementById('feedback_txt');
    if (radio !== null && txt !== null) txt.placeholder = radio.getAttribute('data-placeholder') || '';
}

/* the ?v= of a script or stylesheet in the page, e.g. assetVersion('script/script.js') -> '2.17' */
function assetVersion(file) {
    let el = document.querySelector('script[src*="' + file + '"], link[href*="' + file + '"]');
    if (el === null) return null;
    return new URL(el.getAttribute('src') || el.getAttribute('href'), location.href).searchParams.get('v');
}

/* compact JSON with what helps to reproduce a bug: browser, window size, touch, app version, theme */
function bugContext() {
    return JSON.stringify({
        browser: navigator.userAgent.slice(0, 250),
        window: window.innerWidth + 'x' + window.innerHeight,
        touch: navigator.maxTouchPoints > 0 || window.matchMedia('(pointer: coarse)').matches,
        version: 'js ' + assetVersion('script/script.js') + ', css ' + assetVersion('style/style.css'),
        theme: document.body.classList.contains('light-theme') ? 'light' : 'dark'
    });
}

/* B-165: a disabled button drops the focus (to the body, or the dialog of the phone sheet); nobody moved it elsewhere */
function feedbackFocusLost() {
    let active = document.activeElement;
    return active === null || active === document.body || active === getMenu();
}

function feedback_submit() {
    let txt = document.getElementById('feedback_txt');
    let fb_text = txt.value.trim();
    if (fb_text === '') {
        txt.focus();
        return;
    }
    let type = feedbackType();

    // B-54: free text in URLs always encoded; stars are no longer asked for (0)
    let url = './api/feedback.php?stars=0'
        + '&type=' + encodeURIComponent(type)
        + '&text=' + encodeURIComponent(fb_text);
    if (type === 'BUG') url += '&context=' + encodeURIComponent(bugContext());
    // R3 (Andreas): wait for the answer; on failure keep text and menu and say so.
    // B-165: on success the panel stays open and confirms inline, the draft is cleared.
    let sendBtn = document.getElementById('feedback_send');
    let sent = document.getElementById('fb_sent');
    sent.textContent = '';
    sendBtn.disabled = true;
    let options = { method: 'POST' };
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        options.signal = AbortSignal.timeout(WRITE_TIMEOUT_MS);
    }
    apiFetch(url, options).then(response => response.ok, () => false).then(ok => {
        sendBtn.disabled = false;
        // disabled while waiting drops the focus: back on the button (B-165, the panel stays open)
        if (getMenu().open && feedbackFocusLost()) focusQuietly(sendBtn);
        if (ok) {
            txt.value = '';
            setFeedbackType('OTHER');
            sent.textContent = 'Thanks \u2013 sent! We read every message.';
        } else {
            showToast('Not sent \u2013 please try again', DECK_TOAST_MS, 'error');
        }
    });
}

/* B-57, B-165: "What others asked for" - our public list (api/get_roadmap.php, open entries first) as a table with
 * the reactions as words: open entries "Want it" | "Don't need", done ones "Like it" | "Don't" (api/vote_roadmap.php,
 * the same reaction again takes it back). Filter Open | Done on the client. Loaded each time the panel opens; rows are
 * clones of #fb_item_tpl, filled via textContent only. Pull updates of the board do not touch it. R3 review V10: the
 * start page has no feedback menu any more. */
const gFbStatusText = {PLANNED: 'planned', IN_PROGRESS: 'in progress', DONE: 'done'};
const gFbView = {
    open: {heads: ['Idea', 'Want it', "Don't need"], words: {UP: 'Want it', DOWN: "Don't need"},
           hint: 'Tap what you want. Tap again to take it back.'},
    done: {heads: ['Built', 'Like it', "Don't"], words: {UP: 'Like it', DOWN: "Don't like it"},
           hint: 'Already built. Tell us if you like it. Tap again to take it back.'}
};
let gFbBacklogRequest = 0; // only the latest load fills the list
let gFbItems = null; // the entries of the last load, null until the first one is there
let gFbFilter = 'open';

function feedbackFilterOf(item) {
    return item.status === 'DONE' ? 'done' : 'open';
}

function fillBacklogItem(tr, item) {
    let words = gFbView[feedbackFilterOf(item)].words;
    let mine = item.my_reaction === 'UP' || item.my_reaction === 'DOWN';
    tr.dataset.item = item.id;
    tr.classList.toggle('mine', mine);
    tr.querySelector('.fb-title').textContent = item.title;
    tr.querySelector('.fb-desc').textContent = item.description || '';
    let status = tr.querySelector('.fb-status');
    status.dataset.status = item.status;
    status.textContent = item.status === 'DONE' ? '' : (gFbStatusText[item.status] || ''); // the filter says "done"
    tr.querySelectorAll('.fb-react-btn').forEach(btn => {
        let reaction = btn.dataset.reaction;
        let count = (item.reactions && item.reactions[reaction]) || 0;
        let pressed = item.my_reaction === reaction;
        btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
        btn.setAttribute('aria-label', words[reaction] + ', ' + count + (pressed ? ', your vote' : ''));
        btn.querySelector('.fb-count').textContent = count;
        btn.disabled = false;
    });
}

/* the rows of the chosen filter, the counts in the filter, the column heads */
function renderFeedbackList() {
    let rows = document.getElementById('fb_backlog');
    let tpl = document.getElementById('fb_item_tpl');
    if (rows === null || tpl === null) return;
    let all = gFbItems || [];
    let items = all.filter(item => feedbackFilterOf(item) === gFbFilter);
    rows.replaceChildren(...items.map(item => {
        let tr = tpl.content.firstElementChild.cloneNode(true);
        fillBacklogItem(tr, item);
        return tr;
    }));
    let view = gFbView[gFbFilter];
    ['fb_th_title', 'fb_th_up', 'fb_th_down'].forEach((id, i) => { document.getElementById(id).textContent = view.heads[i]; });
    document.getElementById('fb_list_hint').textContent = view.hint;
    document.querySelectorAll('#feedback_box [data-filter]').forEach(btn => {
        btn.setAttribute('aria-pressed', btn.dataset.filter === gFbFilter ? 'true' : 'false');
    });
    let openCount = all.filter(item => feedbackFilterOf(item) === 'open').length;
    document.getElementById('fb_n_open').textContent = gFbItems === null ? '' : openCount;
    document.getElementById('fb_n_done').textContent = gFbItems === null ? '' : all.length - openCount;
    // no "Nothing here yet." before the first load is done
    document.getElementById('fb_backlog_empty').hidden = gFbItems === null || items.length > 0;
}

function setFeedbackFilter(filter) {
    gFbFilter = filter === 'done' ? 'done' : 'open';
    renderFeedbackList();
}

/* on opening the panel: no old confirmation, filter Open, the list loaded anew (the draft stays) */
function prepareFeedbackPanel() {
    let sent = document.getElementById('fb_sent');
    if (sent !== null) sent.textContent = '';
    setFeedbackFilter('open');
    loadFeedbackBacklog();
}

function loadFeedbackBacklog() {
    let rows = document.getElementById('fb_backlog');
    if (rows === null) return;
    let request = ++gFbBacklogRequest;
    // the entries of the last load stay until the new ones are there
    rows.setAttribute('aria-busy', 'true');

    apiFetch('./api/get_roadmap.php')
        .then(response => response.ok ? response.json() : Promise.reject(response.status))
        .then(json => {
            if (request !== gFbBacklogRequest) return;
            gFbItems = json.items;
        })
        .catch(() => {})
        .finally(() => {
            if (request !== gFbBacklogRequest) return;
            if (gFbItems === null) gFbItems = []; // failed: say so ("Nothing here yet.") instead of loading forever
            rows.removeAttribute('aria-busy');
            renderFeedbackList();
        });
}

/* a click on a reaction: set it, or remove it when it is the own one already (NONE); the row stays where it is */
function reactOnBacklogItem(btn) {
    let tr = btn.closest('tr.fb-item');
    if (tr === null) return;
    let reaction = btn.getAttribute('aria-pressed') === 'true' ? 'NONE' : btn.dataset.reaction;
    let buttons = tr.querySelectorAll('.fb-react-btn');
    let hadFocus = document.activeElement === btn;
    buttons.forEach(b => { b.disabled = true; });

    apiFetch('./api/vote_roadmap.php?item=' + encodeURIComponent(tr.dataset.item)
        + '&reaction=' + encodeURIComponent(reaction), { method: 'POST' })
        .then(response => {
            if (response.ok) return response.json();
            return Promise.reject(response.status);
        })
        .then(item => {
            let i = gFbItems === null ? -1 : gFbItems.findIndex(old => old.id === item.id);
            if (i >= 0) gFbItems[i] = item;
            fillBacklogItem(tr, item);
        })
        .catch(() => { buttons.forEach(b => { b.disabled = false; }); })
        .finally(() => {
            // disabled while waiting drops the focus: back on the button (keyboard users vote on)
            if (hadFocus && tr.isConnected && feedbackFocusLost()) focusQuietly(btn);
        });
}

function initFeedbackPanel() {
    let types = document.getElementById('fb_type');
    if (types !== null) {
        types.addEventListener('change', () => setFeedbackType(feedbackType()));
        setFeedbackType(feedbackType());
    }
    let txt = document.getElementById('feedback_txt');
    if (txt !== null) {
        txt.addEventListener('input', () => { document.getElementById('fb_sent').textContent = ''; });
    }
    let box = document.getElementById('feedback_box');
    if (box !== null) {
        box.addEventListener('click', function (event) {
            let btn = event.target.closest('.fb-react-btn');
            if (btn !== null && !btn.disabled) reactOnBacklogItem(btn);
            let filter = event.target.closest('[data-filter]');
            if (filter !== null) setFeedbackFilter(filter.dataset.filter);
        });
    }
}

document.addEventListener('DOMContentLoaded', initFeedbackPanel);

function topicChanged() {
    gTopicChangePending = true;
    document.getElementById("topic_reset").disabled = false;
    document.getElementById("topic_save").disabled = false;
}

/* while the topics menu is open, the note field follows a new board state, unless the user typed since opening
 * (gTopicChangePending); typed text is never overwritten */
function syncTopicField() {
    if (gTopicChangePending || openMenuSection() !== 'topic') return;
    const field = document.getElementById('topic_txt');
    const text = gTopic === null || gTopic === undefined ? '' : gTopic;
    if (field !== null && field.value !== text) field.value = text;
}

function reset_topic(){
    gTopicChangePending = false;
    document.getElementById("topic_reset").disabled = true;
    document.getElementById("topic_save").disabled = true;
    document.getElementById("topic_txt").value = gTopic;
}

function save_topic(){
    gTopicChangePending = false;

    let topic = document.getElementById('topic_txt').value;
    gTopic = topic; // shown at once when the menu opens again, the board reload brings the saved text

    const url = './api/update_topic.php?t=' + encodeURIComponent(t);
    // the topic goes in the POST body (form encoded), not in the URL
    apiWrite(url, { body: new URLSearchParams({ topic: topic }) });

    closeMenu();

    measureEvent("TOPIC_SAVED");
}


// B-51: called by the radio group with SEQUENCE or NAME
function changeSortOrder(resultsOrder) {
    const url = './api/update_results_order.php?t=' + encodeURIComponent(t)+'&results_order='+(resultsOrder === 'NAME' ? 'NAME' : 'SEQUENCE');
    settingWrite(url);
}

// B-51: called by the radio group with 0 (show names) or 1 (anonymous)
function changeAnonymity(anonymous) {
    const url = './api/update_team.php?t=' + encodeURIComponent(t)+'&anonymous_request_toggle='+(anonymous === '1' ? '1' : '0');
    settingWrite(url);
}

// B-96: called by the radio group with 0 (tips off) or 1 (tips on), for the whole team
function changeShowTips(showTips) {
    const on = showTips === '1';
    measureEvent(on ? 'TIPS_ON' : 'TIPS_OFF');
    settingWrite('./api/update_team.php?t=' + encodeURIComponent(t)+'&show_tips='+(on ? '1' : '0'));
}

/* B-115: switch B-104 (the first card stays visible when someone changes theirs after the reveal) for the team */
function changeShowCardChanges(show) {
    const on = show === '1';
    measureEvent(on ? 'CARD_CHANGES_ON' : 'CARD_CHANGES_OFF');
    settingWrite('./api/update_team.php?t=' + encodeURIComponent(t)+'&show_card_changes='+(on ? '1' : '0'));
}

/* B-151: "Allow AI assistants" for the team (Andreas, data protection). Off: /mcp refuses every call of the team; the
   boards hide the AI button and the join hint (updateAllowAi() in script.js) */
function changeAllowAi(allow) {
    const on = allow === '1';
    measureEvent(on ? 'AI_ALLOW_ON' : 'AI_ALLOW_OFF');
    settingWrite('./api/update_team.php?t=' + encodeURIComponent(t)+'&allow_ai='+(on ? '1' : '0'));
}

function onChangeTeamNameInput() {
    document.getElementById('cet_change_name').disabled = document.getElementById('cet_team_name').value
        === document.getElementById('team_name').innerText
        || document.getElementById('cet_team_name').value.trim().length === 0;
}

function onChangeUserNameInput() {
    document.getElementById('cet_change_user').disabled = document.getElementById('cet_usr_name').value
        === gUserName
        || document.getElementById('cet_usr_name').value.trim().length === 0; // B-152: spaces only is no name
}

function updateTeamName() {
    let teamInput =  document.getElementById("cet_team_name");
    teamInput.value = teamInput.value.trim();
    document.getElementById('cet_change_name').disabled = true;

    let url = './api/update_team.php?name=' + encodeURIComponent(teamInput.value) + '&t=' + encodeURIComponent(t);
    settingWrite(url);
}

function updateUserName() {
    let userInput =  document.getElementById("cet_usr_name");
    userInput.value = userInput.value.trim();
    document.getElementById('cet_change_user').disabled = true;

    let url = './api/name.php?name=' + encodeURIComponent(userInput.value) + '&t=' + encodeURIComponent(t) + '&type=' + encodeURIComponent(gLastJson.player_type);
    settingWrite(url);
}

// B-51: called by the radio group with PLAYER or OBSERVER
function toggleUserType(playerType) {
    if (playerType !== 'OBSERVER') playerType = 'PLAYER';

    let url = './api/name.php?name=' + encodeURIComponent(gUserName) + '&t=' + encodeURIComponent(t) + '&type=' + encodeURIComponent(playerType);
    settingWrite(url);
}
