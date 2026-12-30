<?php
/*
 * B-180 Team-Check as a companion (BACKLOG.md B-180), step 1: content, unlock 3x3x3, the dao object and the admin
 * functions of stats.php. Step 3: the statement of the day and the answer (api/teamcheck_today.php,
 * api/teamcheck_answer.php; functions under "statement of the day" below).
 *
 * Unlock 3x3x3 per board: on 3 different days (Europe/Berlin) at least 3 revealed poker rounds each, with at least 3
 * PLAYER cards. A round is a snapshot of start_new_round() (New round, Next item, deck change): type_code NEW_ROUND =
 * every player had a card down, i.e. the round was revealed (CANCEL_ROUND = not revealed, Magic Estimation writes
 * MAGIC_ROUND); its details (pok_roundstat_details_tbl) must hold at least 3 PLAYER rows with a real card (observers
 * and "joined in" do not count). Every day from TEAMCHECK_COUNT_FROM on counts and a done day never drops out again
 * (no window; every board starts at 0, no retroactive unlock; Andreas, 2026-12-15). The check runs when a
 * round is stored, so a board unlocks with the "New round" (or "Next item") after its deciding round, not at the
 * reveal. Once reached, teamcheck_unlocked_at is set for good.
 * Without the schema (db_schema_pok_inc.sql block "B-180 teamcheck") everything here does nothing: no unlock,
 * dao.php delivers teamcheck: null.
 */

/* unlock rule */
const TEAMCHECK_UNLOCK_DAYS = 3;          // different days ...
const TEAMCHECK_UNLOCK_ROUNDS = 3;        // ... with at least this many revealed rounds ...
const TEAMCHECK_UNLOCK_PLAYERS = 3;       // ... with at least this many player cards
const TEAMCHECK_ADMIN_MAX_MS = 5000;     // MAX_EXECUTION_TIME of the stats.php queries (milliseconds)
const TEAMCHECK_TIME_ZONE = 'Europe/Berlin';
/* ... counting rounds from this day on (Europe/Berlin, 00:00), all days since then (no window, a done day stays done):
   every board starts at 0, nothing is unlocked retroactively (Andreas, 2026-12-15). config.php may set another day
   (YYYY-MM-DD), e.g. the E2E setup */
define('TEAMCHECK_COUNT_FROM', defined('_TEAMCHECK_COUNT_FROM') && is_string(_TEAMCHECK_COUNT_FROM)
    && preg_match('/^\d{4}-\d\d-\d\d$/D', _TEAMCHECK_COUNT_FROM) ? _TEAMCHECK_COUNT_FROM : '2026-12-16');

/* the evaluation (step 4), start values (BACKLOG B-180, Andreas); config.php may override them, e.g. lower on staging */
define('TEAMCHECK_MIN_PERSONS', defined('_TEAMCHECK_MIN_PERSONS') ? (int)_TEAMCHECK_MIN_PERSONS : 3);
define('TEAMCHECK_MIN_TOPIC_ANSWERS', defined('_TEAMCHECK_MIN_TOPIC_ANSWERS') ? (int)_TEAMCHECK_MIN_TOPIC_ANSWERS : 3);
define('TEAMCHECK_HALF_LIFE_DAYS', defined('_TEAMCHECK_HALF_LIFE_DAYS') ? (float)_TEAMCHECK_HALF_LIFE_DAYS : 28.0);
define('TEAMCHECK_THRESHOLD', defined('_TEAMCHECK_THRESHOLD') ? (float)_TEAMCHECK_THRESHOLD : 2.0);
/* topics from this mean on are always shown (notice); "!" (alert) only once one reaches TEAMCHECK_THRESHOLD (Andreas, 2026-12-15) */
define('TEAMCHECK_SHOW_MIN', defined('_TEAMCHECK_SHOW_MIN') ? (float)_TEAMCHECK_SHOW_MIN : 1.5);
define('TEAMCHECK_MAX_TOPICS', defined('_TEAMCHECK_MAX_TOPICS') ? (int)_TEAMCHECK_MAX_TOPICS : 3);
/* the first assessment ("calm") needs TEAMCHECK_MIN_PERSONS persons and this many evaluable topics
   (TEAMCHECK_MIN_TOPIC_ANSWERS answers with a value each); before, "collecting" (Andreas, 2026-12-15) */
define('TEAMCHECK_MIN_TOPICS', defined('_TEAMCHECK_MIN_TOPICS') ? (int)_TEAMCHECK_MIN_TOPICS : 3);
/* step 3: at most this many answers per board and day (rough limit against misuse, no IP involved) */
define('TEAMCHECK_MAX_ANSWERS_PER_DAY', defined('_TEAMCHECK_MAX_ANSWERS_PER_DAY') ? (int)_TEAMCHECK_MAX_ANSWERS_PER_DAY : 200);
/* stats.php "Generate test answers" only with _TEAMCHECK_TEST_TOOLS = true in config.php (staging, never live) */
define('TEAMCHECK_TEST_TOOLS', defined('_TEAMCHECK_TEST_TOOLS') && _TEAMCHECK_TEST_TOOLS === true);

/* content file (repo root), format kx-teamcheck/2 */
const TEAMCHECK_CONTENT_FILE = 'teamcheck.json';
const TEAMCHECK_SCHEMA = 'kx-teamcheck/2';
const TEAMCHECK_ID_PATTERN = '/^[a-z]+(-[0-9]+)?$/D';
const TEAMCHECK_PAGE_PREFIX = 'https://www.komplexitaeter.de/';
const TEAMCHECK_ID_MAX = 40;              // pok_teamcheck_answers_tbl.statement_id

/* answer values: 3 fits fully, 2 rather, 1 hardly, 0 not at all; null = makes no sense for us */
const TEAMCHECK_VALUES = [3, 2, 1, 0];

/* ---------- content ---------- */

/*
 * The content of teamcheck.json, checked: ['version' => int, 'topics' => [id => [id, title_de, title_en, page,
 * page_lang, statements => [ids]]], 'statements' => [id => [id, topic, de, en, retired]]]. title_en/en may be null
 * (the board shows de then). Throws UnexpectedValueException with the first problem found; teamcheck_content() logs it
 * and returns null, so a broken file never breaks a board. Unknown ids in stored answers are ignored by the callers.
 */
