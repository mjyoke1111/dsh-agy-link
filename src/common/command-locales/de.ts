import type { CommandLocalePack } from './types.ts'

export const DE_PACK: CommandLocalePack = {
  "commands": {
    "atw": {
      "description": "Antigravity-Nebenfrage: schreibgeschützte Sofort-Frage-und-Antwort ohne Unterbrechung des Hauptzugs (/atw <Frage>)",
      "hint": "<Frage> | copy | clear | help"
    },
    "tsl": {
      "description": "Gemini-Übersetzung in verständliche Sprache: Sitzungsausgabe klar umformulieren (/tsl [Zug] [--full] [--print] | auto on|off)",
      "hint": "[Zug] [--full] [--print] [--model id] [--effort x] | auto [on|off|status] | help"
    },
    "aplan": {
      "description": "Antigravity-Planmodus (nur Lesen): Plan entwerfen und Dateibearbeitungen für diesen Zug blockieren (/aplan [Aufgabe])",
      "hint": "[Planungsziel]"
    },
    "agoal": {
      "description": "Antigravity-Langzeitziel: Erstellung und Ausführung starten oder status/pause/resume/complete steuern (/agoal <Ziel>)",
      "hint": "<Ziel> | status | pause | resume | complete | clear"
    },
    "agrill": {
      "description": "Antigravity-Designinterview (/grill-me): interaktives Q&A zur Abstimmung von Architektur & Entscheidungen (/agrill [Thema])",
      "hint": "[Thema oder Entscheidungsbereich]"
    },
    "aboost": {
      "description": "Antigravity-Deep-Boost (/boost): tiefes Nachdenken, multiperspektivische Prüfung und strikte Verifizierung (/aboost [Aufgabe])",
      "hint": "[komplexe Aufgabe]"
    },
    "aswarm": {
      "description": "Antigravity-Swarm (/swarm): parallele Worker starten oder Live-Fortschritt schreibgeschützt prüfen (/aswarm <Aufgabe> | status | board)",
      "hint": "<Aufgabe> | status [Minuten] | board [Minuten]"
    },
    "ateamwork": {
      "description": "Antigravity-Multi-Agent-Teamwork (/teamwork): große Projekte über ein gemeinsames Board koordinieren (/ateamwork <Aufgabe>)",
      "hint": "<Projektaufgabe>"
    },
    "aschedule": {
      "description": "Antigravity-Timer & Cron (/schedule): einmalige Timer oder wiederkehrende Prüfungen einrichten (/aschedule <Anweisung>)",
      "hint": "<Zeitplan-Anweisung>"
    },
    "abrowser": {
      "description": "Antigravity-Browserautomatisierung (/browser): Web-Interaktion, Extraktion und Verifizierung (/abrowser <Aufgabe>)",
      "hint": "<Web-Aufgabe>"
    },
    "acmd": {
      "description": "Antigravity-Durchleitung für rohe Slash-Befehle (/acmd </Befehl Argumente> | list)",
      "hint": "</Befehl [Argumente]> | list"
    },
    "acompact": {
      "description": "Antigravity-Sitzung komprimieren: Kontext zusammenfassen und agy-Konversationsbindung zurücksetzen (/acompact [Fokus])",
      "hint": "[beizubehaltender Fokus]"
    },
    "afork": {
      "description": "Antigravity-Konversationsverzweigung: Sitzung sichern, list, restore oder verzweigen (/afork [list|restore <id>|<Prompt>])",
      "hint": "[list | restore <id> | Verzweigungs-Prompt]"
    },
    "alearn": {
      "description": "Antigravity-Skill-Extraktion: Erkenntnisse aus der Sitzung destillieren und optional nach .agents/ schreiben (/alearn [--apply] [Fokus])",
      "hint": "[--apply] [Fokus]"
    }
  },
  "atwHelp": "**/atw** — Schreibgeschützte Nebenfragen, ohne den Hauptzug zu unterbrechen oder den Hauptverlauf zu verändern\n- `/atw <Frage>` — Nebenfrage stellen (funktioniert mitten im Zug; streamt auf Desktop-Web in die `/atw`-Dock-Karte)\n- `/atw` — `/atw`-Karte dieser Sitzung öffnen oder wiederherstellen\n- `/atw --new <Frage>` — Neuen Nebenthread ohne vorherigen `/atw`-Kontext starten\n- `/atw --wait <Frage>` / `/atw --inline <Frage>` — Warten und vollständige Antwort inline ausgeben (ideal für DSH Go mobil; `btwInline: true` setzt dies als Standard)\n- `/atw --card <Frage>` — Schwebende Desktop-Web-Karte erzwingen (überschreibt `btwInline: true`)\n- `/atw --model <id> --effort <low|medium|high> <Frage>` — Modell oder Denkaufwand für diesen Aufruf überschreiben\n- `/atw copy` — Aktuellen `/atw`-Antworttext ausgeben\n- `/atw dismiss` / `/atw clear` — Karte ausblenden / `/atw`-Verlauf für diese Sitzung löschen\n- `/atw help` — Diese Hilfe anzeigen",
  "tslHelp": "**/tsl** — Sitzungsausgabe mit Gemini in verständlicher Sprache neu formulieren (Standard `gemini-4-hydrogen` · niedrig; `--effort medium` für tiefere Überarbeitungen)\n- `/tsl` — Den **letzten abgeschlossenen Zug** übersetzen und eine Übersetzungskarte darunter anheften\n- `/tsl 3` — Zug 3 übersetzen (Karte unter dieser Antwort verankert)\n- `/tsl --full` — Zwischenkommentare einbeziehen (standardmäßig wird nur die finale Antwort übersetzt)\n- `/tsl --text <beliebiger Text>` — Beliebigen Text direkt übersetzen (keine Karte gespeichert)\n- `/tsl --model <id> --effort <low|medium|high>` — Modell oder Denkaufwand einmalig überschreiben\n- `/tsl --print` — Übersetzten Text zusätzlich in der Befehlsausgabe anzeigen\n- `/tsl --no-persist` / `--force` — Kartenspeicherung überspringen / Übersetzungscache umgehen\n- `/tsl auto [on|off|status]` — Sitzungsspezifischer Schalter für automatische Übersetzung (Standard aus Plugin-Konfiguration)\n- `/tsl help` — Diese Hilfe anzeigen"
}
