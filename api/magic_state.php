<?php
require '../config.php';
require './lib.php';
require './lib_core_items.php'; // item_card_texts(): the texts of the values

/*
 * B-169: the Magic Estimation state of a team (read only, no notify). The board loads it when magic_rev in dao.php
 * differs from the rev of its last state. GET ?t=<team>, UID in the header X-Poker-User; members of the team only
 * (players, observers), else 403. Answer: magic_state() in api/lib_magic.php
 * {game_mode, magic_rev, stroke_limit, places: [...]}; in anonymous mode nothing tells who moves an item.
 */
set_header('json');

$t = substr(filter_input(INPUT_GET, "t", FILTER_SANITIZE_URL	) ?? '', 0,80);

$link = db_init();
require_team($t, $link);
$uid = get_uid();
require_member($link, $t, $uid);

$state = magic_state($link, $t, $uid);
$link->close();

echo json_encode($state, JSON_UNESCAPED_UNICODE);
