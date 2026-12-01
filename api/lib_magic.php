<?php
/*
 * B-169: Magic Estimation (silent estimation). The values of the team's deck lie on the table as buckets, the open
 * topic items at the edge; everybody moves items into buckets at the same time. Schema: block "B-169 magic" in
 * db_schema_pok_inc.sql (pok_teams_tbl.game_mode/magic_stroke_limit/magic_rev, pok_magic_places_tbl).
 * Step 1: reading (magic_settings(), magic_state()). Step 3: the core of the game (grab, drop, release, finish, the
 * game mode in the team settings) and the guards of the planning poker paths. Core functions like api/lib_core_*.php:
 * first parameter the connection, then the actor (['uid', 'team_id']); no echo/exit/superglobals; errors as ApiError.
 * Lock order: the team row first (drop, finish, settings), then pok_magic_places_tbl. grab and release lock only the
 * row of their item, never the team row afterwards, so they cannot deadlock with the others.
 */

const GAME_MODE_POKER = 'poker';
const GAME_MODE_MAGIC = 'magic';
const GAME_MODES = [GAME_MODE_POKER, GAME_MODE_MAGIC];

/*
 * Game settings of team $t: ['game_mode' => 'poker'|'magic', 'magic_rev' => int, 'stroke_limit' => ?int,
 * 'anonymous_mode' => int]. Unknown team or missing schema (code deployed before the DDL): planning poker defaults,
 * so the board keeps working.
 */
