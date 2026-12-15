<?php
/*
 * B-180 step 3: the answer to the statement of the day (BACKLOG.md B-180). POST ?t=<team>, body h=<person_hash>
 * (64 hex, see teamcheck_today.php), statement_id=<id from teamcheck.json, not retired>, value=3|2|1|0|null
 * (3 fits fully ... 0 not at all, null = "makes no sense for us"). One answer per board, day (Europe/Berlin) and person.
 * Pseudonymous: called WITHOUT X-Poker-User; a header sent anyway is ignored, the UID is never read. Nothing of the
 * request is logged.
 * 200 {ok: true, date}; 400 {error: invalid, param: h|statement_id|value}; 403 unknown team; 405 not POST;
 * 409 {error: teamcheck_locked|teamcheck_off|already_answered}; 429 {error: too_many_answers} (per board and day);
 * 503 {error: teamcheck_unavailable}; 500 {error: internal} (only "teamcheck: error <code>" in the PHP log). After storing: notify_team() ("who takes part" concerns every board).
 */
require '../config.php';
require './lib.php';
require_post();

$t = substr(filter_input(INPUT_GET, "t", FILTER_SANITIZE_URL) ?? '', 0, 80);
$link = db_init();
require_team($t, $link);

set_header('json');
$hash = teamcheck_hash_param();
$statement_id = filter_input(INPUT_POST, 'statement_id');
$value_param = filter_input(INPUT_POST, 'value');
try {
    if ($hash === '') throw new ApiError(400, 'invalid', 'h');
    $content = teamcheck_require_content();
    if (!is_string($statement_id) || !isset($content['statements'][$statement_id])
        || $content['statements'][$statement_id]['retired']) {
        throw new ApiError(400, 'invalid', 'statement_id');
    }
    if ($value_param === 'null') {
        $value = null;
    } else if (is_string($value_param) && preg_match('/^[0-3]$/D', $value_param)) {
        $value = (int)$value_param;
    } else {
        throw new ApiError(400, 'invalid', 'value');
    }
    $day = teamcheck_answer($link, $t, $hash, $statement_id, $value);
} catch (ApiError $e) {
    http_response_code($e->status);
    echo json_encode(array_filter(['error' => $e->error, 'param' => $e->param], fn($v) => $v !== null));
    exit;
} catch (\Throwable $e) {
    // anything unexpected (deadlock, missing table, lost connection): only the code in the log - no message, no trace
    // (they could hold the team or the hash); no notify
    error_log('teamcheck: error ' . $e->getCode());
    http_response_code(500);
    echo json_encode(['error' => 'internal']);
    exit;
}
notify_team($t);
echo json_encode(['ok' => true, 'date' => $day]);
