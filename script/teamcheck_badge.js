'use strict';
/*
 * B-180 step 2: the Team-Check in the board settings (tab "Team", #cet_teamcheck): a badge with the unlock rule 3x3x3
 * and the progress of the board (grey until unlocked, then in colour), the team switch "Team-Check" (greyed and off
 * while locked; update_team.php?teamcheck_on=0|1) and a short toast when the board is unlocked.
 * Data: dao.php "teamcheck" (api/lib_teamcheck.php teamcheck_dao(), script/types.ts TeamCheck); null (no schema):
 * the whole section stays hidden.
 * Toast "Team-Check now active": whoever has the board open when it unlocks, or opens it later, once per browser and
 * board; remembered in localStorage with unlocked_at, so locking and unlocking again (stats.php) shows it again. Never
 * in presenter mode or the presenter window, no modal, no confetti.
 * Texts in English like the app, in German for browsers whose first language is German (as B-177/B-178). Plain text
 * only (textContent). Called by updateDom() in script.js; reads nothing of other files at the top level.
 */

const TEAMCHECK_TOAST_KEY = 'TEAMCHECK_TOAST_'; // + board id: the unlocked_at whose toast this browser showed
const TEAMCHECK_TOAST_MS = 5000;

const TEAMCHECK_BADGE_TEXT = {
    en: {
        name: 'Team-Check',
        rule: p => p.days_needed + ' days with ' + p.rounds_needed + ' rounds of ' + p.players_needed + '+ players',
        progress: p => p.days_done + ' of ' + p.days_needed + ' days done, ' + p.rounds_today + ' of ' + p.rounds_needed
            + ' rounds today',
        unlocked: 'Unlocked for this board.',
        locked: 'Locked',
        open: 'Unlocked',
        legend: 'Team-Check',
        off: 'Off',
        on: 'On',
        hintLocked: 'Available once the board is unlocked.',
        hintOpen: 'For everyone on this board.',
        toast: 'Team-Check now active',
    },
    de: {
        name: 'Team-Check',
        rule: p => p.days_needed + ' Tage mit je ' + p.rounds_needed + ' Runden mit ' + p.players_needed + '+ Spielern',
        progress: p => p.days_done + ' von ' + p.days_needed + ' Tagen geschafft, heute ' + p.rounds_today + ' von '
            + p.rounds_needed + ' Runden',
        unlocked: 'Für dieses Board freigeschaltet.',
        locked: 'Gesperrt',
        open: 'Freigeschaltet',
        legend: 'Team-Check',
        off: 'Aus',
        on: 'An',
        hintLocked: 'Verfügbar, sobald das Board freigeschaltet ist.',
        hintOpen: 'Für alle an diesem Board.',
        toast: 'Team-Check jetzt aktiv',
    },
};

let gTeamcheckToastShown = null; // the unlocked_at whose toast this page showed (also without localStorage)

/* the browser's first language is German (same rule as B-177/B-178) */
function teamcheckBadgeLang() {
    const langs = Array.isArray(navigator.languages) && navigator.languages.length > 0 ? navigator.languages : [];
    const first = String(langs[0] || navigator.language || '');
    return first.toLowerCase().startsWith('de') ? 'de' : 'en';
}

function teamcheckSetText(el, text) {
    if (el !== null && el.textContent !== text) el.textContent = text;
}

