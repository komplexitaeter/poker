<?php
/*
 * B-176 T-Shape: the summary of a T-shape distribution for the API, MCP and the export (item_result_out()). THE SAME
 * RULES AND TEXTS AS script/tshape.js (tshapeMeasure, tshapeBreadth, tshapeVerdict, TSHAPE_TEXT) - change both together.
 * Only the cards tshape0 (level 0) ... tshape4 (level 4) count; coffee, ? and "joined in" do not.
 * with_help is the plain count of level 2; as the reserve ("+n with help" in words, hatched on the board) it counts only
 * from depth TSHAPE_RESERVE_MIN_DEPTH (tshapeReserve() in script/tshape.js).
 */

/* card keys by level (card_catalog.json group "tshape") */
const TSHAPE_KEYS = ['tshape0', 'tshape1', 'tshape2', 'tshape3', 'tshape4'];

/* breadth "Enough of us can do it" from this many people on their own: the count, not the share (Andreas 2026-12-11) */
const TSHAPE_ENOUGH = 2;
/* the reserve ("with help", level 2) counts only from this depth: someone has to guide them (Andreas 2026-12-11) */
const TSHAPE_RESERVE_MIN_DEPTH = 4;

/* the texts of script/tshape.js TSHAPE_TEXT (levels, depth, breadth, verdict) */
const TSHAPE_TEXT = [
    'levels' => ['new to me', 'heard of it', 'with help', 'on my own', 'can teach'],
    'depth' => ['Unknown to us', 'We know what it is', 'We can pitch in with help', 'We can do it', 'We can teach it'],
    'breadth' => [
        'none' => 'Nobody on their own',
        'one' => 'Only one of us can do it',
        'enough' => 'Enough of us can do it',
    ],
    'verdict' => [
        'unknown' => 'Nobody knows what this is',
        'help' => 'Only with help from outside the team',
        'one' => 'Depends on one person',
        'noTeacher' => 'Well covered, but nobody can teach it',
        'setUp' => 'Well set up',
    ],
];

/* the level (0-4) of a card key, null for any other card */
function tshape_level(string $key): ?int
{
    $level = array_search($key, TSHAPE_KEYS, true);
    return $level === false ? null : (int)$level;
}

/*
 * The summary of a distribution (card_key => count): breadth {count, of, text}, with_help, depth {level, text},
 * new_to_me, verdict; null without any T-shape card. The rules must stay the same as in script/tshape.js.
 */
function tshape_summary(array $distribution): ?array
{
    $levels = [];
    foreach ($distribution as $key => $count) {
        $level = tshape_level((string)$key);
        if ($level !== null) for ($i = 0; $i < (int)$count; $i++) $levels[] = $level;
    }
    $n = count($levels);
    if ($n === 0) return null;
    // tshapeMeasure()
    $depth = max($levels);
    $wide = count(array_filter($levels, fn(int $l): bool => $l >= 3));  // on their own (3) or can teach (4)
    $help = count(array_filter($levels, fn(int $l): bool => $l === 2)); // the reserve: with help
    $zero = count(array_filter($levels, fn(int $l): bool => $l === 0)); // new to me
    // tshapeBreadth()
    $b = TSHAPE_TEXT['breadth'];
    $breadth = $wide === 0 ? $b['none'] : ($wide < TSHAPE_ENOUGH ? $b['one'] : $b['enough']);
    // tshapeVerdict(): the first rule that fits
    $v = TSHAPE_TEXT['verdict'];
    $verdict = $depth === 0 ? $v['unknown'] : ($depth <= 2 ? $v['help'] : ($wide < TSHAPE_ENOUGH ? $v['one']
        : ($depth === 3 ? $v['noTeacher'] : $v['setUp'])));
    return [
        'breadth' => ['count' => $wide, 'of' => $n, 'text' => $breadth],
        'with_help' => $help,
        'depth' => ['level' => $depth, 'text' => TSHAPE_TEXT['depth'][$depth]],
        'new_to_me' => $zero,
        'verdict' => $verdict,
    ];
}
