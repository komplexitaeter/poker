/* R3 review V10 (L17): below the field, "Please enter a team name." while the name is missing */
function showTeamError(show) {
    const error = document.getElementById('team_err');
    const input = document.getElementById('teaminput');
    if (error === null || input === null) return;
    error.hidden = !show;
    if (show) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
}

/* B-144: a start link with ?setup=<name> (only [a-z0-9-]) creates a board that is set up for it (api/addteam.php
 * setup=…). Only known setups: a line under the field says what the board brings; an unknown one is ignored. Read
 * from the URL each time, never stored: later boards start plain. */
const TEAM_SETUPS = {
    animals: 'Your new board will use the Animals card set.',
    magic: 'Your new board will play Magic Estimation.', // B-171
};

function teamSetup() {
    const setup = new URLSearchParams(location.search).get('setup');
    return setup !== null && /^[a-z0-9-]{1,40}$/.test(setup) && Object.prototype.hasOwnProperty.call(TEAM_SETUPS, setup)
        ? setup : null;
}

function showSetupNote() {
    const note = document.getElementById('setup_note');
    if (note === null) return;
    const setup = teamSetup();
    note.textContent = setup !== null ? TEAM_SETUPS[setup] : '';
    note.hidden = setup === null;
}

function addTeam() {
    let e = document.getElementById('teaminput');
    if (e.value.trim() === '') {
        showTeamError(true);
        e.focus();
    }
    else {
        showTeamError(false);
        const setup = teamSetup();
        apiFetch('./api/addteam.php?t=' + encodeURIComponent(e.value)
            + (setup !== null ? '&setup=' + encodeURIComponent(setup) : ''), { method: 'POST' })
            .then((response) => {
                return response.json();
            })
            .then((myJson) => {
                if (myJson.id === '') {
                    e.value = '';
                    showTeamError(true);
                    e.focus();
                }
                else {
                    e.disabled = true;
                    location.href = '?t=' + myJson.id;
                }
            });
    }
}

/* R3 review V5: index.php shows the start page for a board link that does not work (unknown or cut-off ?t=);
 * then a line says so. Static text only, the team id is not shown. */
function showLinkError() {
    const error = document.getElementById('link_err');
    if (error === null) return;
    const t = new URLSearchParams(location.search).get('t');
    error.hidden = t === null || t.trim() === '';
}

document.addEventListener('DOMContentLoaded', () => {
    showLinkError();
    showSetupNote();
});
