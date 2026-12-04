<?php
require '../config.php';
require './lib.php';
require_post();

/*
 * B-169: a player stops moving an item without putting it anywhere (cancelled drag): the own hold is cleared.
 * POST ?t=<team>&item=<id>, UID in the header X-Poker-User; players only (403 empty otherwise).
 * Answer: {ok}; 400 {error: item}. No notify. core_magic_release().
 */
$t = substr(filter_input(INPUT_GET, "t", FILTER_SANITIZE_URL	) ?? '', 0,80);
$item = get_item_param();

$link = db_init();
require_team($t, $link);
$uid = get_uid();
require_member($link, $t, $uid, true);
if ($item === 0) topic_fail(null, 400, 'item');

magic_core_call(function () use ($link, $uid, $t, $item): array {
    core_magic_release($link, ['uid' => $uid, 'team_id' => $t], $item);
    return [];
});
$link->close();
topic_ok([]);