function teamcheck_parse(string $json): array
{
    $data = json_decode($json, true);
    $fail = function (string $what): never { throw new UnexpectedValueException('teamcheck.json: ' . $what); };
    if (!is_array($data)) $fail('no JSON object');
    if (($data['schema'] ?? null) !== TEAMCHECK_SCHEMA) $fail('schema must be ' . TEAMCHECK_SCHEMA);
    if (!is_int($data['version'] ?? null)) $fail('version must be an integer');
    if (!is_array($data['probleme'] ?? null) || !array_is_list($data['probleme']) || $data['probleme'] === []) {
        $fail('probleme must be a non-empty list');
    }
    $is_text = fn($v): bool => is_string($v) && trim($v) !== '';
    $topics = [];
    $statements = [];
    foreach ($data['probleme'] as $i => $p) {
        $id = $p['id'] ?? null;
        if (!is_string($id) || strlen($id) > TEAMCHECK_ID_MAX || !preg_match(TEAMCHECK_ID_PATTERN, $id)) $fail("probleme[$i].id");
        if (isset($topics[$id])) $fail("probleme[$i].id twice: $id");
        $title = $p['titel'] ?? null;
        if (!is_array($title) || !$is_text($title['de'] ?? null)) $fail("$id: titel.de");
        if (array_key_exists('en', $title) && $title['en'] !== null && !$is_text($title['en'])) $fail("$id: titel.en");
        $page = $p['seite'] ?? null;
        if (!is_string($page) || !str_starts_with($page, TEAMCHECK_PAGE_PREFIX)) $fail("$id: seite must start with " . TEAMCHECK_PAGE_PREFIX);
        if (!is_string($p['seite_lang'] ?? null) || !preg_match('/^[a-z]{2}$/D', $p['seite_lang'])) $fail("$id: seite_lang");
        if (!is_array($p['aussagen'] ?? null) || !array_is_list($p['aussagen']) || $p['aussagen'] === []) $fail("$id: aussagen");
        $ids = [];
        foreach ($p['aussagen'] as $j => $a) {
            $sid = $a['id'] ?? null;
            if (!is_string($sid) || strlen($sid) > TEAMCHECK_ID_MAX || !preg_match(TEAMCHECK_ID_PATTERN, $sid)) $fail("$id: aussagen[$j].id");
            if (isset($statements[$sid])) $fail("statement id twice: $sid");
            if (!$is_text($a['de'] ?? null)) $fail("$sid: de");
            if (($a['en'] ?? null) !== null && !$is_text($a['en'])) $fail("$sid: en");
            if (array_key_exists('retired', $a) && !is_bool($a['retired'])) $fail("$sid: retired must be true or false");
            $statements[$sid] = ['id' => $sid, 'topic' => $id, 'de' => $a['de'], 'en' => $a['en'] ?? null,
                                 'retired' => ($a['retired'] ?? false) === true];
            $ids[] = $sid;
        }
        $topics[$id] = ['id' => $id, 'title_de' => $title['de'], 'title_en' => $title['en'] ?? null, 'page' => $page,
                        'page_lang' => $p['seite_lang'], 'statements' => $ids];
    }
    return ['version' => $data['version'], 'topics' => $topics, 'statements' => $statements];
}

/* teamcheck_parse() of the file in the repo root, once per request; null (and a line in the PHP log) if it is broken */
function teamcheck_content(): ?array
{
    static $content = false;
    if ($content === false) {
        $content = null;
        $raw = @file_get_contents(dirname(__DIR__) . '/' . TEAMCHECK_CONTENT_FILE);
        try {
            if (!is_string($raw)) throw new UnexpectedValueException('teamcheck.json: not readable');
            $content = teamcheck_parse($raw);
        } catch (UnexpectedValueException $e) {
            error_log('poker: ' . $e->getMessage());
        }
    }
    return $content;
}

/* ---------- unlock ---------- */

/* the date (Y-m-d) of a unix time in Europe/Berlin */
function teamcheck_day(int $time): string
{
    return (new DateTimeImmutable('@' . $time))->setTimezone(new DateTimeZone(TEAMCHECK_TIME_ZONE))->format('Y-m-d');
}

/* the condition of a counting round on pok_roundstats_tbl r (constant SQL; one parameter: LATE_CARD_KEY) */
const TEAMCHECK_ROUND_SQL = "r.type_code = 'NEW_ROUND' and r.players_count >= " . TEAMCHECK_UNLOCK_PLAYERS . "
       and (select count(1) from pok_roundstat_details_tbl x
             where x.roundstat_id = r.id and x.player_type = 'PLAYER'
               and x.card_key is not null and x.card_key <> ?) >= " . TEAMCHECK_UNLOCK_PLAYERS;

/* the unix time from which rounds count: TEAMCHECK_COUNT_FROM, 00:00 Europe/Berlin (a constant bound of the index range) */
function teamcheck_count_from_ts(): int
{
    return (new DateTimeImmutable(TEAMCHECK_COUNT_FROM . ' 00:00:00', new DateTimeZone(TEAMCHECK_TIME_ZONE)))->getTimestamp();
}

/* the rule of a stored progress: count-from day and rule version (2 = no window). A progress stored with another
   marker (an older rule, e.g. the former 60-day window, or another count-from day) is computed again */
const TEAMCHECK_PROGRESS_RULE = 2;
function teamcheck_progress_marker(): string
{
    return TEAMCHECK_COUNT_FROM . 'r' . TEAMCHECK_PROGRESS_RULE; // e.g. 2026-12-16r2 (no '/': json_encode escapes it)
}

/*
 * The progress of team $t towards 3x3x3 from its stored rounds: ['day' => today (Berlin), 'rounds' => counting
 * rounds today, 'days' => days with enough rounds since the count-from day (today included), 'f' =>
 * teamcheck_progress_marker() (a stored progress of another rule is computed again)]. One index range
 * (team_id_type_code_creation_date, the lower bound a constant from teamcheck_count_from_ts()) over the team's
 * revealed rounds since then, the details by roundstat_id. Locked boards only (unlocked ones never compute it).
 */
