<?php
/*
 * B-169: Magic Estimation (silent estimation). The values of the team's deck lie on the table as buckets, the open
 * topic items at the edge; everybody moves items into buckets at the same time. Schema: block "B-169 magic" in
 * db_schema_pok_inc.sql (pok_teams_tbl.game_mode/magic_stroke_limit/magic_rev, pok_magic_places_tbl).
 * Step 1: reading (magic_settings(), magic_state()). Step 3: the core of the game (grab, drop, release, the game mode
 * in the team settings) and the guards of the planning poker paths. New round model (Andreas 2026-12-02): every drop
 * writes the value into the item at once (it stays open), an item lies where its value is (magic_bucket_of()), "New
 * round" (core_magic_new_round()) resets strokes and needs-talk marks and optionally closes the clearly estimated
 * items. pok_teams_tbl.magic_last_result (block "B-169 magic results") is no longer used.
 * Core functions like api/lib_core_*.php: first parameter the connection, then the actor (['uid', 'team_id']); no
 * echo/exit/superglobals; errors as ApiError.
 * Lock order: the team row first (drop, new round, settings), then pok_magic_places_tbl. grab takes a shared lock of
 * the team row, then the row of its item; release locks only the row of its item. So they cannot deadlock.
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
 * {game_mode, magic_rev, stroke_limit, places: [{item_id, bucket, value, value_text, strokes, locked, rank, held,
 *  held_by_me, held_by}]}. New round model (Andreas 2026-12-02): every open item lies where its value is - bucket =
 * magic_bucket_of(): its chosen value if that is a value card of the deck, else the control bucket it was put on
 * (?, coffee), else null = the edge (backlog order; also an item whose value the deck does not know: the value stays
 * until it is moved). value = the item's chosen value (result_card_key with result_auto 0), null = none; value_text =
 * its text as on the card (also for a value of another set; the key if unknown). Needs api/lib_core_items.php. Listed are
 * the open items that are not plain edge items (bucket, value, strokes or a hold); every other open item lies at the
 * edge with 0 strokes. rank = 1.. order within the bucket (items that lay there from the start by backlog order
 * first, then in the order of the drops); null at the edge. locked = strokes reached the limit ("needs a talk").
 * held = somebody is moving it right now (hold not expired); held_by_me = that is $uid. held_by = mkey (string) of the
 * person moving it - only when the team is not in anonymous mode and it is not $uid; else null. Never a UID.
 * In planning poker mode places is empty. Missing schema: planning poker defaults / no places.
 */
function magic_state(mysqli $link, string $t, string $uid): array
{
    $settings = magic_settings($link, $t);
    $state = ['game_mode' => $settings['game_mode'], 'magic_rev' => $settings['magic_rev'],
              'stroke_limit' => $settings['stroke_limit'], 'places' => []];
    if ($settings['game_mode'] !== GAME_MODE_MAGIC) return $state;
    try {
        $state['places'] = magic_places($link, $t, $uid, magic_team_deck($link, $t), $settings);
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e; // half applied DDL: no places
    }
    return $state;
}

