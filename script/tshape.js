'use strict';
/*
 * B-176 T-Shape: the result of a deck whose catalog group has "result_view": "tshape" (card_catalog.json) is a T
 * instead of the spread histogram, in the result column (docs/tshape-concept.md, sections 3-5; mockup
 * mockups/tshape/). Each person plays their own level 0-4 (tshape0 … tshape4); coffee and ? do not count.
 *   depth   (the stem)     = the highest level played
 *   breadth (the crossbar) = the number of people on their own (level 3 or 4), drawn from the middle outwards;
 *                            the people "with help" (level 2) hatched beyond it as the reserve, only when someone
 *                            can teach (depth TSHAPE_RESERVE_MIN_DEPTH)
 *   verdict                = both together, in the order of TSHAPE_TEXT.verdict
 * Updated by updateSide() (script.js) with every board state; reads nothing of other files at the top level.
 * Plain text only (textContent); no names, so the anonymous mode needs nothing of its own.
 */

/* breadth "Enough of us can do it" from this many people on their own: the count, not the share - not everyone has to
 * be able to do it, the knowledge just must not hang on one person (Andreas 2026-12-11) */
const TSHAPE_ENOUGH = 2;
/* the reserve ("with help", level 2) counts only from this depth: someone has to guide them (Andreas 2026-12-11) */
const TSHAPE_RESERVE_MIN_DEPTH = 4;

/* the card keys by level (card_catalog.json group "tshape") */
const TSHAPE_KEYS = ['tshape0', 'tshape1', 'tshape2', 'tshape3', 'tshape4'];

/* every text of the T in one place (English like the app; Rita reads them) */
const TSHAPE_TEXT = {
    levels: ['new to me', 'heard of it', 'with help', 'on my own', 'can teach'],
    depth: ['Unknown to us', 'We know what it is', 'We can pitch in with help', 'We can do it', 'We can teach it'],
    breadth: {
        none: 'Nobody on their own',
        one: 'Only one of us can do it',
        enough: 'Enough of us can do it',
    },
    verdict: {
        unknown: 'Nobody knows what this is',
        help: 'Only with help from outside the team',
        one: 'Depends on one person',
        noTeacher: 'Well covered, but nobody can teach it',
        setUp: 'Well set up',
    },
    breadthLabel: '↔ Breadth: ',
    depthLabel: '↕ Depth: ',
    overall: 'Overall:',
    onOwn: (wide, n) => wide + ' of ' + n + ' can do it alone',
    withHelp: help => help + ' more with help',
    legendBlock: '\u2588', // the hatched block before "n more with help" (full block glyph, filled with the pattern)
    noLevels: 'No skill card played – only coffee or ? cards.',
    // B-176: a done item in the export (Copy / Download CSV): the verdict with breadth and depth in one cell
    exportResult: (verdict, breadth, depth) => verdict + ' (Breadth: ' + breadth + '; Depth: ' + depth + ')',
    showDone: 'Show the T',
    hideDone: 'Hide the T',
    aria: (breadth, wide, n, depth, verdict) => 'T-shape. Breadth: ' + breadth + ', ' + wide + ' of ' + n
        + ' can do it alone. Depth: ' + depth + '. Overall: ' + verdict + '.',
};

/* the class names of the markup in one place (style.css "T-shape result", Delia; structure in its comment) */
const TSHAPE_CLASS = {
    head: 'ts-head', row: 'ts-row', point: 'ts-pt', key: 'ts-k',
    svg: 'ts-svg', body: 'ts-body', line: 'ts-line', fill: 'ts-fill', divider: 'ts-sdiv',
    reserve: 'ts-res', reserveBg: 'ts-res-bg', reserveLine: 'ts-res-ln',
    breadthLabel: 'ts-blab', levelLabel: 'ts-seglab', levelOn: 'ts-on', dot: 'ts-dot', count: 'ts-cnt', zero: 'ts-zero',
    verdict: 'ts-verdict', empty: 'ts-empty', mini: 'ts-mini', legend: 'ts-leg',
    breadthTone: tone => 'ts-b' + tone, depthTone: depth => 'ts-d' + depth, verdictTone: tone => 'ts-v' + tone,
};