function magic_settings(mysqli $link, string $t): array
{
    $settings = ['game_mode' => GAME_MODE_POKER, 'magic_rev' => 0, 'stroke_limit' => null, 'anonymous_mode' => 0];
    try {
        $sql = $link->prepare("select game_mode, magic_rev, magic_stroke_limit, anonymous_mode
                                 from pok_teams_tbl where id = ?");
        $sql->bind_param('s', $t);
        $sql->execute();
        $row = $sql->get_result()->fetch_assoc();
        $sql->close();
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
        return $settings;
    }
    if (!is_array($row)) return $settings;
    $mode = (string)$row['game_mode'];
    $settings['game_mode'] = in_array($mode, GAME_MODES, true) ? $mode : GAME_MODE_POKER;
    $settings['magic_rev'] = (int)$row['magic_rev'];
    $settings['stroke_limit'] = $row['magic_stroke_limit'] === null ? null : (int)$row['magic_stroke_limit'];
    $settings['anonymous_mode'] = (int)$row['anonymous_mode'];
    return $settings;
}

/*
 * The magic state of team $t as seen by $uid (api/magic_state.php):
 * {game_mode, magic_rev, stroke_limit, places: [{item_id, bucket, strokes, locked, rank, held, held_by_me,
 *  held_by}]}. Only items that are open and were moved in the running round; every other open item lies at the edge
 * with 0 strokes. bucket = card key, null = back at the edge (its strokes stay). rank = 1.. order within the bucket
 * (null at the edge: there the backlog order counts). locked = strokes reached the limit ("needs a talk").
 * held = somebody is moving it right now (hold not expired); held_by_me = that is $uid. held_by = mkey (string) of the
 * person moving it - only when the team is not in anonymous mode and it is not $uid; else null. Never a UID.
 * In planning poker mode places is empty. Missing schema: planning poker defaults.
 */
function magic_state(mysqli $link, string $t, string $uid): array
{
    $settings = magic_settings($link, $t);
    $state = ['game_mode' => $settings['game_mode'], 'magic_rev' => $settings['magic_rev'],
              'stroke_limit' => $settings['stroke_limit'], 'places' => [], 'last_result' => null];
    if ($settings['game_mode'] !== GAME_MODE_MAGIC) return $state;
    $state['last_result'] = magic_last_result($link, $t, $settings['anonymous_mode'] === 1);

    $limit = $settings['stroke_limit'];
    $anonymous = $settings['anonymous_mode'] === 1;
    try {
        $rows = magic_place_rows($link, $t, $uid);
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
        return $state; // half applied DDL: no places yet
    }

    $ranks = [];
    $places = [];
    foreach ($rows as $row) {
        $bucket = $row['bucket_key'] === null ? null : (string)$row['bucket_key'];
        $rank = null;
        if ($bucket !== null) {
            $ranks[$bucket] = ($ranks[$bucket] ?? 0) + 1;
            $rank = $ranks[$bucket];
        }
        $strokes = (int)$row['strokes'];
        $held = (int)$row['held'] === 1;
        $mine = $held && $uid !== '' && (int)$row['mine'] === 1;
        $places[] = [
            'item_id' => (int)$row['item_id'],
            'bucket' => $bucket,
            'strokes' => $strokes,
            'locked' => $limit !== null && $strokes >= $limit,
            'rank' => $rank,
            'held' => $held,
            'held_by_me' => $mine,
            // B-169 (like B-163): in anonymous mode nobody learns through the API who moves an item
            'held_by' => ($held && !$mine && !$anonymous && $row['mkey'] !== null) ? (string)$row['mkey'] : null,
        ];
    }
    usort($places, fn($a, $b) => $a['item_id'] <=> $b['item_id']); // no hint at the order of the moves
    $state['places'] = $places;
    return $state;
}

/*
 * B-169 step 4: the result of the last "Finish round" of team $t for magic_state() (every board shows it), null if
 * none (or the column is missing): {by: {mkey, name} | null, write: bool, written: [{item_id, key, title, card_key,
 * value, needs_talk}], at: ISO 8601 UTC}. by = who finished: only in the mode with names (not stored in anonymous
 * mode, not shown while the team is anonymous now) and while the person is still in the team.
 */
function magic_last_result(mysqli $link, string $t, bool $anonymous): ?array
{
    try {
        $sql = $link->prepare("select magic_last_result from pok_teams_tbl where id = ?");
        $sql->bind_param('s', $t);
        $sql->execute();
        $row = $sql->get_result()->fetch_row();
        $sql->close();
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
        return null;
    }
    $data = ($row === null || $row[0] === null) ? null : json_decode((string)$row[0], true);
    if (!is_array($data)) return null;
    $by = null;
    $mkey = $data['by_mkey'] ?? null;
    if (!$anonymous && is_int($mkey)) {
        $sql = $link->prepare("select name from pok_players_tbl where team_id = ? and mkey = ?");
        $sql->bind_param('si', $t, $mkey);
        $sql->execute();
        $player = $sql->get_result()->fetch_row();
        $sql->close();
        if ($player !== null) $by = ['mkey' => (string)$mkey, 'name' => (string)$player[0]];
    }
    return ['by' => $by, 'write' => (bool)($data['write'] ?? false), 'written' => array_values((array)($data['written'] ?? [])),
            'at' => iso_utc($data['at'] ?? null)];
}

/* stores (array) or clears (null, only if set) the last result of team $t; missing column: nothing (not kept) */
function magic_store_last_result(mysqli $link, string $t, ?array $result): void
{
    try {
        if ($result === null) {
            $sql = $link->prepare("update pok_teams_tbl set magic_last_result = null where id = ? and magic_last_result is not null");
            $sql->bind_param('s', $t);
        } else {
            $json = json_encode($result, JSON_UNESCAPED_UNICODE);
            $sql = $link->prepare("update pok_teams_tbl set magic_last_result = ? where id = ?");
            $sql->bind_param('ss', $json, $t);
        }
        $sql->execute();
        $sql->close();
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
    }
}

/* the rows of magic_state(): places of the open items of team $t, held/mine for $uid, mkey of an active holder */
function magic_place_rows(mysqli $link, string $t, string $uid): array
{
    $sql = $link->prepare("select m.item_id, m.bucket_key, m.strokes
                                , (m.held_by is not null and m.held_until > current_timestamp(3)) as held
                                , (m.held_by = ?) as mine, p.mkey
                             from pok_magic_places_tbl m
                             join pok_topic_items_tbl i on i.id = m.item_id and i.team_id = m.team_id
                                                       and i.status = 'open'
                             left join pok_players_tbl p on p.team_id = m.team_id and p.id = m.held_by
                            where m.team_id = ?
                            order by m.bucket_key, m.placed_time, m.item_id");
    $sql->bind_param('ss', $uid, $t);
    $sql->execute();
    $rows = $sql->get_result()->fetch_all(MYSQLI_ASSOC);
    $sql->close();
    return $rows;
}

/* ---------- step 3: the game ---------- */

const MAGIC_HOLD_SECONDS = 15;      // a grab holds the item this long; the board grabs again while dragging
const MAGIC_STROKE_LIMIT_MAX = 99;  // magic_stroke_limit: 1..99, null = no limit

/* 409 wrong_game_mode: the action belongs to the other game (planning poker vs. magic estimation) */
function magic_wrong_mode(string $mode): ApiError
{
    return new ApiError(409, 'wrong_game_mode', null, $mode === GAME_MODE_MAGIC
        ? 'This board plays Magic Estimation: move the items on the table instead.'
        : 'This board plays Planning Poker, not Magic Estimation.');
}

/*
 * The game mode of team $t (read in the caller's transaction; with $lock the team row is locked). Missing schema:
 * 'poker'. Unknown team: null.
 */
function team_game_mode(mysqli $link, string $t, bool $lock = false): ?string
{
    try {
        $sql = $link->prepare("select game_mode from pok_teams_tbl where id = ?" . ($lock ? " for update" : ""));
        $sql->bind_param('s', $t);
        $sql->execute();
        $row = $sql->get_result()->fetch_row();
        $sql->close();
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
        return GAME_MODE_POKER;
    }
    if ($row === null) return null;
    return $row[0] === GAME_MODE_MAGIC ? GAME_MODE_MAGIC : GAME_MODE_POKER;
}

/* planning poker paths (card down, next item): 409 wrong_game_mode while the team plays magic estimation */
function require_poker_mode(mysqli $link, string $t): void
{
    if (team_game_mode($link, $t) === GAME_MODE_MAGIC) throw magic_wrong_mode(GAME_MODE_MAGIC);
}

/* the open item $id of team $t: 404 item_not_found (no such item in the team), 409 item_not_open (done) */
function magic_open_item_or_throw(mysqli $link, string $t, int $id): array
{
    $sql = $link->prepare("select id, ext_id, heading, status, position from pok_topic_items_tbl where id = ? and team_id = ?");
    $sql->bind_param('is', $id, $t);
    $sql->execute();
    $item = $sql->get_result()->fetch_assoc();
    $sql->close();
    if (!is_array($item)) throw new ApiError(404, 'item_not_found');
    if ($item['status'] !== 'open') throw new ApiError(409, 'item_not_open');
    return $item;
}

/*
 * The place row of item $id (created at the edge with 0 strokes if missing), locked for the transaction:
 * ['bucket_key' => ?string, 'strokes' => int, 'held_by' => ?string, 'held' => bool (hold not expired)].
 */
function magic_place_locked(mysqli $link, string $t, int $id): array
{
    // Sina (B-169): first the locking read, an insert only without a row (no shared lock of "insert ignore" that a
    // later "for update" would have to upgrade); a parallel insert of the same row (1062) reads it again
    $read = function () use ($link, $t, $id): ?array {
        $sql = $link->prepare("select bucket_key, strokes, held_by, (held_by is not null and held_until > current_timestamp(3)) held
                                 from pok_magic_places_tbl where item_id = ? and team_id = ? for update");
        $sql->bind_param('is', $id, $t);
        $sql->execute();
        $row = $sql->get_result()->fetch_assoc();
        $sql->close();
        return is_array($row) ? $row : null;
    };
    $row = $read();
    if ($row === null) {
        try {
            $sql = $link->prepare("insert into pok_magic_places_tbl (item_id, team_id) values (?, ?)");
            $sql->bind_param('is', $id, $t);
            $sql->execute();
            $sql->close();
        } catch (mysqli_sql_exception $e) {
            if ($e->getCode() !== 1062) throw $e;
        }
        $row = $read();
    }
    return ['bucket_key' => $row['bucket_key'], 'strokes' => (int)$row['strokes'], 'held_by' => $row['held_by'],
            'held' => (int)$row['held'] === 1];
}

function magic_is_locked(int $strokes, ?int $limit): bool
{
    return $limit !== null && $strokes >= $limit;
}

/* magic_rev + 1 (the caller holds the team row lock or gets it here) */
function bump_magic_rev(mysqli $link, string $t): void
{
    $sql = $link->prepare("update pok_teams_tbl set magic_rev = magic_rev + 1 where id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $sql->close();
}

/*
 * grab (magic_grab.php): the actor starts moving item $id, or keeps moving it (the board grabs again every few
 * seconds while dragging): hold for MAGIC_HOLD_SECONDS. Errors: 409 wrong_game_mode, 404 item_not_found,
 * 409 item_not_open, 409 item_busy (somebody else holds it - who is never said), 409 item_locked (stroke limit
 * reached: "needs a talk"). The caller checked that the actor is a PLAYER of the team. No notify: the other boards see
 * the move through poker-msg (drag:), the state changes with the drop. Returns ['hold_ms' => length of the hold in ms].
 */
function core_magic_grab(mysqli $link, array $actor, int $id): array
{
    $t = (string)$actor['team_id'];
    $uid = (string)$actor['uid'];
    return db_transaction($link, function () use ($link, $t, $uid, $id): array {
        /* Sina (B-169): mode and limit under a shared lock of the team row: a change of the mode or "Finish round"
           (team row locked for update, then the places) waits for this grab or runs before it - no hold is left
           behind on a table that was just cleared. Same lock order as drop and finish: team row, then places. */
        try {
            $sql = $link->prepare("select game_mode, magic_stroke_limit from pok_teams_tbl where id = ? for share");
            $sql->bind_param('s', $t);
            $sql->execute();
            $team = $sql->get_result()->fetch_assoc();
            $sql->close();
        } catch (mysqli_sql_exception $e) {
            if (!is_missing_schema_error($e)) throw $e;
            throw magic_wrong_mode(GAME_MODE_POKER); // no schema: planning poker
        }
        if (!is_array($team)) throw new ApiError(403, 'not_a_member');
        if ($team['game_mode'] !== GAME_MODE_MAGIC) throw magic_wrong_mode(GAME_MODE_POKER);
        $settings = ['stroke_limit' => $team['magic_stroke_limit'] === null ? null : (int)$team['magic_stroke_limit']];
        magic_open_item_or_throw($link, $t, $id);
        magic_clear_expired_holds($link, $t); // no UID stays in the table after its hold expired
        $place = magic_place_locked($link, $t, $id);
        if ($place['held'] && $place['held_by'] !== $uid) throw new ApiError(409, 'item_busy', null, 'Somebody is moving this item.');
        if (magic_is_locked($place['strokes'], $settings['stroke_limit'])) {
            throw new ApiError(409, 'item_locked', null, 'This item reached the stroke limit: it needs a talk.');
        }
        $sql = $link->prepare("update pok_magic_places_tbl
                                  set held_by = ?, held_until = current_timestamp(3) + interval " . MAGIC_HOLD_SECONDS . " second
                                where item_id = ? and team_id = ?");
        $sql->bind_param('sis', $uid, $id, $t);
        $sql->execute();
        $sql->close();
        return ['hold_ms' => MAGIC_HOLD_SECONDS * 1000];
    });
}

/*
 * release (magic_release.php): the actor stops moving item $id without putting it somewhere (cancelled drag). Only the
 * own hold is cleared; anything else (no hold, somebody else's, item gone) changes nothing and is no error. No notify.
 */
function core_magic_release(mysqli $link, array $actor, int $id): void
{
    $t = (string)$actor['team_id'];
    $uid = (string)$actor['uid'];
    $sql = $link->prepare("update pok_magic_places_tbl set held_by = null, held_until = null
                            where item_id = ? and team_id = ? and held_by = ?");
    $sql->bind_param('iss', $id, $t, $uid);
    $sql->execute();
    $sql->close();
}

/*
 * drop (magic_drop.php): the actor puts item $id into bucket $bucket (a card key of the team's deck or one of its
 * active control cards), null = back to the edge. A stroke whenever the bucket changes, also back to the edge; the
 * first move from the edge is free (Andreas 2026-12-01). Clears the hold; a hold of somebody else that has not expired
 * -> 409 item_busy (the actor need not have grabbed before). Errors: 409 wrong_game_mode, 400 invalid_param bucket,
 * 404 item_not_found, 409 item_not_open, 409 item_busy, 409 item_locked. Expired holds of the team are cleared on the
 * way. Team row locked first. magic_rev + 1, notifies the team after the commit.
 * Returns ['strokes' => int, 'locked' => bool].
 */
function core_magic_drop(mysqli $link, array $actor, int $id, ?string $bucket): array
{
    $t = (string)$actor['team_id'];
    $uid = (string)$actor['uid'];
    $result = db_transaction($link, function () use ($link, $t, $uid, $id, $bucket): array {
        $catalog = card_catalog();
        $team = lock_team_deck($link, $t, $catalog);
        if ($team === null) throw new ApiError(403, 'not_a_member');
        $settings = magic_settings($link, $t);
        if ($settings['game_mode'] !== GAME_MODE_MAGIC) throw magic_wrong_mode(GAME_MODE_POKER);
        if ($bucket !== null && !deck_allows_card($team['deck'], $bucket, $catalog)) {
            throw new ApiError(400, 'invalid_param', 'bucket', 'bucket: a card of the team\'s deck, or empty for the edge');
        }
        magic_open_item_or_throw($link, $t, $id);
        magic_clear_expired_holds($link, $t);
        $place = magic_place_locked($link, $t, $id);
        if ($place['held'] && $place['held_by'] !== $uid) throw new ApiError(409, 'item_busy', null, 'Somebody is moving this item.');
        $limit = $settings['stroke_limit'];
        if (magic_is_locked($place['strokes'], $limit)) {
            throw new ApiError(409, 'item_locked', null, 'This item reached the stroke limit: it needs a talk.');
        }
        $moved = $bucket !== $place['bucket_key'];
        $strokes = $place['strokes'] + (($moved && $place['bucket_key'] !== null) ? 1 : 0);
        $moved_flag = $moved ? 1 : 0;
        $sql = $link->prepare("update pok_magic_places_tbl
                                  set bucket_key = ?, strokes = ?
                                     ,placed_time = if(?, current_timestamp(3), placed_time)
                                     ,held_by = null, held_until = null
                                where item_id = ? and team_id = ?");
        $sql->bind_param('siiis', $bucket, $strokes, $moved_flag, $id, $t);
        $sql->execute();
        $sql->close();
        magic_store_last_result($link, $t, null); // step 4: the next round has begun, the last result goes away
        bump_magic_rev($link, $t);
        return ['strokes' => $strokes, 'locked' => magic_is_locked($strokes, $limit)];
    });
    notify_team($t);
    return $result;
}

/* Sina (B-169): expired holds of team $t back to null, so no UID stays in the table longer than needed */
function magic_clear_expired_holds(mysqli $link, string $t): void
{
    $sql = $link->prepare("update pok_magic_places_tbl set held_by = null, held_until = null
                            where team_id = ? and held_by is not null and held_until <= current_timestamp(3)");
    $sql->bind_param('s', $t);
    $sql->execute();
    $sql->close();
}

/* all places of team $t gone: every open item back at the edge with 0 strokes (finish, change of the game mode) */
function magic_clear_places(mysqli $link, string $t): void
{
    $sql = $link->prepare("delete from pok_magic_places_tbl where team_id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $sql->close();
}

/*
 * finish (magic_finish.php, "Finish round"): any member. With $write the items in value buckets get their value: done
 * with the card of the bucket as the chosen result (result_auto 0), needs_talk = 1 if they reached the stroke limit.
 * Value bucket = a card of the team's deck that is no control card; items on control buckets (?, coffee, ...) and at
 * the edge stay open, as do items whose bucket is no longer in the deck. Then, in both cases, the next round starts
 * at once: all places of the team are deleted (every open item at the edge, 0 strokes). Timer like a new round
 * (auto-start "New round", B-130). Team row locked first. magic_rev + 1 (topics_rev + 1 through the items written),
 * notifies the team after the commit. 409 wrong_game_mode in planning poker. Needs api/lib_core_items.php
 * (item_card_texts()). Returns ['written' => [{item_id, key, title, card_key, value, needs_talk}] in backlog order].
 */
function core_magic_finish(mysqli $link, array $actor, bool $write): array
{
    $t = (string)$actor['team_id'];
    $uid = (string)($actor['uid'] ?? '');
    $result = db_transaction($link, function () use ($link, $t, $uid, $write): array {
        $catalog = card_catalog();
        $team = lock_team_deck($link, $t, $catalog);
        if ($team === null) throw new ApiError(403, 'not_a_member');
        $settings = magic_settings($link, $t);
        if ($settings['game_mode'] !== GAME_MODE_MAGIC) throw magic_wrong_mode(GAME_MODE_POKER);
        $written = [];
        if ($write) {
            $sql = $link->prepare("select m.item_id, m.bucket_key, m.strokes, i.ext_id, i.heading
                                     from pok_magic_places_tbl m
                                     join pok_topic_items_tbl i on i.id = m.item_id and i.team_id = m.team_id
                                                               and i.status = 'open'
                                    where m.team_id = ? and m.bucket_key is not null
                                    order by i.position, i.id");
            $sql->bind_param('s', $t);
            $sql->execute();
            $rows = $sql->get_result()->fetch_all(MYSQLI_ASSOC);
            $sql->close();
            $keys = array_values(array_unique(array_map(fn($r) => (string)$r['bucket_key'], $rows)));
            $infos = card_result_infos($link, $t, $keys, $catalog);
            $texts = item_card_texts($link, $t, $keys, $catalog);
            foreach ($rows as $row) {
                $key = (string)$row['bucket_key'];
                if (!in_array($key, $team['deck']['cards'], true) || !card_can_be_chosen($infos[$key] ?? null)) continue;
                $id = (int)$row['item_id'];
                $talk = magic_is_locked((int)$row['strokes'], $settings['stroke_limit']) ? 1 : 0;
                finish_topic_item($link, $t, $id, $key, 0);
                set_topic_item_needs_talk($link, $t, $id, $talk);
                $written[] = ['item_id' => $id, 'key' => $row['ext_id'], 'title' => $row['heading'], 'card_key' => $key,
                              'value' => $texts[$key][0] ?? $key, 'needs_talk' => $talk === 1];
            }
        }
        magic_clear_places($link, $t);
        // step 4: the result for every board (magic_state() last_result); who finished only in the mode with names
        $by_mkey = null;
        if ($settings['anonymous_mode'] !== 1) {
            $sql = $link->prepare("select mkey from pok_players_tbl where team_id = ? and id = ?");
            $sql->bind_param('ss', $t, $uid);
            $sql->execute();
            $me = $sql->get_result()->fetch_row();
            $sql->close();
            if ($me !== null) $by_mkey = (int)$me[0];
        }
        magic_store_last_result($link, $t, ['by_mkey' => $by_mkey, 'write' => $write ? 1 : 0, 'written' => $written,
                                            'at' => time()]);
        bump_magic_rev($link, $t);
        restart_timer_for_auto_modes($link, $t, [TIMER_AUTO_NEW_ROUND]);
        return ['written' => $written];
    });
    notify_team($t);
    return $result;
}

/*
 * The game settings of core_team_settings_patch() (lib_core_team.php), in its transaction with the team row locked:
 * $mode ('poker'|'magic', null = unchanged), $limit (array_key_exists: int 1..MAGIC_STROKE_LIMIT_MAX or null = no
 * limit). Magic -> poker only while no open item lies in a bucket (409 magic_unfinished: finish the round first);
 * changing the mode clears the places, poker -> magic also takes the cards back (a new round, like a deck change).
 * Returns whether anything changed (magic_rev + 1 then).
 */
function magic_settings_patch_locked(mysqli $link, string $t, ?string $mode, bool $set_limit, ?int $limit): bool
{
    try {
        return magic_settings_patch_inner($link, $t, $mode, $set_limit, $limit);
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
        throw magic_unavailable($e); // half applied DDL: the transaction is rolled back
    }
}

/* 409 magic_unavailable: the schema of magic estimation is missing (DDL not or only partly applied); logged */
function magic_unavailable(mysqli_sql_exception $e): ApiError
{
    error_log('poker magic: schema missing: ' . $e->getMessage());
    return new ApiError(409, 'magic_unavailable', null, 'Magic Estimation is not available on this server yet.');
}

function magic_settings_patch_inner(mysqli $link, string $t, ?string $mode, bool $set_limit, ?int $limit): bool
{
    $settings = magic_settings($link, $t);
    $changed = false;
    if ($mode !== null && $mode !== $settings['game_mode']) {
        if ($mode === GAME_MODE_POKER) {
            $sql = $link->prepare("select count(1) from pok_magic_places_tbl m
                                     join pok_topic_items_tbl i on i.id = m.item_id and i.team_id = m.team_id
                                                               and i.status = 'open'
                                    where m.team_id = ? and m.bucket_key is not null");
            $sql->bind_param('s', $t);
            $sql->execute();
            $placed = (int)$sql->get_result()->fetch_row()[0];
            $sql->close();
            if ($placed > 0) {
                throw new ApiError(409, 'magic_unfinished', null, 'Items lie on the table: finish the round first.');
            }
        } elseif (team_has_cards_down($link, $t)) {
            start_new_round($link, $t);
        }
        magic_clear_places($link, $t);
        magic_store_last_result($link, $t, null);
        $sql = $link->prepare("update pok_teams_tbl set game_mode = ? where id = ?");
        $sql->bind_param('ss', $mode, $t);
        $sql->execute();
        $sql->close();
        $changed = true;
    }
    if ($set_limit && $limit !== $settings['stroke_limit']) {
        $sql = $link->prepare("update pok_teams_tbl set magic_stroke_limit = ? where id = ?");
        $sql->bind_param('is', $limit, $t);
        $sql->execute();
        $sql->close();
        $changed = true;
    }
    if ($changed) bump_magic_rev($link, $t);
    return $changed;
}

/*
 * After a change of the team's deck or control cards (store_team_deck(), team row locked): items in a bucket that is
 * no longer in the deck go back to the edge, without a stroke. magic_rev + 1 if any did. Missing schema: nothing.
 */
function magic_sweep_deck_locked(mysqli $link, string $t, array $deck): void
{
    try {
        $keep = array_values(array_unique(array_merge($deck['cards'], $deck['controls'])));
        $rows = [];
        $sql = $link->prepare("select item_id, bucket_key from pok_magic_places_tbl where team_id = ? and bucket_key is not null");
        $sql->bind_param('s', $t);
        $sql->execute();
        foreach ($sql->get_result()->fetch_all(MYSQLI_ASSOC) as $row) {
            if (!in_array((string)$row['bucket_key'], $keep, true)) $rows[] = (int)$row['item_id'];
        }
        $sql->close();
        if ($rows === []) return;
        $sql = $link->prepare("update pok_magic_places_tbl set bucket_key = null where team_id = ? and item_id = ?");
        foreach ($rows as $id) {
            $sql->bind_param('si', $t, $id);
            $sql->execute();
        }
        $sql->close();
        bump_magic_rev($link, $t);
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
    }
}

/* the place of a deleted item goes with it (delete_topic_item()); missing schema: nothing */
function magic_delete_place(mysqli $link, string $t, int $id): void
{
    try {
        $sql = $link->prepare("delete from pok_magic_places_tbl where item_id = ? and team_id = ?");
        $sql->bind_param('is', $id, $t);
        $sql->execute();
        $sql->close();
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
    }
}

/* "Delete my data" (core_user_delete()): no hold keeps the UID; missing schema: nothing */
function magic_forget_user(mysqli $link, string $uid): void
{
    try {
        $sql = $link->prepare("update pok_magic_places_tbl set held_by = null, held_until = null where held_by = ?");
        $sql->bind_param('s', $uid);
        $sql->execute();
        $sql->close();
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
    }
}

/*
 * Runs a magic core function for an api/magic_*.php endpoint: errors as {error: <code>} with the status of the
 * ApiError (403 with an empty body, like require_member()); deadlock/lock wait after the retries 503.
 */
function magic_core_call(callable $core): array
{
    try {
        return $core();
    } catch (ApiError $e) {
        if ($e->status === 403) {
            http_response_code(403);
            exit;
        }
        topic_fail(null, $e->status, $e->error, $e->param === null ? [] : ['param' => $e->param]);
    } catch (mysqli_sql_exception $e) {
        if (is_missing_schema_error($e)) topic_fail(null, 409, magic_unavailable($e)->error);
        if (!is_retryable_db_error($e)) throw $e;
        error_log('poker api: transaction given up after retries (' . $e->getCode() . '): ' . $e->getMessage());
        http_response_code(503);
        header('Retry-After: 1');
        exit;
    }
}
