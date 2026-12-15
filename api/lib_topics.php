<?php
/*
 * B-52: topics as a list of items per team (pok_topic_items_tbl, db_schema_pok_inc.sql).
 * - The topmost open item (status 'open', lowest position) is the active one. "Next item" finishes it and the next
 *   open one becomes active; the last one is finished the same way ("Finish item"), then there is no active item.
 * - S1b (Andreas, 2026-11-12): pok_teams_tbl.topic is the team's note again (update_topic.php as before S1), independent
 *   of the items; the round snapshot (pok_roundstats_tbl.topic) keeps the note, topic_item_id the active item.
 * - topics_rev (pok_teams_tbl): EVERY write to pok_topic_items_tbl goes through topic_items_write(), which raises it in
 *   the same transaction. No other code writes the table (checked by tests/e2e/specs/topic-items.spec.ts). The board
 *   loads the lists (api/get_topics.php) only when topics_rev in dao.php changed.
 * - Every write locks the team row first (lock_team_topics(), same lock order as newround.php: team row, then the
 *   rest), so parallel writes of one team run one after the other.
 * - A revealed round that ends (start_new_round()) is stored at the active item: distribution (cards per key, no
 *   person data), rounds_cnt + 1, last_round_date, a chosen result is reset (record_round_on_active_item()).
 * - B-52 S1d (bug, Andreas 2026-11-13): an item only gets rounds that started while it was active. A round starts with
 *   its first card (setc.php, round_item_on_first_card()): pok_teams_tbl.round_item_id = the active item at that
 *   moment; start_new_round() clears it. If the active item changes while cards are down (an item added to a team
 *   without items, reopen/move to the top, "later", delete), the running round belongs to no item
 *   (round_topic_item() is null): it is not stored at any item, the round snapshot gets no topic_item_id and dao.php /
 *   get_topics.php show no live distribution and no proposal from it. Not to the former item either: it is no longer
 *   active, and "Next item"/"later" store a revealed round before they change the active item anyway.
 * - Result rule (Andreas, 2026-11-11): the purpose of the deck (deck_aim(), the ONE place) is 'agree' or 'perspectives'
 *   (catalog "range": false, custom sets: their aim). 'agree': the automatic result is the played card with the highest
 *   numeric_value; control cards and cards without a value (e.g. infinity) are ignored; none with a value -> no automatic
 *   result. The team may choose a card instead (result_auto 0), also one without a value. 'perspectives': only the
 *   distribution.
 */

const TOPIC_ITEMS_OPEN_MAX = 100;    // open items per team (add, reopen)
const TOPIC_ITEMS_TOTAL_MAX = 1000;  // all items per team incl. done ones (add)
const TOPIC_DONE_PAGE = 50;          // done items per get_topics.php answer (default of done_limit)
const TOPIC_DONE_PAGE_MAX = 100;     // highest done_limit
const TOPIC_EXT_ID_MAX = 20;
const TOPIC_HEADING_MAX = 200;
const TOPIC_DESCRIPTION_MAX = 2000;  // like pok_teams_tbl.topic
const TOPIC_DISTRIBUTION_MAX_BYTES = 1000; // pok_topic_items_tbl.distribution varchar(1000) ascii
const TOPIC_MATURITY_MAX = 3;        // 0 new, 1 rough, 2 shaping, 3 ready; optional (null = not set, Andreas 2026-11-11)
const DECK_AIMS = array('agree', 'perspectives');

/*
 * B-150: the item key (column ext_id, externally "key"), required and unique per team (docs/api-v1-concept.md, 7):
 * ASCII letters, digits, '_' and '-', starting with a letter or digit, 1-20 characters. No '.', '#', '/', ':' or
 * spaces: keys stand in URL paths (/api/v1/items/{key}). Unique WITHOUT case: always checked by SQL in the collation
 * of the column (utf8mb4_0900_ai_ci) under the team row lock, never by a PHP string comparison.
 */
const ITEM_KEY_REGEX = '^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$';  // without delimiters: routing table, openapi.json
const ITEM_KEY_PATTERN = '/' . ITEM_KEY_REGEX . '/D';
const ITEM_KEY_SUGGEST_TRIES = 1000;

/* a valid item key (pattern and length, see ITEM_KEY_PATTERN) */
function valid_item_key(string $key): bool
{
    return preg_match(ITEM_KEY_PATTERN, $key) === 1;
}

/* a decimal digit string + 1, keeping its width as a minimum ('004' -> '005', '099' -> '100', '9' -> '10') */
function increment_digits(string $digits): string
{
    $out = '';
    $carry = 1;
    for ($i = strlen($digits) - 1; $i >= 0; $i--) {
        $sum = (int)$digits[$i] + $carry;
        $out = ($sum % 10) . $out;
        $carry = intdiv($sum, 10);
    }
    return $carry > 0 ? '1' . $out : $out;
}

/*
 * B-150: the suggested key of a new item (docs/api-v1-concept.md, 7.3), a pure function shared with the board
 * (script/item_key.js) through the fixture tests/e2e/fixtures/item-keys.json:
 *   $last_key: key of the item created last in the team (highest id, done ones too), null/'' if none or without key;
 *   $count: number of items of the team; $is_taken(string $key): bool - is the key taken (SQL in the collation; the
 *   fixture compares ASCII case-insensitively).
 * 1. no item -> '1'; 2. the last key ends in digits -> same prefix, number + 1 with the zeros kept ('TIX-004' ->
 * 'TIX-005', 'A-09' -> 'A-10', 'X-99' -> 'X-100'); 3. otherwise count + 1. Taken: count on (at most
 * ITEM_KEY_SUGGEST_TRIES times); a candidate that is no valid key (too long, a prefix with other characters) or no
 * free one in time falls back to rule 3, counting on from count + 1 until free. Always returns a valid key.
 */
