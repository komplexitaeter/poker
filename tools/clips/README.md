# Clips je Tool (B-175)

Kurze Clips für die Tool-Seiten auf komplexitaeter.de: ein Ablauf je Tool, 10–20 s, ohne Ton, 1280×720 im Hellmodus.
Pro Tool entstehen `<slug>.mp4` (H.264, `yuv420p`, `+faststart`), `<slug>.webm` (VP9), jeweils unter 2 MB, dazu
`<slug>.jpg` als Standbild nach dem Aufdecken und `<slug>.json` mit Dauer und Größen.
Die Dateien landen in `tools/clips/out/` (nicht im Repo).

| Slug | Ablauf |
|---|---|
| `planning-poker` | Fibonacci, Jonas, Mira und Tim legen nacheinander, Lena als Letzte, Aufdecken, Ergebnis |
| `magic-estimation` | `game=magic`, Lena und die anderen ziehen sechs Items auf die Skala, „New round“ → „Finish 6 items“ |
| `tier-schaetzung` | Animals, Karten legen, Aufdecken |
| `team-assessment` | `preset=Assessment&anonymous=1`, anonym abstimmen, Verteilung ohne Namen |
| `squad-health-check` | `preset=HealthCheck`, Ampel, Aufdecken |
| `team-skills-check` | `preset=TShape`, zwei Items vorab, Aufdecken, T im Ergebnis („Enough of us“, „Well set up“, Reserve) |
| `delegation-poker` | Delegation Poker, Aufdecken |
| `gruppen-entscheidung` | Konsent mit J.U.D.G.E., Aufdecken, „Decision accepted“ |

Die Slugs folgen den Tool-Seiten (`/tool/delegation-poker/`, `/tool/gruppen-entscheidung/` …); für die Tier-Schätzung
gibt es noch keine Tool-Seite.

## Lokal erzeugen

Voraussetzungen: die E2E-Umgebung (`tests/e2e/setup.sh`, siehe `CLAUDE.md`) und `ffmpeg`/`ffprobe` (Standard
`/usr/bin/ffmpeg`, sonst Umgebungsvariable `FFMPEG`).

```bash
E2E_DIR=/tmp/poker-e2e tests/e2e/setup.sh start
cd tests/e2e && npm ci && npm run clips            # alle acht
npm run clips -- -g magic                          # nur einer
tests/e2e/setup.sh stop
```

Eine andere Instanz: `CLIPS_BASE_URL=http://… npm run clips` (Standard `http://localhost:8080`). Jeder Clip legt ein
neues Team an und schreibt über die API, also nur gegen Test- oder Staging-Instanzen laufen lassen.

## Wie es funktioniert

`record.spec.ts` ist ein Playwright-Test (eigene Config `playwright.config.ts`, gestartet aus `tests/e2e`). Das Board
entsteht wie auf der Website über `?tool=poker&team=Team Orion&preset=…`. Lena spielt im aufgenommenen Browser,
Jonas, Mira und Tim über die API (ohne Browser). Ladezeit und Namensdialog schneidet ffmpeg weg: Der Clip läuft von
`mark('start')` bis `mark('end')`, das Standbild stammt von `mark('still')`. Inhalte sind deutsch und erfunden, die
Oberfläche bleibt englisch. Analytics ist wie in den Tests blockiert.
