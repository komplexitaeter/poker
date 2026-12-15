<?php
/*
 * B-180 step 3: the statement of the day of the Team-Check (BACKLOG.md B-180, "Satz für heute").
 * POST ?t=<team>, body h=<person_hash> (64 hex: SHA-256 of the browser secret and the team), lang=de|en (default en).
 * Pseudonymous: called WITHOUT X-Poker-User (not via apiFetch()); a header sent anyway is ignored, the UID is never
 * read. The hash goes in the body, so it is not in the access log; nothing of it is logged.
 * 200 {date, answered_today: true} | {date, answered_today: false, statement: {id, text, lang, topic: {id, title, lang}}}
 * 400 {error: invalid, param: h}; 403 unknown team; 405 not POST; 409 {error: teamcheck_locked|teamcheck_off};
 * 503 {error: teamcheck_unavailable} (teamcheck.json broken); 500 {error: internal}. Read only: no notify.
 */
require '../config.php';
require './lib.php';
require_post();

$t = substr(filter_input(INPUT_GET, "t", FILTER_SANITIZE_URL) ?? '', 0, 80);
$link = db_init();
require_team($t, $link);

set_header('json');
$hash = teamcheck_hash_param();
$lang = filter_input(INPUT_POST, 'lang') === 'de' ? 'de' : 'en';
try {
    if ($hash === '') throw new ApiError(400, 'invalid', 'h');
    $out = teamcheck_today($link, $t, $hash, $lang);
} catch (ApiError $e) {
    http_response_code($e->status);
    $out = array_filter(['error' => $e->error, 'param' => $e->param], fn($v) => $v !== null);
} catch (\Throwable $e) {
    // anything unexpected (deadlock, missing table, lost connection): only the code in the log - no message, no trace
    // (they could hold the team or the hash)
    error_log('teamcheck: error ' . $e->getCode());
    http_response_code(500);
    $out = ['error' => 'internal'];
}
echo json_encode($out, JSON_UNESCAPED_UNICODE);
