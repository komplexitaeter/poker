'use strict';
/*
 * B-176 T-Shape: the result of a deck whose catalog group has "result_view": "tshape" (card_catalog.json) is a T
 * instead of the spread histogram, in the result column (docs/tshape-concept.md, sections 3-5; mockup
 * mockups/tshape/). Each person plays their own level 0-4 (tshape0 … tshape4); coffee and ? do not count.
 *   depth   (the stem)     = the highest level played
 *   breadth (the crossbar) = the number of people on their own (level 3 or 4), drawn from the middle outwards;
 *                            the people "with help" (level 2) hatched beyond it as the reserve
 *   verdict                = both together, in the order of TSHAPE_TEXT.verdict
 * Updated by updateSide() (script.js) with every board state; reads nothing of other files at the top level.
 * Plain text only (textContent); no names, so the anonymous mode needs nothing of its own.
 */

/* the shares: "Most of us can do it" (breadth) and "Well set up" (verdict, depth 4) from this share of the players */
const TSHAPE_MOST_SHARE = 0.5;
const TSHAPE_SETUP_SHARE = 0.5;

/* the card keys by level (card_catalog.json group "tshape") */
const TSHAPE_KEYS = ['tshape0', 'tshape1', 'tshape2', 'tshape3', 'tshape4'];

/* every text of the T in one place (English like the app; Rita reads them) */
const TSHAPE_TEXT = {
    levels: ['new to me', 'heard of it', 'with help', 'on my own', 'can teach'],
    depth: ['Unknown to us', 'We know what it is', 'We can pitch in with help', 'We can do it', 'We can teach it'],
    breadth: {
        none: 'Nobody on their own',
        one: 'Depends on one person',
        few: 'A few can do it',
        most: 'Most of us can do it',
        all: 'Everyone can do it',
    },
    verdict: {
        unknown: 'Nobody knows what this is',
        help: 'Only with outside help',
        one: 'Depends on one person',
        noTeacher: 'Well covered, nobody to teach',
        setUp: 'Well set up',
        covered: 'Well covered',
    },
    breadthLabel: '↔ Breadth: ',
    depthLabel: '↕ Depth: ',
    overall: 'Overall',
    onOwn: (wide, n) => wide + ' of ' + n + ' on their own',
    withHelp: help => '+' + help + ' with help',
    noLevels: 'No level played – only coffee or ? cards.',
    aria: (breadth, wide, n, depth, verdict) => 'T-shape. Breadth: ' + breadth + ', ' + wide + ' of ' + n
        + ' on their own. Depth: ' + depth + '. Overall: ' + verdict + '.',
};