/* is the team's deck a group with the T as its result (catalog "result_view": "tshape")? */
function tshapeDeck(json) {
    const group = json && json.deck && typeof json.deck.group === 'string' ? json.deck.group : null;
    if (group === null || typeof gCatalogV2 === 'undefined' || !gCatalogV2 || !Array.isArray(gCatalogV2.groups)) return false;
    const entry = gCatalogV2.groups.find(g => g && g.id === group);
    return !!entry && entry.result_view === 'tshape';
}

/* the levels played (0-4), one per player with a T-shape card; coffee, ? and "joined in" do not count */
function tshapeLevels(players) {
    return (players || []).map(player => TSHAPE_KEYS.indexOf(String(player.display_card_key)))
        .filter(level => level >= 0);
}

/* the rules (concept sections 3-4): { n, depth, wide, help, zero } of the levels played (n > 0) */
function tshapeMeasure(levels) {
    return {
        n: levels.length,
        depth: Math.max(...levels),
        wide: levels.filter(level => level >= 3).length,   // breadth: on their own (3) or can teach (4)
        help: levels.filter(level => level === 2).length,  // the reserve: with help
        zero: levels.filter(level => level === 0).length,  // new to me (outside the T)
    };
}

/* the reserve drawn and named: the people "with help", 0 below TSHAPE_RESERVE_MIN_DEPTH (nobody to guide them) */
function tshapeReserve(m) {
    return m.depth >= TSHAPE_RESERVE_MIN_DEPTH ? m.help : 0;
}

/* breadth: text and tone 0 (red) … 4 (green) */
function tshapeBreadth(m) {
    if (m.wide === 0) return { tone: 0, text: TSHAPE_TEXT.breadth.none };
    if (m.wide < TSHAPE_ENOUGH) return { tone: 1, text: TSHAPE_TEXT.breadth.one };
    return { tone: 4, text: TSHAPE_TEXT.breadth.enough };
}

/* the verdict (the first rule that fits): text and tone 0 (red) … 4 (green) */
function tshapeVerdict(m) {
    if (m.depth === 0) return { tone: 0, text: TSHAPE_TEXT.verdict.unknown };
    if (m.depth <= 2) return { tone: 1, text: TSHAPE_TEXT.verdict.help };
    if (m.wide < TSHAPE_ENOUGH) return { tone: 2, text: TSHAPE_TEXT.verdict.one };
    if (m.depth === 3) return { tone: 3, text: TSHAPE_TEXT.verdict.noTeacher };
    return { tone: 4, text: TSHAPE_TEXT.verdict.setUp }; // depth 4, at least TSHAPE_ENOUGH on their own
}

/* ---------- the markup ---------- */

function tsEl(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
}

const TSHAPE_NS = 'http://www.w3.org/2000/svg';
function tsSvg(name, attrs, parent, text) {
    const e = document.createElementNS(TSHAPE_NS, name);
    Object.entries(attrs || {}).forEach(([k, v]) => e.setAttribute(k, String(v)));
    if (text !== undefined) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
}

/* the head: one line per bar, each with its tone dot */
function tshapeHead(m, b) {
    const C = TSHAPE_CLASS;
    const head = tsEl('div', C.head);
    const breadth = tsEl('div', C.row);
    breadth.dataset.ts = 'breadth';
    breadth.append(tsEl('span', C.point + ' ' + C.breadthTone(b.tone)), tsEl('span', C.key, TSHAPE_TEXT.breadthLabel),
        tsEl('b', null, b.text));   // "x of n on their own" only once: above the T (Andreas)
    const depth = tsEl('div', C.row);
    depth.dataset.ts = 'depth';
    depth.append(tsEl('span', C.point + ' ' + C.depthTone(m.depth)), tsEl('span', C.key, TSHAPE_TEXT.depthLabel),
        tsEl('b', null, TSHAPE_TEXT.depth[m.depth]));
    head.append(breadth, depth);
    return head;
}

