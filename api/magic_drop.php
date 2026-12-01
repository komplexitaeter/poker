<?php
require '../config.php';
require './lib.php';
require_post();

/*
 * B-169: a player puts an item into a bucket of the magic estimation table. POST ?t=<team>&item=<id>&bucket=<card key>
 * (empty = back to the edge), UID in the header X-Poker-User; players only (403 empty otherwise). A stroke whenever
 * the bucket changes (also back to the edge), the first move from the edge is free; the hold is cleared.
 * Answer: {ok, strokes, locked}; 400 {error: item | invalid_param, param: bucket}, 404 {error: item_not_found},
 * 409 {error: wrong_game_mode | item_not_open | item_busy | item_locked}. Notifies the team. core_magic_drop().
 */
$t = substr(filter_input(INPUT_GET, "t", FILTER_SANITIZE_URL	) ?? '', 0,80);
$item = get_item_param();
$bucket_param = (string)filter_input(INPUT_GET, "bucket");
$bucket = get_id_param('bucket', 7); // card keys: up to 7 characters (B-88); a manipulated key is refused below

$link = db_init();
require_team($t, $link);
$uid = get_uid();
require_member($link, $t, $uid, true);
if ($item === 0) topic_fail(null, 400, 'item');
if ($bucket === '' && $bucket_param !== '') topic_fail(null, 400, 'invalid_param', ['param' => 'bucket']);

$result = magic_core_call(fn(): array
    => core_magic_drop($link, ['uid' => $uid, 'team_id' => $t], $item, $bucket === '' ? null : $bucket));
$link->close();
topic_ok($result);