/* the places of magic_state() (see there); also core_board_get() (MCP get_board) with $uid of the actor */
function magic_places(mysqli $link, string $t, string $uid, ?array $deck, array $settings): array
{
    $limit = $settings['stroke_limit'];
    $anonymous = $settings['anonymous_mode'] === 1;
    $sql = $link->prepare("select i.id, i.position, if(i.result_auto = 0, i.result_card_key, null) as value
                                , m.bucket_key, ifnull(m.strokes, 0) as strokes, m.placed_time
                                , ifnull(m.held_by is not null and m.held_until > current_timestamp(3), 0) as held
                                , ifnull(m.held_by = ?, 0) as mine, p.mkey
                             from pok_topic_items_tbl i
                             left join pok_magic_places_tbl m on m.item_id = i.id and m.team_id = i.team_id
                             left join pok_players_tbl p on p.team_id = i.team_id and p.id = m.held_by
                            where i.team_id = ? and i.status = 'open'
                            order by i.position, i.id");
    $sql->bind_param('ss', $uid, $t);
    $sql->execute();
    $rows = $sql->get_result()->fetch_all(MYSQLI_ASSOC);
    $sql->close();

    // Andreas 2026-12-02: the text of each value, also of a value the deck does not know (a muted tag at the edge)
    $values = array_values(array_unique(array_filter(array_column($rows, 'value'), fn($v) => $v !== null)));
    $texts = $values === [] ? [] : item_card_texts($link, $t, array_map('strval', $values), card_catalog());
    $places = [];
    foreach ($rows as $row) {
        $value = $row['value'] === null ? null : (string)$row['value'];
        $bucket = magic_bucket_of($value, $row['bucket_key'] === null ? null : (string)$row['bucket_key'], $deck);
        $strokes = (int)$row['strokes'];
        $held = (int)$row['held'] === 1;
        if ($bucket === null && $value === null && $strokes === 0 && !$held) continue; // a plain edge item
        $mine = $held && $uid !== '' && (int)$row['mine'] === 1;
        // dropped into this bucket (the place row says so): after the items that lay there from the start
        $dropped = $bucket !== null && $row['bucket_key'] === $bucket && $row['placed_time'] !== null;
        $places[] = [
            'item_id' => (int)$row['id'],
            'bucket' => $bucket,
            'value' => $value,
            'value_text' => $value === null ? null : ($texts[$value][0] ?? $value),
            'strokes' => $strokes,
            'locked' => magic_is_locked($strokes, $limit),
            'rank' => null,
            'held' => $held,
            'held_by_me' => $mine,
            // B-169 (like B-163): in anonymous mode nobody learns through the API who moves an item
            'held_by' => ($held && !$mine && !$anonymous && $row['mkey'] !== null) ? (string)$row['mkey'] : null,
            '_order' => [$dropped ? 1 : 0, $dropped ? (string)$row['placed_time'] : '', (int)$row['position'], (int)$row['id']],
        ];
    }
    $by_bucket = [];
    foreach ($places as $n => $place) if ($place['bucket'] !== null) $by_bucket[$place['bucket']][] = $n;
    foreach ($by_bucket as $list) {
        usort($list, fn($a, $b) => $places[$a]['_order'] <=> $places[$b]['_order']);
        foreach ($list as $rank => $n) $places[$n]['rank'] = $rank + 1;
    }
    foreach ($places as &$place) unset($place['_order']);
    unset($place);
    usort($places, fn($a, $b) => $a['item_id'] <=> $b['item_id']); // no hint at the order of the moves
    return $places;
}

/*
 * THE rule where an open item lies (new round model, Andreas 2026-12-02): its chosen value $value if that is a value
 * card of $deck; else, without a value, the control bucket of its place row ($row_bucket: ?, coffee - they carry no
 * value); else null = the edge. A value the deck does not know: the edge, the value stays on the item.
 */
function magic_bucket_of(?string $value, ?string $row_bucket, ?array $deck): ?string
{
    if ($deck === null) return null;
    if ($value !== null) return in_array($value, $deck['cards'], true) ? $value : null;
    return ($row_bucket !== null && in_array($row_bucket, $deck['controls'], true)) ? $row_bucket : null;
}

/* the team's deck as resolve_deck() gives it, read without a lock (magic_state(), get_board); null if unknown */
function magic_team_deck(mysqli $link, string $t): ?array
{
    $catalog = card_catalog();
    $sql = $link->prepare("select deck_id, deck_cards, deck_controls, deck_rev from pok_teams_tbl where id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $row = $sql->get_result()->fetch_assoc();
    $sql->close();
    if (!is_array($row) || $row['deck_id'] === null) return null; // not migrated yet: the board's first load does it
    return resolve_deck($row['deck_id'], $row['deck_cards'], $row['deck_controls'], (int)$row['deck_rev'], $catalog,
                        load_custom_sets($link, $t, $catalog));
}

/* ---------- step 3: the game ---------- */

const MAGIC_HOLD_SECONDS = 15;      // a grab holds the item this long; the board grabs again while dragging
const MAGIC_STROKE_LIMIT_MAX = 99;  // magic_stroke_limit: 1..99, null = no limit
const MAGIC_ROUND_TYPE = 'MAGIC_ROUND'; // B-169 step 7: pok_roundstats_tbl.type_code of a Magic "New round"

/* 409 wrong_game_mode: the action belongs to the other game (planning poker vs. magic estimation) */
function magic_wrong_mode(string $mode): ApiError
{
    return new ApiError(409, 'wrong_game_mode', null, $mode === GAME_MODE_MAGIC
        ? 'This board uses Magic Estimation. There are no cards to play – the team moves the items in the browser.'
        : 'This board plays Poker, not Magic Estimation.');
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
    $sql = $link->prepare("select id, ext_id, heading, status, position, if(result_auto = 0, result_card_key, null) as value
                             from pok_topic_items_tbl where id = ? and team_id = ?");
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
        /* Sina (B-169): mode and limit under a shared lock of the team row: a change of the mode or "New round"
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
 * active control cards), null = back to the edge. New round model (Andreas 2026-12-02): every drop writes the value
 * into the item at once, the item stays open - a value card: chosen result (result_card_key, result_auto 0, like a
 * card chosen in Planning Poker before "Next item"); the edge or a control card (?, coffee): no value
 * (result_card_key null, result_auto 1). A stroke whenever the bucket changes (magic_bucket_of() before and after,
 * also back to the edge); the first move from the edge is free. Reaching the stroke limit marks the item
 * needs_talk. Clears the hold; a hold of somebody else that has not expired -> 409 item_busy (the actor need not have
 * grabbed before). Errors: 409 wrong_game_mode, 400 invalid_param bucket, 404 item_not_found, 409 item_not_open,
 * 409 item_busy, 409 item_locked. Expired holds of the team are cleared on the way. Team row locked first.
 * magic_rev + 1 (topics_rev + 1 through the value), notifies the team after the commit.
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
        $item = magic_open_item_or_throw($link, $t, $id);
        magic_clear_expired_holds($link, $t);
        $place = magic_place_locked($link, $t, $id);
        if ($place['held'] && $place['held_by'] !== $uid) throw new ApiError(409, 'item_busy', null, 'Somebody is moving this item.');
        $limit = $settings['stroke_limit'];
        if (magic_is_locked($place['strokes'], $limit)) {
            throw new ApiError(409, 'item_locked', null, 'This item reached the stroke limit: it needs a talk.');
        }
        $from = magic_bucket_of($item['value'] === null ? null : (string)$item['value'], $place['bucket_key'], $team['deck']);
        $value = ($bucket !== null && in_array($bucket, $team['deck']['cards'], true)) ? $bucket : null;
        $to = magic_bucket_of($value, $bucket, $team['deck']);
        $moved = $to !== $from;
        $strokes = $place['strokes'] + (($moved && $from !== null) ? 1 : 0);
        $moved_flag = $moved ? 1 : 0;
        $sql = $link->prepare("update pok_magic_places_tbl
                                  set bucket_key = ?, strokes = ?
                                     ,placed_time = if(?, current_timestamp(3), placed_time)
                                     ,held_by = null, held_until = null
                                where item_id = ? and team_id = ?");
        $sql->bind_param('siiis', $bucket, $strokes, $moved_flag, $id, $t);
        $sql->execute();
        $sql->close();
        // the value at once, the item stays open (only "New round" with close finishes items)
        if ($value !== ($item['value'] === null ? null : (string)$item['value'])) {
            set_topic_item_result($link, $t, $id, $value, $value === null ? 1 : 0, $value === null ? null : 'magic');
        } elseif ($value !== null) {
            set_topic_item_estimated_by($link, $t, $id, 'magic'); // the same value, now from Magic Estimation
        }
        $locked = magic_is_locked($strokes, $limit);
        if ($locked) set_topic_item_needs_talk($link, $t, $id, 1);
        bump_magic_rev($link, $t);
        return ['strokes' => $strokes, 'locked' => $locked];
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
 * new_round (magic_new_round.php, the board's "New round", MCP round new_round), any member. New round model
 * (Andreas 2026-12-02): with $close the clearly estimated items - in a value bucket (magic_bucket_of()) and not
 * "needs a talk" (marked, or strokes at the limit) - are closed with their value like "Next item" in Planning Poker
 * (finish_topic_item(), chosen result); they leave the board. Always: strokes of all items 0 and every needs-talk mark
 * of the team's open items gone; the rest stays where it lies (value, control bucket). Timer like a new round
 * (auto-start "New round", B-130). No round statistics: Planning Poker writes them for rounds with cards, closing an
 * item writes none. Team row locked first. magic_rev + 1, notifies the team after the commit. 409 wrong_game_mode in
 * planning poker. Returns ['closed' => number of items closed].
 */
function core_magic_new_round(mysqli $link, array $actor, bool $close): array
{
    $t = (string)$actor['team_id'];
    $result = db_transaction($link, function () use ($link, $t, $close): array {
        $catalog = card_catalog();
        $team = lock_team_deck($link, $t, $catalog);
        if ($team === null) throw new ApiError(403, 'not_a_member');
        $settings = magic_settings($link, $t);
        if ($settings['game_mode'] !== GAME_MODE_MAGIC) throw magic_wrong_mode(GAME_MODE_POKER);
        $closed = 0;
        if ($close) {
            $sql = $link->prepare("select i.id, i.result_card_key as value, i.needs_talk, m.bucket_key, ifnull(m.strokes, 0) as strokes
                                     from pok_topic_items_tbl i
                                     left join pok_magic_places_tbl m on m.item_id = i.id and m.team_id = i.team_id
                                    where i.team_id = ? and i.status = 'open' and i.result_auto = 0
                                      and i.result_card_key is not null
                                    order by i.position, i.id");
            $sql->bind_param('s', $t);
            $sql->execute();
            $rows = $sql->get_result()->fetch_all(MYSQLI_ASSOC);
            $sql->close();
            $keys = array_values(array_unique(array_map(fn($r) => (string)$r['value'], $rows)));
            $infos = card_result_infos($link, $t, $keys, $catalog);
            foreach ($rows as $row) {
                $value = (string)$row['value'];
                if (magic_bucket_of($value, $row['bucket_key'], $team['deck']) === null) continue; // not on the scale
                if ((int)$row['needs_talk'] === 1 || magic_is_locked((int)$row['strokes'], $settings['stroke_limit'])) continue;
                if (!card_can_be_chosen($infos[$value] ?? null)) continue;
                finish_topic_item($link, $t, (int)$row['id'], $value, 0, 'magic'); // also drops its place and needs_talk
                $closed++;
            }
        }
        $sql = $link->prepare("update pok_magic_places_tbl set strokes = 0 where team_id = ? and strokes <> 0");
        $sql->bind_param('s', $t);
        $sql->execute();
        $sql->close();
        magic_clear_expired_holds($link, $t);
        clear_team_needs_talk($link, $t);
        bump_magic_rev($link, $t);
        magic_round_stat($link, $t); // B-169 step 7: before the timer restarts (the snapshot keeps the round's timer)
        restart_timer_for_auto_modes($link, $t, [TIMER_AUTO_NEW_ROUND]);
        return ['closed' => $closed];
    });
    notify_team($t);
    return $result;
}

/*
 * B-169 step 7: one row in pok_roundstats_tbl per Magic Estimation "New round" (type_code MAGIC_ROUND), filled like a
 * NEW_ROUND snapshot of start_new_round(): players (role PLAYER), timer, note, card set and deck, settings. No
 * pok_roundstat_details_tbl rows (no cards) and no topic item; the items it closed are the ones with estimated_by
 * 'magic' and this done_date. Every query of the statistics and jobs filters type_code = 'NEW_ROUND', so they are not
 * affected. Plain select, then insert with values (no insert ... select, see B-155); the caller holds the team row lock.
 * The round id (current_round_id(), B-163 card handles) moves on like with a Poker round - there are no cards in Magic.
 */
function magic_round_stat(mysqli $link, string $t): void
{
    $sql = $link->prepare("select t.timer_start_time, t.timer_pause_time, t.timer_visibility, t.topic, t.cardset_flags
                                , t.results_order, t.show_avg, t.anonymous_mode, t.deck_id, t.deck_cards, t.deck_controls
                                , (select count(1) from pok_players_tbl p where p.team_id = t.id and p.player_type = 'PLAYER') players_count
                             from pok_teams_tbl t where t.id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $r = $sql->get_result()->fetch_assoc();
    $sql->close();
    if (!is_array($r)) return;
    $type = MAGIC_ROUND_TYPE;
    $players = (int)$r['players_count'];
    $visibility = (int)$r['timer_visibility'];
    $show_avg = $r['show_avg'] === null ? null : (int)$r['show_avg'];
    $anonymous = $r['anonymous_mode'] === null ? null : (int)$r['anonymous_mode'];
    $sql = $link->prepare("insert into pok_roundstats_tbl(team_id, players_count, type_code, timer_start_time
                            , timer_pause_time, timer_visibility, topic, cardset_flags, results_order, show_avg
                            , anonymous_mode, deck_id, deck_cards, deck_controls)
                           values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    $sql->bind_param('sisssisssiisss', $t, $players, $type, $r['timer_start_time'], $r['timer_pause_time'], $visibility,
                     $r['topic'], $r['cardset_flags'], $r['results_order'], $show_avg, $anonymous, $r['deck_id'],
                     $r['deck_cards'], $r['deck_controls']);
    $sql->execute();
    $sql->close();
}

/*
 * The game settings of core_team_settings_patch() (lib_core_team.php), in its transaction with the team row locked:
 * $mode ('poker'|'magic', null = unchanged), $limit (array_key_exists: int 1..MAGIC_STROKE_LIMIT_MAX or null = no
 * limit). Any change of the mode is allowed (the values are in the items);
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
        // new round model (Andreas 2026-12-02): never refused - the values are in the items already; strokes and
        // control buckets go with the places
        if ($mode === GAME_MODE_MAGIC && team_has_cards_down($link, $t)) start_new_round($link, $t, true); // keeps a chosen value
        magic_clear_places($link, $t);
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