/* the dots and the count of one level right of the stem ("–" for none); level 0 hollow */
function tshapeDots(svg, x, y, count, zero) {
    const C = TSHAPE_CLASS;
    const g = tsSvg('g', { 'data-level-count': count }, svg);
    if (count === 0) {
        tsSvg('text', { x, y: y + 4, fill: 'currentColor' }, g, '–');
        return g;
    }
    const shown = Math.min(count, 6);
    for (let i = 0; i < shown; i++) {
        tsSvg('circle', { class: C.dot + (zero ? ' ' + C.zero : ''), cx: x + 4 + i * 11, cy: y, r: 4,
            fill: zero ? 'none' : 'currentColor', stroke: 'currentColor' }, g);
    }
    tsSvg('text', { class: C.count + (zero ? ' ' + C.zero : ''), x: x + 4 + shown * 11 + 2, y: y + 4, fill: 'currentColor' },
        g, String(count));
    return g;
}

/* the T (mockup tShape()): one outline (all outer corners rounded), crossbar wide, the stem right below it in the middle, the fills inside.
 * Presentation attributes only as a fallback; style.css sets the colours by class. */
let gTshapeClip = 0;
function tshapeSvg(m, b, v, levels) {
    const C = TSHAPE_CLASS;
    // B-176 (Andreas): square segments in a fixed grid: the crossbar is 7 squares (the crossing box, 3 on either side)
    const W = 320, X0 = 16, X1 = 304, MID = 160, HALF = (X1 - X0) / 2, BY = 54, TH = (X1 - X0) / 7, SW = TH, SX = MID - SW / 2;
    const SY = BY + TH, SEG = TH, SB = SY + 4 * SEG;  // square segments in the stem
    const svg = tsSvg('svg', { class: C.svg, viewBox: '0 0 ' + W + ' ' + (SB + 6), role: 'img',
        'aria-label': TSHAPE_TEXT.aria(b.text, m.wide, m.n, TSHAPE_TEXT.depth[m.depth], v.text) });
    const id = 'ts_clip' + (++gTshapeClip);
    const outline = 'M' + (X0 + 8) + ' ' + BY + 'H' + (X1 - 8) + 'a8 8 0 0 1 8 8V' + (SY - 8) + 'a8 8 0 0 1-8 8H' + (SX + SW) + 'V' + (SB - 8)
        + 'a8 8 0 0 1-8 8H' + (SX + 8) + 'a8 8 0 0 1-8-8V' + SY + 'H' + (X0 + 8) + 'a8 8 0 0 1-8-8V' + (BY + 8) + 'a8 8 0 0 1 8-8z';
    const defs = tsSvg('defs', {}, svg);
    tsSvg('path', { d: outline }, tsSvg('clipPath', { id }, defs));
    const pattern = tsSvg('pattern', { id: id + 'h', width: 6, height: 6, patternUnits: 'userSpaceOnUse',
        patternTransform: 'rotate(45)', class: C.breadthTone(b.tone) }, defs);
    tsSvg('rect', { width: 6, height: 6, class: C.reserveBg, fill: 'none' }, pattern);
    tsSvg('line', { x1: 0, y1: 0, x2: 0, y2: 6, class: C.reserveLine, stroke: 'currentColor' }, pattern);

    tsSvg('path', { d: outline, class: C.body, fill: 'none' }, svg);
    const inside = tsSvg('g', { 'clip-path': 'url(#' + id + ')' }, svg);
    // the stem: depth, from below the crossbar down to the highest level
    if (m.depth > 0) {
        tsSvg('rect', { class: C.fill + ' ' + C.depthTone(m.depth), x: SX, y: SY, width: SW, height: m.depth * SEG,
            fill: 'currentColor', 'data-ts': 'stem', 'data-depth': m.depth }, inside);
    }
    for (let k = 1; k < 4; k++) {
        tsSvg('line', { class: C.divider, x1: SX, x2: SX + SW, y1: SY + k * SEG, y2: SY + k * SEG }, inside);
    }
    // the crossbar: breadth from the middle outwards, the reserve hatched beyond it (only with a teacher)
    const reserve = tshapeReserve(m);
    // B-176 (Andreas): the fill in whole segments: the first person the crossing box, everybody all 3 on either side,
    // in between rounded, at least one segment more from the second person on and full only with everybody
    const cells = k => k <= 0 ? 0 : (k >= m.n ? 3 : (k === 1 ? 0
        : Math.min(2, Math.max(1, Math.round((k - 1) / (m.n - 1) * 3)))));
    const ext = k => k <= 0 ? 0 : SW / 2 + cells(k) * TH;
    const w = ext(m.wide);
    // the reserve at least one segment beyond the fill when there is one
    const r = reserve > 0 ? SW / 2 + Math.max(cells(m.wide + reserve), cells(m.wide) + 1) * TH - w : 0;
    if (r > 0) {
        tsSvg('rect', { class: C.reserve + ' ' + C.breadthTone(b.tone), 'data-ts': 'reserve', x: MID - w - r, y: BY, width: 2 * (w + r), height: TH,
            fill: 'url(#' + id + 'h)' }, inside);
    }
    if (w > 0) {
        tsSvg('rect', { class: C.fill + ' ' + C.breadthTone(b.tone), x: MID - w, y: BY, width: 2 * w, height: TH,
            fill: 'currentColor', 'data-ts': 'bar' }, inside);
    }
    // the crossing box, shared by crossbar and stem (as on the cards), closed towards the stem as well (over the fill)
    tsSvg('line', { class: C.divider, x1: SX, x2: SX + SW, y1: SY, y2: SY, 'data-ts': 'cross' }, inside);
    // the crossbar in the same square segments as the stem, the inner dividers in line with the stem
    for (let k = 0; k < 3; k++) {
        for (const x of [SX - k * TH, SX + SW + k * TH]) {
            tsSvg('line', { class: C.divider, x1: x, x2: x, y1: BY, y2: SY, 'data-ts': 'bdiv' }, inside);
        }
    }
    tsSvg('path', { d: outline, class: C.line, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }, svg);
    // B-176 (Andreas): everybody new to it (depth 0): the × in the crossing box, as on the card "new to me"
    if (m.depth === 0) {
        const p = 12;
        tsSvg('path', { class: C.line, 'data-ts': 'none', fill: 'none', stroke: 'currentColor', 'stroke-width': 2,
            'stroke-linecap': 'round', d: 'M' + (SX + p) + ' ' + (BY + p) + 'L' + (SX + SW - p) + ' ' + (SY - p)
                + 'M' + (SX + SW - p) + ' ' + (BY + p) + 'L' + (SX + p) + ' ' + (SY - p) }, svg);
    }

    // labels outside the T: breadth on top, the levels left of the stem, the people per level right of it
    const label = tsSvg('text', { class: C.breadthLabel, x: MID, y: 13, 'text-anchor': 'middle', fill: 'currentColor',
        'data-ts': 'breadth' }, svg, TSHAPE_TEXT.onOwn(m.wide, m.n) + (reserve > 0 ? ' · ' : ''));
    if (reserve > 0) {
        // B-176 (Andreas): the legend of the hatching, only when there is one: a block in its pattern and tone before
        // "n more with help" (a glyph, so it sits in the centred line; hidden from screen readers, the T has its label)
        tsSvg('tspan', { class: C.legend + ' ' + C.breadthTone(b.tone), fill: 'url(#' + id + 'h)', 'aria-hidden': 'true',
            'data-ts': 'legend' }, label, TSHAPE_TEXT.legendBlock);
        label.appendChild(document.createTextNode(' ' + TSHAPE_TEXT.withHelp(reserve)));
    }
    for (let k = 1; k <= 4; k++) {
        const y = SY + (k - 1) * SEG + SEG / 2;
        tsSvg('text', { class: C.levelLabel + (k <= m.depth ? ' ' + C.levelOn : ''), x: SX - 10, y: y + 4,
            'text-anchor': 'end', fill: 'currentColor' }, svg, k + ' ' + TSHAPE_TEXT.levels[k]);
        tshapeDots(svg, SX + SW + 10, y, levels.filter(level => level === k).length, false).setAttribute('data-level', k);
    }
    // level 0 above the crossbar: whoever played 0 is still outside the T
    const y0 = BY - 16;
    tsSvg('text', { class: C.levelLabel, x: SX - 10, y: y0 + 4, 'text-anchor': 'end', fill: 'currentColor' },
        svg, '0 ' + TSHAPE_TEXT.levels[0]);
    tshapeDots(svg, SX + SW + 10, y0, m.zero, true).setAttribute('data-level', 0);
    return svg;
}

