<?php
require '../config.php';
require './lib.php';
require_post();

/*
 * B-169: "New round" of a magic estimation board (new round model, Andreas 2026-12-02), any member of the team.
 * POST ?t=<team>&close=1|0, UID in the header X-Poker-User (403 empty for non-members). close=1: the items in value
 * buckets that do not need a talk are closed with their value (they leave the board); always: all strokes 0, no
 * needs-talk marks; the rest stays where it lies. Answer: {ok, closed: <number of closed items>};
 * 400 {error: close}, 409 {error: wrong_game_mode}. Notifies the team. core_magic_new_round() (lib_magic.php).
 */
$t = substr(filter_input(INPUT_GET, "t", FILTER_SANITIZE_URL	) ?? '', 0,80);
$close = get_id_param('close', 1);

$link = db_init();
require_team($t, $link);
$uid = get_uid();
require_member($link, $t, $uid);
if ($close !== '0' && $close !== '1') topic_fail(null, 400, 'close');

$result = magic_core_call(fn(): array => core_magic_new_round($link, ['uid' => $uid, 'team_id' => $t], $close === '1'));
$link->close();
topic_ok($result);