function next_item_key(?string $last_key, int $count, callable $is_taken): string
{
    if ($count <= 0 && ($last_key === null || $last_key === '')) {
        if (!$is_taken('1')) return '1';
    } elseif ($last_key !== null && preg_match('/^(.*?)(\d+)$/sD', $last_key, $m)) {
        $digits = $m[2];
        for ($try = 0; $try < ITEM_KEY_SUGGEST_TRIES; $try++) {
            $digits = increment_digits($digits);
            $candidate = $m[1] . $digits;
            if (!valid_item_key($candidate)) break;
            if (!$is_taken($candidate)) return $candidate;
        }
    }
    // rule 3: count + 1 (a plain number is always a valid key), on until free; a team has at most
    // TOPIC_ITEMS_TOTAL_MAX items, so this ends long before the numbers get too long
    for ($n = max(0, $count) + 1; ; $n++) {
        $candidate = (string)$n;
        if (!$is_taken($candidate)) return $candidate;
    }
}

/* B-150: is $key taken in team $t (SQL, collation of ext_id: 'tix-4' = 'TIX-4'), the item $except_id left out */
function item_key_taken($link, string $t, string $key, int $except_id = 0): bool
{
    $sql = $link->prepare("select 1 from pok_topic_items_tbl where team_id = ? and ext_id = ? and id <> ? limit 1");
    $sql->bind_param('ssi', $t, $key, $except_id);
    $sql->execute();
    $taken = is_array($sql->get_result()->fetch_row());
    $sql->close();
    return $taken;
}

/*
 * B-150: the suggested key for a new item of team $t (next_item_key() on the item created last and the item count).
 * $before_id > 0 (migration tools/migration/b150_item_keys.php): as if the items from $before_id on did not exist yet,
 * and the item $before_id itself is ignored in the taken check. Callers that write hold the team row lock.
 * Cost (review Sina): the team's keys (at most TOPIC_ITEMS_TOTAL_MAX) are read once and the candidates are checked in
 * PHP (ASCII case-insensitively, candidates are valid ASCII keys); only a candidate that is free there is confirmed by
 * SQL in the collation (item_key_taken(); it differs only for old non-ASCII keys, e.g. 'Ä-1' = 'A-1'). So usually one
 * read plus one check. The binding check of a written key is this SQL check under the team row lock.
 */
function item_key_suggest($link, string $t, int $before_id = 0): string
{
    $sql = $link->prepare("select id, ext_id from pok_topic_items_tbl where team_id = ? order by id");
    $sql->bind_param('s', $t);
    $sql->execute();
    $rows = $sql->get_result()->fetch_all(MYSQLI_NUM);
    $sql->close();

    $last = null;
    $count = 0;
    $taken = array();
    foreach ($rows as [$id, $key]) {
        if ($before_id > 0 && (int)$id === $before_id) continue;
        if ($key !== null) $taken[strtolower((string)$key)] = true;
        if ($before_id > 0 && (int)$id > $before_id) continue;
        $last = $key === null ? null : (string)$key;
        $count++;
    }

    return next_item_key($last, $count, function (string $key) use ($link, $t, $before_id, &$taken): bool {
        $lower = strtolower($key);
        if (isset($taken[$lower])) return true;
        if (!item_key_taken($link, $t, $key, $before_id)) return false;
        $taken[$lower] = true;
        return true;
    });
}

/* writes an error answer of the topic item endpoints and ends the request (rolls back an open transaction) */
function topic_fail($link, int $status, string $error, array $extra = array()): never
{
    if ($link !== null) {
        try { $link->rollback(); } catch (\Throwable $e) { /* no transaction */ }
    }
    http_response_code($status);
    set_header('json');
    echo json_encode(array_merge(array('error' => $error), $extra), JSON_UNESCAPED_UNICODE);
    exit;
}

/* writes the success answer of a topic item endpoint (after the commit) */
function topic_ok(array $data): void
{
    set_header('json');
    echo json_encode(array_merge(array('ok' => true), $data), JSON_UNESCAPED_UNICODE);
}

/*
 * Free text from the POST body (form encoded: a description is too long for the URL), trimmed and cut like
 * get_text_param(). null if the field is missing (edit: leave it unchanged).
 */
function get_post_text_param(string $name, int $max_length): ?string
{
    $value = filter_input(INPUT_POST, $name);
    if (!is_string($value)) return null;
    return cut_text(trim($value), $max_length);
}

/* an item id from the URL (?item=<id>), 0 if missing or malformed */
function get_item_param(string $name = 'item'): int
{
    $value = get_id_param($name, 10);
    return ctype_digit($value) && (int)$value > 0 ? (int)$value : 0;
}

/* where a new or reopened item goes: 'next' = right after the active item, otherwise at the end */
function get_at_param(): string
{
    return get_id_param('at', 8) === 'next' ? 'next' : 'end';
}

/* Starts a transaction and locks the team row. Unknown team: 403 (like require_team()). */
function lock_team_topics($link, string $t): void
{
    $link->begin_transaction();
    $sql = $link->prepare("select id from pok_teams_tbl where id = ? for update");
    $sql->bind_param('s', $t);
    $sql->execute();
    if (!is_array($sql->get_result()->fetch_assoc())) {
        $link->rollback();
        http_response_code(403);
        exit;
    }
}

/*
 * B-150/B-155: locks the team row inside the caller's transaction (db_transaction()), as its FIRST statement.
 * Unknown team: ApiError 403 not_a_member (like require_team() / require_member()).
 */
