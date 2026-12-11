# Supporter-Tokens mit Wallet-Codes (B-172) – Richtung, kein Pflichtenheft

Stand 2026-12-11 (Andreas, aus einer separaten Session; von Kai an unsere Architektur angepasst). Das Konzept zeigt,
**in welche Richtung** es gehen könnte – Details werden im Refinement entschieden. Ersetzt das Abo-Modell aus B-146.

## Kern (Andreas, 2026-12-11)
- Guthaben (Anzahl Tokens) über **Creem** als Merchant of Record kaufen (europäischer Anbieter).
- **Keine Zuordnung von Tokens zu einzelnen Emojis:** steht ein Emoji auf `0×`, erscheint dort ein **Münz-Symbol** –
  klar, dass der nächste Wurf vom Guthaben abgeht.
- **Teilen** des eigenen Guthabens mit beliebigen anderen Personen über den Token-Code.
- Alles auf **Benutzer-Ebene, teamunabhängig** (UID), mit eigenen Endpunkten zur Token-Verwaltung im Backend; die
  Abbuchung passiert immer serverseitig (Berechtigung prüfen).

## Idee
- Kern der App bleibt kostenlos. Wer mehr Wurf-Reaktionen will (über das Tageskontingent 1× pro Emoji aus B-139
  hinaus) oder die App unterstützen möchte, kauft ein Token-Paket.
- Kein Login: Zuordnung über die vorhandene UID (B-152, serverseitig erzeugt).
- Jeder Kauf erzeugt ein **Wallet** mit Guthaben und einem **Wallet-Code**. Beim Käufer ist es sofort hinterlegt; den
  Code kann er mit seinem Team teilen (Kaffeekasse) oder als Backup aufheben (anderes Gerät, Cache gelöscht).
- Der Code hat zwei Zwecke (Andreas): **teilen** und **wiederherstellen** (anderer Browser, gelöschter Speicher). Nach dem
  Kauf deshalb gut sichtbar zeigen, etwa „Save this code to restore your tokens on another device“.
- Eine Person kann mehrere Wallets hinterlegen (eigenes + geteiltes); sie legt die Reihenfolge fest, in der abgebucht
  wird.

## Ablauf eines Wurfs
1. Tageskontingent des Emojis frei (1×)? → werfen, kein Token.
2. Sonst: erstes hinterlegtes Wallet mit Guthaben > 0 → 1 Token atomar abbuchen
   (`update … set remaining = remaining - 1 where id = ? and remaining > 0`), werfen.
3. Nichts mehr da → statt des Wurfs ein freundlicher Hinweis „Support this app – get more reactions“ mit Kauf und
   Code-Eingabe.

Anzeige (Richtung): unter dem Emoji wie heute `1×`; bei `0×` ein Münz-Symbol (Wurf kostet 1 Token) und irgendwo der
Vorrat (`27×` + Münze); ohne Vorrat der Link zum Aufladen.

## Bezahlung (Merchant of Record)
- Anbieter: **Creem** (creem.io, Estland) als Merchant of Record – Creem ist Verkäufer, rechnet Umsatzsteuer weltweit ab,
  prüft B2B-USt-IdNrn. (Reverse Charge), stellt Rechnungen aus; wir bekommen eine Sammelgutschrift.
- Pakete statt Einzelbeträgen (Gebühren ca. 3,9 % + 0,40 $), z. B. 2,90 € / 15, 4,90 € / 35, 9,90 € / 80 Tokens
  (Größen und Preise offen).
- Ablauf: Checkout-Session per Creem-API (UID nur serverseitig zuordnen, nicht in Metadaten im Klartext, falls
  vermeidbar) → Webhook `checkout.completed` mit Signaturprüfung → Wallet anlegen (idempotent über die Bestell-ID).

## Anpassungen an unsere Architektur (Kai)
- **Wallet-Code = Geheimnis** wie die UID: lang genug gegen Raten (≈ 80 Bit, z. B. `FISCH-K7Q2-M9XR-4TPA-W3HD`),
  Eingabe mit Rate-Limit. **Nie in der URL-Query** (Access-Logs, B-152): Einlöse-Link als `…/#wallet=CODE`, das Board
  liest den Teil hinter `#` und schickt ihn im Header.
- **Bezahlte Würfe serverseitig prüfen:** heute zählt poker-msg das Kontingent nur im Speicher. Würfe mit Token laufen
  über die PHP-API (Datenbank, Abbuchung) und von dort zu poker-msg – Weg wie im alten Token-Konzept
  `mockups/fish-tokens/concept.html` (mit Sinas Review). Größter Umbau.
- **Live-Stand über poker-msg (Andreas):** eigener Nachrichtentyp, z. B. `wallet:<kennung>:<rest>`. Jedes Board abonniert
  zusätzlich zu seinem Team die bei ihm hinterlegten Wallets; nach einer Abbuchung meldet die API den neuen Rest an
  poker-msg (wie `pull` per UDP), alle mit diesem Wallet sehen ihn sofort – teamübergreifend. Abonniert wird über eine
  abgeleitete **Kennung (Hash)**, nie über den Code: wer die Kennung kennt, kann zuschauen, aber nicht abbuchen.
- **Datenmodell (Skizze):** `pok_wallets_tbl` (id, code_hash, label, initial_tokens, remaining_tokens,
  creem_order_id unique, creation_date), `pok_user_wallets_tbl` (uid, wallet_id, sort_order, added_date). Code nur
  gehasht speichern.
- **Datenschutz:** „Delete my data“ löscht die Zuordnung UID ↔ Wallet; Datenschutzerklärung nennt Creem.
  Steuer/AGB über Creem; trotzdem kurz mit dem Steuerberater abstimmen.

## Offen
- Token-Symbol, Texte (Rita), wo das Wallet-Menü sitzt.
- Verfallen Tokens? Paketgrößen und Preise.
- Gelten Tokens auch für Nudge (heute ausgenommen)?
- Creem: Verfügbarkeit für uns, Gebühren, Auszahlung, Testmodus.