function tshapeVerdictLine(v) {
    const C = TSHAPE_CLASS;
    const line = tsEl('div', C.verdict + ' ' + C.verdictTone(v.tone));
    line.dataset.ts = 'verdict';
    line.append(tsEl('span', C.key, TSHAPE_TEXT.overall), tsEl('b', null, v.text));
    return line;
}

/* the T (#tshape.ts in #spread, board.html): filled after the reveal for a T-shape deck, else hidden and empty. Returns
 * whether it is shown (updateSide() hides the chart and the notes of the spread then, #spread.ts-on). Drawn again only
 * when the levels change. */
function updateTshape(json, revealed) {
    const box = document.getElementById('tshape');
    if (box === null) return false;
    const show = revealed && tshapeDeck(json);
    box.hidden = !show;
    if (!show) {
        if (box.dataset.key !== '') box.replaceChildren();
        box.dataset.key = '';
        syncTshapeRail(null);
        return false;
    }
    const players = (json.players || []).filter(player => typeof isLateCardKey !== 'function'
        || !isLateCardKey(player.display_card_key));
    const levels = tshapeLevels(players);
    const key = levels.slice().sort().join(',') || '-';
    if (box.dataset.key === key) return true;
    box.dataset.key = key;
    if (levels.length === 0) {
        box.replaceChildren(tsEl('p', TSHAPE_CLASS.empty, TSHAPE_TEXT.noLevels));
        syncTshapeRail(null);
        return true;
    }
    const m = tshapeMeasure(levels);
    const b = tshapeBreadth(m);
    const v = tshapeVerdict(m);
    box.replaceChildren(tshapeHead(m, b), tshapeSvg(m, b, v, levels), tshapeVerdictLine(v));
    syncTshapeRail({ m, b, v });
    return true;
}

