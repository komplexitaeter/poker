# B-176 T-Shape: Konzept (Entwurf)

Stand 2026-12-11, Kai (Konzept), Delia (Mockup `mockups/tshape/`). Grundlage: Andreas' Workshop-Vorlage
„T-Shape“ (5 Schritte) und seine Idee vom 2026-12-11. Ziel: ein echtes Release (kein Hotfix), mit neuem Kartenset
„T-Shape“, eigener Ergebnisdarstellung und Setup `preset=TShape` für die Tool-Seite.

## 1. Ablauf in der App

1. **Themen sammeln** (Schritt 1 der Vorlage): Das Team legt seine Themenkomplexe als **Items** an
   („Tag Manager“, „Typo3-Extensions“, „Automatisierte Tests“ …). Keine festen Items im Setup – die Themen sind je
   Team verschieden; höchstens ein Beispiel-Item, das man löscht (offen).
2. **Selbsteinschätzen** (Schritt 2): Je Thema legt jede Person verdeckt **ihre eigene** Stufe 0–4.
3. **Aufdecken**: Statt des Balkenhistogramms zeigt das Board ein **T** für dieses Thema: Breite, Tiefe und
   ein Gesamturteil in Worten.
4. **Weiter zum nächsten Thema** („Next item“). Das Item behält das Urteil als Ergebnis.
5. Schritte 3–5 der Vorlage (Maßnahmen, Top-Themen, Alltag) bleiben außerhalb der App bzw. im Gespräch.
   Später denkbar: Übersicht aller Themen als Reihe kleiner Ts (siehe 6.).

## 2. Kartenset „T-Shape“ (je Person)

| Karte | Kurztext (Karte) | Beschreibung (Tooltip/Legende) |
|---|---|---|
| 0 | new to me | Never heard of it. |
| 1 | heard of it | I know what it is about, but I can't work on it yet. |
| 2 | with help | If someone helps me, I can pitch in. |
| 3 | on my own | I can do it on my own. |
| 4 | can teach | I can guide or train others in it. |

Dazu wie bei jedem Set die Kontrollkarten (☕, ?). Symbole: ein „T“, dessen Stamm je Stufe weiter gefüllt ist
(0 leer … 4 voll) – Entwurf Delia. Englisch wie die App; die deutsche Fassung steht nur auf der Methodenseite.

## 3. Breite und Tiefe – zwei Balken, je eigene Regel

Im T-Modell ist der **senkrechte Strich die Tiefe** (wie gut kann man etwas) und der **waagerechte die Breite**
(wie weit reicht es). Übertragen auf ein Team und ein Thema (Andreas, 2026-12-11, dritte Fassung): jeder Balken hat
seine **eigene Regel und eigene Texte**. n = Spieler mit Karte 0–4 (☕/? zählen nicht).

**Stamm = Tiefe** = die **höchste Stufe**, die jemand gelegt hat; der Stamm füllt sich bis dorthin.

| Tiefe | Text |
|---|---|
| 0 | Unknown to us |
| 1 | We know what it is |
| 2 | We can pitch in with help |
| 3 | We can do it |
| 4 | We can teach it |

**Querbalken = Breite** = **Anzahl der Personen ab Stufe 3** („on my own“), symmetrisch von der Mitte nach außen
gezeichnet, Länge = Anzahl / n. Dazu hell schraffiert als „Reserve“ die Personen auf Stufe 2 („with help“).
Die Reserve gilt **nur bei Tiefe 4** (jemand „can teach“, Andreas 2026-12-11: wer nur mit Hilfe kann, braucht jemanden,
der anleitet). Bei kleinerer Tiefe keine Schraffur und kein „+n with help“ (Board, Mini-T, MCP-Text); die Stufe 2 bleibt
mit ihren Punkten am Stamm, das API-Feld `with_help` bleibt die reine Anzahl. Konstante `TSHAPE_RESERVE_MIN_DEPTH`
in `script/tshape.js` und `api/lib_tshape.php`.

| Breite | Text |
|---|---|
| 0 Personen | Nobody on their own |
| 1 Person | Only one of us can do it |
| ab 2 (`TSHAPE_ENOUGH`) | Enough of us can do it |

Bewertet wird die **Anzahl**, nicht der Anteil (Andreas, 2026-12-11): Nicht alle müssen es können; es reicht, wenn das
Wissen nicht an einer Person hängt. Töne: 0 rot, 1 orange, ab 2 grün.

Die einzelne Karte ist also Tiefe; Breite entsteht erst aus der Verteilung im Team.

## 4. Gesamturteil (als Ergebnis des Items)

Eine Zeile unter dem T fasst beide Balken zusammen, in dieser Reihenfolge geprüft:

