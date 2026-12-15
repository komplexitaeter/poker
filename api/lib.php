<?php
require_once __DIR__ . '/lib_custom.php'; // B-98 S4: custom sets
require_once __DIR__ . '/lib_topics.php'; // B-52 S1: topic items
require_once __DIR__ . '/lib_magic.php'; // B-169: magic estimation
require_once __DIR__ . '/lib_teamcheck.php'; // B-180: Team-Check (content, unlock 3x3x3)
require_once __DIR__ . '/lib_tshape.php'; // B-176: T-shape summary of the API

/*
 * B-150: error of a core function (api/lib_core_*.php) or of the v1 router: HTTP status, stable error code (part of
 * the API contract, docs/api-v1-concept.md section 6), the parameter concerned (validation errors only) and an English
 * hint for people. The message never repeats the input. The router (api/v1/lib_v1.php) answers with it; old endpoints
 * that wrap a core function translate it into their own format.
 */
class ApiError extends Exception
{
    public function __construct(public readonly int $status, public readonly string $error,
                                public readonly ?string $param = null, string $message = '')
    {
        parent::__construct($message);
    }
}

/*
 * Connects with utf8mb4 (B-85), the character set of all text columns (B-12), so emojis in names and topics are
 * stored unchanged.
 */
function db_init() {
    $link = mysqli_init();
    mysqli_real_connect(
        $link,
        _MYSQL_HOST,
        _MYSQL_USER,
        _MYSQL_PWD,
        _MYSQL_DB,
        _MYSQL_PORT
    );
    $link->set_charset('utf8mb4');
    return $link;
}

/*
 * Reads a GET parameter as plain text: unchanged apart from trimming and the length limit,
 * '' if missing. Values are stored as entered and escaped on output (textContent in the
 * frontend, json_encode in the API) - never insert them into HTML or SQL directly.
 */
function get_text_param(string $name, int $max_length): string {
    return cut_text(trim((string)filter_input(INPUT_GET, $name)), $max_length);
}

/*
 * Reads an id-like GET parameter (B-88): the value only if it consists of 1 to $max_length characters
 * A-Z, a-z, 0-9, '_' or '-', otherwise ''. Player/user ids (SID) are 16 characters A-Z0-9 at most
 * (script.js), '-1' marks a deleted user. A manipulated id (emoji, HTML characters, too long) thus behaves
 * like an unknown id (before B-12 such a string made the utf8mb3 id columns fail with HTTP 500).
 */
function get_id_param(string $name, int $max_length = 16): string {
    $value = filter_input(INPUT_GET, $name);
    return is_string($value) && preg_match('/^[A-Za-z0-9_-]{1,' . $max_length . '}$/D', $value) ? $value : '';
}

/*
 * Cuts a UTF-8 string after $max_length characters (not bytes, so umlauts are never split
 * and the limit matches the varchar length). Invalid UTF-8 results in ''. Works without mbstring.
 */
function cut_text(string $value, int $max_length): string {
    return preg_match('/^.{0,' . $max_length . '}/us', $value, $match) ? $match[0] : '';
}

/*
 * B-152: JSON and event-stream answers are never stored by any cache (no-store, private) and vary by X-Poker-User:
 * once the UID travels only in the header, dao.php?t=... has the same URL for everybody in a team but contains the
 * own UID-bound state, so a shared cache (e.g. a corporate TLS proxy) must never keep or reuse it. Nothing relies on
 * caching these answers (every board load and pull fetches them anew).
 */
function set_header($content_type) {
    $private = false;
    if ($content_type=='json') {
        header('Content-Type: application/json; charset=utf-8');
        $private = true;
    }
    else if ($content_type=='event-stream') {
        header("Content-Type: text/event-stream; charset=utf-8");
        $private = true;
    }
    else if ($content_type=='svg') {
        header('Content-type: image/svg+xml');
    }
    header('Pragma-directive: no-cache');
    header('Cache-directive: no-cache');
    if ($private) {
        header('Cache-Control: no-store, private');
        header('Vary: X-Poker-User');
    } else {
        header('Cache-control: no-cache');
    }
    header('Pragma: no-cache');
    header('Expires: 0');
}

function validate_team($t, $link) {

    $is_valid = false;

    $sql = $link->prepare("SELECT count(1) cnt FROM pok_teams_tbl WHERE id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();

    if ($result = $sql->get_result()) {
        $obj = $result->fetch_object();
        $is_valid = ($obj->cnt == 1);
        $result->close();
    }
    $sql->close();

    return $is_valid;
}

/*
 * Validates the team id and aborts with HTTP 403 (empty body) when it is invalid.
 * Use this in team-bound writing endpoints instead of `validate_team(...) or exit;`
 * so an invalid team id returns a clear 403 rather than an empty 200.
 */
function require_team($t, $link) {
    if (!validate_team($t, $link)) {
        http_response_code(403);
        exit;
    }
}

/*
 * Rejects any request that is not a POST with HTTP 405 (empty body). Writing endpoints
 * call this right after the requires so that state changes can no longer be triggered by a
 * plain GET (B-11). Parameters stay in the URL query, so the endpoints keep reading them via
 * INPUT_GET / $_GET; only the HTTP method is constrained.
 */
function require_post() {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
        http_response_code(405);
        exit;
    }
}

/*
 * B-152: the user id (UID, localStorage.SID in the browser) is the secret of a person. Valid: 10 to 16 characters
 * A-Z, a-z, 0-9, '_' or '-' (new UIDs from new_uid(): 16 characters Base32; older ones from the browser: about 16
 * characters A-Z0-9). The minimum length keeps empty, '-1' (deleted user) and guessable short ids out.
 */
const UID_PATTERN = '/^[A-Za-z0-9_-]{10,16}$/D';

/*
 * B-152: reads the UID of the request. Sources in this order, the first one that is present decides (an invalid value
 * there gives '', no fallback to the next source):
 *   1. header X-Poker-User (the transport from FE-1 on, for GET and POST),
 *   2. form body field 'uid' (POST, application/x-www-form-urlencoded or multipart; BE-1 only, transitional),
 *   3. URL parameter $url_param (today's clients: 'id'; BE-1 only, transitional - BE-2 drops 2. and 3.).
 * A source with an empty value counts as absent: an empty header ("X-Poker-User:") falls through to the body and the
 * URL in BE-1 (in BE-2, with the header as the only source, it simply gives '').
 * Returns the UID or '' (missing or invalid). Never echo it for another person; responses only contain the own UID.
 */
function get_uid(string $url_param = 'id'): string {
    $sources = array(
        $_SERVER['HTTP_X_POKER_USER'] ?? null,
        filter_input(INPUT_POST, 'uid'),
        filter_input(INPUT_GET, $url_param),
    );
    foreach ($sources as $value) {
        if (!is_string($value) || $value === '') continue;
        return preg_match(UID_PATTERN, $value) ? $value : '';
    }
    return '';
}

/*
 * B-152: a new UID, 80 bits from random_bytes() as 16 characters Base32 (RFC 4648 alphabet A-Z2-7, no padding), so it
 * fits varchar(16) and UID_PATTERN. Not stored anywhere (api/uid.php hands it out, the board registers it on joining).
 */
function new_uid(): string {
    return random_base32_80();
}

/* 80 bits from random_bytes() as 16 characters Base32 (RFC 4648 alphabet, upper case); B-152 new_uid(), B-156 team ids */
function random_base32_80(): string {
    return random_base32(10);
}

/* $bytes from random_bytes() as Base32 (RFC 4648 alphabet, upper case, no padding); $bytes a multiple of 5, so every
   character carries 5 bits: 10 bytes -> 16 characters (UID, team id), 20 bytes -> 32 characters (B-150 API key) */
function random_base32(int $bytes): string {
    $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    $bits = '';
    foreach (str_split(random_bytes($bytes)) as $byte) {
        $bits .= str_pad(decbin(ord($byte)), 8, '0', STR_PAD_LEFT);
    }
    $out = '';
    foreach (str_split($bits, 5) as $chunk) {
        $out .= $alphabet[bindec($chunk)];
    }
    return $out;
}

/*
 * B-152: the UID must be registered in the team: a row in pok_players_tbl for (team_id, id), whatever the player_type
 * (PLAYER, OBSERVER or REMOVED - removed means only taken off the board, still registered; Andreas 2026-11-26).
 * With $to_play_card (setc.php) only a PLAYER passes: observers and removed persons must not play a card.
 * Otherwise HTTP 403 (empty body) and exit - call it right after require_team(), before any write and before
 * notify_team(). Returns the player_type of the UID.
 * BE-1: defined, but not called by any endpoint yet (no behaviour change for old clients); BE-2 switches it on.
 */
function require_member($link, string $t, string $uid, bool $to_play_card = false): string {
    $type = null;
    if ($uid !== '' && $t !== '') {
        $sql = $link->prepare("select player_type from pok_players_tbl where team_id = ? and id = ?");
        $sql->bind_param('ss', $t, $uid);
        $sql->execute();
        $row = $sql->get_result()->fetch_row();
        $sql->close();
        if ($row !== null) $type = (string)$row[0];
    }
    if ($type === null || ($to_play_card && $type !== 'PLAYER')) {
        http_response_code(403);
        exit;
    }
    return $type;
}

/*
 * Registers the new person $uid in team $t (name.php for a new UID, B-150 team_create/team_join): a row in
 * pok_players_tbl with $name and $player_type ('PLAYER' or 'OBSERVER'), then the user row (settings, first-seen date
 * for stats.php; idempotent, dao.php never creates it). B-102: joining while every PLAYER of the team has a card down
 * (cards revealed; a team without players counts as not ready) gives the system card LATE_CARD_KEY instead of break01,
 * for players and observers alike (Andreas 2026-10-31). An observer keeps it when becoming a player later (name.php
 * keeps a card already down). Cards of observers never count: getDao(), the round snapshot and stats only look at
 * PLAYER rows. The caller checked the team and that $uid is not registered there yet (else: duplicate key, 1062).
 */