/* B-176 (Andreas): the T in mini for the collapsed sidebar (#rail_tshape, in place of the mini spread and the check):
 * the crossbar filled to the breadth in its tone, the stem down to the depth in its tone, a dot in the tone of the
 * verdict below it; no texts, dots per level or hatching. The verdict as title and aria-label. */
function tshapeMiniSvg(m, b, v) {
    const C = TSHAPE_CLASS;
    const W = 32, X0 = 1, X1 = 31, MID = 16, BY = 1, TH = 7, SW = 8, SX = MID - SW / 2, SY = BY + TH, SEG = 5;
    const SB = SY + 4 * SEG;
    const outline = 'M' + (X0 + 2) + ' ' + BY + 'H' + (X1 - 2) + 'a2 2 0 0 1 2 2V' + (SY - 2) + 'a2 2 0 0 1-2 2H' + (SX + SW)
        + 'V' + (SB - 2) + 'a2 2 0 0 1-2 2H' + (SX + 2) + 'a2 2 0 0 1-2-2V' + SY + 'H' + (X0 + 2) + 'a2 2 0 0 1-2-2V' + (BY + 2)
        + 'a2 2 0 0 1 2-2z';
    const svg = tsSvg('svg', { class: C.svg + ' ' + C.mini, viewBox: '0 0 ' + W + ' ' + (SB + 10), role: 'img',
        'aria-label': TSHAPE_TEXT.overall + ' ' + v.text });
    tsSvg('title', {}, svg, TSHAPE_TEXT.overall + ' ' + v.text);
    const id = 'ts_mini' + (++gTshapeClip);
    tsSvg('path', { d: outline }, tsSvg('clipPath', { id }, tsSvg('defs', {}, svg)));
    tsSvg('path', { d: outline, class: C.body, fill: 'none' }, svg);
    const inside = tsSvg('g', { 'clip-path': 'url(#' + id + ')' }, svg);
    if (m.depth > 0) {
        tsSvg('rect', { class: C.fill + ' ' + C.depthTone(m.depth), x: SX, y: SY, width: SW, height: m.depth * SEG,
            fill: 'currentColor', 'data-ts': 'stem', 'data-depth': m.depth }, inside);
    }
    const w = m.wide / m.n * (X1 - X0) / 2;
    if (w > 0) {
        tsSvg('rect', { class: C.fill + ' ' + C.breadthTone(b.tone), x: MID - w, y: BY, width: 2 * w, height: TH,
            fill: 'currentColor', 'data-ts': 'bar' }, inside);
    }
    tsSvg('path', { d: outline, class: C.line, fill: 'none', stroke: 'currentColor', 'stroke-width': 1 }, svg);
    tsSvg('circle', { class: C.fill + ' ' + C.verdictTone(v.tone), cx: MID, cy: SB + 6, r: 3.5, fill: 'currentColor',
        'data-ts': 'verdict' }, svg);
    return svg;
}