/* the class names of the markup in one place (mockup mockups/tshape/; the CSS is Delia's, style.css) */
const TSHAPE_CLASS = {
    head: 'thead', row: 'tl-row', dot: 'dot', key: 'k', sub: 'sub',
    box: 'tbox', svg: 'tsvg', body: 'tbody', line: 'tline', fill: 'fill', divider: 'sdiv',
    reserve: 'res', reserveBg: 'res-bg', reserveLine: 'res-ln',
    breadthLabel: 'blab', levelLabel: 'seglab', levelOn: 'on', count: 'cnt', zero: 'zero',
    verdict: 'verdict', empty: 'tempty',
    breadthTone: tone => 'b' + tone, depthTone: depth => 'd' + depth, verdictTone: tone => 'v' + tone,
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

/* breadth: text and tone 0 (red) … 4 (green) */
function tshapeBreadth(m) {
    if (m.wide === 0) return { tone: 0, text: TSHAPE_TEXT.breadth.none };
    if (m.wide === 1 && m.n > 1) return { tone: 1, text: TSHAPE_TEXT.breadth.one };
    if (m.wide === m.n) return { tone: 4, text: TSHAPE_TEXT.breadth.all };
    if (m.wide >= TSHAPE_MOST_SHARE * m.n) return { tone: 3, text: TSHAPE_TEXT.breadth.most };
    return { tone: 2, text: TSHAPE_TEXT.breadth.few };
}

/* the verdict (the first rule that fits): text and tone 0 (red) … 4 (green) */
function tshapeVerdict(m) {
    if (m.depth === 0) return { tone: 0, text: TSHAPE_TEXT.verdict.unknown };
    if (m.depth <= 2) return { tone: 1, text: TSHAPE_TEXT.verdict.help };
    if (m.wide === 1) return { tone: 2, text: TSHAPE_TEXT.verdict.one };
    if (m.depth === 3) return { tone: 3, text: TSHAPE_TEXT.verdict.noTeacher };
    if (m.wide >= TSHAPE_SETUP_SHARE * m.n) return { tone: 4, text: TSHAPE_TEXT.verdict.setUp };
    return { tone: 3, text: TSHAPE_TEXT.verdict.covered };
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
    breadth.append(tsEl('span', C.dot + ' ' + C.breadthTone(b.tone)), tsEl('span', C.key, TSHAPE_TEXT.breadthLabel),
        tsEl('b', null, b.text), tsEl('span', C.sub, ' (' + TSHAPE_TEXT.onOwn(m.wide, m.n) + ')'));
    const depth = tsEl('div', C.row);
    depth.dataset.ts = 'depth';
    depth.append(tsEl('span', C.dot + ' ' + C.depthTone(m.depth)), tsEl('span', C.key, TSHAPE_TEXT.depthLabel),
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

/* the T (mockup tShape()): one outline, crossbar wide, the stem right below it in the middle, the fills inside.
 * Presentation attributes only as a fallback; style.css sets the colours by class. */
let gTshapeClip = 0;
function tshapeSvg(m, b, v, levels) {
    const C = TSHAPE_CLASS;
    const W = 320, X0 = 16, X1 = 304, MID = 160, HALF = (X1 - X0) / 2, BY = 54, TH = 46, SW = TH, SX = MID - SW / 2;
    const SY = BY + TH, SEG = 44, SB = SY + 4 * SEG;
    const svg = tsSvg('svg', { class: C.svg, viewBox: '0 0 ' + W + ' ' + (SB + 6), role: 'img',
        'aria-label': TSHAPE_TEXT.aria(b.text, m.wide, m.n, TSHAPE_TEXT.depth[m.depth], v.text) });
    const id = 'ts_clip' + (++gTshapeClip);
    const outline = 'M' + (X0 + 8) + ' ' + BY + 'H' + (X1 - 8) + 'a8 8 0 0 1 8 8V' + SY + 'H' + (SX + SW) + 'V' + (SB - 8)
        + 'a8 8 0 0 1-8 8H' + (SX + 8) + 'a8 8 0 0 1-8-8V' + SY + 'H' + X0 + 'V' + (BY + 8) + 'a8 8 0 0 1 8-8z';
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
    // the crossbar: breadth from the middle outwards, the reserve hatched beyond it
    const w = m.wide / m.n * HALF;
    const r = m.help / m.n * HALF;
    if (r > 0) {
        tsSvg('rect', { class: C.reserve + ' ' + C.breadthTone(b.tone), x: MID - w - r, y: BY, width: 2 * (w + r), height: TH,
            fill: 'url(#' + id + 'h)' }, inside);
    }
    if (w > 0) {
        tsSvg('rect', { class: C.fill + ' ' + C.breadthTone(b.tone), x: MID - w, y: BY, width: 2 * w, height: TH,
            fill: 'currentColor', 'data-ts': 'bar' }, inside);
    }
    tsSvg('path', { d: outline, class: C.line, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }, svg);

    // labels outside the T: breadth on top, the levels left of the stem, the people per level right of it
    tsSvg('text', { class: C.breadthLabel, x: MID, y: 13, 'text-anchor': 'middle', fill: 'currentColor', 'data-ts': 'breadth' },
        svg, TSHAPE_TEXT.onOwn(m.wide, m.n) + (m.help > 0 ? ' · ' + TSHAPE_TEXT.withHelp(m.help) : ''));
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

/* the result section (#tshape, board.html): shown after the reveal for a T-shape deck, else hidden. Returns whether
 * it is shown (updateSide() hides the spread then). Drawn again only when the levels change. */
function updateTshape(json, revealed) {
    const box = document.getElementById('tshape');
    if (box === null) return false;
    const show = revealed && tshapeDeck(json);
    box.hidden = !show;
    if (!show) {
        const old = box.querySelector('.ts-body');
        if (box.dataset.key !== '' && old !== null) old.replaceChildren();
        box.dataset.key = '';
        return false;
    }
    const players = (json.players || []).filter(player => typeof isLateCardKey !== 'function'
        || !isLateCardKey(player.display_card_key));
    const levels = tshapeLevels(players);
    const key = levels.slice().sort().join(',');
    if (box.dataset.key === key && box.querySelector('.ts-body') !== null && box.querySelector('.ts-body').childNodes.length > 0) return true;
    box.dataset.key = key;
    let body = box.querySelector('.ts-body');
    if (body === null) {
        body = tsEl('div', 'ts-body');
        box.appendChild(body);
    }
    if (levels.length === 0) {
        body.replaceChildren(tsEl('p', TSHAPE_CLASS.empty, TSHAPE_TEXT.noLevels));
        return true;
    }
    const m = tshapeMeasure(levels);
    const b = tshapeBreadth(m);
    const v = tshapeVerdict(m);
    const tbox = tsEl('div', TSHAPE_CLASS.box);
    tbox.appendChild(tshapeSvg(m, b, v, levels));
    body.replaceChildren(tshapeHead(m, b), tbox, tshapeVerdictLine(v));
    return true;
}
