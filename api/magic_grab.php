<?php
require '../config.php';
require './lib.php';
require_post();

/*
 * B-169: a player starts (or keeps) moving an item in a magic estimation round: hold for 15 s, the board grabs again
 * while dragging. POST ?t=<team>&item=<id>, UID in the header X-Poker-User; players only (403 empty otherwise).
 * Answer: {ok, hold_ms}; 400 {error: item}, 404 {error: item_not_found}, 409 {error: wrong_game_mode | item_not_open |
 * item_busy | item_locked}. No notify (the move shows through poker-msg, the drop notifies). core_magic_grab().
 */
$t = substr(filter_input(INPUT_GET, "t", FILTER_SANITIZE_URL	) ?? '', 0,80);
$item = get_item_param();

$link = db_init();
require_team($t, $link);
$uid = get_uid();
require_member($link, $t, $uid, true);
if ($item === 0) topic_fail(null, 400, 'item');

$result = magic_core_call(fn(): array => core_magic_grab($link, ['uid' => $uid, 'team_id' => $t], $item));
$link->close();
topic_ok($result);