/* the section in the board settings, with every board state shown */
function syncTeamcheckBadge(json) {
    const sec = document.getElementById('cet_teamcheck');
    if (sec === null || json === null || typeof json !== 'object') return;
    const tc = json.teamcheck;
    if (tc === null || typeof tc !== 'object' || tc.progress === null || typeof tc.progress !== 'object') {
        sec.hidden = true;
        return;
    }
    const lang = teamcheckBadgeLang();
    const tx = TEAMCHECK_BADGE_TEXT[lang];
    const p = tc.progress;
    const unlocked = tc.unlocked === true;
    if (sec.lang !== lang) sec.lang = lang;
    const badge = sec.querySelector('.tcb-badge');
    badge.dataset.unlocked = unlocked ? 'true' : 'false';
    teamcheckSetText(sec.querySelector('.tcb-name'), tx.name);
    teamcheckSetText(sec.querySelector('.tcb-flag'), unlocked ? tx.open : tx.locked);
    teamcheckSetText(sec.querySelector('.tcb-rule'), tx.rule(p));
    teamcheckSetText(sec.querySelector('.tcb-state'), unlocked ? tx.unlocked : tx.progress(p));
    teamcheckDays(sec.querySelector('.tcb-days'), p, unlocked);

    teamcheckSetText(sec.querySelector('.tcb-legend'), tx.legend);
    teamcheckSetText(sec.querySelector('.tcb-off'), tx.off);
    teamcheckSetText(sec.querySelector('.tcb-on'), tx.on);
    teamcheckSetText(sec.querySelector('.tcb-hint'), unlocked ? tx.hintOpen : tx.hintLocked);
    const value = unlocked && tc.on === true ? '1' : '0';
    const switchSet = sec.querySelector('.tcb-switch');
    if (switchSet.disabled === unlocked) switchSet.disabled = !unlocked; // greyed (style.css fieldset:disabled) while locked
    sec.querySelectorAll('input[name="cet_teamcheck_on"]').forEach(input => {
        if (input.value === value && !input.checked) input.checked = true;
    });
    sec.hidden = false;

    teamcheckToast(json, tc, tx);
}

/* display only (Delia): one mini card per needed day - done, today (filled by its rounds, --tcb-fill) or open */
function teamcheckDays(box, p, unlocked) {
    if (box === null) return;
    const needed = Math.max(0, Math.min(7, Number(p.days_needed) || 0));
    const done = unlocked ? needed : Math.max(0, Math.min(needed, Number(p.days_done) || 0));
    const rounds = Math.max(0, Number(p.rounds_today) || 0);
    const fill = unlocked || !(Number(p.rounds_needed) > 0) ? 0 : Math.min(1, rounds / Number(p.rounds_needed));
    while (box.children.length < needed) box.appendChild(document.createElement('span'));
    while (box.children.length > needed) box.lastChild.remove();
    Array.from(box.children).forEach((day, i) => {
        const state = i < done ? 'done' : i === done && fill > 0 ? 'today' : 'open';
        const cls = 'tcb-day tcb-day-' + state;
        if (day.className !== cls) day.className = cls;
        day.style.setProperty('--tcb-fill', state === 'today' ? String(fill) : '0');
    });
}

/* display only (Delia): the badge in front of the toast text; the next showToast() (textContent) removes it */
function teamcheckToastIcon() {
    const toastEl = document.getElementById('toast');
    if (toastEl === null) return;
    const svgNs = 'http://www.w3.org/2000/svg';
    const icon = document.createElementNS(svgNs, 'svg');
    icon.setAttribute('class', 'toast-tcb');
    icon.setAttribute('viewBox', '0 0 40 48');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('focusable', 'false');
    const use = document.createElementNS(svgNs, 'use');
    use.setAttribute('href', '#i-tcbadge');
    icon.appendChild(use);
    toastEl.prepend(icon);
}

/* the toast once per browser, board and unlocking (unlocked_at) */
function teamcheckToast(json, tc, tx) {
    if (tc.unlocked !== true || typeof tc.unlocked_at !== 'string' || tc.unlocked_at === '') return;
    if (json.player_type !== 'PLAYER' && json.player_type !== 'OBSERVER') return;
    const html = document.documentElement.classList;
    if (html.contains('pk-presenter') || html.contains('pk-remote')) return; // shown later, outside presenter mode
    if (typeof isRemote === 'function' && isRemote()) return;
    if (gTeamcheckToastShown === tc.unlocked_at) return;
    const key = TEAMCHECK_TOAST_KEY + (typeof t === 'string' ? t : '');
    try {
        if (localStorage.getItem(key) === tc.unlocked_at) {
            gTeamcheckToastShown = tc.unlocked_at;
            return;
        }
        localStorage.setItem(key, tc.unlocked_at);
    } catch (e) { /* this page only */ }
    gTeamcheckToastShown = tc.unlocked_at;
    if (typeof showToast === 'function') {
        showToast(tx.toast, TEAMCHECK_TOAST_MS);
        teamcheckToastIcon();
    }
}

/* the team switch (board settings); refused while locked (409 teamcheck_locked: the board state sets it back) */
function changeTeamcheckOn(value) {
    const on = value === '1';
    settingWrite('./api/update_team.php?t=' + encodeURIComponent(t) + '&teamcheck_on=' + (on ? '1' : '0'));
}
