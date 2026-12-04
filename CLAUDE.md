# CLAUDE.md – Agile Poker (komplexitaeter)

Planning-Poker-Webanwendung für verteilte Teams. Live: https://poker.komplexitaeter.de
(bzw. https://app.komplexitaeter.de). Lizenz: GPL-3.0.

> **Sprache: Antworte im Chat immer auf Deutsch** – auch bei langen technischen Antworten, Statusmeldungen und
> Zusammenfassungen. Englisch nur für Code, Kommentare, Commit-Messages und Oberflächentexte der App.

> Grundsatz: **pragmatisch bleiben.** Kleines Team (drei Personen), kleine App. Lieber einfache, verständliche
> Lösungen als „richtige“ Architektur.

## Systemüberblick

Die Anwendung besteht aus zwei Repositories:

| Repo | Zweck | Laufzeit |
|---|---|---|
| `komplexitaeter/poker` (dieses) | Web-App: HTML/CSS/JS-Frontend, PHP-API, MySQL-Schema | nginx + PHP 8.4-FPM |
| `komplexitaeter/poker-msg` | WebSocket-Benachrichtigungsserver (Ratchet, `cboden/ratchet ^0.4`) | PHP-CLI unter supervisor, `127.0.0.1:8443`, Event-Loop über PHP-Erweiterung `ev` |

Datenfluss bei einer Änderung am Board (seit B-81):

1. Client ruft per `fetch` einen Endpunkt in `api/*.php` auf (GET-Parameter, auch für schreibende Aktionen;
   `apiWrite()` in `script/script.js`).
2. Die API benachrichtigt nach erfolgreichem Schreiben selbst poker-msg per UDP (`pull:<team_id>` an
   `127.0.0.1:8444`, `notify_team()` in `api/lib.php`). Der Browser sendet **kein** `push` mehr; die WebSocket-Verbindung
   (`/poker-msg`, von nginx auf `127.0.0.1:8443` weitergeleitet) dient nur zum Empfangen.
3. `poker-msg` schickt allen Verbindungen mit derselben Team-Subscription (`subscribe:<team_id>`) ein `pull`
   (Pulls je Team in 100-ms-Fenstern zusammengefasst) und jeder Verbindung alle 30 s ein `hb`.
4. Die Clients laden daraufhin den Zustand neu (`api/dao.php`). Der Schreiber lädt nach der API-Antwort zusätzlich
   selbst (auch bei HTTP-Fehler); `updateDao()` verwirft Antworten, die älter als der angezeigte Stand sind (B-92).
   Kommt 40 s lang weder `hb` noch `pull`, baut das Board die Verbindung neu auf (B-81, B-82).

`poker-msg` kennt keine Daten und keine Datenbank; es verteilt nur „pull“-Signale pro Team. Zustand liegt komplett in MySQL.

## Struktur `poker`

- `index.php` – Einstieg: gültige Team-ID (`?t=`) → `board.html`, sonst `init.html` bzw. Team anlegen.
- `board.html`, `init.html` – Seiten, kein Template-System.
- `script/script.js` – Board-Logik (Vanilla JS, globale `g*`-Variablen); seit B-14 ausgelagert als klassische
  `defer`-Skripte mit gemeinsamen Globals: `reactions.js` (Emoji-Leiste, Würfe, Nudge), `timer.js` (Stoppuhr/Timebox),
  `connection.js` (WebSocket, `apiWrite`/`fetchWrite`, Verbindungshinweis); dazu `topics.js`, `sidebar.js`, `cards.js`,
  `deck.js`, `script_deck.js`, `script_custom.js`, `script_feedback.js`, `script_team.js`. Neue Dateien vor `script.js`
  einbinden und auf oberster Ebene nichts aus anderen Dateien lesen (Ladereihenfolge).
  `script/types.ts` beschreibt nur JSON-Typen, es gibt keinen TypeScript-Build.
- `style/style.css` – ein Stylesheet, Light/Dark-Mode.
- `api/*.php` – ein Skript pro Aktion; gemeinsame Funktionen in `api/lib.php` (`db_init()`, `validate_team()`, …).
- `api/v1/` – öffentliche REST-API (B-150, Konzept `docs/api-v1-concept.md`). nginx schickt per `location ^~ /api/v1/`
  **jede** Anfrage fest an den Front-Controller `api/v1/index.php` (gleicher Block in `tests/e2e/setup.sh`); die
  übrigen Dateien dort sind per URL nicht erreichbar. `api/v1/routes.php` ist die **einzige Quelle** je Operation:
  daraus entstehen Routing, Validierung, `/api/v1/openapi.json`, die Doku-Seite `/api/v1/` und später die MCP-Tools
  (B-151); der E2E-Test führt ihre Beispiele aus. Router, Auth und Fehlerantworten in `api/v1/lib_v1.php`; die Logik
  steckt in Kernfunktionen `api/lib_core_*.php` (erster Parameter `$link`, dann der Actor; kein `echo`/`exit`/
  Superglobals), Fehler als `ApiError` (`api/lib.php`) → flacher Body `{error, message, param}`. Auth: entweder
  `Authorization: Bearer pok_…` (API-Schlüssel, ab B-150 PR 2) oder wie das Board UID im Header `X-Poker-User` plus
  Team in `X-Poker-Team` – nie UID, Team-ID oder Schlüssel in URL oder Body.
- `/mcp` (B-151, Konzept `docs/mcp-concept.md`) – MCP-Server für KI-Assistenten (Streamable HTTP, JSON-RPC per POST,
  zustandslos, **nicht versioniert**): nginx `location = /mcp` → derselbe Front-Controller `api/v1/index.php`
  (erkennt `DOCUMENT_URI`), Logik in `api/v1/lib_mcp.php`. Tools entstehen aus Routen mit `mcp`-Feld in `routes.php`
  plus `api/v1/mcp_tools.php` (was keine REST-Operation ist); Identität je Aufruf `team_id` + `uid` oder `api_key`.
  Warten (`wait_for_change`, `api/v1/lib_mcp_wait.php`) und Reaktionen (`lib_mcp_react.php`) gibt PHP per
  `X-Accel-Redirect` an poker-msg ab (interne nginx-Locations `/_mcp_wait/`, `/_mcp_react/`, `/_mcp_result/`, HTTP-Eingang
  von poker-msg auf `127.0.0.1:8445`) – kein PHP-Worker wartet. MCP-only-Routen liegen unter `/board/...` mit
  `public: false`, die öffentliche REST-API bleibt unverändert.
- `cards.json` – Kartensets und Sortierung.
- `stats.php` – interne Nutzungsstatistik mit eigener Anmeldeseite (B-63): prüft gegen die htpasswd-Datei
  `/etc/nginx/poker-stats.htpasswd` (nur bcrypt), angemeldet bleiben 30 Tage per signiertem Cookie
  (siehe `docs/stats-basic-auth.md`). Admin-Funktionen deshalb dort (POST an `stats.php` selbst), nicht als eigene `api/`-Endpunkte.
- `db_schema_pok.sql` – Basisschema; `db_schema_pok_inc.sql` – inkrementelle Änderungen seit dem letzten Merge;
  `db_jobs_pok.sql` – MySQL-Event-Jobs für die Statistik-Tabellen.
- `src/` – Bilder; `src/xcf/` – GIMP-Quelldateien der Karten.
- `config.example.php` – Vorlage für `config.php` (DB-Zugangsdaten). `config.php` selbst ist per `.gitignore`
  ausgeschlossen und existiert nur auf den Servern bzw. lokal.

Es gibt keinen Build-Schritt für die App. npm wird nur für die Tests in `tests/e2e/` verwendet.

## Datenbank

MySQL 8.0, Datenbank `pok_db` (Live) bzw. `pok_staging` (Release-/Staging-Server), App-User `pok_usr`. `db_schema_pok.sql` entspricht dem Live-Schema (Stand 2026-10-16,
Export ohne Daten). Schemaänderungen kommen zuerst in `db_schema_pok_inc.sql` und werden bei größeren Releases in
`db_schema_pok.sql` übernommen.

Fachliche Tabellen: `pok_teams_tbl`, `pok_players_tbl`, `pok_user_tbl`, `pok_roundstats_tbl`,
`pok_roundstat_details_tbl`, `pok_promotions_tbl`, `pok_feedback_tbl`, `pok_survey*_tbl`, `pok_analytics_events_tbl`.

Statistik-Tabellen (Endung `_stats`, `_stats_tbl`, angezeigt im Tab „Trends“ von `stats.php`, B-13; Grafana ist
seit 2026-11-28 abgelöst): `pok_active_user_stats` und `pok_daily_teams_stats` füllen MySQL-Event-Jobs (Definition in
`db_jobs_pok.sql`, B-08; Team-Typ: `RECURRING` bei mehr als 2 aktiven Spielern am Tag, sonst `EXPLORING`),
`pok_active_use_stats_tbl` ein Cron-Skript des Users `ubuntu` auf Live (WebSocket-Verbindungen aus dem poker-msg-Log,
Kopie in `tools/stats/measure_active_use.sh`). Nicht vom App-Code. Nutzung von API/MCP: `pok_api_usage_stats_tbl`,
`pok_api_users_day_tbl` (B-160, vom App-Code, nur Hashes).

**Neue vs. wiederkehrende Teams:** Ein Team kann seinen Link (Team-ID) dauerhaft wiederverwenden, manche Teams
erzeugen sich aber für jede Session einen neuen (oft mit ähnlichem, nicht garantiert gleichem Namen). Die Team-ID
allein sagt also nicht, ob ein Team wiederkommt. Beste Annäherung: über gleiche User-IDs frühere Teams finden
(`pok_players_tbl.id` bzw. `pok_roundstat_details_tbl.player_id` ist die User-ID und über Teams hinweg gleich;
siehe `related_teams_cnt` in `db_jobs_pok.sql`). Unscharf, weil z. B. Scrum Master oder Berater mehrere Teams
begleiten. Auswertungen zu „wird das regelmäßig genutzt?" daher zusätzlich je User-ID statt nur je Team-ID betrachten.

`pok_analytics_events_tbl` wächst unbegrenzt. Abfragen darauf immer über einen Zeitbereich auf `creation_date`
(indexfähig, keine Funktion auf der Spalte) und mit `/*+ MAX_EXECUTION_TIME(...) */` bei Auswertungen.

Lokale Test-DB: `db_schema_pok.sql` lässt sich direkt in eine leere MySQL-8.0-Datenbank importieren.

## Betrieb

Zwei Server, gleicher Aufbau (Ubuntu 22.04, nginx 1.18 aus dem Ubuntu-Repo, PHP 8.4 aus dem ondrej-PPA, MySQL 8.0).
Web-App über `php8.4-fpm.sock`, `poker-msg` über `/usr/bin/php8.4` (seit 2026-10-16, B-22). Seit 2026-10-21 ist
PHP 8.4 die einzige PHP-Version auf beiden Servern (B-23). Weitere Seiten laufen in eigenen 8.4-Pools
(`/etc/php/8.4/fpm/pool.d/`): Live `teamcar`, `feedback`; Staging `www.komplexitaeter.de` (WordPress), `flowgame`,
`kaffeeklatsch`. Änderungen am Pool `www` bzw. an der globalen 8.4-Config betreffen alle Seiten – vorher per
`grep -Rn 'fastcgi_pass\|server unix' /etc/nginx/sites-enabled/` prüfen, wer was nutzt. Composer: offizielle Version
unter `/usr/local/bin/composer` (für `poker-msg`, `vendor/` ist nicht im Repo). Der nginx-PPA `ondrej/nginx` ist seit
April 2026 eingestellt – nicht mehr verwenden.

- PHP-8.4-FPM-`php.ini` (Live): `memory_limit = 256M`, `post_max_size = 100M`, `upload_max_filesize = 100M`
  (übernommen aus der früheren 8.1-Config).
- nginx (Live, `nginx.conf`): `worker_rlimit_nofile 65535`, `worker_connections 16384` bei 2 Workern → reicht für
  rund 16.000 gleichzeitige WebSocket-Verbindungen. Staging angeglichen.
- Zielwert `poker-msg`: 5.000 gleichzeitige Verbindungen (B-19).

| Server | Branch | Zweck |
|---|---|---|
| Release-Server (Staging, `poker-staging.komplexitaeter.de`) | `release` | manueller Test vor dem Livegang |
| Live-Server | `master` | Produktion |

- Code auf dem Live-Server: `/home/ubuntu/poker/public_html/`, auf Staging: `/home/ubuntu/poker-staging.komplexitaeter.de/public_html/`.
- Deployment: manuell per `git pull --ff-only` auf dem jeweiligen Server (`git config pull.ff only` auf beiden Servern).
  `config.php` ist nicht im Repo und wird von `git pull` nicht angefasst. Es gibt keine Build- oder Migrationsschritte;
  Schemaänderungen werden von Hand eingespielt.
- Bei jedem Rollout nach `master` trägt Kai das Datum als Meilenstein in `MILESTONES` in `stats.php` ein (gelbe Linie in
  den Nutzungsdiagrammen), am besten gleich im PR `release` → `master`.
- Versionshinweise (B-164): Bei jedem Rollout mit sichtbaren Änderungen entwirft Kai im PR `release` → `master` einen
  Eintrag oben in `release_notes.json` (Nummer `YYYY.Rollout`, Datum, Stichpunkte mit Nutzen und „Find it in“, optional
  Screenshots hell/dunkel unter `src/notes/` mit **neuen** Dateinamen je Release), setzt `NOTES_LATEST` in
  `script/whats_new.js` und erhöht `?v=` von `whats_new.js` und `release_notes.json`. Andreas gibt die Texte mit dem
  Merge frei. Releases ohne sichtbare Änderung bekommen nur „Small fixes and improvements.“ (keine Nummernlücken).
  **Jeder PR mit für Nutzer sichtbarer Änderung bringt seinen Versionshinweis-Entwurf selbst mit** (Abschnitt
  „Release note“ im PR-Text: Titel, ein Satz Nutzen, „Find it in“, ggf. `asked` bei Nutzerwunsch); Rita (`reader`) liest
  ihn im Review mit. Kai sammelt die Entwürfe beim Rollout nur ein. Regeln für die Texte: was ist neu, wofür ist es
  gut, wo finde ich es – keine Anleitung, keine Warnungen, keine Bugfix-Details; Begriffe wie in der Oberfläche;
  agile Fachbegriffe (Timebox, Item …) sind erwünscht, interner Jargon nicht.
- **Hotfixes** (Andreas, 2026-12-04): ein dringender Fix nach `master` ohne neue Funktion ist **kein eigener Rollout** –
  keine neue Versionshinweis-Nummer (kein roter Punkt), kein Meilenstein in `stats.php`; im Backlog nur eine Zeile beim
  letzten Rollout („Hotfix JJJJ-MM-TT: …“). Der PR `release` → `master` heißt „Hotfix: …“.
- Admin-Zugriff DB: `sudo mysql --defaults-file=/etc/mysql/debian.cnf`.
- `poker-msg` (supervisor, `/etc/supervisor/conf.d/poker-msg.conf`): explizit `/usr/bin/php8.4`, `ulimit -n 20000`,
  Info-Log `stdout_logfile_maxbytes = 50MB`, `stdout_logfile_backups = 5`. Braucht die Erweiterung `ev` (sonst
  ReactPHP-`stream_select`-Schleife mit Grenze bei 1.024 Verbindungen, siehe B-19); kein Paket im PPA, Build per
  `sudo pecl -d php_suffix=8.4 install ev`, aktiviert nur für CLI (`phpenmod -v 8.4 -s cli ev`). Prüfen:
  `React\EventLoop\Factory::create()` muss `ExtEvLoop` liefern.
- `poker-msg` pingt alle Verbindungen alle 30 s (WebSocket-Ping, `POKER_MSG_KEEPALIVE`) und schließt Verbindungen
  ohne Antwort (B-24). nginx `location /poker-msg`: `proxy_read_timeout 120s` auf beiden Servern.
- Live (seit 2026-11-28, B-13): MySQL lauscht nur auf `127.0.0.1` (3306/33060), `grafana_usr` gelöscht. Firewall
  `ufw`: eingehend nur 22, 80, 443. SSH nur mit Schlüssel, fail2ban (Jail `sshd`). Beide Server: `unattended-upgrades`
  inkl. ondrej-PPA (PHP; `/etc/apt/apt.conf.d/51unattended-upgrades-ondrej`). Staging: siehe Incident-Bericht
  vom 2026-11-28 (fail2ban mit `sshd`, `nginx-limit-req`, `nginx-probe` auf den gemeinsamen nginx-Logs).

Last (Stand Oktober 2026): an Werktagen 100–125 aktive Teams mit im Schnitt 5,5–6 Teilnehmern. Spitzen etwa
1.000 aktive Clients pro Tag und etwa 100–120 gleichzeitig aktive Clients pro Minute; am Wochenende fast nichts.
Deployments und Schemaänderungen daher bevorzugt abends oder am Wochenende.

Claude hat keinen Zugriff auf die Server. Änderungen an Servern, Config oder Datenbanken bereitet Claude als
Befehle vor; ausgeführt werden sie vom Betreiber. Vor solchen Änderungen immer kurz Bescheid geben.

## Bekannte technische Schulden

- Keine Authentifizierung außer der geheimen Team-ID in der URL (schreibende Aktionen seit B-11 per POST).
- Kein Linting außer `php -l` in der CI (B-138), keine Unit-Tests; die E2E-Tests decken die Abläufe breit ab.
- `poker-msg`: Ratchet 0.4 (wenig gepflegt), läuft unter supervisor als `root`, keine Begrenzung von Verbindungen/Nachrichten.

## Tests

End-to-End-Tests mit Playwright in `tests/e2e/`. Sie laufen in GitHub Actions (`.github/workflows/e2e.yml`) bei
jedem PR nach `release` und jedem Push darauf, mit PHP 8.4 wie in Produktion; reine `*.md`-Änderungen lösen
keinen Lauf aus. Die Suite läuft in 3 parallelen Shards; der Sammel-Job `e2e (PHP 8.4)` behält den bisherigen Check-Namen (B-134). Vorher prüft der Job `php lint (PHP 8.4)` alle versionierten PHP-Dateien per `php -l`; erst wenn er grün ist, starten die Shards, sonst schlägt auch `e2e (PHP 8.4)` fehl (B-138). PRs nach
`release` lassen Tests mit dem Tag `@slow` weg, Push auf `release` und manueller Start laufen komplett. Neue Tests mit
echten Wartezeiten ≥ 15 s bekommen `{ tag: '@slow' }`. PRs `release` → `master` laufen nicht erneut: Kai mergt sie nur, wenn der letzte Lauf auf `release`
(gleicher Stand) grün ist. **Lokal** (Agenten) laufen nur die Specs, die die Änderung betreffen, plus neue Tests; die
komplette Suite übernimmt die CI (Andreas, 2026-10-28).

Lokal:

```bash
E2E_DIR=/tmp/poker-e2e tests/e2e/setup.sh start   # nginx :8080, php-fpm, DB pok_e2e, poker-msg (release)
cd tests/e2e && npm ci && npx playwright test
tests/e2e/setup.sh stop
```

`setup.sh` kopiert die App mit einer eigenen `config.php` nach `$E2E_DIR/www`; nach Änderungen an der App erneut
`start` aufrufen. **Immer nur eine E2E-Instanz gleichzeitig:** Alle Instanzen teilen die DB `pok_e2e` und den
poker-msg-Port 8443, auch mit anderem `E2E_DIR`/`E2E_PORT`. Ein zweites `start` setzt die DB eines laufenden Testlaufs
zurück. Agenten deshalb nicht parallel testen lassen. Abgedeckt sind: Team anlegen, Beitreten mehrerer Spieler, Karte legen, Aufdecken, neue Runde,
Kartenset wechseln. CDN-Skripte liefern die Tests aus npm-Paketen gleicher Version aus; Analytics wird blockiert.
Details zum Schreiben von Tests: `.claude/agents/e2e-tester.md`.

## Zusammenarbeit

**Sprache:** Mit dem Team wird Deutsch gesprochen; `BACKLOG.md` und `CLAUDE.md` sind auf Deutsch.
Die Anwendung selbst bleibt Englisch: Code, Kommentare, Commit-Messages, Oberfläche.

**Grundhaltung:** pragmatisch. Kleine, einzeln deploybare Schritte; Verhalten der Live-App bleibt gleich, solange
nichts anderes vereinbart ist. Stack bleibt vorerst (PHP ohne Framework, Vanilla JS, MySQL).

**Ablauf in Mini-Sprints:**

1. **Backlog** – Themen stehen in `BACKLOG.md` (ID, Status, kurze Beschreibung, offene Fragen). Claude darf neue
   Einträge vorschlagen und anlegen, aber nicht eigenmächtig priorisieren.
2. **Refinement** – gemeinsam, bis ein Eintrag verstanden ist: Ziel, Umfang, Akzeptanzkriterien, offene Fragen geklärt.
   Danach Status `refined`.
3. **Sprint-Auswahl** – gemeinsam entscheiden, welche `refined`-Einträge in die nächste Iteration kommen.
4. **Planning** – für jeden Eintrag einen konkreten Umsetzungsplan abstimmen, bevor Code geschrieben wird.
5. **Umsetzung** – nur was im Sprint geplant ist. Fällt unterwegs etwas Neues auf, kommt es als Eintrag ins Backlog
   statt in den laufenden Sprint.
6. **Abschluss** – manueller Test auf dem Release-Server, dann Merge `release` → `master` und Deploy auf Live.
   Status in `BACKLOG.md` aktualisieren.

Ausnahme: akute Produktionsprobleme (wie die blockierende Query in `stats.php`) werden sofort behoben und
nachträglich im Backlog vermerkt.

**Git:**

- Basis ist `release`. `master` wird nur durch Merge von `release` verändert, nie direkt.
- Jeder Backlog-Eintrag bekommt einen kurzlebigen Feature-Branch von `release` (`feature/B-01-sql-injection`).
- **Merge nach `release` macht Kai selbst**, nachdem ein anderer Agent als der Autor reviewt hat, CI grün ist und die
  Änderung lokal getestet wurde. Ist `release` grün, legt Kai den PR `release` → `master` an; **diesen gibt das Team
  (Andreas) manuell frei und mergt ihn.**
- Mehrere zusammengehörige Feature-Branches darf Kai zu einem Sammel-PR nach `release` zusammenführen.
- Kleinigkeiten ohne Backlog-Eintrag (Tippfehler, Doku, Backlog-Pflege) direkt auf `release`.
- **Aufräumen (Andreas, 2026-11-08):** Ist nichts in Entwicklung, gibt es nur `release` und `master`. Kai kann Remote-Branches
  nicht löschen; gemergte Branches löscht GitHub per Repo-Einstellung „Automatically delete head branches“ (aktiv seit
  2026-11-10) bzw. Andreas. Kai entfernt nach dem Merge die zugehörigen lokalen Worktrees und Branches.
  Übrig gebliebene Remote-Branches (z. B. Zwischenstände ohne eigenen PR) stören nicht: Andreas geht sie routinemäßig
  nach jedem Rollout durch und löscht sie (2026-11-12); Kai listet sie im PR `release` → `master` unter „Aufräumen“.
  Ruleset „protect release and master“ (aktiv seit 2026-11-10): `release` und `master` können nicht gelöscht und nicht
  per Force-Push überschrieben werden, kein Bypass. Keine Status-Check- oder PR-Pflicht (Kai pusht Kleinigkeiten direkt
  auf `release`).
- `poker-msg` bleibt ein eigenes Repo und folgt demselben Ablauf (`release` → `master`).
- **Rollout 3 ist live (2026-11-06), `rollout-3` ist abgeschlossen.** Seitdem wieder der normale Ablauf (Andreas,
  2026-11-07): Feature-Branches von `release`, PRs nach `release`, Staging auf `release`. Neues geht in kleinen,
  einzeln deploybaren Happen live; ein Integrations-Branch nur, wenn ein Rollout sich wieder gegen den laufenden
  abgrenzen muss.

**Rollen und Agenten** (`.claude/agents/`):

Die **Hauptsitzung „Kai"** spricht mit dem Team, koordiniert die Agenten, reviewt deren Branches, mergt nach
`release` und legt den PR nach `master` an. Implementierungs-Agenten arbeiten je in einem eigenen Git-Worktree und
geben einen Branch zurück; sie mergen nie selbst.

| Agent (`.claude/agents/`) | Name | Zuständig für |
|---|---|---|
| (Hauptsitzung) | **Kai (KO)** | Kommunikation, Koordination, Review, Merges nach `release`, `master`-PR |
| `backend` | **Ben (BE)** | PHP, SQL, API (`api/`, `stats.php`, Schema) |
| `frontend` | **Fred (FE)** | JS/App-Logik, API-Anbindung, ausgelieferte Assets (`src/vendor/`); HTML-/JS-Umsetzung, soweit nicht gestalterisch |
| `design` | **Delia (DES)** | Look & Feel, Design-System/Tokens, CSS (`style/style.css`), visuelle HTML-Struktur, Responsive/Mobile, Barrierefreiheit – gestaltet **und** setzt selbst um |
| `security-reviewer` | **Sina (SEC)** | prüft vor dem Merge auf SQL-Injection, XSS, fehlende Team-Prüfung, GET-Schreibzugriffe |
| `e2e-tester` | **Tessa (E2E)** | startet die App lokal, führt E2E-Tests aus oder erweitert sie |
| `reader` | **Rita (UX)** | liest Oberflächentexte (Release Notes, Menüs, Hinweise, Fehlermeldungen, MCP-Texte) aus Nutzersicht, ohne Code zu kennen, und markiert Unklares und internen Jargon – vor jedem Livegang neuer Texte |

Abgrenzung **Delia ↔ Fred**: Delia besitzt die visuelle Ebene (Look & Feel, CSS, Design-relevantes Markup,
Responsive). Fred besitzt JS-Verhalten und API-Anbindung. Braucht eine Gestaltung neues JS-Verhalten (z. B. ein
Overlay öffnen), beschreibt Delia es und stimmt sich mit Fred ab; berührt etwas Datenmodell/`cards.json`/API, kommt
Ben dazu. Bei gemeinsamer Arbeit an `style.css`/`board.html` kurz abstimmen (Merge-Konflikte vermeiden).

Regel: Reviewt wird immer von einem anderen Agenten als dem Autor.

## Konventionen im Code

- Tabellen `pok_<name>_tbl`, SQL in Kleinbuchstaben.
- API-Skripte: `require '../config.php'; require './lib.php';`, Team-ID immer mit `validate_team()` prüfen.
- Eingaben **unverändert speichern, bei der Ausgabe escapen**: Freitext (Namen, Themen) über `get_text_param()` aus
  `api/lib.php` lesen (nur `trim` + Längenbegrenzung), nie „vorab bereinigen“. Ausgabe im Frontend nur per
  `textContent`/`innerText` (bzw. remarkable ohne HTML), in der API per `json_encode`. Kein Echo von Eingaben in
  HTML-Antworten. In SQL nur über Prepared Statements; in den SQL-Text selbst nur Konstanten und
  `?`-Platzhalterlisten einsetzen, nie Request- oder DB-Werte (B-137).
- Freitext in URLs im Frontend immer mit `encodeURIComponent()`.
- ID-Parameter (User-ID `id`, Kartenschlüssel, Event-Codes) immer über `get_id_param()` aus `api/lib.php` lesen (B-88):
  nur `[A-Za-z0-9_-]` mit Höchstlänge, sonst `''`. Bei leerer bzw. zu kurzer ID nichts anlegen, ändern oder löschen.
- **UID (User-ID, `localStorage.SID`) ist das Geheimnis der Person (B-152):** Sie kommt vom Server (`api/uid.php`,
  16 Zeichen, 80 Bit), nie aus `Math.random`. Sie geht nur im Header `X-Poker-User` an die API, nie in URLs (also nie
  in Access-Logs) oder in Logs. Im Frontend jeder Aufruf der eigenen API über `apiFetch()` (bzw. `apiWrite()`/
  `fetchJsonResult()`, die es nutzen; setzt den Header nur für relative `./api/`-URLs); die UID lesen nur `getUid()`,
  wer sie sicher braucht, wartet auf `ensureUid()`. Kein `id=`/`player_id=` in API-URLs, auch nicht in E2E-Tests
  (Helfer `asUser()`, `getSid()` in `tests/e2e/specs/helpers.ts`).
- Nach Änderungen an JS-Dateien die Versionsnummer im Script-Tag (`?v=…`) in `board.html`/`init.html` erhöhen.
  Nach Änderungen an `cards.json` die Versionsnummer in `loadCardConfig()` (`./cards.json?v=…`, `script/script.js`) erhöhen
  (Safari hält die Datei sonst im Cache). Ebenso: `style/cards.css` (`?v=` in `board.html`), die Symbolbibliothek
  `src/cards.svg` (`CARDS_SPRITE` in `script/cards.js`, wird aus `tools/cards/gen_symbols.py` erzeugt) und
  `card_catalog.json` (`?v=` in `script/script.js`).
- Jeder schreibende Endpunkt mit Board-Effekt ruft am Ende `notify_team($t)` auf (B-81) – erst nach `require_team()`
  und erfolgreichem Schreiben, nicht bei 400/403/frühem `exit`; betrifft das Schreiben mehrere Teams, `notify_teams()`.
  `api/dao.php` benachrichtigt **nie** (jeder `pull` lädt `dao.php` → Endlosschleife). Port optional per
  `_POKER_MSG_NOTIFY_PORT` in `config.php` (Default 8444, muss zu `POKER_MSG_NOTIFY_PORT` von poker-msg passen).
- CI schlägt fehl, wenn ein Testlauf `PHP Deprecated` oder `PHP Warning` ins PHP-Log schreibt.
- Frontend ohne Framework und ohne Build; neue Dateien direkt in `board.html`/`init.html` einbinden.