function teamcheck_progress_compute(mysqli $link, string $t, bool $admin = false): array
{
    // stats.php: with a time limit like every statistics query there (the board path stays without one)
    $sql = $link->prepare(($admin ? "select /*+ MAX_EXECUTION_TIME(" . TEAMCHECK_ADMIN_MAX_MS . ") */" : "select")
                          . " unix_timestamp(r.creation_date) ts from pok_roundstats_tbl r
                            where r.team_id = ? and r.type_code = 'NEW_ROUND'
                              and r.creation_date >= from_unixtime(?)
                              and " . TEAMCHECK_ROUND_SQL);
    $late = LATE_CARD_KEY;
    $from = teamcheck_count_from_ts();
    $sql->bind_param('sis', $t, $from, $late);
    $sql->execute();
    $per_day = [];
    foreach ($sql->get_result()->fetch_all(MYSQLI_ASSOC) as $row) {
        $day = teamcheck_day((int)$row['ts']);
        $per_day[$day] = ($per_day[$day] ?? 0) + 1;
    }
    $sql->close();
    $today = teamcheck_day(time());
    $days = count(array_filter($per_day, fn(int $n): bool => $n >= TEAMCHECK_UNLOCK_ROUNDS));
    return ['day' => $today, 'rounds' => $per_day[$today] ?? 0, 'days' => $days, 'f' => teamcheck_progress_marker()];
}

/* the stored progress (JSON of pok_teams_tbl.teamcheck_progress, varchar(100)) if it is current, else null (missing, or
   computed with another rule: other count-from day, the former 60-day window): then it is computed again */
function teamcheck_stored_progress(?string $json): ?array
{
    $progress = is_string($json) ? json_decode($json, true) : null;
    return is_array($progress) && ($progress['f'] ?? null) === teamcheck_progress_marker() ? $progress : null;
}

/* does the snapshot $roundstat_id count for 3x3x3? */
function teamcheck_round_counts(mysqli $link, int $roundstat_id): bool
{
    $sql = $link->prepare("select count(1) n from pok_roundstats_tbl r where r.id = ? and " . TEAMCHECK_ROUND_SQL);
    $late = LATE_CARD_KEY;
    $sql->bind_param('is', $roundstat_id, $late);
    $sql->execute();
    $counts = (int)$sql->get_result()->fetch_assoc()['n'] > 0;
    $sql->close();
    return $counts;
}

/*
 * start_new_round(): stores the progress of a locked team and unlocks it once 3x3x3 is reached (one statement, only
 * while still locked). Only this path unlocks (Andreas: when someone stores a round).
 */
function teamcheck_store_progress(mysqli $link, string $t, array $progress): void
{
    $json = json_encode($progress);
    $unlock = $progress['days'] >= TEAMCHECK_UNLOCK_DAYS ? 1 : 0;
    $sql = $link->prepare("update pok_teams_tbl
                              set teamcheck_progress = ?
                                 ,teamcheck_unlocked_at = if(? = 1, current_timestamp, null)
                            where id = ? and teamcheck_unlocked_at is null");
    $sql->bind_param('sis', $json, $unlock, $t);
    $sql->execute();
    $sql->close();
}

/*
 * dao.php: stores the computed progress of a locked team once (only while the stored value is still $old - none, or
 * one computed with another rule (marker) - so it never overwrites the progress a concurrent New round just wrote). Never unlocks: a team that already meets the rule (after the deploy,
 * or locked again in stats.php) is unlocked by its next counting round.
 */
function teamcheck_store_progress_once(mysqli $link, string $t, array $progress, ?string $old): void
{
    $json = json_encode($progress);
    $sql = $link->prepare("update pok_teams_tbl set teamcheck_progress = ?
                            where id = ? and teamcheck_unlocked_at is null
                              and (teamcheck_progress is null or teamcheck_progress = ?)");
    $sql->bind_param('sss', $json, $t, $old);
    $sql->execute();
    $sql->close();
}

/*
 * start_new_round() after its snapshot $roundstat_id (null = none, e.g. no player): while the team is locked, the
 * progress is computed again if the round counts (or was never computed) and the team is unlocked once 3x3x3 is
 * reached. Runs in the caller's transaction with the team row locked. A missing schema is skipped (logged once per
 * call); anything else is rethrown like the other steps of the new round.
 */
function teamcheck_after_round(mysqli $link, string $t, ?int $roundstat_id): void
{
    try {
        $sql = $link->prepare("select teamcheck_unlocked_at, teamcheck_progress from pok_teams_tbl where id = ?");
        $sql->bind_param('s', $t);
        $sql->execute();
        $row = $sql->get_result()->fetch_assoc();
        $sql->close();
        if (!is_array($row) || $row['teamcheck_unlocked_at'] !== null) return;
        $counts = $roundstat_id !== null && teamcheck_round_counts($link, $roundstat_id);
        // nothing changed (the day rolls over in the dao) - unless the stored progress is missing or out of date
        if (!$counts && teamcheck_stored_progress($row['teamcheck_progress']) !== null) return;
        teamcheck_store_progress($link, $t, teamcheck_progress_compute($link, $t));
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
    }
}

/* ---------- dao.php ---------- */

/*
 * The object teamcheck of dao.php (getDao()): {unlocked, unlocked_at (ISO 8601 UTC or null), on (the team switch,
 * only true once unlocked), progress {days_done 0..3, days_needed, rounds_today, rounds_needed, players_needed}}.
 * One read of the team row; the progress was stored by the last counting round (rounds_today 0 if that was on another
 * day). Only a locked team without stored progress (e.g. after the deploy) computes it once and stores it; dao.php
 * never unlocks (only start_new_round() does). null without the schema.
 */
/* the team row for teamcheck_dao(); teamcheck_rev null while the column is missing (code deployed before the schema) */
function teamcheck_dao_row(mysqli $link, string $t): ?array
{
    static $with_rev = true;
    if ($with_rev) {
        try {
            $sql = $link->prepare("select unix_timestamp(teamcheck_unlocked_at) unlocked_ts, teamcheck_on, teamcheck_progress,
                                          teamcheck_rev from pok_teams_tbl where id = ?");
        } catch (mysqli_sql_exception $e) {
            if ($e->getCode() !== 1054) throw $e;
            $with_rev = false;
        }
    }
    if (!$with_rev) {
        $sql = $link->prepare("select unix_timestamp(teamcheck_unlocked_at) unlocked_ts, teamcheck_on, teamcheck_progress,
                                      null teamcheck_rev from pok_teams_tbl where id = ?");
    }
    $sql->bind_param('s', $t);
    $sql->execute();
    $row = $sql->get_result()->fetch_assoc();
    $sql->close();
    return is_array($row) ? $row : null;
}

/* the answers of board $t changed (answer, admin delete or test answers): dao "teamcheck.rev" moves on, so open boards
   load the tile again after the pull of notify_team(). Without the column (block "B-180 rev" not run yet) nothing. */
function teamcheck_bump_rev(mysqli $link, string $t): void
{
    try {
        $sql = $link->prepare("update pok_teams_tbl set teamcheck_rev = teamcheck_rev + 1 where id = ?");
        $sql->bind_param('s', $t);
        $sql->execute();
        $sql->close();
    } catch (mysqli_sql_exception $e) {
        if ($e->getCode() !== 1054) throw $e;
    }
}

function teamcheck_dao(mysqli $link, string $t): ?array
{
    try {
        $row = teamcheck_dao_row($link, $t);
        if (!is_array($row)) return null;
        $unlocked = $row['unlocked_ts'] !== null;
        $progress = teamcheck_stored_progress($row['teamcheck_progress']);
        if (!$unlocked && $progress === null) {
            $progress = teamcheck_progress_compute($link, $t);
            teamcheck_store_progress_once($link, $t, $progress, $row['teamcheck_progress']);
        }
        $today = teamcheck_day(time());
        $days = $unlocked ? TEAMCHECK_UNLOCK_DAYS : min(TEAMCHECK_UNLOCK_DAYS, (int)($progress['days'] ?? 0));
        $rounds = !$unlocked && ($progress['day'] ?? null) === $today ? (int)($progress['rounds'] ?? 0) : 0;
        return [
            'unlocked' => $unlocked,
            'unlocked_at' => $unlocked ? gmdate('Y-m-d\TH:i:s\Z', (int)$row['unlocked_ts']) : null,
            'on' => $unlocked && (int)$row['teamcheck_on'] === 1,
            // live status (Andreas, 2026-12-15): changes with every stored answer of the board (no who, no what);
            // only while the Team-Check is usable, null without the column (block "B-180 rev" not run yet)
            'rev' => $unlocked && (int)$row['teamcheck_on'] === 1 && $row['teamcheck_rev'] !== null
                ? (int)$row['teamcheck_rev'] : null,
            'progress' => [
                'days_done' => $days,
                'days_needed' => TEAMCHECK_UNLOCK_DAYS,
                'rounds_today' => $rounds,
                'rounds_needed' => TEAMCHECK_UNLOCK_ROUNDS,
                'players_needed' => TEAMCHECK_UNLOCK_PLAYERS,
            ],
        ];
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
        return null;
    }
}

/* ---------- stats.php (admin) ---------- */

/* the state of a team for the admin: null for an unknown team (or without the schema) */
function teamcheck_admin_state(mysqli $link, string $t): ?array
{
    $sql = $link->prepare("select /*+ MAX_EXECUTION_TIME(" . TEAMCHECK_ADMIN_MAX_MS . ") */
                                  teamcheck_unlocked_at, teamcheck_on, teamcheck_progress from pok_teams_tbl where id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $row = $sql->get_result()->fetch_assoc();
    $sql->close();
    if (!is_array($row)) return null;
    $sql = $link->prepare("select /*+ MAX_EXECUTION_TIME(" . TEAMCHECK_ADMIN_MAX_MS . ") */ count(1) answers, count(distinct person_hash) persons, min(answer_date) first_day,
                                  max(answer_date) last_day
                             from pok_teamcheck_answers_tbl where team_id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $answers = $sql->get_result()->fetch_assoc();
    $sql->close();
    // step 4: the evaluation as the tile gets it, plus the value of every topic (ONLY here, for the admin)
    $content = teamcheck_content();
    $numbers = teamcheck_numbers($link, $t, teamcheck_day(time()), true);
    $evaluation = $content === null ? null : teamcheck_evaluate($content, $numbers['rows'], $numbers['persons']);
    return ['unlocked_at' => $row['teamcheck_unlocked_at'], 'on' => (int)$row['teamcheck_on'] === 1,
            'progress' => teamcheck_progress_compute($link, $t, true), 'answers' => (int)$answers['answers'],
            'persons' => (int)$answers['persons'], 'first_day' => $answers['first_day'], 'last_day' => $answers['last_day'],
            'evaluation' => $evaluation, 'answered_week' => $numbers['answered_week'],
            'active_week' => max($numbers['active_week'], $numbers['answered_week'])];
}

/*
 * The unlock funnel for stats.php (counts only, no board ids): from the progress the boards store themselves
 * (pok_teams_tbl.teamcheck_progress, written by every counting round with the rule of teamcheck_progress_compute(),
 * days in Europe/Berlin in PHP) - the same value the badge shows, and no scan of the rounds (constant cost however
 * many rounds pile up; one pass over pok_teams_tbl). Only progress of the current rule (marker "f") counts.
 * started: at least 1 counting round, no full day yet (the rounds of the day of the last counting round);
 * days_1 / days_2 / days_3: locked with that many full days (3 = unlocks with its next counting round, e.g. locked
 * again in stats.php); unlocked: total, of those switched off, unlocked in the last 7 days. null without the schema.
 */
function teamcheck_admin_funnel(mysqli $link): ?array
{
    $days = "json_extract(teamcheck_progress, '$.days')";
    $current = "teamcheck_unlocked_at is null and json_unquote(json_extract(teamcheck_progress, '$.f')) = ?";
    try {
        $sql = $link->prepare("select /*+ MAX_EXECUTION_TIME(" . TEAMCHECK_ADMIN_MAX_MS . ") */
                                      ifnull(sum($current and $days = 0 and json_extract(teamcheck_progress, '$.rounds') >= 1), 0) started
                                     ,ifnull(sum($current and $days = 1), 0) days_1
                                     ,ifnull(sum($current and $days = 2), 0) days_2
                                     ,ifnull(sum($current and $days >= " . TEAMCHECK_UNLOCK_DAYS . "), 0) days_3
                                     ,ifnull(sum(teamcheck_unlocked_at is not null), 0) unlocked
                                     ,ifnull(sum(teamcheck_unlocked_at is not null and teamcheck_on = 0), 0) unlocked_off
                                     ,ifnull(sum(teamcheck_unlocked_at >= current_timestamp - interval 7 day), 0) unlocked_7d
                                 from pok_teams_tbl
                                where teamcheck_progress is not null or teamcheck_unlocked_at is not null");
        $marker = teamcheck_progress_marker();
        $sql->bind_param('ssss', $marker, $marker, $marker, $marker);
        $sql->execute();
        $row = $sql->get_result()->fetch_assoc();
        $sql->close();
        return array_map('intval', $row) + teamcheck_admin_funnel_answers($link);
    } catch (mysqli_sql_exception $e) {
        if (!is_missing_schema_error($e)) throw $e;
        return null;
    }
}

/*
 * After the unlock (teamcheck_admin_funnel()): unlocked boards with answers, and of those with a first assessment
 * (TEAMCHECK_MIN_PERSONS persons and TEAMCHECK_MIN_TOPICS evaluable topics, i.e. topics with at least
 * TEAMCHECK_MIN_TOPIC_ANSWERS answers with a value - the rule of teamcheck_evaluate(), statements unknown to
 * teamcheck.json left out; a board showing a topic before it has that many topics is not counted); answers and
 * different persons of the last TEAMCHECK_ACTIVE_DAYS days (Berlin) on all boards. Counts only.
 * Reads: the unlocked boards (the pass over pok_teams_tbl) and their answers by primary key range, grouped per board
 * and statement (at most boards x statements rows, not per answer); the last days by the key answer_date.
 */
function teamcheck_admin_funnel_answers(mysqli $link): array
{
    $hint = "/*+ MAX_EXECUTION_TIME(" . TEAMCHECK_ADMIN_MAX_MS . ") */";
    $persons = [];
    $sql = $link->prepare("select $hint t.id team, count(distinct a.person_hash) persons
                             from pok_teams_tbl t join pok_teamcheck_answers_tbl a on a.team_id = t.id
                            where t.teamcheck_unlocked_at is not null
                            group by t.id");
    $sql->execute();
    foreach ($sql->get_result()->fetch_all(MYSQLI_ASSOC) as $r) $persons[$r['team']] = (int)$r['persons'];
    $sql->close();
    $content = teamcheck_content();
    $valued = []; // team => topic => answers with a value
    $sql = $link->prepare("select $hint t.id team, a.statement_id, count(a.value) n
                             from pok_teams_tbl t join pok_teamcheck_answers_tbl a on a.team_id = t.id
                            where t.teamcheck_unlocked_at is not null
                            group by t.id, a.statement_id");
    $sql->execute();
    foreach ($sql->get_result()->fetch_all(MYSQLI_ASSOC) as $r) {
        $topic = $content['statements'][$r['statement_id']]['topic'] ?? null;
        if ($topic === null) continue;
        $valued[$r['team']][$topic] = ($valued[$r['team']][$topic] ?? 0) + (int)$r['n'];
    }
    $sql->close();
    $assessed = 0;
    foreach ($persons as $team => $n) {
        $evaluable = array_filter($valued[$team] ?? [], fn(int $v): bool => $v >= TEAMCHECK_MIN_TOPIC_ANSWERS);
        if ($n >= TEAMCHECK_MIN_PERSONS && count($evaluable) >= TEAMCHECK_MIN_TOPICS) $assessed++;
    }
    $from = (new DateTimeImmutable(teamcheck_day(time())))->modify('-' . (TEAMCHECK_ACTIVE_DAYS - 1) . ' days')->format('Y-m-d');
    $sql = $link->prepare("select $hint count(1) answers, count(distinct person_hash) persons
                             from pok_teamcheck_answers_tbl where answer_date >= ?");
    $sql->bind_param('s', $from);
    $sql->execute();
    $week = $sql->get_result()->fetch_assoc();
    $sql->close();
    return ['unlocked_answers' => count($persons), 'unlocked_assessed' => $assessed,
            'answers_week' => (int)$week['answers'], 'persons_week' => (int)$week['persons']];
}

/* unlock now ($unlock true) or lock again (unlocked_at and the stored progress null: badge and toast again with the
   next counting round of the board - dao.php never unlocks) */
function teamcheck_admin_set_unlocked(mysqli $link, string $t, bool $unlock): void
{
    $sql = $unlock
        ? $link->prepare("update pok_teams_tbl set teamcheck_unlocked_at = ifnull(teamcheck_unlocked_at, current_timestamp)
                           where id = ?")
        : $link->prepare("update pok_teams_tbl set teamcheck_unlocked_at = null, teamcheck_progress = null where id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $sql->close();
}

/* deletes all answers of a team; returns their number */
function teamcheck_delete_answers(mysqli $link, string $t): int
{
    $sql = $link->prepare("delete from pok_teamcheck_answers_tbl where team_id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $deleted = $sql->affected_rows;
    $sql->close();
    teamcheck_bump_rev($link, $t);
    return $deleted;
}

/*
 * Test answers (only with TEAMCHECK_TEST_TOOLS): $answers random answers of $persons made-up persons (random hashes)
 * on the last $days days (Berlin), statements of teamcheck.json that are not retired, values 3..0 or (rarely) null.
 * One answer per person and day (the primary key): pairs already taken are skipped. Returns the number written.
 */
function teamcheck_generate_answers(mysqli $link, string $t, int $answers, int $persons, int $days): int
{
    $content = teamcheck_content();
    if ($content === null) return 0;
    $ids = array_keys(array_filter($content['statements'], fn(array $s): bool => !$s['retired']));
    $hashes = [];
    for ($i = 0; $i < $persons; $i++) $hashes[] = bin2hex(random_bytes(32));
    $sql = $link->prepare("insert ignore into pok_teamcheck_answers_tbl (team_id, answer_date, person_hash, statement_id, value)
                           values (?, ?, ?, ?, ?)");
    $written = 0;
    for ($i = 0; $i < $answers * 3 && $written < $answers; $i++) {
        $day = teamcheck_day(time() - random_int(0, max(0, $days - 1)) * 86400);
        $hash = $hashes[random_int(0, $persons - 1)];
        $id = $ids[random_int(0, count($ids) - 1)];
        $value = random_int(0, 9) === 0 ? null : TEAMCHECK_VALUES[random_int(0, 3)];
        $sql->bind_param('ssssi', $t, $day, $hash, $id, $value);
        $sql->execute();
        $written += $sql->affected_rows;
    }
    $sql->close();
    teamcheck_bump_rev($link, $t);
    return $written;
}

/* ---------- statement of the day (step 3) ----------
 * api/teamcheck_today.php and api/teamcheck_answer.php. Pseudonymous: they never read the UID (no X-Poker-User, no
 * get_uid()); the person is person_hash = SHA-256 (hex) of a random browser secret and the team, computed in the
 * browser. The server only checks its format and never logs it (nor the answer). */

const TEAMCHECK_HASH_PATTERN = '/^[0-9a-f]{64}$/D';
const TEAMCHECK_LANGS = ['de', 'en'];

/* the person_hash of a request (POST body field $name): the value if it is 64 lower-case hex characters, else '' */
function teamcheck_hash_param(string $name = 'h'): string
{
    $value = filter_input(INPUT_POST, $name);
    return is_string($value) && preg_match(TEAMCHECK_HASH_PATTERN, $value) ? $value : '';
}

/* Team-Check usable on board $t: unlocked and switched on; else ApiError 409 teamcheck_locked / teamcheck_off */
function teamcheck_require_active(mysqli $link, string $t): void
{
    $sql = $link->prepare("select teamcheck_unlocked_at, teamcheck_on from pok_teams_tbl where id = ?");
    $sql->bind_param('s', $t);
    $sql->execute();
    $row = $sql->get_result()->fetch_assoc();
    $sql->close();
    if (!is_array($row) || $row['teamcheck_unlocked_at'] === null) throw new ApiError(409, 'teamcheck_locked');
    if ((int)$row['teamcheck_on'] !== 1) throw new ApiError(409, 'teamcheck_off');
}

/* the content or ApiError 503 teamcheck_unavailable (teamcheck.json broken, see the PHP log) */
function teamcheck_require_content(): array
{
    $content = teamcheck_content();
    if ($content === null) throw new ApiError(503, 'teamcheck_unavailable');
    return $content;
}

/* has person $hash answered on board $t on $day already? (primary key lookup) */
function teamcheck_answered(mysqli $link, string $t, string $day, #[\SensitiveParameter] string $hash): bool
{
    $sql = $link->prepare("select count(1) n from pok_teamcheck_answers_tbl where team_id = ? and answer_date = ? and person_hash = ?");
    $sql->bind_param('sss', $t, $day, $hash);
    $sql->execute();
    $n = (int)$sql->get_result()->fetch_assoc()['n'];
    $sql->close();
    return $n > 0;
}

/*
 * The statement of the day for person $hash on board $t (pure: no I/O). $answered = statement id => true if it was
 * answered on the board today (false: only on earlier days); ids missing there were never answered (within the 12
 * months kept). Candidates, the first non-empty group wins: never answered and not today; not answered today
 * (repetitions over time are fine); all. retired never. Within the group the statement with the highest
 * sha256(hash|day|id) wins (rendezvous hashing): stable per person and day, different persons spread over different
 * statements, and when a statement leaves the group (someone answered it today) only the persons who had exactly that
 * one get another. null if there is no statement at all.
 */
function teamcheck_pick(array $content, array $answered, #[\SensitiveParameter] string $hash, string $day): ?string
{
    $groups = [[], [], []];
    foreach ($content['statements'] as $id => $s) {
        if ($s['retired']) continue;
        $groups[2][] = $id;
        if (($answered[$id] ?? false) === true) continue;
        $groups[1][] = $id;
        if (!array_key_exists($id, $answered)) $groups[0][] = $id;
    }
    foreach ($groups as $ids) {
        if ($ids === []) continue;
        $best = null;
        $best_key = '';
        foreach ($ids as $id) {
            $key = hash('sha256', $hash . '|' . $day . '|' . $id);
            if ($best === null || strcmp($key, $best_key) > 0) {
                $best = (string)$id;
                $best_key = $key;
            }
        }
        return $best;
    }
    return null;
}

/*
 * api/teamcheck_today.php: {date, answered_today: true, status} or {date, answered_today: false, status, statement: {id,
 * text, lang, topic: {id, title, lang}}} (status: teamcheck_status()) in language $lang (de|en; en missing -> de, "lang" says which one came).
 * ApiError 409 teamcheck_locked|teamcheck_off, 503 teamcheck_unavailable.
 */
function teamcheck_today(mysqli $link, string $t, #[\SensitiveParameter] string $hash, string $lang): array
{
    teamcheck_require_active($link, $t);
    $content = teamcheck_require_content();
    $day = teamcheck_day(time());
    $status = teamcheck_status($link, $t, $content, $day, $lang);
    if (teamcheck_answered($link, $t, $day, $hash)) return ['date' => $day, 'answered_today' => true, 'status' => $status];

    $sql = $link->prepare("select statement_id, max(answer_date = ?) today from pok_teamcheck_answers_tbl
                            where team_id = ? group by statement_id");
    $sql->bind_param('ss', $day, $t);
    $sql->execute();
    $answered = [];
    foreach ($sql->get_result()->fetch_all(MYSQLI_ASSOC) as $row) {
        $answered[$row['statement_id']] = (int)$row['today'] === 1;
    }
    $sql->close();
    $id = teamcheck_pick($content, $answered, $hash, $day);
    if ($id === null) throw new ApiError(503, 'teamcheck_unavailable');
    $s = $content['statements'][$id];
    $topic = $content['topics'][$s['topic']];
    $text_lang = $lang === 'en' && $s['en'] !== null ? 'en' : 'de';
    $title_lang = $lang === 'en' && $topic['title_en'] !== null ? 'en' : 'de';
    return ['date' => $day, 'answered_today' => false, 'status' => $status, 'statement' => [
        'id' => $id,
        'text' => $text_lang === 'en' ? $s['en'] : $s['de'],
        'lang' => $text_lang,
        'topic' => ['id' => $topic['id'], 'title' => $title_lang === 'en' ? $topic['title_en'] : $topic['title_de'],
                    'lang' => $title_lang],
    ]];
}

/*
 * api/teamcheck_answer.php: stores the answer of person $hash for today (Berlin): statement $statement_id (known, not
 * retired - checked by the caller), $value 3..0 or null ("makes no sense for us"). Any valid statement is accepted
 * (the server keeps no state of what it showed). ApiError 409 teamcheck_locked|teamcheck_off|already_answered (one
 * answer per board, day and person: the primary key), 429 too_many_answers (TEAMCHECK_MAX_ANSWERS_PER_DAY per board).
 * Returns the date. The duplicate key error is caught and never logged (its message would contain the hash).
 */
function teamcheck_answer(mysqli $link, string $t, #[\SensitiveParameter] string $hash, string $statement_id, ?int $value): string
{
    teamcheck_require_active($link, $t);
    $day = teamcheck_day(time());
    if (teamcheck_answered($link, $t, $day, $hash)) throw new ApiError(409, 'already_answered');
    $sql = $link->prepare("select count(1) n from pok_teamcheck_answers_tbl where team_id = ? and answer_date = ?");
    $sql->bind_param('ss', $t, $day);
    $sql->execute();
    $n = (int)$sql->get_result()->fetch_assoc()['n'];
    $sql->close();
    if ($n >= TEAMCHECK_MAX_ANSWERS_PER_DAY) throw new ApiError(429, 'too_many_answers');
    try {
        $sql = $link->prepare("insert into pok_teamcheck_answers_tbl (team_id, answer_date, person_hash, statement_id, value)
                               values (?, ?, ?, ?, ?)");
        $sql->bind_param('ssssi', $t, $day, $hash, $statement_id, $value);
        $sql->execute();
        $sql->close();
    } catch (mysqli_sql_exception $e) {
        if ($e->getCode() === 1062) throw new ApiError(409, 'already_answered'); // a second window was faster
        throw new RuntimeException('teamcheck answer not stored (mysql error ' . $e->getCode() . ')');
    }
    teamcheck_bump_rev($link, $t); // after the insert (autocommit): a board loading on the new rev sees the answer
    return $day;
}

/* ---------- status and participation (step 4) ---------- */

const TEAMCHECK_REF = 'ref=agile-poker-teamcheck';
const TEAMCHECK_ACTIVE_DAYS = 7;          // "this week": today and the 6 days before (answers by date, Berlin)

/* the topic page with ?ref=... (or &ref=... if it has a query already; before a #fragment) */
function teamcheck_topic_url(string $page): string
{
    $hash_pos = strpos($page, '#');
    $base = $hash_pos === false ? $page : substr($page, 0, $hash_pos);
    $fragment = $hash_pos === false ? '' : substr($page, $hash_pos);
    return $base . (str_contains($base, '?') ? '&' : '?') . TEAMCHECK_REF . $fragment;
}

/*
 * The evaluation of board $t (pure): $rows = per statement and answer date [statement_id, age (days), n (answers with a
 * value), sum (of the values)], $persons = different persons of the board (12 months kept, plain count).
 * A topic is evaluable from TEAMCHECK_MIN_TOPIC_ANSWERS answers with a value ("makes no sense" does not count); its value
 * is the mean of the values weighted by 0.5^(age / TEAMCHECK_HALF_LIFE_DAYS). Nothing before TEAMCHECK_MIN_PERSONS
 * persons (privacy). Then evaluable topics from TEAMCHECK_SHOW_MIN on are shown at once, at most TEAMCHECK_MAX_TOPICS,
 * the strongest first: alert ("!") if the strongest reaches TEAMCHECK_THRESHOLD, else notice. Without such a topic:
 * calm from TEAMCHECK_MIN_TOPICS evaluable topics, else collecting (Andreas, 2026-12-15). Statements unknown to
 * teamcheck.json are left out of the topics (retired ones stay: their answers still say something about the topic).
 * progress (0..100, collecting at most 99) = the smaller of persons (up to TEAMCHECK_MIN_PERSONS) / TEAMCHECK_MIN_PERSONS
 * and the answers with a value of the TEAMCHECK_MIN_TOPICS topics with the most of them, each up to
 * TEAMCHECK_MIN_TOPIC_ANSWERS, over TEAMCHECK_MIN_TOPICS * TEAMCHECK_MIN_TOPIC_ANSWERS (e.g. 2, 1, 1 and 3 persons: 44).
 * Returns [state collecting|calm|notice|alert, progress, persons_missing, topics_missing (admin), topics (notice/alert:
 * ids, strongest first), values (id => [n, mean] of every topic with answers - ONLY for the admin)].
 */
function teamcheck_evaluate(array $content, array $rows, int $persons): array
{
    $topics = [];
    foreach ($rows as $r) {
        $s = $content['statements'][$r['statement_id']] ?? null;
        if ($s === null || (int)$r['n'] === 0) continue;
        $w = 0.5 ** ((int)$r['age'] / TEAMCHECK_HALF_LIFE_DAYS);
        $topic = &$topics[$s['topic']];
        $topic['n'] = ($topic['n'] ?? 0) + (int)$r['n'];
        $topic['w'] = ($topic['w'] ?? 0.0) + $w * (int)$r['n'];
        $topic['ws'] = ($topic['ws'] ?? 0.0) + $w * (int)$r['sum'];
        unset($topic);
    }
    $values = [];
    foreach ($topics as $id => $topic) {
        $values[$id] = ['n' => $topic['n'], 'mean' => $topic['w'] > 0 ? $topic['ws'] / $topic['w'] : null];
    }
    $persons_missing = max(0, TEAMCHECK_MIN_PERSONS - $persons);
    $evaluable = array_filter($values, fn(array $v): bool => $v['n'] >= TEAMCHECK_MIN_TOPIC_ANSWERS && $v['mean'] !== null);
    $topics_missing = max(0, TEAMCHECK_MIN_TOPICS - count($evaluable));
    $counts = array_map(fn(array $v): int => min((int)$v['n'], TEAMCHECK_MIN_TOPIC_ANSWERS), $values);
    rsort($counts);
    $topics_part = array_sum(array_slice($counts, 0, TEAMCHECK_MIN_TOPICS)) / max(1, TEAMCHECK_MIN_TOPICS * TEAMCHECK_MIN_TOPIC_ANSWERS);
    $persons_part = min($persons, TEAMCHECK_MIN_PERSONS) / max(1, TEAMCHECK_MIN_PERSONS);
    $progress = (int)round(100 * min($topics_part, $persons_part));
    $out = ['progress' => $progress, 'persons_missing' => $persons_missing, 'topics_missing' => $topics_missing,
            'topics' => [], 'values' => $values];
    $collecting = ['state' => 'collecting', 'progress' => min($progress, 99)] + $out;
    if ($persons_missing > 0) return $collecting;
    $shown = array_filter($evaluable, fn(array $v): bool => $v['mean'] >= min(TEAMCHECK_SHOW_MIN, TEAMCHECK_THRESHOLD));
    uksort($shown, fn($a, $b): int => [$shown[$b]['mean'], $a] <=> [$shown[$a]['mean'], $b]);
    // nothing stands out: "calm" only if enough topics could be judged, else we just know too little yet
    if ($shown === []) return $topics_missing > 0 ? $collecting : ['state' => 'calm'] + $out;
    $out['topics'] = array_slice(array_map('strval', array_keys($shown)), 0, TEAMCHECK_MAX_TOPICS);
    // the strongest topic decides: "!" only if it reaches the threshold (sorted, so it is the first one)
    return ['state' => reset($shown)['mean'] >= TEAMCHECK_THRESHOLD ? 'alert' : 'notice'] + $out;
}

/*
 * The raw numbers of board $t on $day (Berlin): ['rows' => per statement and date, 'answers', 'persons', 'answered_week'
 * (different persons with an answer in the last TEAMCHECK_ACTIVE_DAYS days), 'active_week' (people at the board in the
 * last TEAMCHECK_ACTIVE_DAYS days: players and observers of pok_players_tbl with a callback since then; only with $admin,
 * else 0)].
 * Three reads by index: the answers of the board (primary key range on team_id, at most 12 months, a few thousand rows
 * even for a daily team), the players of the board (key team_id). $admin: with MAX_EXECUTION_TIME (stats.php).
 */
function teamcheck_numbers(mysqli $link, string $t, string $day, bool $admin = false): array
{
    $hint = $admin ? "/*+ MAX_EXECUTION_TIME(" . TEAMCHECK_ADMIN_MAX_MS . ") */ " : "";
    $sql = $link->prepare("select " . $hint . "statement_id, datediff(?, answer_date) age, count(value) n, ifnull(sum(value), 0) sum
                             from pok_teamcheck_answers_tbl where team_id = ? group by statement_id, answer_date");
    $sql->bind_param('ss', $day, $t);
    $sql->execute();
    $rows = $sql->get_result()->fetch_all(MYSQLI_ASSOC);
    $sql->close();
    $week_start = (new DateTimeImmutable($day))->modify('-' . (TEAMCHECK_ACTIVE_DAYS - 1) . ' days')->format('Y-m-d');
    $sql = $link->prepare("select " . $hint . "count(1) answers, count(distinct person_hash) persons,
                                  count(distinct case when answer_date >= ? then person_hash end) answered_week
                             from pok_teamcheck_answers_tbl where team_id = ?");
    $sql->bind_param('ss', $week_start, $t);
    $sql->execute();
    $counts = $sql->get_result()->fetch_assoc();
    $sql->close();
    $active = 0; // people at the board: only the admin shows "who takes part" (not sent to the board, Andreas 2026-12-15)
    if ($admin) {
        $sql = $link->prepare("select " . $hint . "count(1) n from pok_players_tbl
                                where team_id = ? and last_callback_time >= timestampadd(DAY, -" . TEAMCHECK_ACTIVE_DAYS . ", current_timestamp)");
        $sql->bind_param('s', $t);
        $sql->execute();
        $active = (int)$sql->get_result()->fetch_assoc()['n'];
        $sql->close();
    }
    return ['rows' => $rows, 'answers' => (int)$counts['answers'], 'persons' => (int)$counts['persons'],
            'answered_week' => (int)$counts['answered_week'], 'active_week' => $active];
}

/*
 * status of api/teamcheck_today.php: {state: collecting, progress (0..99)} | {state: calm} |
 * {state: notice|alert, topics: [{id, title, title_lang, url, url_lang}] (1..3, strongest first)}. Never values of
 * statements, persons or topics. "Who takes part" (answered_week / active_week) is not sent to the board (Andreas,
 * 2026-12-15: "Woche wirkt künstlich"); only the admin in stats.php shows it.
 */
function teamcheck_status(mysqli $link, string $t, array $content, string $day, string $lang): array
{
    $numbers = teamcheck_numbers($link, $t, $day);
    $e = teamcheck_evaluate($content, $numbers['rows'], $numbers['persons']);
    $status = ['state' => $e['state']];
    if ($e['state'] === 'collecting') {
        $status['progress'] = $e['progress'];                      // 0..99, the way to the first assessment
    }
    if ($e['state'] === 'alert' || $e['state'] === 'notice') {
        $status['topics'] = array_map(function (string $id) use ($content, $lang): array {
            $topic = $content['topics'][$id];
            $title_lang = $lang === 'en' && $topic['title_en'] !== null ? 'en' : 'de';
            return ['id' => $id, 'title' => $title_lang === 'en' ? $topic['title_en'] : $topic['title_de'],
                    'title_lang' => $title_lang, 'url' => teamcheck_topic_url($topic['page']), 'url_lang' => $topic['page_lang']];
        }, $e['topics']);
    }
    return $status;
}