| Bedingung | Urteil | Ampel |
|---|---|---|
| Tiefe 0 | Nobody knows what this is | rot |
| Tiefe ≤ 2 | Only with outside help | orange |
| Breite = 1 Person | Depends on one person | gelb |
| Tiefe 3 | Well covered, but nobody can teach it | hellgrün |
| Tiefe 4 | Well set up | grün |

Seit 2026-12-11 (Andreas) ohne Anteils-Grenzen: „Well covered“ ohne Zusatz entfällt. Die Regler im Mockup
(`mockups/tshape/`) zeigen noch den alten Stand. Das Urteil (0–4) wird beim
„Next item“ als Ergebnis des Items gespeichert (wie heute der Wert bei Poker) – darüber vergleicht man später Themen.

## 5. Darstellung nach dem Aufdecken

Ersetzt für dieses Set das Balkenhistogramm („spread“) **in der Ergebnis-Spalte** – wie jedes Ergebnis dort, sonst bleibt
das Board gleich. Andreas, 2026-12-11: nur diese Variante (A). Mockup: `mockups/tshape/`.

- **Farbe = wie problematisch, nur im Ergebnis:** Stamm und Querbalken bekommen je ihre eigene Ampelfarbe (rot → grün
  nach ihrer Stufe), das Urteil ebenso. Die Karten am Tisch und im Deck bleiben neutral (grau → violett), damit „new to
  me“ einer Person nicht „rot“ ist.
- **Kopf** (zwei Zeilen, je mit Farbpunkt): „↔ Breadth: **Only one of us can do it** (1 of 5 on their own)“ und
  „↕ Depth: **We can teach it**“. Keine Legende mehr.
- **Ein echtes T:** Querbalken und Stamm etwa gleich dick und nahtlos verbunden, der Stamm mittig direkt darunter, der
  Querbalken deutlich breiter. Der leere Teil ist die Kontur des T, die Füllung liegt darin. Keine Marken 4·3·2·1·0·1·2·3·4.
- **Beschriftung außerhalb des T:** ganz oben „1 of 5 on their own · +2 with help“; direkt über dem Querbalken
  gedämpft „0 new to me ● 1“ (Text links der Mitte, Punkte rechts – wer 0 gelegt hat, steht noch außerhalb des T;
  Andreas, 2026-12-11: die Skala läuft von oben nach unten, 0 gehört über die 1); am Stamm links die Stufentexte,
  rechts Punkte und Zahl je Stufe. Unter dem Stamm steht nur noch das Urteil.
- **Urteil** unter dem T: „Overall **Depends on one person**“ in seiner Ampelfarbe.
- Anonym-Modus: funktioniert ohne Änderung (das T zeigt keine Namen).
- Handy: die Ergebnis-Spalte unter dem Tisch wie heute, das T in voller Breite (Beschriftung bleibt am Stamm).

## 6. Später (nicht im ersten Schnitt)

- Übersicht aller Themen: Reihe kleiner Ts (Team-T-Profil), sortiert nach Urteil → Schritt 4 der Vorlage
  („Top-Themen“).
- Export/Screenshot des Profils.
- MCP/REST: Urteil in `items`.

## 7. Umsetzung (grob, nach Freigabe)

- **Katalog** (Ben/Delia): Gruppe `tshape` in `card_catalog.json`, 5 Karten mit Symbolen (Delia, `src/cards.svg`
  über `tools/cards/gen_symbols.py`), `howto` auf die Methodenseite.
- **Ergebnis** (Fred): im Result-Bereich für Decks mit `result_view: "tshape"` (Katalog-Feld) das T statt des
  Histogramms; Berechnung von Breite, Tiefe und Urteil im Frontend aus den aufgedeckten Karten, beim „Next item“ als Ergebnis
  gespeichert (Server prüft wie heute nur die Kartenart; Ben prüft, ob dafür ein eigener Ergebnis-Wert nötig ist).
- **Setup** (Ben): `TEAM_SETUPS['tshape']` (Deck `tshape`, Notiz, ggf. Beispiel-Item), `preset=TShape`.
- **Tests** (Tessa), **Texte** (Rita), **Versionshinweis** als echtes Release.

## 8. Offene Fragen an Andreas

1. Breite ab Stufe 3 („on my own“), Stufe 2 nur als schraffierte Reserve – so ok?
2. ~~Texte und Grenzen in Abschnitt 3/4 so ok?~~ Geklärt 2026-12-11: Anzahl statt Anteil (Abschnitt 3/4).
3. Beispiel-Item im Setup oder leer starten?
4. Soll das Urteil als Ergebnis gespeichert werden, oder reicht das Bild?
