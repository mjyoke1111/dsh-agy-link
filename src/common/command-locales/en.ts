import type { CommandLocalePack } from './types.ts'

export const EN_PACK: CommandLocalePack = {
  "commands": {
    "atw": {
      "description": "Antigravity side question: read-only instant Q&A without interrupting the main turn (/atw <question>)",
      "hint": "<question> | copy | clear | help"
    },
    "tsl": {
      "description": "Gemini plain-language translation: rewrite session output clearly (/tsl [turn] [--full] [--print] | auto on|off)",
      "hint": "[turn] [--full] [--print] [--model id] [--effort x] | auto [on|off|status] | help"
    },
    "aplan": {
      "description": "Antigravity read-only planning mode: draft a plan while blocking file edits for this turn (/aplan [task])",
      "hint": "[planning goal]"
    },
    "agoal": {
      "description": "Antigravity long-running goal: create and start execution, or control status/pause/resume/complete (/agoal <goal>)",
      "hint": "<goal> | status | pause | resume | complete | clear"
    },
    "agrill": {
      "description": "Antigravity design interview (/grill-me): interactive Q&A to align on architecture & decisions (/agrill [topic])",
      "hint": "[topic or decision scope]"
    },
    "aboost": {
      "description": "Antigravity deep boost (/boost): deep thinking, multi-perspective review, and strict verification (/aboost [task])",
      "hint": "[complex task]"
    },
    "aswarm": {
      "description": "Antigravity swarm (/swarm): launch parallel workers or inspect live progress read-only (/aswarm <task> | status | board)",
      "hint": "<task> | status [minutes] | board [minutes]"
    },
    "ateamwork": {
      "description": "Antigravity multi-agent teamwork (/teamwork): coordinate large projects via shared board (/ateamwork <task>)",
      "hint": "<project task>"
    },
    "aschedule": {
      "description": "Antigravity timer & cron (/schedule): set one-shot timers or recurring checks (/aschedule <instruction>)",
      "hint": "<schedule instruction>"
    },
    "abrowser": {
      "description": "Antigravity browser automation (/browser): web interaction, extraction, and verification (/abrowser <task>)",
      "hint": "<web task>"
    },
    "acmd": {
      "description": "Antigravity raw slash command passthrough (/acmd </command args> | list)",
      "hint": "</command [args]> | list"
    },
    "acompact": {
      "description": "Antigravity compact session: summarize context and reset the agy conversation binding (/acompact [focus])",
      "hint": "[focus to keep]"
    },
    "afork": {
      "description": "Antigravity conversation fork: snapshot, list, restore, or branch a session (/afork [list|restore <id>|<prompt>])",
      "hint": "[list | restore <id> | branch prompt]"
    },
    "alearn": {
      "description": "Antigravity skill extraction: distill session lessons and optionally write to .agents/ (/alearn [--apply] [focus])",
      "hint": "[--apply] [focus]"
    }
  },
  "atwHelp": "**/atw** — Read-only side questions without interrupting the main turn or altering main history\n- `/atw <question>` — Ask a side question (works mid-turn; streams in the `/atw` dock card on desktop Web)\n- `/atw` — Open or restore this session's `/atw` card\n- `/atw --new <question>` — Start a fresh side thread without prior `/atw` context\n- `/atw --wait <question>` / `/atw --inline <question>` — Wait and print the full answer inline (ideal for DSH Go mobile; set `btwInline: true` to make default)\n- `/atw --card <question>` — Force the desktop Web floating card (overrides `btwInline: true`)\n- `/atw --model <id> --effort <low|medium|high> <question>` — Override model or effort for this call\n- `/atw copy` — Print the current `/atw` answer text\n- `/atw dismiss` / `/atw clear` — Hide card / clear `/atw` history for this session\n- `/atw help` — Show this help",
  "tslHelp": "**/tsl** — Rewrite session output in plain language with Gemini (default `gemini-4-hydrogen` · low; `--effort medium` for deeper rewrites)\n- `/tsl` — Translate the **last completed turn** and attach a translation card below it\n- `/tsl 3` — Translate turn 3 (card anchored under that reply)\n- `/tsl --full` — Include intermediate narration (default translates final reply only)\n- `/tsl --text <any text>` — Translate arbitrary text directly (no card persisted)\n- `/tsl --model <id> --effort <low|medium|high>` — Override model or reasoning effort once\n- `/tsl --print` — Also echo the translated text in command output\n- `/tsl --no-persist` / `--force` — Skip saving card / bypass translation cache\n- `/tsl auto [on|off|status]` — Per-session auto-translate toggle (defaults to plugin config)\n- `/tsl help` — Show this help"
}
