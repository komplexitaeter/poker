<?php
/*
 * B-169: Magic Estimation (silent estimation). The values of the team's deck lie on the table as buckets, the open
 * topic items at the edge; everybody moves items into buckets at the same time. Schema: block "B-169 magic" in
 * db_schema_pok_inc.sql (pok_teams_tbl.game_mode/magic_stroke_limit/magic_rev, pok_magic_places_tbl).
 * Step 1: reading only - nothing sets game_mode to 'magic' yet, so every team plays planning poker as before.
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
              'stroke_limit' => $settings['stroke_limit'], 'places' => []];
    if ($settings['game_mode'] !== GAME_MODE_MAGIC) return $state;

    $limit = $settings['stroke_limit'];
    $anonymous = $settings['anonymous_mode'] === 1;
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
