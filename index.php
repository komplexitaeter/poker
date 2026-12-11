<?php
//$url = 'https://poker.komplexitaeter.de';
//$statusCode = 303;
//header('Location: ' . $url, true, $statusCode);
//die();
require './config.php';
require './api/lib.php';

$t = substr(filter_input(INPUT_GET, "t", FILTER_SANITIZE_URL	) ?? '', 0,80);
$tool = get_text_param("tool", 50);
$team = get_text_param("team", 80);
$text = get_text_param("text", 300);
$preset = get_text_param("preset", 80);
// B-171: game=magic (any case) starts the new board in Magic Estimation with the deck of the preset; anything else: Poker
$game = strtolower(get_id_param("game", 10)) === 'magic' ? 'magic' : null;
// B-173: anonymous=1|0 sets the anonymous mode of the new board (any setup or preset); missing or other values: default
$anonymous = match (get_id_param("anonymous", 1)) { '1' => true, '0' => false, default => null };

$link = db_init();
if (validate_team($t, $link)) {
    // boards must never be indexed: the team ID in the URL is their only protection
    header('X-Robots-Tag: noindex, nofollow');
    include('board.html');
}
else {
    if (strlen($tool) > 0) {
        // B-144 step 3: preset=Animals / B-171 preset=Magic (any case) are setups (TEAM_SETUPS); other presets as before
        $setup = team_setup_name($preset);
        $t = $setup !== null ? add_team($link, $team, $text, null, null, $setup, $game, $anonymous)
                             : add_team($link, $team, $text, $preset, null, null, $game, $anonymous);
        $t = urlencode($t);
        $protocol = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off' || $_SERVER['SERVER_PORT'] == 443) ? "https://" : "http://";
        $host  = $_SERVER['HTTP_HOST'];
        $uri   = rtrim(dirname($_SERVER['PHP_SELF']), '/\\');
        header("Location: $protocol$host$uri/?t=$t");  }
    else include('init.html');
}
$link->close();
