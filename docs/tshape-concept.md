# B-176 T-Shape: Konzept (Entwurf)

Stand 2026-12-11, Kai (Konzept), Delia (Mockup `mockups/tshape/`). Grundlage: Andreas' Workshop-Vorlage
„T-Shape“ (5 Schritte) und seine Idee vom 2026-12-11. Ziel: ein echtes Release (kein Hotfix), mit neuem Kartenset
„T-Shape“, eigener Ergebnisdarstellung und Setup `preset=TShape` für die Tool-Seite.

## 1. Ablauf in der App

1. **Themen sammeln** (Schritt 1 der Vorlage): Das Team legt seine Themenkomplexe als **Items** an
   („Tag Manager“, „Typo3-Extensions“, „Automatisierte Tests“ …). Keine festen Items im Setup – die Themen sind je
   Team verschieden; höchstens ein Beispiel-Item, das man löscht (offen).
2. **Selbsteinschätzen** (Schritt 2): Je Thema legt jede Person verdeckt **ihre eigene** Stufe 0–4.
3. **Aufdecken**: Statt des Balkenhistogramms zeigt das Board ein **T** für dieses Thema: Breite, Tiefe und eine
   Team-Stufe in Worten.
4. **Weiter zum nächsten Thema** („Next item“). Das Item behält die Team-Stufe als Ergebnis.
5. Schritte 3–5 der Vorlage (Maßnahmen, Top-Themen, Alltag) bleiben außerhalb der App bzw. im Gespräch.
   Später denkbar: Übersicht aller Themen als Reihe kleiner Ts (siehe 6.).

## 2. Kartenset „T-Shape“ (je Person)

| Karte | Kurztext (Karte) | Beschreibung (Tooltip/Legende) |
|---|---|---|
| 0 | new to me | Never heard of it. |
| 1 | heard of it | I roughly know what it is, but I can't do anything on my own. |
| 2 | with help | If someone helps me, I can pitch in. |
| 3 | on my own | I can do it on my own. |
| 4 | can teach | I can guide or train others in it. |

Dazu wie bei jedem Set die Kontrollkarten (☕, ?). Symbole: ein „T“, dessen Stamm je Stufe weiter gefüllt ist
(0 leer … 4 voll) – Entwurf Delia. Englisch wie die App; die deutsche Fassung steht nur auf der Methodenseite.

## 3. Breite und Tiefe – sind sie vertauscht?

Ja, in der ersten Idee waren sie vertauscht. Im T-Modell ist der **senkrechte Strich die Tiefe** (wie gut kann man
etwas) und der **waagerechte die Breite** (wie weit reicht es). Übertragen auf ein Team und ein Thema – so wie in
der Vorlage (Folie 2):

- **Tiefe** = wie gut das Team es kann = die **höchste Stufe**, die jemand gelegt hat (0–4). Das ist die
  Selbsteinschätzung des Einzelnen – jede Karte ist ein Stück Tiefe.
- **Breite** = wie viele im Team es tragen = **Anteil der Personen ab Stufe 3** („on my own“), 0–100 %.
  Wie in der Vorlage von der Mitte nach außen gezeichnet (0 % in der Mitte, 100 % an beiden Enden).

Die einzelne Karte ist also Tiefe; Breite entsteht erst aus der Verteilung im Team.

## 4. Team-Stufe (abgeleitet, als Ergebnis des Items)

Aus den Karten (ohne ☕/?, nur Spieler) eine Stufe 0–4, angelehnt an Andreas' Liste und die Vorlage:

| Team-Stufe | Bedeutung | Regel (n = Personen mit 0–4) |
|---|---|---|
| 0 | Nobody knows what this is | alle 0 |
| 1 | Only with outside help | höchste Stufe 1 oder 2 (niemand kann es selbst) |
| 2 | Depends on one person | genau eine Person ab 3 |
| 3 | Well covered, nobody to teach | mindestens zwei ab 3, niemand 4 |
| 4 | Well set up | mindestens eine 4 **und** mindestens die Hälfte ab 3 |