function insert_new_player($link, string $t, string $uid, string $name, string $player_type): void {
    $sql = $link->prepare("SELECT if (count(1) = sum(if(p.card_key is not null,1,0)), 1, 0) all_players_ready
                                  FROM pok_players_tbl p
                                 WHERE p.team_id = ?
                                   AND p.player_type = 'PLAYER'");
    $sql->bind_param('s', $t);
    $sql->execute();
    $all_players_ready = (int)$sql->get_result()->fetch_object()->all_players_ready;
    $sql->close();

    $card_key = $all_players_ready === 0 ? null : LATE_CARD_KEY;
    $sql = $link->prepare("INSERT INTO pok_players_tbl (id, team_id, name, card_key, player_type) VALUES (?, ?, ?, ?, ?)");
    $sql->bind_param('sssss', $uid, $t, $name, $card_key, $player_type);
    $sql->execute();
    $sql->close();

    // B-150: keys left from an earlier row of this UID in this team (e.g. removed by the 2-month clean-up) must not
    // come back to life with the new row (lock order players -> keys)
    delete_api_keys_of($link, $uid, $t);
    ensure_user_row($link, $uid);
}

/* B-150: the API keys of $uid in team $t. Before the B-150 DDL ran (table missing) there is nothing to delete. */
function delete_api_keys_of($link, string $uid, string $t): void {
    try {
        $sql = $link->prepare("delete from pok_api_keys_tbl where user_id = ? and team_id = ?");
        $sql->bind_param('ss', $uid, $t);
        $sql->execute();
        $sql->close();
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
    }
}

/* B-150: the API keys of team $t whose person row is gone (start_new_round() clean-up). Table missing: nothing to do. */
function delete_orphan_api_keys($link, string $t): void {
    try {
        $sql = $link->prepare("delete k from pok_api_keys_tbl k
                                where k.team_id = ?
                                  and not exists (select 1 from pok_players_tbl p
                                                   where p.id = k.user_id and p.team_id = k.team_id)");
        $sql->bind_param('s', $t);
        $sql->execute();
        $sql->close();
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
    }
}

/* The user row of $uid (settings, first-seen date for stats.php), created on joining, not by dao.php (which only reads
   it, so a request in flight after "Delete my data" cannot bring a deleted UID back). Idempotent like update_user.php. */
function ensure_user_row($link, string $uid): void {
    $sql = $link->prepare("INSERT INTO pok_user_tbl(id) values(?) ON DUPLICATE KEY UPDATE id=id");
    $sql->bind_param('s', $uid);
    $sql->execute();
    $sql->close();
}

/*
 * B-81: tells poker-msg that the board of $team_id changed; poker-msg then sends "pull" to every board of that team
 * (including the writer). One UDP datagram "pull:<team_id>" to 127.0.0.1, port _POKER_MSG_NOTIFY_PORT (config.php,
 * default 8444). Fire and forget: no answer, no delivery guarantee, never blocks, never fails the request and never
 * writes a PHP warning (if poker-msg is not running, the datagram is simply lost).
 *
 * Every writing endpoint with an effect on the board calls this at the end, after the team check and the successful
 * write (not on 400/403/early exit). dao.php must NEVER call it: pull -> dao.php -> notify -> pull would loop forever.
 */
function notify_team(string $team_id): void {
    if ($team_id === '') return;
    $port = defined('_POKER_MSG_NOTIFY_PORT') ? (int)constant('_POKER_MSG_NOTIFY_PORT') : 8444;
    try {
        $sock = @stream_socket_client('udp://127.0.0.1:' . $port, $errno, $errstr, 0.05);
        if ($sock === false) return;
        @stream_set_blocking($sock, false);
        @fwrite($sock, 'pull:' . $team_id);
        @fclose($sock);
    } catch (\Throwable $e) {
        // never let the notification break a successful write
    }
}

/* B-81: notify_team() for several teams, each team once (e.g. delete_user.php: all teams of the user). */
function notify_teams(array $team_ids): void {
    foreach (array_unique(array_map('strval', $team_ids)) as $team_id) {
        notify_team($team_id);
    }
}

/*
 * B-102: system card "joined in". api/name.php sets it instead of the former automatic coffee cup (break01) when a
 * player joins (or an observer becomes a player) while the cards are revealed, i.e. every PLAYER of the team has a
 * card down. It keeps the round revealed (counts as "has a card down", ready_players_count) but is NO vote: it is in
 * no set/deck, cannot be picked (setc.php answers 400), does not count for the celebration (needs_celebration) and
 * must be left out of histogram, spread, average and tips in the frontend. dao.php delivers it as display_card_key
 * 'late001' once the cards are revealed; sort_players_by_sequence() puts it last (unknown to the card files).
 * The round snapshot (pok_roundstat_details_tbl) stores it as its own key, so break01 statistics stay clean.
 * Frontend (Fred): key 'late001', symbol 's-late' (Delia), label "joined in", also in anonymous mode.
 */
const LATE_CARD_KEY = 'late001';

/*
 * B-106: the shruggie ("can't say – and that's ok") is a control card, but no objection: like LATE_CARD_KEY it neither
 * breaks nor makes a consensus for needs_celebration (the others still need at least two matching cards), the same
 * rule as the "Everyone agrees" tip in the frontend.
 */
const SHRUG_CARD_KEY = 'shrug01';

/*
 * Maps a stored pok_teams_tbl.results_order to the values the app still knows (B-42): NAME or SEQUENCE.
 * Legacy CHOOSE:* values (the removed in-game choice; live data only ever had CHOOSE:SEQUENCE) and anything
 * unexpected become SEQUENCE, the default for new teams.
 */
function normalize_results_order($results_order) {
    return $results_order === 'NAME' ? 'NAME' : 'SEQUENCE';
}

/*
 * Sorts revealed players by their card (sort_order of cards.json and card_catalog.json), players with the same card
 * keep their order (by name). B-98 S4: custom cards ($custom_rank, custom_card_rank()) come first, by their position
 * in the set (not by value). Players with a card key unknown to all of them are never dropped: they come last, in their
 * incoming order.
 * B-163: $ties_by_mkey - players with the same card are ordered by their mkey (in anonymous mode after the reveal the
 * random card handle, anon_card_handles()), not by name: else the position within a group of equal cards (and with it
 * the original card of B-104 or the reactions on it) would follow the alphabet of the names.
 */
function sort_players_by_sequence(array $players, array $custom_rank = array(), bool $ties_by_mkey = false): array
{
    $rank = card_rank();
    $order = function ($key) use ($rank, $custom_rank): array {
        if (isset($custom_rank[$key])) return [0, $custom_rank[$key]];
        if (isset($rank[$key])) return [1, $rank[$key]];
        return [2, 0];
    };
    usort($players, function ($a, $b) use ($order, $ties_by_mkey) {
        return $order((string)$a->display_card_key) <=> $order((string)$b->display_card_key)
            ?: ($ties_by_mkey ? strcmp((string)$a->mkey, (string)$b->mkey) : 0);
    });
    return $players;
}

/* B-163: card handles in anonymous mode after the reveal. Above the largest possible mkey (pok_players_tbl.mkey is a
   signed int, at most 2147483647), so a handle never equals a real mkey; at most 10 digits (poker-msg parseReact). */
const ANON_HANDLE_BASE = 3000000000;
const ANON_HANDLE_SPAN = 1000000000;

/*
 * B-163: id of the running round of team $t for anon_card_handles(): the newest round snapshot (start_new_round()
 * writes one for every new or restarted round, also via update_deck.php), 0 before the first one. Read only.
 */
function current_round_id(mysqli $link, string $t): int
{
    $sql = $link->prepare("select ifnull(max(id), 0) as round_id from pok_roundstats_tbl where team_id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $row = $sql->get_result()->fetch_assoc();
    return is_array($row) ? (int)$row['round_id'] : 0;
}

/*
 * B-163: in anonymous mode after the reveal every card gets a handle instead of the mkey (getDao()), so nobody can
 * link a revealed card to the person seen with that mkey before the reveal (DevTools reach). Player id (UID) =>
 * handle (string of digits). The same for every viewer and stable within a round (late joiners, changed cards and
 * reloads keep it), new in every round, independent of mkey, name and order of joining: a hash of team, round and
 * UID. The UID is the secret of the person (80 bit, B-152), so nobody can compute the handle of somebody else; the
 * hash keeps 30 bits of it, nothing that leads back to the UID. Collisions (practically never) move on to the next
 * free value, in the order of the full hashes, so all viewers get the same result.
 */
function anon_card_handles(array $ids, string $t, int $round): array
{
    $hashes = array();
    foreach ($ids as $id) $hashes[(string)$id] = hash('sha256', "B-163\n" . $t . "\n" . $round . "\n" . $id, true);
    uasort($hashes, 'strcmp');
    $taken = array();
    $handles = array();
    foreach ($hashes as $id => $hash) {
        $value = unpack('N', $hash)[1] % ANON_HANDLE_SPAN;
        while (isset($taken[$value])) $value = ($value + 1) % ANON_HANDLE_SPAN;
        $taken[$value] = true;
        $handles[(string)$id] = (string)(ANON_HANDLE_BASE + $value);
    }
    return $handles;
}

/* B-163: id of the running round if team $t is in anonymous mode with every player's card revealed (as getDao()),
   else null. Callers that change seats hold the lock on the team row. */
function anon_revealed_round(mysqli $link, string $t): ?int
{
    $sql = $link->prepare("select anonymous_mode from pok_teams_tbl where id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $team = $sql->get_result()->fetch_row();
    $sql->close();
    if ($team === null || (int)$team[0] !== 1) return null;
    $sql = $link->prepare("select count(1), count(card_key) from pok_players_tbl where team_id = ? and player_type = 'PLAYER'");
    $sql->bind_param('s', $t);
    $sql->execute();
    [$players, $cards] = $sql->get_result()->fetch_row();
    $sql->close();
    return ((int)$players > 0 && (int)$players === (int)$cards) ? current_round_id($link, $t) : null;
}

/*
 * B-163: player $id of team $t is about to leave the PLAYER role (observer, leave, own trash can). In anonymous mode
 * after the reveal his card stays on the table until the next round (pok_players_tbl.anon_kept_round = the round;
 * getDao() shows it masked with the same handle, the distribution keeps it), else it would go away just when the
 * person shows up among the observers. Returns true if kept (the caller must not clear card_key then); false outside
 * that state, without a card, or without the column (code deployed before the schema: the card goes as before).
 */
function keep_anon_card(mysqli $link, string $t, string $id): bool
{
    $round = anon_revealed_round($link, $t);
    if ($round === null) return false;
    $sql = $link->prepare("select count(1) from pok_players_tbl
                            where id = ? and team_id = ? and player_type = 'PLAYER' and card_key is not null");
    $sql->bind_param('ss', $id, $t);
    $sql->execute();
    $has_card = (int)$sql->get_result()->fetch_row()[0] > 0;
    $sql->close();
    if (!$has_card) return false;
    try {
        $sql = $link->prepare("update pok_players_tbl set anon_kept_round = ? where id = ? and team_id = ?");
        $sql->bind_param('iss', $round, $id, $t);
        $sql->execute();
        $sql->close();
        return true;
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
        error_log('poker: anonymous card not kept (column anon_kept_round missing): ' . $e->getMessage());
        return false;
    }
}

/* B-163: card keys that stay on the table in the anonymous round $round (default: the running one) although their
   owner left the PLAYER role (keep_anon_card()). [] outside anonymous mode or without the column. */
function anon_kept_cards(mysqli $link, string $t, ?int $round = null): array
{
    $sql = $link->prepare("select anonymous_mode from pok_teams_tbl where id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $team = $sql->get_result()->fetch_row();
    $sql->close();
    if ($team === null || (int)$team[0] !== 1) return array();
    $round ??= current_round_id($link, $t);
    try {
        $sql = $link->prepare("select card_key from pok_players_tbl
                                where team_id = ? and player_type <> 'PLAYER' and card_key is not null and anon_kept_round = ?");
        $sql->bind_param('si', $t, $round);
        $sql->execute();
        $keys = array_map(fn($row) => (string)$row[0], $sql->get_result()->fetch_all());
        $sql->close();
        return $keys;
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
        return array();
    }
}

/* card_key => position when all known cards are ordered by sort_order (ties: cards.json first, then file order) */
function card_rank(): array
{
    static $rank = null;
    if ($rank !== null) return $rank;

    $cards = array();
    $v1 = json_decode((string)file_get_contents(dirname(__DIR__) . '/cards.json'), true);
    foreach ($v1['cards'] ?? array() as $card) $cards[] = $card;
    $catalog = card_catalog();
    foreach ($catalog['groups'] as $group)
        foreach ($group['cards'] as $card) $cards[] = $card;
    foreach ($catalog['controls'] as $card) $cards[] = $card;

    $i = 0;
    foreach ($cards as &$card) $card['pos'] = $i++;
    unset($card);
    usort($cards, function ($a, $b) {
        return [$a['sort_order'], $a['pos']] <=> [$b['sort_order'], $b['pos']];
    });

    $rank = array();
    foreach ($cards as $card)
        if (!isset($rank[$card['card_key']])) $rank[$card['card_key']] = count($rank);
    return $rank;
}

/*
 * B-98: card catalog v2 (card_catalog.json): set groups with variants, their cards and the control cards. Read once
 * per request. legacy_index is the position of a card in the old cardset_flags (cards.json v1).
 * A missing, broken or half deployed file yields empty groups/controls and default_deck = null (an unknown default
 * deck counts as missing); callers must then neither migrate nor store a deck (see getDao()).
 * Statistics by card value must use numeric_value (or legacy_index for old rounds) from R3 on, not card_key: the same
 * value has its own card_key in several groups (e.g. five001 in Fibonacci vs. num5 in Numbers).
 */
function card_catalog(): array
{
    static $catalog = null;
    if ($catalog === null) {
        $raw = @file_get_contents(dirname(__DIR__) . '/card_catalog.json');
        $catalog = is_string($raw) ? json_decode($raw, true) : null;
        if (!is_array($catalog)) $catalog = array();
        foreach (array('groups', 'controls') as $key)
            if (!isset($catalog[$key]) || !is_array($catalog[$key])) $catalog[$key] = array();
        foreach ($catalog['groups'] as $i => $group) {
            if (!isset($group['cards']) || !is_array($group['cards'])) $catalog['groups'][$i]['cards'] = array();
            if (!isset($group['variants']) || !is_array($group['variants'])) $catalog['groups'][$i]['variants'] = array();
        }
        $default = $catalog['default_deck'] ?? null;
        if (!is_string($default) || !isset(catalog_variants($catalog)[$default])) $catalog['default_deck'] = null;
    }
    return $catalog;
}

/* B-98: variant id => array('group' => group, 'variant' => variant) */
function catalog_variants(array $catalog): array
{
    $variants = array();
    foreach ($catalog['groups'] as $group)
        foreach ($group['variants'] as $variant)
            $variants[$variant['id']] = array('group' => $group, 'variant' => $variant);
    return $variants;
}

/*
 * B-98: derives the deck of a team from its old cardset_flags (lazy migration in getDao()). Returns the values for
 * pok_teams_tbl.deck_id, deck_cards (null = all cards of the variant) and deck_controls (comma list, '' = none).
 * - Control card bits (☕ ? ! ✋) are taken over as they are (existing teams keep their choice), except ✋ (veto) for
 *   teams that end up in J.U.D.G.E. with "6 veto" (jdg6): that card covers it (Andreas, 2026-10-31).
 * - The other cards equal a variant exactly -> that variant.
 * - Otherwise they are a subset of a group (first group in catalog order, so Fibonacci wins over Numbers) -> the
 *   first variant containing all of them (else the one sharing the most cards) with these cards switched on.
 * - Otherwise (no card at all, e.g. needs_setup) -> the default deck with all of its cards.
 * - B-98 S4: mixed groups -> also the default deck, plus 'mixed' = the catalog entries of the old cards in the old
 *   deck order (sort_order); the callers turn them into a custom set of the team (migrate_mixed_deck()).
 *   An old card is taken from the first group that has its legacy_index (Fibonacci before Numbers).
 * Bits at positions without a card (or beyond the string, old teams have shorter strings) count as off. Cards without
 * legacy_index (added after cards.json v1, e.g. 60, 89, the Mood faces, shruggie) are never derived from the flags.
 */
function deck_from_cardset_flags(?string $flags, array $catalog): array
{
    $flags = (string)$flags;
    $is_on = function (int $index) use ($flags): bool {
        return isset($flags[$index]) && $flags[$index] === '1';
    };

    $controls = array();
    $control_indexes = array();
    foreach ($catalog['controls'] as $control) {
        if (!isset($control['legacy_index'])) continue; // B-106: control cards added later (shrug01) are not in the flags
        $control_indexes[(int)$control['legacy_index']] = true;
        if ($is_on((int)$control['legacy_index'])) $controls[] = $control['card_key'];
    }

    $selected = array();
    foreach ($catalog['groups'] as $group)
        foreach ($group['cards'] as $card)
            if (isset($card['legacy_index']) && $is_on((int)$card['legacy_index'])) $selected[(int)$card['legacy_index']] = true;
    $selected = array_keys(array_diff_key($selected, $control_indexes));
    sort($selected);

    $result = array('deck_id' => (string)$catalog['default_deck'], 'deck_cards' => null,
                    'deck_controls' => implode(',', $controls));
    if (count($selected) === 0) return $result;

    foreach ($catalog['groups'] as $group) {
        $index_of = array_column($group['cards'], 'legacy_index', 'card_key');
        foreach ($group['variants'] as $variant) {
            // a variant with a card that has no legacy_index can never equal old flags
            if (count(array_diff($variant['cards'], array_keys($index_of))) > 0) continue;
            $indexes = array_map(function ($key) use ($index_of) { return $index_of[$key]; }, $variant['cards']);
            sort($indexes);
            if ($indexes === $selected) {
                $result['deck_id'] = $variant['id'];
                return drop_veto_for_judge($result, $group['id'], $variant['cards']);
            }
        }
    }

    foreach ($catalog['groups'] as $group) {
        // only cards that exist in the old bitmask (60, 89 have no legacy_index; array_column would number them itself)
        $legacy_cards = array_filter($group['cards'], fn($card) => isset($card['legacy_index']));
        $key_of = array_column($legacy_cards, 'card_key', 'legacy_index');
        if (count(array_diff($selected, array_keys($key_of))) > 0) continue;

        $keys = array();
        foreach ($group['cards'] as $card)
            if (isset($card['legacy_index']) && in_array((int)$card['legacy_index'], $selected, true)) $keys[] = $card['card_key'];

        $best = null;
        $best_common = -1;
        foreach ($group['variants'] as $variant) {
            $common = count(array_intersect($keys, $variant['cards']));
            if ($common === count($keys)) { $best = $variant; break; }
            if ($common > $best_common) { $best = $variant; $best_common = $common; }
        }
        $result['deck_id'] = $best['id'];
        $result['deck_cards'] = implode(',', $keys);
        return drop_veto_for_judge($result, $group['id'], $keys);
    }

    $mixed = array();
    foreach ($selected as $index) {
        foreach ($catalog['groups'] as $group) {
            foreach ($group['cards'] as $card) {
                if (isset($card['legacy_index']) && (int)$card['legacy_index'] === $index) {
                    $mixed[] = $card;
                    continue 3;
                }
            }
        }
    }
    usort($mixed, function ($a, $b) {
        return [(int)($a['sort_order'] ?? 0), (int)$a['legacy_index']] <=> [(int)($b['sort_order'] ?? 0), (int)$b['legacy_index']];
    });
    $result['mixed'] = $mixed;
    return $result;
}

/* B-98: a team migrated to J.U.D.G.E. including "6 veto" (jdg6) does not get the ✋ control card as well. */
function drop_veto_for_judge(array $result, string $group_id, array $card_keys): array
{
    if ($group_id !== 'judge' || !in_array('jdg6', $card_keys, true)) return $result;
    $controls = array_filter(explode(',', $result['deck_controls']), function ($key) {
        return $key !== '' && $key !== 'veto';
    });
    $result['deck_controls'] = implode(',', $controls);
    return $result;
}

/*
 * B-98: the deck of a team as delivered by dao.php:
 * {id: variant id, group: group id, cards: [active card keys in deck order], controls: [active control card keys], rev}
 * Card data (value, heading, description, numeric value) comes from card_catalog.json. Unknown ids and keys (e.g. after
 * a catalog change) fall back to the default deck and are ignored; at least one card always stays on.
 * B-98 S4: a custom set (deck id 'c-<set id>', $custom_sets from load_custom_sets()) gives
 * {id: 'c-<set id>', group: 'custom', set_id, cards: [keys of its active cards in position order], controls, rev}.
 * B-98 (cards on/off): deck_cards of a custom set is the switched-on part of its cards (custom_deck_selection()).
 * A deleted, unknown or empty set falls back to the default deck.
 */
function resolve_deck(?string $deck_id, ?string $deck_cards, ?string $deck_controls, int $deck_rev, array $catalog,
                      array $custom_sets = array()): array
{
    $controls = array();
    $wanted = array_flip(explode(',', (string)$deck_controls));
    foreach ($catalog['controls'] as $control)
        if (isset($wanted[$control['card_key']])) $controls[] = $control['card_key'];

    $set_id = custom_set_id_of($deck_id);
    if ($set_id !== null && isset($custom_sets[$set_id]) && count($custom_sets[$set_id]['cards']) > 0) {
        return array('id' => $deck_id, 'group' => CUSTOM_DECK_GROUP, 'set_id' => $set_id,
                     'cards' => custom_deck_selection($custom_sets[$set_id]['cards'], $deck_cards),
                     'controls' => $controls, 'rev' => $deck_rev);
    }

    $variants = catalog_variants($catalog);
    $entry = $variants[(string)$deck_id] ?? $variants[$catalog['default_deck']] ?? null;
    if ($entry === null) return array('id' => null, 'group' => null, 'cards' => array(), 'controls' => array(), 'rev' => $deck_rev);

    $cards = $entry['variant']['cards'];
    if ($deck_cards !== null && $deck_cards !== '' && $entry['variant']['id'] === $deck_id) {
        $wanted = array_flip(explode(',', $deck_cards));
        $subset = array();
        foreach ($entry['group']['cards'] as $card)
            if (isset($wanted[$card['card_key']])) $subset[] = $card['card_key'];
        if (count($subset) > 0) $cards = $subset;
    }

    return array('id' => $entry['variant']['id'], 'group' => $entry['group']['id'], 'cards' => $cards,
                 'controls' => $controls, 'rev' => $deck_rev);
}

/*
 * B-98 S2: the old bitmask (cardset_flags, cards.json v1) for a resolved deck, so boards and the old deck menu that
 * still read cardset_flags show the same deck (until R3 S5). Cards without legacy_index (new cards, custom cards) are
 * left out. J.U.D.G.E./Delegation cards map to the old number cards at the same positions.
 * Known gap until boards reload (F5): an old board shows these decks as the old number cards. (The old deck menu
 * update_cardset.php is gone since B-152.)
 */
function deck_to_cardset_flags(array $deck, array $catalog): string
{
    $index_of = array();
    foreach ($catalog['groups'] as $group)
        foreach ($group['cards'] as $card)
            if (($deck['group'] ?? null) === $group['id'] && isset($card['legacy_index']))
                $index_of[$card['card_key']] = (int)$card['legacy_index'];
    foreach ($catalog['controls'] as $control)
        if (isset($control['legacy_index'])) $index_of[$control['card_key']] = (int)$control['legacy_index'];

    $length = count($index_of) > 0 ? max(46, max($index_of) + 1) : 46;
    $flags = str_repeat('0', $length);
    foreach (array_merge($deck['cards'], $deck['controls']) as $key)
        if (isset($index_of[$key])) $flags[$index_of[$key]] = '1';
    return $flags;
}

/*
 * B-98 S2: parses a comma list of card keys from a request ('' = empty list). null if any key does not look like a
 * card key ([A-Za-z0-9_-], at most 7 characters) or the list is too long; duplicates are dropped.
 */
function parse_card_keys(string $value, int $max_count = 60): ?array
{
    if ($value === '') return array();
    $keys = explode(',', $value);
    if (count($keys) > $max_count) return null;
    foreach ($keys as $key)
        if (!preg_match('/^[A-Za-z0-9_-]{1,7}$/D', $key)) return null;
    return array_values(array_unique($keys));
}

/*
 * B-98 S2: reads the deck of a team and locks its row until the end of the caller's transaction, so two parallel deck
 * changes run one after the other (the second sees the first one's deck and new round). A team that was not migrated
 * yet (deck_id null) gets the deck derived from its cardset_flags (as in getDao()); the caller stores it with its change.
 * B-98 S4: an old mixed deck becomes a custom set right here and is stored at once (migrate_team_deck_locked()), so
 * every caller sees the same set. 'custom_sets' = the team's sets (load_custom_sets()), for resolve_deck().
 * Returns null for an unknown team.
 */
function lock_team_deck($link, string $t, array $catalog): ?array
{
    // B-115: round_show_card_changes for setc.php, read under the same lock
    $sql = $link->prepare("select cardset_flags, needs_setup, deck_id, deck_cards, deck_controls, deck_rev
                                , round_show_card_changes
                             from pok_teams_tbl
                            where id = ?
                              for update");
    $sql->bind_param('s', $t);
    $sql->execute();
    $row = $sql->get_result()->fetch_assoc();
    if (!is_array($row)) return null;
    if ($row['deck_id'] === null) {
        $migrated = migrate_team_deck_locked($link, $t, $row['cardset_flags'], $catalog, false);
        $row['deck_id'] = $migrated['deck_id'];
        $row['deck_cards'] = $migrated['deck_cards'];
        $row['deck_controls'] = $migrated['deck_controls'];
    }
    $row['custom_sets'] = load_custom_sets($link, $t, $catalog);
    $row['deck'] = resolve_deck($row['deck_id'], $row['deck_cards'], $row['deck_controls'], (int)$row['deck_rev'],
                                $catalog, $row['custom_sets']);
    return $row;
}

/*
 * B-98: the lazy migration of a team without deck_id; the caller holds the lock on the team row (select ... for
 * update). The deck is derived from cardset_flags (deck_from_cardset_flags()). B-98 S4: an old mixed deck becomes a
 * custom set "Our deck" (migrate_mixed_deck()) and is stored right away, as it created rows. Other decks are only
 * stored if $store (getDao(); lock_team_deck() callers store them with their change, as before).
 * Returns deck_id, deck_cards, deck_controls.
 */
function migrate_team_deck_locked($link, string $t, ?string $cardset_flags, array $catalog, bool $store): array
{
    $migrated = deck_from_cardset_flags($cardset_flags, $catalog);
    if (isset($migrated['mixed'])) {
        $custom = migrate_mixed_deck($link, $t, $migrated['mixed'], $catalog);
        if ($custom !== null) {
            $migrated['deck_id'] = $custom['deck_id'];
            $migrated['deck_cards'] = $custom['deck_cards'];
            $store = true;
        }
    }
    if ($store) {
        $sql = $link->prepare("update pok_teams_tbl set deck_id = ?, deck_cards = ?, deck_controls = ?
                                where id = ? and deck_id is null");
        $sql->bind_param('ssss', $migrated['deck_id'], $migrated['deck_cards'], $migrated['deck_controls'], $t);
        $sql->execute();
    }
    return $migrated;
}

/*
 * B-98 S2: stores a changed deck (variant, single cards, control cards) of a team: deck_rev + 1, cardset_flags kept in
 * line for the old board (deck_to_cardset_flags()), needs_setup = 0 if $setup_done (a deck was chosen).
 * $deck as returned by resolve_deck().
 * deck_cards is stored as null when all cards of the variant are on.
 */
function store_team_deck($link, string $t, array $deck, array $catalog, bool $setup_done): void
{
    if (isset($deck['set_id'])) {
        // B-98 S4: custom set, keys kept for the round snapshot; B-98: the switched-on cards (null = all)
        $deck_cards = custom_deck_cards($deck['cards']);
    } else {
        $all = catalog_variants($catalog)[$deck['id']]['variant']['cards'];
        $deck_cards = (count($deck['cards']) === count($all) && count(array_diff($deck['cards'], $all)) === 0)
            ? null : implode(',', $deck['cards']);
    }
    $deck_controls = implode(',', $deck['controls']);
    $flags = deck_to_cardset_flags($deck, $catalog);
    $sql = $link->prepare("update pok_teams_tbl
                              set deck_id = ?, deck_cards = ?, deck_controls = ?, deck_rev = deck_rev + 1
                                 ,cardset_flags = ?, needs_setup = if(?, 0, needs_setup)
                            where id = ?");
    $done = $setup_done ? 1 : 0;
    $sql->bind_param('ssssis', $deck['id'], $deck_cards, $deck_controls, $flags, $done, $t);
    $sql->execute();
    magic_sweep_deck_locked($link, $t, $deck); // B-169: items in buckets that are gone go back to the edge
}

/*
 * B-98 V6: the set group of a deck for "who changed the card set": the catalog group, for a custom set its deck id
 * (every custom set counts as its own group). null for no deck.
 */
function deck_group_key(?array $deck): ?string
{
    if ($deck === null) return null;
    return ($deck['group'] ?? null) === CUSTOM_DECK_GROUP ? (string)$deck['id'] : ($deck['group'] ?? null);
}

/*
 * B-98 V6: remembers who changed the set group of the team last (player id from get_id_param('id'); '' = unknown,
 * stored as null). dao.php delivers the name as deck.changed_by. Callers only call it when the group changes.
 */
function set_deck_changed_by($link, string $t, string $player_id): void
{
    $by = $player_id !== '' ? $player_id : null;
    $sql = $link->prepare("update pok_teams_tbl set deck_changed_by = ? where id = ?");
    $sql->bind_param('ss', $by, $t);
    $sql->execute();
}

/*
 * B-103: true if a player of the team may put the card $key down: it is one of the cards of the team's deck that are
 * switched on ("cards on/off") or one of its active control cards. $deck as returned by resolve_deck() (e.g. via
 * lock_team_deck(), which also covers teams not migrated yet). Status cards (prgrss*, done001) and LATE_CARD_KEY are
 * in no deck, so they are never allowed. Without a valid card_catalog.json (default_deck null) getDao() delivers no
 * deck and the board falls back to cards.json; then every key is allowed, as before B-103.
 */
function deck_allows_card(array $deck, string $key, array $catalog): bool
{
    if ($catalog['default_deck'] === null) return true;
    return in_array($key, $deck['cards'], true) || in_array($key, $deck['controls'], true);
}

/* B-98 S2: true if at least one player of the team has a card down (B-102: cards of observers, e.g. late001, do not count) */
function team_has_cards_down($link, string $t): bool
{
    $sql = $link->prepare("select count(card_key) cnt from pok_players_tbl where team_id = ? and player_type = 'PLAYER'");
    $sql->bind_param('s', $t);
    $sql->execute();
    $row = $sql->get_result()->fetch_object();
    return $row !== null && (int)$row->cnt > 0;
}

/* B-130: pok_teams_tbl.timer_auto_restart (B-67 column, 0/1 before B-130; old code restarts only on = 1) */
const TIMER_AUTO_OFF = 0;
const TIMER_AUTO_NEW_ROUND = 1;
const TIMER_AUTO_NEXT_ITEM = 2;

/*
 * B-130: restarts a visible timer at 0 (TIMER mode: at T-timebox), running, if the team's auto-start setting is one
 * of $modes. Caller holds the team row lock (same transaction as the round or the item change). Does not notify.
 */
function restart_timer_for_auto_modes($link, string $t, array $modes): void
{
    $modes = array_values(array_map('intval', $modes));
    if (count($modes) === 0) return;
    $marks = implode(',', array_fill(0, count($modes), '?'));
    $sql = $link->prepare( "update pok_teams_tbl t
                                     set t.timer_start_time = current_timestamp
                                        ,t.timer_pause_time = null
                                   where t.id=?
                                     and t.timer_visibility = 1
                                     and t.timer_auto_restart in ($marks)");
    $sql->bind_param('s' . str_repeat('i', count($modes)), $t, ...$modes);
    $sql->execute();
}

/* B-130: a visible timer with one of the given auto-start values (TIMER_AUTO_*) is reset and paused, the same state
   as a manual reset in timer.php (start and pause time null: PAUSED at 0, TIMER mode at T-timebox). */
function reset_timer_for_auto_modes($link, string $t, array $modes): void
{
    $modes = array_values(array_map('intval', $modes));
    if (count($modes) === 0) return;
    $marks = implode(',', array_fill(0, count($modes), '?'));
    $sql = $link->prepare( "update pok_teams_tbl t
                                     set t.timer_start_time = null
                                        ,t.timer_pause_time = null
                                   where t.id=?
                                     and t.timer_visibility = 1
                                     and t.timer_auto_restart in ($marks)");
    $sql->bind_param('s' . str_repeat('i', count($modes)), $t, ...$modes);
    $sql->execute();
}

/* B-130: the team has an active topic item (an open one). false if the item table is missing (code before schema). */
function team_has_active_item($link, string $t): bool
{
    try {
        return active_item_id($link, $t) !== null;
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
        return false;
    }
}

/* a transaction failed only because of a deadlock (1213) or a lock wait timeout (1205): it may simply be run again */
function is_retryable_db_error(mysqli_sql_exception $e): bool
{
    return in_array($e->getCode(), array(1205, 1213), true);
}

/*
 * Runs $work() in a transaction and commits; returns its result. On a deadlock or lock wait timeout the transaction is
 * rolled back and run again (up to $attempts times in all, short random backoff), so $work must only touch the
 * database (no output, no notify_team()) and must be safe to repeat. Anything else, and the last retryable failure, is
 * rolled back and thrown. Nothing is retried after a successful commit. $work may roll back and exit itself (custom_fail()).
 * Sets innodb_lock_wait_timeout = 5 s for the rest of the request (connection).
 */
function db_transaction($link, callable $work, int $attempts = 3): mixed
{
    /* short lock waits: with the default 50 s, three attempts could hold a request (and its FPM worker) for minutes,
       long after nginx gave up (504 after 60 s). Session scope: one connection per request. */
    $link->query("set session innodb_lock_wait_timeout = 5");
    for ($attempt = 1; ; $attempt++) {
        $link->begin_transaction();
        try {
            $result = $work();
            $link->commit();
            return $result;
        } catch (Throwable $e) {
            try {
                $link->rollback();
            } catch (mysqli_sql_exception $ignored) {
                // the connection is gone: the server rolled back already
            }
            if (!($e instanceof mysqli_sql_exception) || !is_retryable_db_error($e) || $attempt >= $attempts) throw $e;
            usleep(random_int(20000, 80000) * $attempt);
        }
    }
}

/*
 * db_transaction() for an API script: if the transaction still fails with a deadlock or lock wait timeout after all
 * attempts, the request ends with 503 (temporary, the client may try again) instead of an uncaught exception (HTTP
 * 500 and a "PHP Fatal error" in the log).
 */
function api_transaction($link, callable $work): mixed
{
    try {
        return db_transaction($link, $work);
    } catch (mysqli_sql_exception $e) {
        if (!is_retryable_db_error($e)) throw $e;
        error_log('poker api: transaction given up after retries (' . $e->getCode() . '): ' . $e->getMessage());
        http_response_code(503);
        header('Retry-After: 1');
        exit;
    }
}

/* B-52 S1b: a statement failed only because a table (1146) or column (1054) is missing (code deployed before the schema) */
function is_missing_schema_error(mysqli_sql_exception $e): bool
{
    return in_array($e->getCode(), array(1054, 1146), true);
}

/*
 * Starts a new round (newround.php; B-98 S2 also update_deck.php when the deck changes while cards are down):
 * snapshot of the round in pok_roundstats_tbl (incl. the deck of the round: deck_id, deck_cards, deck_controls, so
 * callers that change the deck call this BEFORE storing the new deck) and pok_roundstat_details_tbl, then all cards
 * up. type_code NEW_ROUND if every player had a card down, else CANCEL_ROUND. B-104: the snapshot keeps
 * original_card_key (card at the reveal of a player who changed it afterwards), then it is cleared. B-115: the new
 * round takes over show_card_changes as round_show_card_changes. Does not notify. B-169: $keep_chosen (switch to
 * Magic Estimation) keeps a chosen result of the active item (record_round_on_active_item()).
 */
function start_new_round($link, string $t, bool $keep_chosen = false): void
{
    $round_before = current_round_id($link, $t); // B-163: the snapshot below starts the next round id
    $sql = $link->prepare( "delete from pok_players_tbl
                                   where team_id=?
                                    and last_callback_time < TIMESTAMPADD(MONTH, -2, CURRENT_TIMESTAMP);
                                ");
    $sql->bind_param('s', $t);
    $sql->execute();
    // B-150: their API keys go with them (players -> keys); a later re-join of the UID does not revive them
    delete_orphan_api_keys($link, $t);

    $sql = $link->prepare("insert into pok_roundstats_tbl(team_id, players_count, type_code, timer_start_time
                            , timer_pause_time ,timer_visibility, topic, cardset_flags, results_order, show_avg
                            , anonymous_mode, deck_id, deck_cards, deck_controls)
                select p.team_id
                     , count(1) players_count
                     , IF(count(1) = count(p.card_key), 'NEW_ROUND', 'CANCEL_ROUND') type_code
                     , t.timer_start_time
                     , t.timer_pause_time
                     , t.timer_visibility
                     , t.topic
                     , t.cardset_flags
                     , t.results_order
                     , t.show_avg
                     , t.anonymous_mode
                     , t.deck_id
                     , t.deck_cards
                     , t.deck_controls
                  from pok_players_tbl p, pok_teams_tbl t
                 where p.team_id = ?
                   and p.player_type = 'PLAYER'
                   and t.id = p.team_id
                 group by p.team_id, t.timer_start_time, t.timer_pause_time, t.timer_visibility, t.topic");
    $sql->bind_param('s', $t);
    $sql->execute();
    // B-180 review: the id of THIS snapshot only; without a PLAYER no row is inserted and last_insert_id() would still
    // return the id of an earlier insert of this connection
    $last_id = $sql->affected_rows > 0 ? (int)$link->insert_id : 0;
    $sql->close();

    if ($last_id !== 0) {
        // B-104: column list, original_card_key is an invisible column (not covered by an insert without list)
        $sql = $link->prepare( "insert into pok_roundstat_details_tbl
                                        (roundstat_id, player_id, team_id, name, card_key, player_type, original_card_key)
                                    select ? roundstat_id, t.id as player_id, t.team_id, t.name, t.card_key, t.player_type
                                         , t.original_card_key
                                    from pok_players_tbl t
                                    where t.team_id = ?
                                      and t.last_callback_time > TIMESTAMPADD(DAY, -1, CURRENT_TIMESTAMP);
                                    ");
        $sql->bind_param('is', $last_id, $t);
        $sql->execute();

        /* B-52 S1b: the snapshot remembers the active topic item (topic_item_id). A missing column (code deployed
           before the schema) must not break "New round": the failed statement does not end the transaction. Only a
           missing table/column is skipped; anything else (e.g. a deadlock, which rolls back the whole transaction)
           is rethrown, so the round never goes on outside the transaction. */
        try {
            link_round_to_active_item($link, $t, $last_id);
        } catch (mysqli_sql_exception $e) {
            if (!is_missing_schema_error($e)) throw $e;
            error_log('poker new round: topic item of the round not stored: ' . $e->getMessage());
        }
    }
    // B-180: progress and unlock of the Team-Check (3x3x3) from the stored rounds (skipped without its schema)
    teamcheck_after_round($link, $t, $last_id !== 0 ? $last_id : null);

    /* B-52 S1: a revealed round is stored at the active topic item (distribution, rounds_cnt) before the cards go up.
       A missing table (code deployed before the schema) must not break "New round": the failed statement does not
       end the transaction, the round goes on without it. Anything else (e.g. a deadlock) is rethrown (B-52 S1b review). */
    try {
        record_round_on_active_item($link, $t, $round_before, $keep_chosen);
        set_round_item($link, $t, null); // S1d: the next round belongs to the item that is active at its first card
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
        error_log('poker new round: topic item not updated: ' . $e->getMessage());
    }

    // B-115: the setting "See changed cards" takes effect with the new round (snapshot for setc.php and getDao())
    $sql = $link->prepare( "update pok_teams_tbl t
                                     set t.anonymous_mode = t.anonymous_request_toggle
                                        ,t.round_show_card_changes = t.show_card_changes
                                   where t.id=?");
    $sql->bind_param('s', $t);
    $sql->execute();

    /* B-67: with auto-start "New round" a visible timer restarts at 0 (TIMER mode: at T-timebox) and runs.
       Applies to NEW_ROUND and CANCEL_ROUND; otherwise the timer stays untouched. B-130: "Next item" restarts it
       when an item is left (topic_item_next.php), not with a round inside an item; without an active item (team
       without open items) it behaves like "New round". */
    $modes = array(TIMER_AUTO_NEW_ROUND);
    if (!team_has_active_item($link, $t)) $modes[] = TIMER_AUTO_NEXT_ITEM;
    restart_timer_for_auto_modes($link, $t, $modes);

    $sql = $link->prepare( "update pok_players_tbl p
                                     set card_key = null
                                        ,original_card_key = null
                                   where p.team_id=?");
    $sql->bind_param('s', $t);
    $sql->execute();
}

/*
 * B-156: id of a new team = readable prefix from the team name + '-' + 16 characters Base32 (80 bits from
 * random_bytes()), e.g. "sprint-team-k3x7q2mzab4cd5ef". Only the random part protects the board; the prefix just helps
 * people recognise their link (history, bookmarks) and shows nothing that the board would not show anyway.
 * Lower case only: the column has a case-insensitive collation, so ids must not differ only in case.
 * Format ^[a-z0-9]+(-[a-z0-9]+)*-[a-z2-7]{16}$, at most 12 + 1 + 16 = 29 characters (varchar(80), passes
 * FILTER_SANITIZE_URL and the team id check of poker-msg). Ids of existing teams (made by the former name2id()) stay valid.
 * Used by every way to create a team: addteam.php, index.php?tool=..., later team_create (B-150).
 */
const TEAM_ID_PREFIX_MAX = 12;

/* B-156: readable part of a new team id: lower case a-z/0-9 of the name, everything else becomes one '-',
   at most TEAM_ID_PREFIX_MAX characters, 'team' when nothing is left (e.g. a name of emojis only). German umlauts
   are spelled out, other non-ASCII letters are dropped. */
function team_id_prefix(string $name): string {
    $name = strtr($name, array('ä' => 'ae', 'ö' => 'oe', 'ü' => 'ue', 'Ä' => 'ae', 'Ö' => 'oe', 'Ü' => 'ue', 'ß' => 'ss'));
    $slug = trim((string)preg_replace('/[^a-z0-9]+/', '-', strtolower($name)), '-');
    $slug = rtrim(substr($slug, 0, TEAM_ID_PREFIX_MAX), '-');
    return $slug === '' ? 'team' : $slug;
}

/* B-156: a fresh team id (format above) that is not used yet. With 80 random bits a clash is practically
   impossible; the check only makes sure we never hand out an existing board. */
function new_team_id(mysqli $link, string $name): string {
    $prefix = team_id_prefix($name);
    $sql = $link->prepare("select count(1) cnt from pok_teams_tbl where id = ?");
    for ($i = 0; $i < 3; $i++) {
        $id = $prefix . '-' . strtolower(random_base32_80());
        $sql->bind_param('s', $id);
        $sql->execute();
        $taken = (int)$sql->get_result()->fetch_object()->cnt > 0;
        if (!$taken) {
            $sql->close();
            return $id;
        }
    }
    $sql->close();
    throw new RuntimeException('B-156: no free team id');
}


/* B-110: a player is "away" when his board has not called seen.php or dao.php for this many seconds. The board calls
   seen.php on every hb of poker-msg (every 30 s, plus 0-5 s jitter; B-127, before: dao.php), so 70 s = two missed
   heartbeats (Andreas, 2026-11-01). */
const AWAY_AFTER_SEC = 70;

/* B-110, B-127: marks the board of player $id in team $t as connected (dao.php and seen.php). The bound team_id limits
   the effect to that team, an unknown team or id changes nothing. B-151 end session: $keep_ended (board reads of MCP
   calls) never refreshes a seat with the end mark of end_mcp_session() - checked in the same statement, so a
   wait_for_change still reading while end_session runs does not make the seat present again; only a real MCP call
   (touch_mcp_person()) clears the mark. */
const MCP_NOT_ENDED_SQL = " and (mcp_seen_time is null or mcp_seen_time >= '1980-01-01')";

function touch_player($link, string $id, string $t, bool $keep_ended = false): void {
    $sql = $link->prepare("UPDATE pok_players_tbl
               SET last_callback_time = current_timestamp
             WHERE id = ?
               AND team_id = ?" . ($keep_ended ? MCP_NOT_ENDED_SQL : ''));
    $sql->bind_param('ss', $id, $t);
    $sql->execute();
}

/* B-127: signature of the set of away persons (players, observers and, since B-154, removed persons; never the own
   one), '' for none. getDao() and seen.php both use it, so the board loads dao.php after a heartbeat only when the set
   changed.
   B-151 mcp seen: $ai_ids = persons currently using the board through an AI assistant (MCP, own one included), so
   the boards also reload when the AI symbol comes or goes.
   B-159: a hash of the player ids (UIDs, 80 bit secret), never of the mkeys. Every board knows all mkeys, so a hash of
   mkeys could be inverted by trying the few subsets - in anonymous mode after the reveal that told who is away or
   via AI although dao.php hides it per card. The ids are unknown to the others, the hash shows nothing but "changed".
   The ids never leave the server in clear. */
function away_sig(array $ids, array $ai_ids = array()): string {
    if (count($ids) === 0 && count($ai_ids) === 0) return '';
    $ids = array_map('strval', $ids);
    sort($ids, SORT_STRING);
    $ai_ids = array_map('strval', $ai_ids);
    sort($ai_ids, SORT_STRING);
    return sha1('away:' . implode(',', $ids) . '|ai:' . implode(',', $ai_ids));
}

/* B-151 mcp seen: SQL condition "the person used the board through MCP within AWAY_AFTER_SEC" (one ? = seconds) */
const VIA_AI_SQL = "(p.mcp_seen_time is not null and unix_timestamp(p.mcp_seen_time) >= unix_timestamp() - ?)";

/* B-127: away_sig() of team $t from the view of player $id, same away and via_ai definition as the player query in
   getDao() */
function load_away_sig($link, string $id, string $t): string {
    $sql = $link->prepare("SELECT p.id
                  ,if(p.id <> ? and unix_timestamp(p.last_callback_time) < unix_timestamp() - ?, 1, 0) as away
                  ,if(" . VIA_AI_SQL . ", 1, 0) as via_ai
              FROM pok_players_tbl p
             WHERE p.team_id = ?");
    $away_after_sec = AWAY_AFTER_SEC;
    $sql->bind_param('siis', $id, $away_after_sec, $away_after_sec, $t);
    $sql->execute();
    $ids = array();
    $ai_ids = array();
    if ($result = $sql->get_result()) {
        while ($row = $result->fetch_row()) {
            if ((int)$row[1] === 1) $ids[] = $row[0];
            if ((int)$row[2] === 1) $ai_ids[] = $row[0];
        }
        $result->close();
    }
    return away_sig($ids, $ai_ids);
}

/*
 * B-151 mcp seen: marks the person as using the board through an AI assistant (every MCP tool call with a seat, key
 * or team_id + uid). At most every 10 s like touch_api_person(). Returns true when the person was not "via AI" before
 * (first call or a pause longer than AWAY_AFTER_SEC): the caller notifies the team once then, so the boards show the
 * symbol at once - at most one notification per person and window, never a loop (dao.php never notifies). Autocommit.
 */
function touch_mcp_person(mysqli $link, string $uid, string $t, bool $keep_ended = false): bool
{
    // $keep_ended (wait_for_change): never clear the mark of end_mcp_session() - checked in the same statement, so an
    // end_session between the check of mcp_session_ended() and this touch is not undone (B-159)
    $not_ended = $keep_ended ? MCP_NOT_ENDED_SQL : '';
    $away_after_sec = AWAY_AFTER_SEC;
    $sql = $link->prepare("update pok_players_tbl p set p.mcp_seen_time = current_timestamp
                            where p.id = ? and p.team_id = ? and not " . VIA_AI_SQL . $not_ended);
    $sql->bind_param('ssi', $uid, $t, $away_after_sec);
    $sql->execute();
    $fresh = $sql->affected_rows > 0;
    $sql->close();
    if ($fresh) return true;
    $sql = $link->prepare("update pok_players_tbl set mcp_seen_time = current_timestamp
                            where id = ? and team_id = ? and mcp_seen_time < current_timestamp - interval 10 second"
                          . $not_ended);
    $sql->bind_param('ss', $uid, $t);
    $sql->execute();
    $sql->close();
    return false;
}

/*
 * B-151 end session: the MCP equivalent of closing the browser tab. The seat counts as not connected at once (a
 * player shows as away, an observer or removed person drops out of the observer list, the AI symbol goes) and its
 * live views stop: mcp_seen_time gets MCP_ENDED_TIME, a value no real call can have, which wait_for_change reads as
 * "ended" (mcp_session_ended()). Nothing is deleted. The next MCP call of the seat other than wait_for_change
 * (touch_mcp_person(), "not via AI" -> now) clears it again, like opening the link again. No DDL: existing columns.
 * Call it after the last board read of the request (getDao() marks the own seat as connected). Autocommit.
 */
const MCP_ENDED_TIME = '1971-01-02 00:00:00';

function end_mcp_session(mysqli $link, string $uid, string $t): void
{
    $gone = AWAY_AFTER_SEC + 1;
    $ended = MCP_ENDED_TIME;
    $sql = $link->prepare("update pok_players_tbl
                              set last_callback_time = least(last_callback_time, current_timestamp - interval ? second)
                                 ,mcp_seen_time = ?
                            where id = ? and team_id = ?");
    $sql->bind_param('isss', $gone, $ended, $uid, $t);
    $sql->execute();
    $sql->close();
}

/*
 * B-151 self leave: pok_players_tbl.mcp_states (no DDL) also remembers whether the seat's last removal from the table
 * was its own leave (me leave via MCP/REST, the empty name of name.php, the trash can on the own card) or done by
 * someone else, so the live board and the list of changes can tell "You left the table." from "You are no longer at
 * the table.". Format: the plain list of kept states [[version, state], ...] (api/v1/lib_mcp_wait.php) or, while the
 * mark is set, {"s": [...], "self_left_at": <unix time>}. A missing column, row or garbage reads as no states, no mark.
 */
function seat_states_read(mysqli $link, string $uid, string $t, bool $lock = false): array
{
    $empty = ['s' => [], 'self_left_at' => null];
    try {
        $sql = $link->prepare('select mcp_states from pok_players_tbl where id = ? and team_id = ?'
                              . ($lock ? ' for update' : ''));
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
        return $empty; // code deployed before the schema
    }
    $sql->bind_param('ss', $uid, $t);
    $sql->execute();
    $row = $sql->get_result()->fetch_assoc();
    $sql->close();
    $data = is_string($row['mcp_states'] ?? null) ? json_decode($row['mcp_states'], true, 16) : null;
    if (!is_array($data)) return $empty;
    if (array_is_list($data)) return ['s' => $data, 'self_left_at' => null];
    $states = $data['s'] ?? null;
    $left = $data['self_left_at'] ?? null;
    return ['s' => is_array($states) && array_is_list($states) ? $states : [],
            'self_left_at' => is_int($left) ? $left : null];
}

/* writes states and mark (ASCII JSON: names with emoji stay \u escapes, the column is ascii) */
function seat_states_write(mysqli $link, string $uid, string $t, array $data): void
{
    $value = $data['self_left_at'] === null ? $data['s'] : ['s' => $data['s'], 'self_left_at' => $data['self_left_at']];
    $json = json_encode($value, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    if ($json === false) return; // B-159: never write '' (would wipe states and mark)
    try {
        $sql = $link->prepare('update pok_players_tbl set mcp_states = ? where id = ? and team_id = ?');
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
        return;
    }
    $sql->bind_param('sss', $json, $uid, $t);
    $sql->execute();
    $sql->close();
}

/*
 * writes only the kept states and leaves the mark as it is in the row right now: the mark is read by the update itself
 * (under the row lock), never from an earlier read - a store of states that read the row before a leave committed
 * cannot wipe the mark of that leave (B-151 self leave, review Sina). Plain string assembly, no JSON functions on the
 * states: MySQL would write \u escapes back as UTF-8, the column is ascii.
 */
function seat_states_store(mysqli $link, string $uid, string $t, array $states): void
{
    $json = json_encode($states, JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE);
    if ($json === false) return; // B-159: e.g. depth or a non-finite number - keep the row as it is instead of ''
    try {
        $sql = $link->prepare("update pok_players_tbl
                                  set mcp_states = case
                                        when json_valid(mcp_states)
                                         and json_type(json_extract(mcp_states, '$.self_left_at')) in ('INTEGER', 'UNSIGNED INTEGER')
                                        then concat('{\"s\":', ?, ',\"self_left_at\":', json_extract(mcp_states, '$.self_left_at'), '}')
                                        else ? end
                                where id = ? and team_id = ?");
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
        return;
    }
    $sql->bind_param('ssss', $json, $json, $uid, $t);
    $sql->execute();
    $sql->close();
}

/* sets ($self) or clears the mark "left the table by itself"; writes only on a change. Reads the row with a lock
   (core_member_leave(): inside its transaction, the row is locked already), so states stored meanwhile stay */
function seat_mark_self_left(mysqli $link, string $uid, string $t, bool $self): void
{
    if ($uid === '') return;
    $data = seat_states_read($link, $uid, $t, true);
    if (($data['self_left_at'] !== null) === $self) return;
    $data['self_left_at'] = $self ? time() : null;
    seat_states_write($link, $uid, $t, $data);
}

/* true if the seat's last removal from the table was its own leave (only meaningful while it is REMOVED) */
function seat_left_by_self(mysqli $link, string $uid, string $t): bool
{
    return $uid !== '' && seat_states_read($link, $uid, $t)['self_left_at'] !== null;
}

/* B-151 end session: true while the seat's session is ended (end_mcp_session(), no MCP call since) */
function mcp_session_ended(mysqli $link, string $uid, string $t): bool
{
    $sql = $link->prepare("select 1 from pok_players_tbl
                            where id = ? and team_id = ? and mcp_seen_time is not null and mcp_seen_time < '1980-01-01'");
    $sql->bind_param('ss', $uid, $t);
    $sql->execute();
    $ended = $sql->get_result()->fetch_row() !== null;
    $sql->close();
    return $ended;
}

/* $keep_ended: the caller is MCP (touch_player()) */
function getDao($t, $id, bool $keep_ended = false) {
    $all_players_ready = true;
    $one_ore_more_player_ready = false;
    $name = '';
    $mkey = '';
    $own_card_mkey = ''; // B-163
    $timer_time = null;
    $timer_status = null;
    $timer_visibility = 0;
    $timer_mode = 'STOPWATCH';
    $timer_timebox = 300;
    $timer_auto_restart = 0;
    $card_key = '';
    $player_type = null;
    $cardset_flags = null;
    $deck = null;
    $custom_sets = array(); // B-98 S4: set id => set (load_custom_sets())
    $custom_played = array(); // B-98 S4: custom cards on the table that are in no active set any more
    $deck_changed_by = null;
    $team_name = null;
    $color_mode = 'dark';
    $hide_teaser = 0;
    $topic = null;
    $results_order = 'NAME';
    $show_avg = 0;
    $players=array();
    $observers = array(); // B-110: connected observers only (not away), {name, mkey}
    $kept_objs = array(); // B-163: rows of persons whose card stays on the table (anonymous mode after the reveal)
    $away_ids = array(); // B-127: ids of the away persons for away_sig() (only hashed, B-159)
    $ai_ids = array(); // B-151 mcp seen: ids of the persons using the board through an AI assistant, for away_sig()
    $ai_count = 0; // B-151 mcp seen: players and shown observers via an AI assistant
    $away_count = 0; // B-151: players away (never the own one)
    $anonymous_mode = 0;
    $anonymous_request_toggle = 0;
    $show_tips = 1;
    $show_card_changes = 1; // B-115: team setting
    $round_show_card_changes = 1; // B-115: setting of the running round (original cards stored and shown)
    $allow_ai = 1; // B-151: team setting "Allow AI assistants", 0 = /mcp refused for the team
    $needs_setup = false;
    $needs_celebration = true;
    $players_count = 0;
    $ready_players_count = 0;
    $voters_count = 0; // B-102, B-106: players with a real card (not LATE_CARD_KEY/SHRUG_CARD_KEY), for needs_celebration

    if ($id === null || strlen($id) < 10) die();

    $link = db_init();

    /* set last callback of current player */
    touch_player($link, $id, $t, $keep_ended);

    $sql = $link->prepare("SELECT t.cardset_flags
                  ,t.name
                  ,if(not isnull(t.timer_start_time) and isnull(t.timer_pause_time)
                      ,'RUNNING'
                      ,'PAUSED') timer_status
                  ,timestampdiff(SECOND
                                ,ifnull(t.timer_start_time, current_timestamp)
                                ,ifnull(t.timer_pause_time, current_timestamp)) timer_time
                  ,t.timer_visibility
                  ,t.timer_mode
                  ,t.timer_timebox
                  ,t.timer_auto_restart
                  ,t.topic
                  ,t.results_order
                  ,t.show_avg
                  ,t.anonymous_mode
                  ,t.anonymous_request_toggle
                  ,t.show_tips
                  ,t.show_card_changes
                  ,t.round_show_card_changes
                  ,t.allow_ai
                  ,t.needs_setup
                  ,t.deck_id
                  ,t.deck_cards
                  ,t.deck_controls
                  ,t.deck_rev
                  ,t.deck_changed_by
                  ,t.example_set_given
            FROM pok_teams_tbl as t
             WHERE t.id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    if (($result = $sql->get_result()) && ($obj = $result->fetch_object())) {
        $cardset_flags = $obj->cardset_flags;
        $team_name = $obj->name;
        $timer_status = $obj->timer_status;
        $timer_time = $obj->timer_time;
        $timer_visibility = $obj->timer_visibility;
        $timer_mode = $obj->timer_mode;
        $timer_timebox = $obj->timer_timebox;
        $timer_auto_restart = $obj->timer_auto_restart;
        $topic = $obj->topic;
        /* B-42: CHOOSE:* (in-game choice, removed) is treated as SEQUENCE until the data update has run */
        $results_order = normalize_results_order($obj->results_order);
        $show_avg = (int)$obj->show_avg;
        $anonymous_mode = (int)$obj->anonymous_mode;
        $anonymous_request_toggle = (int)$obj->anonymous_request_toggle;
        $show_tips = (int)$obj->show_tips;
        $show_card_changes = (int)$obj->show_card_changes;
        $round_show_card_changes = (int)$obj->round_show_card_changes;
        $allow_ai = (int)$obj->allow_ai;
        $needs_setup = (bool)$obj->needs_setup;
        $deck_changed_by = $obj->deck_changed_by; // B-98 V6: player id, the name comes from the players below

        /* B-98: lazy migration - a team without deck_id (not loaded since rollout 3) gets the deck derived from its
           cardset_flags. Only if the flags are still the ones read here, so a parallel write is never overwritten.
           No notify_team(): dao.php must never notify. */
        $catalog = card_catalog();
        if (!isset($catalog['default_deck'])) {
            $deck = null; // broken or half deployed card_catalog.json: deliver no deck, store nothing
        } else {
            $deck_id = $obj->deck_id;
            $deck_cards = $obj->deck_cards;
            $deck_controls = $obj->deck_controls;
            if ($deck_id === null) {
                $migrated = deck_from_cardset_flags($obj->cardset_flags, $catalog);
                $deck_id = $migrated['deck_id'];
                $deck_cards = $migrated['deck_cards'];
                $deck_controls = $migrated['deck_controls'];
                if (isset($migrated['mixed'])) {
                    /* B-98 S4: an old mixed deck becomes a custom set. That creates rows, so it runs under the lock
                       of the team row: a parallel dao.php waits and then finds the migrated deck (no second set). */
                    /* A lock wait timeout or deadlock must not break the board: roll back, deliver the derived deck,
                       the next load migrates (B-116 review, Sina). */
                    try {
                        // a deadlock or lock wait timeout is retried first (db_transaction())
                        $migrated = db_transaction($link, function () use ($link, $t, $catalog, $migrated): array {
                            $sql_m = $link->prepare("select cardset_flags, deck_id, deck_cards, deck_controls
                                                       from pok_teams_tbl where id = ? for update");
                            $sql_m->bind_param('s', $t);
                            $sql_m->execute();
                            $locked = $sql_m->get_result()->fetch_assoc();
                            if (is_array($locked) && $locked['deck_id'] === null)
                                return migrate_team_deck_locked($link, $t, $locked['cardset_flags'], $catalog, true);
                            return is_array($locked) ? $locked : $migrated;
                        });
                    } catch (mysqli_sql_exception $e) {
                        error_log('poker dao: deck migration of a team skipped, retried on the next load: ' . $e->getMessage());
                    }
                    $deck_id = $migrated['deck_id'];
                    $deck_cards = $migrated['deck_cards'];
                    $deck_controls = $migrated['deck_controls'];
                } else {
                    $sql_m = $link->prepare("update pok_teams_tbl
                                                set deck_id = ?, deck_cards = ?, deck_controls = ?
                                              where id = ?
                                                and deck_id is null
                                                and cardset_flags <=> ?");
                    $sql_m->bind_param('sssss', $deck_id, $deck_cards, $deck_controls, $t, $obj->cardset_flags);
                    $sql_m->execute();
                }
            }
            /* B-116: the example set, once per team, after the migration above (an old mixed deck gets its set
               "Our deck" before the example set counts against the limit). Not activated, no notify_team(). */
            if ((int)$obj->example_set_given === 0) {
                /* A lock wait timeout or deadlock must not break the board: roll back (the flag stays 0), the next
                   load tries again (B-116 review, Sina). */
                try {
                    $given = give_example_set($link, $t, $catalog);
                    if ($given !== null) {
                        $deck_id = $given['deck_id'];
                        $deck_cards = $given['deck_cards'];
                        $deck_controls = $given['deck_controls'];
                    }
                } catch (mysqli_sql_exception $e) {
                    error_log('poker dao: example set of a team skipped, retried on the next load: ' . $e->getMessage());
                }
            }
            $custom_sets = load_custom_sets($link, $t, $catalog);
            $deck = resolve_deck($deck_id, $deck_cards, $deck_controls, (int)$obj->deck_rev, $catalog, $custom_sets);
            $deck['aim'] = deck_aim($deck, $catalog, $custom_sets); // B-52 S1: 'agree' | 'perspectives' (api/lib_topics.php)
            $deck['changed_by'] = null; // B-98 V6: name of the player who changed the set group last (null = unknown)
        }
    }

    // B-104: original_card_key is an invisible column, not part of p.*
    /* B-110: away is computed by the database (no clock skew between web and DB server); unix_timestamp() so a DST
       switch of the session time zone cannot shift the comparison. Same query as before, no extra round trip. */
    $sql = $link->prepare("SELECT p.*, p.original_card_key
                  ,if(unix_timestamp(p.last_callback_time) < unix_timestamp() - ?, 1, 0) as away
                  ,if(" . VIA_AI_SQL . ", 1, 0) as via_ai
              FROM pok_players_tbl p
             WHERE p.team_id = ?
             ORDER BY p.name");
    $away_after_sec = AWAY_AFTER_SEC;
    $sql->bind_param('iis', $away_after_sec, $away_after_sec, $t);
    $sql->execute();
    $objs = array();
    if ($result = $sql->get_result()) {

        $previous_card = null;

        while(  $obj = $result->fetch_object()) {

            // B-110: the own board is loading right now, so the own person is never away
            $obj->away = ($obj->id != $id && (int)$obj->away === 1);
            /* B-127, see load_away_sig(). B-154: removed persons count too - they are in the observer list while
               connected, so their going away has to change the signature (the boards load dao.php then). */
            if ($obj->away) $away_ids[] = $obj->id;
            // B-151 mcp seen: used the board through MCP within AWAY_AFTER_SEC (data protection: the team sees it)
            $obj->via_ai = ((int)$obj->via_ai === 1);
            if ($obj->via_ai) $ai_ids[] = $obj->id;

            if ($deck !== null && $obj->id === $deck_changed_by) $deck['changed_by'] = $obj->name; // B-98 V6

            if ($obj->id == $id) {
                $name=$obj->name;
                // mkey must stay a string in the JSON: the frontend compares it with the DOM card id via ===
                $mkey=(string)$obj->mkey;
                $card_key=$obj->card_key;
                $player_type = $obj->player_type;
            }

            if ($obj->player_type === 'PLAYER') {
                $players_count++;

                if (is_null($obj->card_key)) $all_players_ready = false;
                else {
                    $one_ore_more_player_ready = true;
                    $ready_players_count++;
                }


                /* B-102, B-106: "joined in" and the shruggie are no vote, so they neither break nor make a consensus */
                if ($obj->card_key !== LATE_CARD_KEY && $obj->card_key !== SHRUG_CARD_KEY) {
                    $voters_count++;
                    if ($voters_count > 1 && $previous_card !== $obj->card_key) $needs_celebration = false;
                    $previous_card = $obj->card_key;
                }


                if ($obj->via_ai) $ai_count++;
                if ($obj->away) $away_count++;
                $objs[] = $obj;
            } elseif ($obj->card_key !== null && isset($obj->anon_kept_round)) {
                $kept_objs[] = $obj; // B-163: a card that stays on the table after its owner left (checked below)
            }
            if (($obj->player_type === 'OBSERVER' || $obj->player_type === 'REMOVED') && !$obj->away) {
                /* B-110: observers without connection are simply left out (Andreas, 2026-11-01). The own observer
                   row is included (like the own card in players); the board finds it by mkey. Never the id.
                   B-154: a removed player (REMOVED) is an observer for everybody else, without own marking, under
                   the same rule (only while his board is connected), so nobody sits at the table unseen. His own
                   board still knows from player_type (own row above) that he was removed and shows the overlay. */
                if ($obj->via_ai) $ai_count++;
                $observers[] = (object) array(
                    "name"=>$obj->name,
                    // mkey must stay a string in the JSON (compared with ===, see below)
                    "mkey"=>(string)$obj->mkey,
                    "via_ai"=>$obj->via_ai, // B-151 mcp seen (observers have no card: also in anonymous mode)
                    "own"=>($obj->id === $id)); // internal, removed below (B-163)
            }
        }

        if ($voters_count<2) $needs_celebration = false;
    }

    /* B-163: anonymous mode after the reveal: cards of persons who left the PLAYER role in this round stay on the
       table (keep_anon_card()), masked like the others, with the same handle; never as the own card (the own board
       shows the person as observer, there is nothing to remove). */
    $anon_revealed = $anonymous_mode == 1 && $all_players_ready && $players_count > 0;
    $round_id = $anon_revealed ? current_round_id($link, $t) : 0;
    foreach ($kept_objs as $obj) {
        if ($anon_revealed && (int)$obj->anon_kept_round === $round_id) {
            $obj->kept = true;
            $obj->away = false;
            $obj->via_ai = false;
            $objs[] = $obj;
        }
    }

    /* B-98 S4: custom cards on the table (also the original card of B-104) that are no active card of a set any more
       (changed, removed, set deleted): their data comes along, so the table can still draw them.
       B-159: before the reveal only the own card - the list would otherwise tell which removed card another player
       holds (also in the MCP board, which reads this list). original_card_key only matters after the reveal. */
    $active_custom = array();
    foreach ($custom_sets as $set)
        foreach ($set['cards'] as $card) $active_custom[$card['card_key']] = true;
    $missing = array();
    foreach ($objs as $obj)
        foreach (($all_players_ready ? array($obj->card_key, $obj->original_card_key)
                                     : ($obj->id === $id ? array($obj->card_key) : array())) as $key)
            if (is_string($key) && str_starts_with($key, CUSTOM_DECK_PREFIX) && !isset($active_custom[$key])) $missing[] = $key;
    if (count($missing) > 0) {
        $custom_played = load_custom_cards_by_key($link, $t, $missing, card_catalog());
        ksort($custom_played, SORT_STRING); // B-163: by card key, never in the order of the players (by name)
        $custom_played = array_values($custom_played);
    }

    /* B-163: anonymous mode after the reveal: handles instead of mkeys for the cards (anon_card_handles()) */
    $card_handles = null;
    if ($anon_revealed)
        $card_handles = anon_card_handles(array_map(fn($obj) => (string)$obj->id, $objs), $t, $round_id);


    /* B-52 S1/S1b: the active topic item (with the cards of the running round while they are revealed), counts and
       topics_rev; the lists come from get_topics.php. A missing table or column (code deployed before the schema)
       must not break the board: topic_items null then. */
    $topic_items = null;
    try {
        $live_distribution = null;
        if ($all_players_ready && $one_ore_more_player_ready) {
            $live_distribution = array();
            foreach ($objs as $obj)
                if ($obj->card_key !== null && $obj->card_key !== LATE_CARD_KEY)
                    $live_distribution[$obj->card_key] = ($live_distribution[$obj->card_key] ?? 0) + 1;
            ksort($live_distribution);
            if (count($live_distribution) === 0) $live_distribution = null;
        }
        // S1d: a card down other than "joined late" (then the round may belong to another item than the active one)
        $cards_down = false;
        foreach ($objs as $obj)
            if ($obj->player_type === 'PLAYER' && $obj->card_key !== null && $obj->card_key !== LATE_CARD_KEY) $cards_down = true;
        $topic_items = topic_items_for_dao($link, $t, $live_distribution, card_catalog(),
                                           $deck === null ? 'agree' : $deck['aim'], $cards_down);
    } catch (mysqli_sql_exception $e) {
        error_log('poker dao: topic items not loaded: ' . $e->getMessage());
    }

    // B-169: game mode (poker | magic); the magic state itself comes from magic_state.php when magic_rev changed
    $magic = magic_settings($link, $t);
    $teamcheck = teamcheck_dao($link, $t); // B-180

    /* Read-only: a missing user row gives the defaults above. getDao() must never create pok_user_tbl rows: a
       dao.php still in flight with a UID that "Delete my data" has just removed would bring the row back. The row is
       created where the user stores something: name.php (join) and update_user.php (settings). */
    $sql = $link->prepare("SELECT u.color_mode, u.hide_teaser FROM pok_user_tbl u WHERE u.id=?");
    $sql->bind_param('s', $id);
    $sql->execute();
    $result = $sql->get_result();
    if ($obj = $result->fetch_object()) {
        $color_mode = $obj->color_mode;
        $hide_teaser = $obj->hide_teaser;
    }

    $link->close();

    foreach($objs as $obj) {

        if ($all_players_ready)
            $display_card_key = $obj->card_key;
        else if (is_null($obj->card_key))
            if ($anonymous_mode == 1) {
                $display_card_key = 'prgrss2';
            } else {
                $display_card_key = 'prgrss1';
            }
        else
            $display_card_key = 'done001';

        /* B-104: card at the reveal if the player changed it afterwards (stack "card changed"). Only while revealed
           (nothing leaks before), also in anonymous mode; never under the system card or a taken back card.
           B-115: never in a round with "See changed cards" off (switching it on later shows nothing either). */
        $original_card_key = null;
        if ($all_players_ready && $round_show_card_changes === 1 && $obj->original_card_key !== null && $obj->card_key !== null
            && $obj->card_key !== LATE_CARD_KEY && $obj->original_card_key !== $obj->card_key) {
            $original_card_key = $obj->original_card_key;
        }

        // mkey must stay a string in the JSON: the frontend compares it with the DOM card id via ===
        // B-163: in anonymous mode after the reveal the card handle instead (the own card too, see card_mkey)
        $card_mkey = $card_handles === null ? (string)$obj->mkey : $card_handles[(string)$obj->id];
        $own = $obj->id === $id && empty($obj->kept); // B-163: a kept card is no own card (its owner watches now)
        if ($own) $own_card_mkey = $card_mkey;
        $player = (object) array(
            "name"=>$obj->name
        ,"mkey"=>$card_mkey
        ,"display_card_key"=>$display_card_key
        ,"original_card_key"=>$original_card_key // B-104: null = no stack
        ,"away"=>$obj->away // B-110: no dao.php load for AWAY_AFTER_SEC seconds (never the own card)
        ,"via_ai"=>$obj->via_ai // B-151 mcp seen: uses the board through an AI assistant (MCP)
        ,"own"=>$own // internal, removed below
        ,"i"=>(int)null);
        $players[] = $player;

    }

    if ($all_players_ready and ($results_order === 'SEQUENCE' or $anonymous_mode == 1 )) {
        $custom_cards = $custom_played;
        foreach ($custom_sets as $set) $custom_cards = array_merge($custom_cards, $set['cards']);
        $players = sort_players_by_sequence($players, custom_card_rank($custom_cards), $card_handles !== null);
    }

    for ($i=0;$i<count($players);$i++) {
        $players[$i]->i= $i;
        if ($anonymous_mode == 1 && $all_players_ready) {
            $players[$i]->name =  '******';
            /* B-151: anonymous mode after the reveal - away and via_ai of other players would link a card to a person
               (the order of the cards is no longer the order of the names): only the team counts away_count and
               ai_count show them. The own card keeps its flags (the person knows them anyway). */
            if (!$players[$i]->own) {
                $players[$i]->away = false;
                $players[$i]->via_ai = false;
            }
        }
        unset($players[$i]->own);
    }
    /* B-163 (Andreas): anonymous mode after the reveal - observers like the players: '******', no mkey, no via_ai of
       their own (ai_count counts them). Else a player who leaves the table or becomes an observer after the reveal
       would show up there by name while his card goes away. All foreign entries are identical, so their order tells
       nothing. The own row stays recognisable for oneself (name, mkey). Also removed persons (B-154). */
    foreach ($observers as $observer) {
        if ($anon_revealed && !$observer->own) {
            $observer->name = '******';
            $observer->mkey = '';
            $observer->via_ai = false;
        }
        unset($observer->own);
    }
    // B-163 (Sina): then the own observer row first, not in the order of the names
    if ($anon_revealed) usort($observers, fn($a, $b) => ($b->mkey !== '') <=> ($a->mkey !== ''));
    return array(  "name"=> $name,
        "mkey"=>$mkey, // the own mkey: reactions (from), the own observer row, the own trash can (delete.php)
        "card_mkey"=>$own_card_mkey, // B-163: mkey of the own card in players (its handle in anonymous mode after the reveal), '' = no card
        "id"=>$id,
        "color_mode"=>(String)$color_mode,
        "hide_teaser"=>(Int)$hide_teaser, // B-57: 1 = feedback panel seen (no red dot)
        "team_name"=>$team_name,
        "cardset_flags"=>$cardset_flags,
        "deck"=>$deck, // B-98: {id, group, cards, controls, rev}, card data in card_catalog.json (B-98 S4: custom_sets)
        "custom_sets"=>array_values($custom_sets), // B-98 S4: [{set_id, deck_id, name, style, aim, rev, cards}] (B-52 S1b: aim)
        "custom_cards_played"=>$custom_played, // B-98 S4: inactive custom cards still on the table
        "custom_limits"=>array("sets"=>custom_sets_max(), "cards"=>custom_cards_max()),
        "topic"=>(String)$topic, // the team's note (B-52 S1b: independent of the topic items again)
        "survey"=>"NO", // B-136: keeps boards with the old script (open during the deploy) from showing the survey footer; drop later
        "topic_items"=>$topic_items, // B-52 S1b: {active, open_count, done_count, next_heading, topics_rev} (api/lib_topics.php)
        "timer_status"=>$timer_status,
        "timer_time"=>(Int)$timer_time,
        "timer_visibility"=>(Int)$timer_visibility,
        "timer_mode"=>(String)$timer_mode, // B-67: STOPWATCH | TIMER
        "timer_timebox"=>(Int)$timer_timebox, // B-67: seconds, only used in TIMER mode
        "timer_auto_restart"=>(Int)$timer_auto_restart, // B-67/B-130: 0 = off, 1 = new round, 2 = next item
        "results_order"=>$results_order,
        "show_avg"=>$show_avg,
        "anonymous_mode"=>$anonymous_mode,
        "anonymous_request_toggle"=>$anonymous_request_toggle,
        "game_mode"=>$magic['game_mode'], // B-169: poker | magic (magic estimation)
        "magic_rev"=>$magic['magic_rev'], // B-169: +1 with every change of the magic state (api/magic_state.php)
        "magic_stroke_limit"=>$magic['stroke_limit'], // B-169: strokes per item at which it stops, null = no limit
        "show_tips"=>$show_tips, // B-96: 1 = show the tips in #round_tip, 0 = hidden for the whole team
        "show_card_changes"=>$show_card_changes, // B-115: team setting "See changed cards", 1 = on (default)
        "round_show_card_changes"=>$round_show_card_changes, // B-115: the setting of the running round, 0 = no stacks
        "allow_ai"=>$allow_ai, // B-151: team setting "Allow AI assistants", 1 = on (default), 0 = /mcp refused
        "teamcheck"=>$teamcheck, // B-180: {unlocked, unlocked_at, on, progress {days_done, days_needed, rounds_today, rounds_needed, players_needed}}, null without the schema
        "needs_setup"=>$needs_setup,
        "selected_card_key"=>$card_key,
        "player_type"=>$player_type,
        "all_players_ready"=>$all_players_ready,
        "one_ore_more_player_ready"=>$one_ore_more_player_ready,
        "needs_celebration"=>$needs_celebration,
        "players_count"=>$players_count,
        "ready_players_count"=>$ready_players_count,
        "players"=>$players,
        "observers"=>$observers, // B-110: connected observers, ordered by name (B-163: masked, mkey '', in anonymous mode after the reveal)
        "away_count"=>$away_count, // B-151: players away (never the own one), also in anonymous mode
        "ai_count"=>$ai_count, // B-151 mcp seen: players and shown observers using the board through an AI assistant
        "away_sig"=>away_sig($away_ids, $ai_ids) ); // B-127: same value as seen.php, '' = nobody away and no AI
}

/* B-57: allowed values for feedback types, roadmap status and reactions (UP = thumbs up, DOWN = thumbs down) */
const FEEDBACK_TYPES = ['BUG', 'FEATURE', 'OTHER'];
const ROADMAP_STATUS = ['PLANNED', 'IN_PROGRESS', 'DONE'];
const ROADMAP_REACTIONS = ['UP', 'DOWN'];

/*
 * B-57: votes are stored per phase - WANT while an entry is PLANNED or IN_PROGRESS, DONE once it is DONE - so stats.php
 * can show both phases. The public list continues counting when an entry is set to DONE (Andreas, 2026-11-06):
 * there, the latest row of a user over all phases counts (see get_roadmap_items()). Same rule in SQL: roadmap_phase_sql().
 */
function roadmap_phase(string $status): string {
    return $status === 'DONE' ? 'DONE' : 'WANT';
}

function roadmap_phase_sql(string $status_column): string {
    return "case when $status_column = 'DONE' then 'DONE' else 'WANT' end";
}

/*
 * Visible entries of the public list (B-57) with the count per reaction and the reaction of $user_id (null if none).
 * Per user only the latest row over all phases counts (creation_date is set on every write, in microseconds, so
 * consecutive votes never tie; for old whole-second rows on equal timestamps the row of the current phase wins). A latest row with reaction NONE (removed)
 * counts nothing. Sorted by status (B-165: open first - IN_PROGRESS, PLANNED, then DONE), then by (UP - DOWN) descending, then sort_order,
 * then newest first.
 * $item_id limits the result to that entry (empty array if it is not visible).
 */
function get_roadmap_items($link, string $user_id, ?int $item_id = null): array {
    $phase = roadmap_phase_sql('ri.status');
    $sql = $link->prepare("select x.* from (
                               select r.id, r.item_type, r.title, r.description, r.status, r.sort_order
                                     ,count(case when l.reaction = 'UP' then 1 end) as up_cnt
                                     ,count(case when l.reaction = 'DOWN' then 1 end) as down_cnt
                                     ,max(case when l.user_id = ? and l.reaction in ('UP', 'DOWN') then l.reaction end) as my_reaction
                                 from pok_roadmap_tbl r
                                 left join (
                                     select v.item_id, v.user_id, v.reaction
                                           ,row_number() over (partition by v.item_id, v.user_id
                                                               order by v.creation_date desc, v.phase = $phase desc) as rn
                                       from pok_roadmap_votes_tbl v
                                       join pok_roadmap_tbl ri on ri.id = v.item_id
                                 ) l on l.item_id = r.id and l.rn = 1
                                where r.visible = 1
                                  and (? is null or r.id = ?)
                                group by r.id
                           ) x
                           order by field(x.status, 'IN_PROGRESS', 'PLANNED', 'DONE'), x.up_cnt - x.down_cnt desc, x.sort_order, x.id desc");
    $sql->bind_param('sii', $user_id, $item_id, $item_id);
    $sql->execute();
    $items = array();
    $result = $sql->get_result();
    while ($obj = $result->fetch_object()) {
        $items[] = array(
            "id" => (int)$obj->id,
            "type" => $obj->item_type,
            "title" => $obj->title,
            "description" => $obj->description,
            "status" => $obj->status,
            "reactions" => array("UP" => (int)$obj->up_cnt, "DOWN" => (int)$obj->down_cnt),
            "my_reaction" => $obj->my_reaction
        );
    }
    return $items;
}

/*
 * A new team (B-156 id from the name). The deck comes from $preset_mapping (cards.json preset, index.php?tool=...) or,
 * B-151, from $variant_id (a variant id of card_catalog.json, e.g. 'tshirt', checked by the caller; MCP create_team), else
 * the default deck; the control cards are the catalog defaults in every case. Returns the team id ('' on failure).
 */
function add_team($link, $t, $topic=null, $preset_mapping=null, ?string $variant_id=null, ?string $setup=null,
                  ?string $game_mode=null, ?bool $anonymous=null): string
{
    // B-144: a setup by name (TEAM_SETUPS, lib_custom.php), e.g. animals: its catalog variant is the deck
    $setup = team_setup_name($setup);
    if ($setup !== null && isset(TEAM_SETUPS[$setup]['variant'])) $variant_id = TEAM_SETUPS[$setup]['variant'];
    $id_val = '';
    $preset_index = 0;
    $needs_setup = 0;

    if (strlen($t) <= 0) {
        $t = 'Team';
    }

    $id = new_team_id($link, $t);

    /* determine preset from cards.json config file */
    $cards_conf = json_decode(file_get_contents(dirname(__DIR__).'/cards.json'), true);
    $cardset_flags = str_pad("", count($cards_conf["cards"]), "0");

    if (strtolower($preset_mapping ?? '') === 'custom') {

        $needs_setup = 1;

    } else {

        if ($preset_mapping !== null) {
            $i = 0;
            foreach ($cards_conf["presets"] as $preset) {
                if ($preset["mapping"] == $preset_mapping) $preset_index = $i;
                $i++;
            }
        }

        foreach ($cards_conf["presets"][$preset_index]["index_list"] as $index) {
            $cardset_flags = substr_replace($cardset_flags, "1", $index, 1);
        }

    }

    /* B-98 S2: the deck of the new team from the preset (or the default deck for 'custom' and unknown presets) with
       the default control cards of card_catalog.json (☕ ?, Andreas 2026-10-31); cardset_flags follows the deck for
       boards that still read it. Without a valid catalog: all flow_control cards as before, deck_id stays null
       (getDao() migrates later). */
    $catalog = card_catalog();
    $deck_id = null;
    $deck_cards = null;
    $deck_controls = null;
    if ($catalog['default_deck'] !== null) {
        $default_controls = array_intersect(array_column($catalog['controls'], 'card_key'),
                                            (array)($catalog['default_controls'] ?? array()));
        $deck = $variant_id !== null && isset(catalog_variants($catalog)[$variant_id])
            ? array('deck_id' => $variant_id, 'deck_cards' => null) // B-151: all cards of the chosen variant
            : deck_from_cardset_flags($cardset_flags, $catalog);
        $deck = resolve_deck($deck['deck_id'], $deck['deck_cards'], implode(',', $default_controls), 0, $catalog);
        $deck_id = $deck['id'];
        $variant_cards = catalog_variants($catalog)[$deck_id]['variant']['cards'];
        $deck_cards = $deck['cards'] === $variant_cards ? null : implode(',', $deck['cards']);
        $deck_controls = implode(',', $deck['controls']);
        if ($needs_setup === 1) {
            foreach ($catalog['controls'] as $control)
                if (in_array($control['card_key'], $deck['controls'], true) && isset($control['legacy_index']))
                    $cardset_flags = substr_replace($cardset_flags, "1", $control['legacy_index'], 1);
        } else {
            $cardset_flags = deck_to_cardset_flags($deck, $catalog);
        }
    } else {
        foreach ($cards_conf["cards"] as $card) {
            if ($card["flow_control"]) {
                $cardset_flags = substr_replace($cardset_flags, "1", $card["index"], 1);
            }
        }
    }

    // B-173: a setup with a note (assessment) fills an empty note of the new team; a given note (text=) wins
    if ((string)$topic === '' && $setup !== null && isset(TEAM_SETUPS[$setup]['note'])) $topic = TEAM_SETUPS[$setup]['note'];

    // B-144: new teams get no example set any more (example_set_given = 1); the animals are a catalog set
    $sql = $link->prepare("INSERT INTO pok_teams_tbl(id, cardset_flags, name, results_order, topic, needs_setup
                                                    ,deck_id, deck_cards, deck_controls, example_set_given)
                                VALUES(?,?,?,'SEQUENCE',?,?,?,?,?,1)");
    $sql->bind_param('ssssisss', $id, $cardset_flags, $t, $topic, $needs_setup, $deck_id, $deck_cards, $deck_controls);

    if ($sql->execute()) {
        $id_val = $id;
        // B-171: a setup that starts in another game (magic), or the game asked for with any deck ($game_mode, only
        // 'magic'; tool link game=magic): set right after the insert - a new team has no players, cards or items
        // yet, so nothing to clear; a missing column (DDL B-169 magic) leaves it Poker
        $mode = $setup !== null && isset(TEAM_SETUPS[$setup]['game_mode']) ? TEAM_SETUPS[$setup]['game_mode']
            : ($game_mode === GAME_MODE_MAGIC ? GAME_MODE_MAGIC : null);
        if ($mode !== null) {
            try {
                $sql = $link->prepare("update pok_teams_tbl set game_mode = ? where id = ?");
                $sql->bind_param('ss', $mode, $id);
                $sql->execute();
            } catch (mysqli_sql_exception $e) {
                if (!is_missing_schema_error($e)) throw $e;
            }
        }
        /* B-173: anonymous=1|0 of a tool link: mode and toggle, else "New round" copies the toggle back into the mode
           (new_round()); null (parameter missing or invalid): the app default */
        if ($anonymous !== null) {
            $flag = $anonymous ? 1 : 0;
            $sql = $link->prepare("update pok_teams_tbl set anonymous_mode = ?, anonymous_request_toggle = ? where id = ?");
            $sql->bind_param('iis', $flag, $flag, $id);
            $sql->execute();
        }
        // B-173: a setup with items (assessment): all or none in one transaction; an error is logged, the team stays
        if ($setup !== null && isset(TEAM_SETUPS[$setup]['items'])) {
            try {
                db_transaction($link, function () use ($link, $id, $setup): void {
                    foreach (TEAM_SETUPS[$setup]['items'] as $index => $item)
                        insert_topic_item($link, $id, $item['key'], $item['heading'], $item['description'], null, $index);
                });
            } catch (mysqli_sql_exception $e) {
                error_log('poker add_team: items of setup ' . $setup . ' not created: ' . $e->getMessage());
            }
        }
    }

    return $id_val;
}
/* ---------- B-160 usage of the public API and the MCP server (stats.php, tab "AI & API") ---------- */

/* channels of pok_api_usage_stats_tbl / pok_api_users_day_tbl: rest = /api/v1 with an API key or without auth
   (team_create, team_join), web = /api/v1 in browser mode (X-Poker-User + X-Poker-Team, e.g. the board's key dialog),
   mcp = tools/call of /mcp */
const USAGE_CHANNELS = ['rest', 'web', 'mcp'];
const USAGE_OP_MAX = 40;

/* a person or team as a short hash (first 16 hex of an HMAC-SHA256 with STATS_COOKIE_SECRET of config.php, else of
   sha256 with a fixed prefix): the stats count distinct values, never store the UID (the person's secret, B-152) or the
   team id; with the secret the hashes cannot be checked against guessed team ids. Rotating the secret changes the
   hashes (only distinct counts across the day of the change shift). */
function usage_hash(string $value): string
{
    if (defined('STATS_COOKIE_SECRET') && (string)STATS_COOKIE_SECRET !== '') {
        return substr(hash_hmac('sha256', $value, (string)STATS_COOKIE_SECRET), 0, 16);
    }
    return substr(hash('sha256', 'usage:' . $value), 0, 16);
}

/*
 * B-160: counts one call: the counter per day, channel, operation (op = operation id of routes.php or MCP
 * tool[:action], '(unknown)' if none matched - a constant, never request input) and status ('ok' or the error code of
 * a failed call, 'error' for an unexpected one); for a successful call with a person also the hashes of person and team
 * for the day. Day of the DB clock (curdate() of the app connection, like the other stats tables). Never breaks or
 * slows the call: runs after it in autocommit, two cheap statements on primary keys, every error is ignored (1146
 * before the DDL of B-160, 1205/1213 on a busy counter row - one call less counted is fine).
 */
function usage_record(mysqli $link, string $channel, string $op, ?string $uid, ?string $team_id,
                      string $status = 'ok'): void
{
    if (!in_array($channel, USAGE_CHANNELS, true) || $op === '' || strlen($op) > USAGE_OP_MAX
        || !preg_match('/^[a-z_]{1,24}$/D', $status)) return;
    try {
        $sql = $link->prepare("insert into pok_api_usage_stats_tbl (day, channel, op, status, calls)
                               values (curdate(), ?, ?, ?, 1)
                                   on duplicate key update calls = calls + 1");
        $sql->bind_param('sss', $channel, $op, $status);
        $sql->execute();
        $sql->close();
        if ($status !== 'ok' || $uid === null || $uid === '' || $team_id === null || $team_id === '') return;
        $user_hash = usage_hash($uid);
        $team_hash = usage_hash($team_id);
        $sql = $link->prepare("insert ignore into pok_api_users_day_tbl (day, channel, user_hash, team_hash)
                               values (curdate(), ?, ?, ?)");
        $sql->bind_param('sss', $channel, $user_hash, $team_hash);
        $sql->execute();
        $sql->close();
    } catch (Throwable $ignored) {
        // statistics only: the call itself is answered anyway
    }
}

/* B-160: status of a failed call for the usage stats: the ApiError code, else conflict (1062), busy (1205/1213) or
   error (anything unexpected) - the same mapping as the answers of v1 and MCP */
function usage_status(Throwable $e): string
{
    if ($e instanceof ApiError) return $e->error;
    if ($e instanceof mysqli_sql_exception && $e->getCode() === 1062) return 'conflict';
    if ($e instanceof mysqli_sql_exception && is_retryable_db_error($e)) return 'busy';
    return 'error';
}