/* the mini T in the rail: drawn from { m, b, v } of the shown T, or hidden (null: no T) */
function syncTshapeRail(t) {
    const rail = document.getElementById('rail_tshape');
    if (rail === null) return;
    const key = t === null ? '' : [t.m.n, t.m.depth, t.m.wide, t.b.tone, t.v.tone].join(',');
    if (rail.dataset.key === key && rail.hidden === (t === null)) return;
    rail.dataset.key = key;
    rail.hidden = t === null;
    if (t === null) {
        rail.replaceChildren();
        rail.removeAttribute('title');
        return;
    }
    rail.title = TSHAPE_TEXT.overall + ' ' + t.v.text;
    rail.replaceChildren(tshapeMiniSvg(t.m, t.b, t.v));
}

/* ---------- B-176 (Andreas): a done item of the topic menu (topics.js topicDoneRow(), export) ----------
 * Whether a done item is a T-shape item tells its saved distribution ({card key: votes} of the last revealed round),
 * not the team's deck (it may have changed since): votes on tshape0-4. The same rules as the board. */

/* { levels, m, b, v } of a saved distribution, or null without a T-shape card in it */
function tshapeOfDistribution(distribution) {
    const levels = [];
    TSHAPE_KEYS.forEach((key, level) => {
        const votes = distribution && Number(distribution[key]) > 0 ? Number(distribution[key]) : 0;
        for (let i = 0; i < votes; i++) levels.push(level);
    });
    if (levels.length === 0) return null;
    const m = tshapeMeasure(levels);
    return { levels, m, b: tshapeBreadth(m), v: tshapeVerdict(m) };
}

/* the level of a T-shape card as text ("on my own"), null for another card */
function tshapeLevelText(key) {
    const level = TSHAPE_KEYS.indexOf(String(key));
    return level < 0 ? null : TSHAPE_TEXT.levels[level];
}

/* the result cell of the export: "Well set up (Breadth: Enough of us can do it; Depth: We can teach it)" */
function tshapeExportResult(ts) {
    return TSHAPE_TEXT.exportResult(ts.v.text, ts.b.text, TSHAPE_TEXT.depth[ts.m.depth]);
}

/* the folded line: the T in mini and the verdict (in the button that unfolds it) */
function tshapeDoneSummary(ts) {
    const sum = tsEl('span', 'ts-done-sum ' + TSHAPE_CLASS.verdictTone(ts.v.tone));
    sum.dataset.ts = 'done-verdict';
    const mini = tshapeMiniSvg(ts.m, ts.b, ts.v);
    mini.setAttribute('aria-hidden', 'true'); // the verdict follows as text (and the row's title says it)
    mini.removeAttribute('aria-label');
    mini.querySelector('title').remove();
    sum.append(mini, tsEl('span', 'ts-done-v', ts.v.text));
    return sum;
}

/* unfolded: the same T as in the result column (head, T with the level dots, verdict), a little smaller */
function tshapeDoneView(ts, id) {
    const box = tsEl('div', 'ts ts-done');
    box.id = id;
    box.setAttribute('aria-label', TSHAPE_TEXT.aria(ts.b.text, ts.m.wide, ts.m.n, TSHAPE_TEXT.depth[ts.m.depth], ts.v.text));
    box.setAttribute('role', 'group');
    box.append(tshapeHead(ts.m, ts.b), tshapeSvg(ts.m, ts.b, ts.v, ts.levels), tshapeVerdictLine(ts.v));
    return box;
}
