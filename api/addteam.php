<?php
require '../config.php';
require './lib.php';
require_post();

set_header('json');

$t = get_text_param("t", 80);
// B-144 step 3: optional setup by name (TEAM_SETUPS in lib_custom.php, e.g. animals); unknown names: a normal team
$setup = get_id_param("setup", 20);
// B-171: game=magic starts the board in Magic Estimation (with the deck of the setup or the default deck)
$game = strtolower(get_id_param("game", 10)) === 'magic' ? 'magic' : null;

$link = db_init();
$id_val = add_team($link, $t, null, null, null, $setup === '' ? null : $setup, $game);
$link->close();

echo json_encode(array("id" => $id_val), JSON_UNESCAPED_UNICODE);