Lücke: mindestens zwei ab 3 und eine 4, aber weniger als die Hälfte ab 3 → Stufe 3 (zu dünn besetzt für „well set
up“). Die Grenzen (zwei Personen, Hälfte) sind ein Vorschlag – im Mockup einstellbar zum Ausprobieren.

Die Team-Stufe wird beim „Next item“ als Ergebnis des Items gespeichert (wie heute der Wert bei Poker). Sie ist
die Zahl, über die man später Themen vergleicht.

## 5. Darstellung nach dem Aufdecken

Ersetzt für dieses Set das Balkenhistogramm („spread“) **in der Ergebnis-Spalte** – wie jedes Ergebnis dort, sonst bleibt
das Board gleich (Karten am Tisch zeigen wie immer, wer was gelegt hat). Andreas, 2026-12-11: nur diese Variante (A);
ein großes T über dem Tisch (B) bricht mit der Konvention des Boards. Mockup: `mockups/tshape/`.

- **Kopf über dem T** (Breite): „↔ Breadth“, rechts klein „2 of 5 on their own“; darunter groß die erreichte
  **Team-Stufe** mit Zahl und Text, z. B. „2 · Depends on one person“, in ihrer Farbe (rot 0 … grün 4). Einen eigenen
  Kasten „Team level“ gibt es nicht mehr – die Team-Stufe ist die Beschriftung des Querbalkens.
- **Ein T**:
  - **Querbalken = Breite**, gezeichnet als **Team-Stufe 0–4**: Marken 0 in der Mitte, 1–4 gespiegelt nach außen
    (statt der %-Skala der Vorlage); gefüllt von der Mitte bis zur erreichten Stufe (Stufe 0: nur ein Punkt in der
    Mitte). Jede Marke hat ihren Text als Tooltip; die erreichte Marke ist hervorgehoben.
  - **Stamm = Tiefe**: vier Segmente 1–4 von oben nach unten, gefüllt bis zur höchsten Stufe, links die Stufentexte,
    rechts Punkte und Zahl, wie viele genau diese Stufe gelegt haben; „0 new to me“ als Zeile unter dem Stamm.
- Darunter **„Depth: up to 4 – can teach“** und eine kleine **Legende der fünf Team-Stufen** (die erreichte fett und
  farbig, die anderen gedämpft; Tooltip mit der Regel).
- Anonym-Modus: funktioniert ohne Änderung (das T zeigt keine Namen).
- Handy: die Ergebnis-Spalte unter dem Tisch wie heute, das T in voller Breite (Beschriftung bleibt am Stamm).

## 6. Später (nicht im ersten Schnitt)

- Übersicht aller Themen: Reihe kleiner Ts (Team-T-Profil), sortiert nach Team-Stufe → Schritt 4 der Vorlage
  („Top-Themen“).
- Export/Screenshot des Profils.
- MCP/REST: Team-Stufe in `items`.

## 7. Umsetzung (grob, nach Freigabe)

- **Katalog** (Ben/Delia): Gruppe `tshape` in `card_catalog.json`, 5 Karten mit Symbolen (Delia, `src/cards.svg`
  über `tools/cards/gen_symbols.py`), `howto` auf die Methodenseite.
- **Ergebnis** (Fred): im Result-Bereich für Decks mit `result_view: "tshape"` (Katalog-Feld) das T statt des
  Histogramms; Berechnung der Team-Stufe im Frontend aus den aufgedeckten Karten, beim „Next item“ als Ergebnis
  gespeichert (Server prüft wie heute nur die Kartenart; Ben prüft, ob dafür ein eigener Ergebnis-Wert nötig ist).
- **Setup** (Ben): `TEAM_SETUPS['tshape']` (Deck `tshape`, Notiz, ggf. Beispiel-Item), `preset=TShape`.
- **Tests** (Tessa), **Texte** (Rita), **Versionshinweis** als echtes Release.

## 8. Offene Fragen an Andreas

1. Breite ab Stufe 3 („on my own“) oder schon ab 2 („with help“)?
2. Team-Stufen und Regeln in Tabelle 4 so ok? Texte?
3. Beispiel-Item im Setup oder leer starten?
4. Soll die Team-Stufe als Ergebnis gespeichert werden, oder reicht das Bild?