function lock_team_topics_or_throw($link, string $t): void
{
    $sql = $link->prepare("select id from pok_teams_tbl where id = ? for update");
    $sql->bind_param('s', $t);
    $sql->execute();
    $found = is_array($sql->get_result()->fetch_row());
    $sql->close();
    if (!$found) throw new ApiError(403, 'not_a_member');
}

/*
 * B-150: runs a core function (api/lib_core_items.php) for an old topic item endpoint and translates its errors into
 * the old answers (topic_fail()): 400 {error: heading|ext_id|item|card|mode}, 404 {error: item},
 * 409 {error: limit|key_taken|not_open|perspectives},
 * unknown team 403 with an empty body (as lock_team_topics()), deadlock/lock wait after the retries 503 (as
 * api_transaction()). Returns the result of $core.
 */
function topic_core_call(callable $core): array
{
    try {
        return $core();
    } catch (ApiError $e) {
        if ($e->status === 403) {
            http_response_code(403);
            exit;
        }
        $error = match ($e->error) {
            'limit_reached' => 'limit',
            'key_taken' => 'key_taken',
            'item_not_found' => 'item',
            'item_not_open' => 'not_open',          // B-151: core_item_move()
            'no_single_result' => 'perspectives',   // B-151: core_item_result_set(), core_item_next()
            'invalid_card' => 'card',
            'wrong_game_mode' => 'wrong_game_mode',     // B-169: next item while the team plays magic estimation
            'magic_unavailable' => 'magic_unavailable', // B-169: the magic schema is missing (half applied DDL)
            'teamcheck_locked' => 'teamcheck_locked',   // B-180: Team-Check switch before the unlock
            default => match ($e->param) { 'key' => 'ext_id', null => 'invalid', default => (string)$e->param },
        };
        topic_fail(null, $e->status, $error);
    } catch (mysqli_sql_exception $e) {
        if (!is_retryable_db_error($e)) throw $e;
        error_log('poker api: transaction given up after retries (' . $e->getCode() . '): ' . $e->getMessage());
        http_response_code(503);
        header('Retry-After: 1');
        exit;
    }
}

/*
 * THE only write path of pok_topic_items_tbl (S1b): runs an insert/update/delete on the table and, if it changed a
 * row, raises pok_teams_tbl.topics_rev of the team in the same transaction (bump_topics_rev()). Returns the statement
 * (affected_rows, insert_id). Every statement must be limited to the team ($t). Any other statement is refused, so
 * nothing can slip past the counter by accident.
 */
function topic_items_write($link, string $t, string $statement, string $types, mixed ...$params): mysqli_stmt
{
    if (!preg_match('/^\s*(insert\s+into|update|delete\s+from)\s+pok_topic_items_tbl\b/i', $statement))
        throw new LogicException('topic_items_write() writes pok_topic_items_tbl only');
    $sql = $link->prepare($statement);
    $sql->bind_param($types, ...$params);
    $sql->execute();
    if ($sql->affected_rows > 0) bump_topics_rev($link, $t);
    return $sql;
}

