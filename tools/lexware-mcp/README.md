# Lexware-MCP (SCREEN-BOX)

Kleiner MCP-Server, damit Claude Angebote direkt als Entwurf in Lexware anlegen kann.
Keine Abhängigkeiten, nur Node (ab Version 18).

## Was er kann
- `lexware_find_contact`: Kontakt nach Name suchen
- `lexware_create_contact`: Kunden anlegen (Person oder Firma)
- `lexware_create_quotation_draft`: Angebot als Entwurf anlegen (netto, 19 % MwSt., 30 Tage gültig)

Er kann bewusst nichts abschließen und nichts versenden. Prüfen und Versenden passiert in Lexware.

## Einrichtung
1. In Lexware einen eigenen API-Schlüssel für Claude anlegen (Einstellungen, Erweiterungen, Öffentliche API). Den Schlüssel nur in der Claude-Konfiguration eintragen, nie in eine Datei im Projekt.
2. In Claude Desktop: Einstellungen, Entwickler, Konfiguration bearbeiten. In `claude_desktop_config.json` ergänzen:

```json
{
  "mcpServers": {
    "lexware": {
      "command": "node",
      "args": ["/Users/macbookprojens/Projekte/WEBSITE/CRM SCREEN BOX/tools/lexware-mcp/server.mjs"],
      "env": { "LEXWARE_API_KEY": "HIER_DEN_SCHLUESSEL_EINFUEGEN" }
    }
  }
}
```

3. Claude Desktop komplett beenden und neu starten.

Falls `node` nicht gefunden wird: im Terminal `which node` ausführen und den vollen Pfad bei `command` eintragen.

## Schlüssel erneuern
Neuen Schlüssel in Lexware erzeugen, in der Konfiguration ersetzen, Claude Desktop neu starten, alten Schlüssel in Lexware löschen.
