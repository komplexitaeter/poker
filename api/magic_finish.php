<?php
require '../config.php';
require './lib.php';
require './lib_core_items.php';
require_post();

/*
 * B-169: "Finish round" of a magic estimation round, any member of the team. POST ?t=<team>&write=1|0, UID in the
 * header X-Poker-User (403 empty for non-members). write=1: the items in value buckets are done with the value of their
 * bucket (needs_talk at the stroke limit); ?, coffee and the edge stay open. Then the next round starts at once: every
 * open item back at the edge, 0 strokes. Answer: {ok, written: [{item_id, key, title, card_key, value, needs_talk}]}
 * (empty with write=0); 400 {error: write}, 409 {error: wrong_game_mode}. Notifies the team. core_magic_finish().
 */
$t = substr(filter_input(INPUT_GET, "t", FILTER_SANITIZE_URL	) ?? '', 0,80);
$write = get_id_param('write', 1);

$link = db_init();
require_team($t, $link);
$uid = get_uid();
require_member($link, $t, $uid);
if ($write !== '0' && $write !== '1') topic_fail(null, 400, 'write');

$result = magic_core_call(fn(): array => core_magic_finish($link, ['uid' => $uid, 'team_id' => $t], $write === '1'));
$link->close();
topic_ok($result);
