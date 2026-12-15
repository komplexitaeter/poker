<?php
error_reporting(E_ALL);
ini_set('display_errors', 'off'); 
ini_set('log_errors', 'on');

const _MYSQL_HOST = 'localhost';
const _MYSQL_USER = 'root';
const _MYSQL_PWD = 'root';
const _MYSQL_DB = 'pok';
const _MYSQL_PORT = 3306;

// stats.php login (B-63): htpasswd file with bcrypt entries (htpasswd -B -C 12), default /etc/nginx/poker-stats.htpasswd
// const STATS_HTPASSWD = '/etc/nginx/poker-stats.htpasswd';
// required for the stats.php login, create with: php -r 'echo bin2hex(random_bytes(32)), "\n";'
// const STATS_COOKIE_SECRET = '<64 hex chars>';

// B-81: UDP port of poker-msg for notifications from the API ("pull:<team_id>" to 127.0.0.1), default 8444.
// Only needed if poker-msg runs with a different POKER_MSG_NOTIFY_PORT.
// const _POKER_MSG_NOTIFY_PORT = 8444;

// B-98: limits of custom card sets: sets per team (default 5) and cards per set (default 20)
// const _CUSTOM_SETS_MAX = 5;
// const _CUSTOM_CARDS_MAX = 20;

// B-150: optional public base URL for absolute links in /api/v1 answers and the curl examples of the doc page /api/v1/
// (never taken from the Host header); without it the links are relative ('/?t=...').
// const _PUBLIC_BASE_URL = 'https://poker.komplexitaeter.de';

// B-180 Team-Check: stats.php "Generate test answers" (random answers of made-up persons) - staging only, never live
// const _TEAMCHECK_TEST_TOOLS = true;
// B-180: rounds count for the Team-Check unlock (3x3x3) from this day on, every day since then (no window; Europe/Berlin,
// YYYY-MM-DD; default 2026-12-16: every board starts at 0, nothing is unlocked retroactively)
// const _TEAMCHECK_COUNT_FROM = '2026-12-16';
// B-180: start values of the evaluation (api/lib_teamcheck.php), e.g. lower on staging to test it
// const _TEAMCHECK_MIN_PERSONS = 3;
// const _TEAMCHECK_MIN_ANSWERS = 10;
// const _TEAMCHECK_MIN_TOPIC_ANSWERS = 3;
// const _TEAMCHECK_HALF_LIFE_DAYS = 28;
// const _TEAMCHECK_THRESHOLD = 2.0;
// B-180: once a topic reaches the threshold, the strongest topics from this mean on are shown (at most _MAX_TOPICS)
// const _TEAMCHECK_SHOW_MIN = 1.5;
// const _TEAMCHECK_MAX_TOPICS = 3;
// B-180: "calm" only once this many topics have enough answers with a value (else still collecting)
// const _TEAMCHECK_MIN_TOPICS = 3;
// B-180: at most this many Team-Check answers per board and day (rough limit against misuse)
// const _TEAMCHECK_MAX_ANSWERS_PER_DAY = 200;