/* topics_rev + 1 (the caller holds the team row lock or gets it here); only called by topic_items_write() */
function bump_topics_rev($link, string $t): void
{
    $sql = $link->prepare("update pok_teams_tbl set topics_rev = topics_rev + 1 where id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
}

/* ids of the open items of a team in their order => position */
function open_item_positions($link, string $t): array
{
    $sql = $link->prepare("select id, position from pok_topic_items_tbl
                            where team_id = ? and status = 'open' order by position, id");
    $sql->bind_param('s', $t);
    $sql->execute();
    $result = $sql->get_result();
    $items = array();
    while ($row = $result->fetch_assoc()) $items[(int)$row['id']] = (int)$row['position'];
    return $items;
}

/* stores the order of the open items: position 1..n in the order of $ids (only rows whose position changes) */
function store_open_order($link, string $t, array $ids, array $positions): void
{
    foreach (array_values($ids) as $i => $id) {
        $position = $i + 1;
        if (($positions[$id] ?? -1) === $position) continue;
        topic_items_write($link, $t, "update pok_topic_items_tbl set position = ? where id = ? and team_id = ?",
                          'iis', $position, $id, $t);
    }
}

/* puts item $id into the open order at index $index (0 = active), keeps the others in their order */
function place_open_item($link, string $t, int $id, int $index): void
{
    $positions = open_item_positions($link, $t);
    $ids = array_values(array_filter(array_keys($positions), fn($other) => $other !== $id));
    $index = max(0, min($index, count($ids)));
    array_splice($ids, $index, 0, array($id));
    store_open_order($link, $t, $ids, $positions);
}

/* index for 'next' (right after the active item) or 'end' among the open items (without the item itself) */
function open_index_for(string $at, int $open_count): int
{
    return $at === 'next' ? min(1, $open_count) : $open_count;
}

/* id of the active item (topmost open one), null if there is none */
function active_item_id($link, string $t): ?int
{
    $sql = $link->prepare("select id from pok_topic_items_tbl
                            where team_id = ? and status = 'open' order by position, id limit 1");
    $sql->bind_param('s', $t);
    $sql->execute();
    $row = $sql->get_result()->fetch_assoc();
    return is_array($row) ? (int)$row['id'] : null;
}

/* number of open and of all items of a team */
function topic_item_counts($link, string $t): array
{
    $sql = $link->prepare("select count(1) total, coalesce(sum(status = 'open'), 0) open_cnt
                             from pok_topic_items_tbl where team_id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $row = $sql->get_result()->fetch_assoc();
    return array('open' => (int)$row['open_cnt'], 'total' => (int)$row['total']);
}

/* an item of the team (assoc row) or null */
function load_topic_item($link, string $t, int $id): ?array
{
    $sql = $link->prepare("select * from pok_topic_items_tbl where id = ? and team_id = ?");
    $sql->bind_param('is', $id, $t);
    $sql->execute();
    $row = $sql->get_result()->fetch_assoc();
    return is_array($row) ? $row : null;
}

/*
 * B-150: the item of the team with key $key (assoc row) or null. Compared by SQL in the collation of ext_id
 * ('tix-4' finds 'TIX-4'), never in PHP; unique per team (ux_topic_items_team_key).
 */
function load_topic_item_by_key($link, string $t, string $key): ?array
{
    $sql = $link->prepare("select * from pok_topic_items_tbl where team_id = ? and ext_id = ? limit 1");
    $sql->bind_param('ss', $t, $key);
    $sql->execute();
    $row = $sql->get_result()->fetch_assoc();
    $sql->close();
    return is_array($row) ? $row : null;
}

/* inserts an open item at index $index of the open order; returns its id. The caller checks the limits. */
function insert_topic_item($link, string $t, ?string $ext_id, string $heading, ?string $description, ?int $maturity,
                           int $index): int
{
    $sql = topic_items_write($link, $t, "insert into pok_topic_items_tbl(team_id, position, ext_id, heading, description, maturity)
                                         values(?, 0, ?, ?, ?, ?)",
                             'ssssi', $t, $ext_id, $heading, $description, $maturity);
    $id = (int)$sql->insert_id;
    place_open_item($link, $t, $id, $index);
    return $id;
}

/* changes heading, description, ext_id and maturity of an item (open or done) */
function update_topic_item($link, string $t, int $id, string $heading, ?string $description, ?string $ext_id,
                           ?int $maturity): void
{
    topic_items_write($link, $t, "update pok_topic_items_tbl set heading = ?, description = ?, ext_id = ?, maturity = ?
                                   where id = ? and team_id = ?",
                      'sssiis', $heading, $description, $ext_id, $maturity, $id, $t);
}

/* B-150: sets the key of an item (tools/migration/b150_item_keys.php; the caller checked it under the team lock) */
function set_topic_item_key($link, string $t, int $id, string $key): void
{
    topic_items_write($link, $t, "update pok_topic_items_tbl set ext_id = ? where id = ? and team_id = ?",
                      'sis', $key, $id, $t);
}

/* sets the optional maturity of an item */
function set_topic_item_maturity($link, string $t, int $id, ?int $maturity): void
{
    topic_items_write($link, $t, "update pok_topic_items_tbl set maturity = ? where id = ? and team_id = ?",
                      'iis', $maturity, $id, $t);
}

/* deletes an item for good; false if the team has no such item */
function delete_topic_item($link, string $t, int $id): bool
{
    magic_delete_place($link, $t, $id); // B-169: its place in a magic estimation round goes with it
    return topic_items_write($link, $t, "delete from pok_topic_items_tbl where id = ? and team_id = ?",
                             'is', $id, $t)->affected_rows > 0;
}

/* stores the result of an item: a chosen card (auto 0) or the automatic one (auto 1, null = no single value);
   B-169: $by = 'magic' if it comes from Magic Estimation (estimated_by), else null */
function set_topic_item_result($link, string $t, int $id, ?string $card_key, int $auto, ?string $by = null): void
{
    topic_items_write($link, $t, "update pok_topic_items_tbl set result_card_key = ?, result_auto = ? where id = ? and team_id = ?",
                      'siis', $card_key, $auto, $id, $t);
    set_topic_item_estimated_by($link, $t, $id, $by);
}

/* B-169 magic marker: where the value of item $id comes from ('magic' | null); missing column: nothing */
function set_topic_item_estimated_by($link, string $t, int $id, ?string $by): void
{
    try {
        topic_items_write($link, $t, "update pok_topic_items_tbl set estimated_by = ?
                                       where id = ? and team_id = ? and not (estimated_by <=> ?)",
                          'siss', $by, $id, $t, $by);
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
    }
}

/* "Next item" / "Finish item": the item is done with its final result (done_date = now, out of the open order) */
function finish_topic_item($link, string $t, int $id, ?string $card_key, int $auto, ?string $by = null): void
{
    magic_delete_place($link, $t, $id); // B-169: no place or strokes of a magic round stay with a done item
    magic_reset_needs_talk($link, $t, $id); // the magic finish sets it again after this call
    topic_items_write($link, $t, "update pok_topic_items_tbl
                                     set status = 'done', done_date = current_timestamp, position = 0
                                        ,result_card_key = ?, result_auto = ?
                                   where id = ? and team_id = ? and status = 'open'",
                      'siis', $card_key, $auto, $id, $t);
    set_topic_item_estimated_by($link, $t, $id, $by); // B-169: 'magic' from Magic Estimation's "New round"
}

/* B-169: 1 = the item reached the stroke limit in the magic estimation round that gave its value */
function set_topic_item_needs_talk($link, string $t, int $id, int $needs_talk): void
{
    topic_items_write($link, $t, "update pok_topic_items_tbl set needs_talk = ? where id = ? and team_id = ?",
                      'iis', $needs_talk, $id, $t);
}

/* B-169: "New round" of magic estimation: no open item of team $t needs a talk any more */
function clear_team_needs_talk($link, string $t): void
{
    topic_items_write($link, $t, "update pok_topic_items_tbl set needs_talk = 0
                                   where team_id = ? and status = 'open' and needs_talk <> 0", 's', $t);
}

/* B-169: needs_talk back to 0 (reopened item, finished in planning poker); missing column: nothing */
function magic_reset_needs_talk($link, string $t, int $id): void
{
    try {
        topic_items_write($link, $t, "update pok_topic_items_tbl set needs_talk = 0 where id = ? and team_id = ? and needs_talk <> 0",
                          'is', $id, $t);
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
    }
}

/* a done item is open again (at index $index of the open order); an automatic result is computed again */
function reopen_topic_item($link, string $t, int $id, int $index): void
{
    magic_delete_place($link, $t, $id); // B-169: reopened items start at the edge with 0 strokes
    magic_reset_needs_talk($link, $t, $id);
    set_topic_item_estimated_by($link, $t, $id, null);
    topic_items_write($link, $t, "update pok_topic_items_tbl
                                     set status = 'open', done_date = null
                                        ,result_card_key = if(result_auto = 1, null, result_card_key)
                                   where id = ? and team_id = ?",
                      'is', $id, $t);
    place_open_item($link, $t, $id, $index);
}

/*
 * The optional maturity from the URL (?maturity=): false if the parameter is missing (leave unchanged), null for an
 * empty value (not set), 0..TOPIC_MATURITY_MAX, or the string 'invalid'.
 */
function get_maturity_param(): int|null|false|string
{
    if (!filter_has_var(INPUT_GET, 'maturity')) return false;
    $raw = (string)filter_input(INPUT_GET, 'maturity');
    if ($raw === '') return null;
    return preg_match('/^[0-' . TOPIC_MATURITY_MAX . ']$/D', $raw) ? (int)$raw : 'invalid';
}

/* '' -> null for optional text columns */
function null_if_empty(?string $value): ?string
{
    return ($value === null || $value === '') ? null : $value;
}

/*
 * Card data relevant for the result, by card key: numeric (float|null), control (bool). From card_catalog.json and, for custom cards ('c-…'), the team's
 * custom cards (also inactive ones). Unknown keys are left out.
 */
function card_result_infos($link, string $t, array $keys, array $catalog): array
{
    $infos = array();
    foreach ($catalog['groups'] as $group) {
        foreach ($group['cards'] as $card) {
            $infos[$card['card_key']] = array('numeric' => isset($card['numeric_value']) ? (float)$card['numeric_value'] : null,
                                              'control' => false);
        }
    }
    foreach ($catalog['controls'] as $control)
        $infos[$control['card_key']] = array('numeric' => null, 'control' => true);
    $infos[LATE_CARD_KEY] = array('numeric' => null, 'control' => true);

    $custom_keys = array_filter($keys, fn($key) => is_string($key) && str_starts_with($key, CUSTOM_DECK_PREFIX));
    if (count($custom_keys) > 0) {
        foreach (load_custom_cards_by_key($link, $t, $custom_keys, $catalog) as $key => $card)
            $infos[$key] = array('numeric' => $card['numeric_value'], 'control' => false);
    }
    return array_intersect_key($infos, array_flip($keys));
}

/*
 * THE rule for the purpose of a deck (Andreas, 2026-11-11): 'perspectives' = no automatic result, only the
 * distribution side by side; 'agree' = automatic result (highest numeric_value of the played cards) and range. Comes
 * only from the set property: catalog group "range": false (traffic lights, emotions); a custom set has its own aim
 * (pok_custom_sets_tbl.aim, set in the set editor, default 'agree', S1b). Never by set name or id. dao.php delivers it
 * as deck.aim, so the board uses the same rule. A later override by the team (per item or round) goes here.
 * $deck as returned by resolve_deck(), $custom_sets from load_custom_sets(); null (no card catalog) counts as 'agree'.
 */
function deck_aim(?array $deck, array $catalog, array $custom_sets = array()): string
{
    if ($deck === null || ($deck['id'] ?? null) === null) return 'agree';
    if (isset($deck['set_id'])) return ($custom_sets[$deck['set_id']]['aim'] ?? 'agree') === 'perspectives' ? 'perspectives' : 'agree';
    foreach ($catalog['groups'] as $group)
        if ($group['id'] === ($deck['group'] ?? null) && ($group['range'] ?? true) === false) return 'perspectives';
    return 'agree';
}

/* deck_aim() of the team's current deck, read without a lock (get_topics.php) */
function team_deck_aim($link, string $t, array $catalog): string
{
    $sql = $link->prepare("select deck_id, deck_cards, deck_controls, deck_rev from pok_teams_tbl where id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $row = $sql->get_result()->fetch_assoc();
    if (!is_array($row)) return 'agree';
    $custom_sets = load_custom_sets($link, $t, $catalog);
    $deck = resolve_deck($row['deck_id'], $row['deck_cards'], $row['deck_controls'], (int)$row['deck_rev'], $catalog,
                         $custom_sets);
    return deck_aim($deck, $catalog, $custom_sets);
}

/* a card the automatic result may pick: a numeric_value and no control card (cards without a value are ignored) */
function card_has_result_value(?array $info): bool
{
    return $info !== null && !$info['control'] && $info['numeric'] !== null;
}

/* a card the team may choose as result: any known card that is no control card (also one without a value) */
function card_can_be_chosen(?array $info): bool
{
    return $info !== null && !$info['control'];
}

/*
 * The result card the team may choose for an item (topic_item_result.php, "Close with" of topic_item_next.php): a
 * played card of the item's distribution (for the active item also the running revealed round; also a card without a
 * value, never a control card) or a card of the team's current deck with a numeric_value. $team from lock_team_deck().
 */
function result_card_allowed($link, string $t, array $team, array $item, bool $is_active, string $card,
                             array $catalog): bool
{
    $distribution = decode_distribution($item['distribution']) ?? array();
    if ($is_active && round_topic_item($link, $t) === (int)$item['id']) $distribution = (revealed_distribution($link, $t) ?? array()) + $distribution;
    $info = card_result_infos($link, $t, array($card), $catalog)[$card] ?? null;
    return isset($distribution[$card]) ? card_can_be_chosen($info)
        : (in_array($card, $team['deck']['cards'], true) && card_has_result_value($info));
}

/*
 * S1c "Bring it back later": the item stays open with its rounds and distribution, a chosen result is reset (the next
 * round proposes again), and it goes to the end of the open order (stays active if it is the only open item).
 */
function postpone_topic_item($link, string $t, int $id): void
{
    topic_items_write($link, $t, "update pok_topic_items_tbl set result_card_key = null, result_auto = 1
                                   where id = ? and team_id = ? and (result_auto <> 1 or result_card_key is not null)",
                      'is', $id, $t);
    set_topic_item_estimated_by($link, $t, $id, null);
    place_open_item($link, $t, $id, PHP_INT_MAX);
}

/* the automatic result of a distribution: for an 'agree' deck the played card with the highest numeric_value, null
   for 'perspectives' or if no played card has a value */
function auto_result_key(?array $distribution, array $infos, string $aim): ?string
{
    if ($aim !== 'agree') return null;
    $best = null;
    foreach ((array)$distribution as $key => $count) {
        $info = $infos[$key] ?? null;
        if ((int)$count < 1 || !card_has_result_value($info)) continue;
        if ($best === null || $info['numeric'] > $infos[$best]['numeric']) $best = (string)$key;
    }
    return $best;
}

/* distribution JSON of the DB -> array card_key => count, null for none */
function decode_distribution(?string $json): ?array
{
    if ($json === null || $json === '') return null;
    $value = json_decode($json, true);
    return is_array($value) && count($value) > 0 ? $value : null;
}

/*
 * The cards of the running round as card_key => count if it is revealed (every player has a card down), else null.
 * LATE_CARD_KEY is no vote and left out.
 */
function revealed_distribution($link, string $t, ?int $kept_round = null): ?array
{
    $sql = $link->prepare("select card_key, count(1) cnt from pok_players_tbl
                            where team_id = ? and player_type = 'PLAYER' group by card_key order by card_key");
    $sql->bind_param('s', $t);
    $sql->execute();
    $result = $sql->get_result();
    $distribution = array();
    $players = 0;
    while ($row = $result->fetch_assoc()) {
        if ($row['card_key'] === null) return null; // not revealed
        $players++;
        if ($row['card_key'] !== LATE_CARD_KEY) $distribution[$row['card_key']] = (int)$row['cnt'];
    }
    /* B-163: anonymous mode: cards that stayed on the table after their owner left count as before (keep_anon_card(),
       $kept_round: the round, default the running one) */
    if ($players > 0) {
        $kept = array_filter(anon_kept_cards($link, $t, $kept_round), fn($key) => $key !== LATE_CARD_KEY);
        foreach ($kept as $key) $distribution[$key] = ($distribution[$key] ?? 0) + 1;
        if (count($kept) > 0) ksort($distribution, SORT_STRING);
    }
    return ($players > 0 && count($distribution) > 0) ? $distribution : null;
}

/*
 * start_new_round() (newround.php, "Next item", deck change with cards down): a revealed round is stored at the
 * active item before the cards go up: distribution, rounds_cnt + 1, last_round_date, a chosen result is reset (the
 * next round proposes again). Caller holds the team row lock. Nothing without an active item or a revealed round,
 * and nothing if the round started before the item became active (S1d, round_topic_item()).
 * B-169: with $keep_chosen (switch to Magic Estimation) a chosen result (result_auto 0) stays - nothing the team
 * decided gets lost by switching; the round is recorded all the same.
 */
function record_round_on_active_item($link, string $t, ?int $kept_round = null, bool $keep_chosen = false): void
{
    $distribution = revealed_distribution($link, $t, $kept_round); // B-163: $kept_round, see revealed_distribution()
    if ($distribution === null) return;
    $active = round_topic_item($link, $t);
    if ($active === null) return;
    $json = json_encode($distribution);
    if (!is_string($json) || strlen($json) > TOPIC_DISTRIBUTION_MAX_BYTES) $json = null; // never "Data too long"; rounds still count
    $keep = $keep_chosen ? 1 : 0;
    topic_items_write($link, $t, "update pok_topic_items_tbl
                                     set distribution = ?, rounds_cnt = least(rounds_cnt + 1, 65535)
                                        ,last_round_date = current_timestamp
                                        ,result_card_key = if(? and result_auto = 0, result_card_key, null)
                                        ,result_auto = if(? and result_auto = 0, 0, 1)
                                   where id = ? and team_id = ?",
                      'siiis', $json, $keep, $keep, $active, $t);
    if (!$keep_chosen) set_topic_item_estimated_by($link, $t, $active, null); // a round with cards: Planning Poker
}

/*
 * S1b: the round snapshot (start_new_round(), pok_roundstats_tbl row $roundstat_id) remembers the active item, so
 * rounds can be assigned to items later. null without an active item or if the round started before the item became
 * active (S1d, round_topic_item()). Writes pok_roundstats_tbl only.
 */
function link_round_to_active_item($link, string $t, int $roundstat_id): void
{
    $active = round_topic_item($link, $t);
    if ($active === null) return;
    $sql = $link->prepare("update pok_roundstats_tbl set topic_item_id = ? where id = ? and team_id = ?");
    $sql->bind_param('iis', $active, $roundstat_id, $t);
    $sql->execute();
}

/* S1d: the item the running round belongs to (pok_teams_tbl.round_item_id), null if none or unknown team */
function load_round_item_id($link, string $t): ?int
{
    return load_topics_state($link, $t)['round_item_id'];
}

/*
 * S1d: the active item if the running round belongs to it (its first card was put down while the item was active),
 * else null. Only meaningful while cards are down.
 */
function round_topic_item($link, string $t): ?int
{
    $active = active_item_id($link, $t);
    return ($active !== null && load_round_item_id($link, $t) === $active) ? $active : null;
}

/*
 * S1d, setc.php (team row locked): a player puts down a card ($had_card: his card before, null or LATE_CARD_KEY = none).
 * The first card of a round (no other PLAYER has a card down except "joined late") starts the round for the item that
 * is active now. Writes pok_teams_tbl only.
 */
function round_item_on_first_card($link, string $t, string $player_id, ?string $had_card): void
{
    if ($had_card !== null && $had_card !== LATE_CARD_KEY) return;
    $late = LATE_CARD_KEY;
    $sql = $link->prepare("select count(1) cnt from pok_players_tbl
                            where team_id = ? and player_type = 'PLAYER' and id <> ?
                              and card_key is not null and card_key <> ?");
    $sql->bind_param('sss', $t, $player_id, $late);
    $sql->execute();
    if ((int)$sql->get_result()->fetch_assoc()['cnt'] > 0) return;
    set_round_item($link, $t, active_item_id($link, $t));
}

/* S1d: pok_teams_tbl.round_item_id (start_new_round(): null, the next round has no card yet) */
function set_round_item($link, string $t, ?int $item_id): void
{
    $sql = $link->prepare("update pok_teams_tbl set round_item_id = ? where id = ?");
    $sql->bind_param('is', $item_id, $t);
    $sql->execute();
}

/* topics_rev of the team (0 for an unknown team) */
function load_topics_rev($link, string $t): int
{
    return load_topics_state($link, $t)['rev'];
}

/* topics_rev and (S1d) round_item_id of the team in one read */
function load_topics_state($link, string $t): array
{
    $sql = $link->prepare("select topics_rev, round_item_id from pok_teams_tbl where id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $row = $sql->get_result()->fetch_assoc();
    return array('rev' => is_array($row) ? (int)$row['topics_rev'] : 0,
                 'round_item_id' => (is_array($row) && $row['round_item_id'] !== null) ? (int)$row['round_item_id'] : null);
}

// S1c: the dates also as unix time (exact for timestamp columns, whatever the session time zone), delivered as UTC
const TOPIC_ITEM_COLUMNS = "id, ext_id, heading, description, maturity, status, result_card_key, result_auto
                           ,distribution, rounds_cnt, last_round_date, done_date
                           ,unix_timestamp(last_round_date) last_round_ts, unix_timestamp(done_date) done_ts";

/* TOPIC_ITEM_COLUMNS plus estimated_by (B-169 magic marker) if the column exists - checked once per request */
function topic_item_columns(mysqli $link): string
{
    static $columns = null;
    if ($columns === null) {
        try {
            $link->query("select estimated_by from pok_topic_items_tbl limit 0");
            $columns = TOPIC_ITEM_COLUMNS . ", estimated_by";
        } catch (mysqli_sql_exception $e) {
            if (!is_missing_schema_error($e)) throw $e;
            $columns = TOPIC_ITEM_COLUMNS;
        }
    }
    return $columns;
}

/* unix time from the DB -> ISO 8601 in UTC ('2026-11-12T10:15:00Z'), null stays null */
function iso_utc(int|string|null $unix_time): ?string
{
    return $unix_time === null ? null : gmdate('Y-m-d\\TH:i:s\\Z', (int)$unix_time);
}

/*
 * Open items (rows in their order) as delivered: the first (active) one carries the cards of the running round as
 * distribution while it is revealed ($live_distribution), else those of its last revealed round. result_card_key =
 * the chosen card (result_auto 0) or the automatic proposal (result_auto 1, null = no single value). $aim: deck_aim()
 * of the team's deck, or a callable that returns it (only called if needed).
 */
function open_items_out($link, string $t, array $rows, ?array $live_distribution, array $catalog,
                        string|callable $aim): array
{
    $distributions = array();
    foreach ($rows as $i => $row)
        $distributions[$i] = ($i === 0 && $live_distribution !== null) ? $live_distribution : decode_distribution($row['distribution']);
    $keys = array();
    foreach ($distributions as $distribution) foreach (array_keys((array)$distribution) as $key) $keys[(string)$key] = true;
    $infos = array();
    if (count($keys) > 0) {
        $infos = card_result_infos($link, $t, array_keys($keys), $catalog);
        if (is_callable($aim)) $aim = $aim();
    }
    $out = array();
    foreach ($rows as $i => $row) {
        $chosen = (int)$row['result_auto'] === 0 && $row['result_card_key'] !== null;
        $row['result_card_key'] = $chosen ? $row['result_card_key']
            : (is_string($aim) ? auto_result_key($distributions[$i], $infos, $aim) : null);
        $row['result_auto'] = $chosen ? 0 : 1;
        $out[] = topic_item_out($row, $distributions[$i]);
    }
    return $out;
}

/*
 * topic_items of dao.php (kept small, S1b): {active: the active item or null, open_count, done_count, next_heading
 * (heading of the open item after the active one, null if none), topics_rev, round_counts}. The lists come from
 * get_topics.php. topics_rev is read FIRST: a write in between gives an older rev with newer data (the board loads the
 * list once more), never a newer rev with older data.
 * S1d: round_counts = the running round counts for the active item (no card down yet, or its first card went down
 * while the item was active); false: the cards on the table are not the item's (no live distribution, no proposal
 * from them). $cards_down: a PLAYER has a card down other than "joined late".
 */
function topic_items_for_dao($link, string $t, ?array $live_distribution, array $catalog, string $aim,
                             bool $cards_down): array
{
    $state = load_topics_state($link, $t);
    $rev = $state['rev'];

    $sql = $link->prepare("select " . topic_item_columns($link) . "
                             from pok_topic_items_tbl
                            where team_id = ? and status = 'open'
                            order by position, id
                            limit 2");
    $sql->bind_param('s', $t);
    $sql->execute();
    $open = $sql->get_result()->fetch_all(MYSQLI_ASSOC);

    $sql = $link->prepare("select coalesce(sum(status = 'open'), 0) open_cnt, coalesce(sum(status = 'done'), 0) done_cnt
                             from pok_topic_items_tbl where team_id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $counts = $sql->get_result()->fetch_assoc();

    $round_counts = count($open) > 0 && (!$cards_down || $state['round_item_id'] === (int)$open[0]['id']);
    if (!$round_counts) $live_distribution = null;
    $active = count($open) > 0 ? open_items_out($link, $t, array($open[0]), $live_distribution, $catalog, $aim)[0] : null;
    return array(
        'active' => $active,
        'open_count' => (int)$counts['open_cnt'],
        'done_count' => (int)$counts['done_cnt'],
        'next_heading' => isset($open[1]) ? $open[1]['heading'] : null,
        'topics_rev' => $rev,
        'round_counts' => $round_counts,
    );
}

/*
 * get_topics.php: {topics_rev, open: [all open items in order], open_count, done_count, next_key (B-150), limits, and with $with_done
 * done: [done items, newest first (done_date), $done_limit from $done_offset]}. One consistent snapshot (read only
 * transaction), so topics_rev matches the lists. Open items as in open_items_out() (the active one with the cards of
 * the running round while revealed).
 */
function topic_lists($link, string $t, array $catalog, bool $with_done, int $done_offset, int $done_limit): array
{
    $link->begin_transaction(MYSQLI_TRANS_START_READ_ONLY | MYSQLI_TRANS_START_WITH_CONSISTENT_SNAPSHOT);
    $state = load_topics_state($link, $t);
    $rev = $state['rev'];

    $sql = $link->prepare("select " . topic_item_columns($link) . "
                             from pok_topic_items_tbl
                            where team_id = ? and status = 'open'
                            order by position, id");
    $sql->bind_param('s', $t);
    $sql->execute();
    $open_rows = $sql->get_result()->fetch_all(MYSQLI_ASSOC);

    $sql = $link->prepare("select count(1) cnt from pok_topic_items_tbl where team_id = ? and status = 'done'");
    $sql->bind_param('s', $t);
    $sql->execute();
    $done_count = (int)$sql->get_result()->fetch_assoc()['cnt'];

    $done_rows = array();
    if ($with_done && $done_count > $done_offset) {
        $sql = $link->prepare("select " . topic_item_columns($link) . "
                                 from pok_topic_items_tbl
                                where team_id = ? and status = 'done'
                                order by done_date desc, id desc
                                limit ? offset ?");
        $sql->bind_param('sii', $t, $done_limit, $done_offset);
        $sql->execute();
        $done_rows = $sql->get_result()->fetch_all(MYSQLI_ASSOC);
    }

    // S1d: the revealed round only if it belongs to the active item (a revealed round has cards down)
    $live = (count($open_rows) > 0 && $state['round_item_id'] === (int)$open_rows[0]['id'])
        ? revealed_distribution($link, $t) : null;
    $open = open_items_out($link, $t, $open_rows, $live, $catalog, fn() => team_deck_aim($link, $t, $catalog));
    $next_key = item_key_suggest($link, $t); // B-150: same snapshot as the lists
    $link->commit();

    $out = array(
        'topics_rev' => $rev,
        'open' => $open,
        'open_count' => count($open),
        'done_count' => $done_count,
        // B-150: suggested key of the next new item (item_key_suggest(), the form fills it in)
        'next_key' => $next_key,
        // total/total_count: all items incl. done ones, topic_item_add.php refuses at total_count >= total (409 limit)
        'limits' => array('open' => TOPIC_ITEMS_OPEN_MAX, 'total' => TOPIC_ITEMS_TOTAL_MAX,
                          'total_count' => count($open) + $done_count, 'ext_id' => TOPIC_EXT_ID_MAX,
                          'heading' => TOPIC_HEADING_MAX, 'description' => TOPIC_DESCRIPTION_MAX),
    );
    if ($with_done) {
        $out['done'] = array_map(fn($row) => topic_item_out($row, decode_distribution($row['distribution'])), $done_rows);
        $out['done_offset'] = $done_offset;
    }
    return $out;
}

/* an item as delivered by dao.php and get_topics.php (see script/types.ts TopicItem) */
function topic_item_out(array $row, ?array $distribution): array
{
    return array(
        'id' => (int)$row['id'],
        'ext_id' => $row['ext_id'],
        'heading' => $row['heading'],
        'description' => $row['description'],
        'maturity' => $row['maturity'] === null ? null : (int)$row['maturity'],
        'status' => $row['status'],
        'result_card_key' => $row['result_card_key'],
        'result_auto' => (int)$row['result_auto'],
        'distribution' => $distribution === null ? null : (object)array_map('intval', $distribution),
        'rounds_cnt' => (int)$row['rounds_cnt'],
        'last_round_date' => iso_utc($row['last_round_ts']),
        'done_date' => iso_utc($row['done_ts']),
        'estimated_by' => $row['estimated_by'] ?? null, // B-169: 'magic' = the value comes from Magic Estimation
    );
}
