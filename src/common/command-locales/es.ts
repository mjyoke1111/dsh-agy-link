import type { CommandLocalePack } from './types.ts'

export const ES_PACK: CommandLocalePack = {
  "commands": {
    "atw": {
      "description": "Pregunta lateral de Antigravity: consulta rápida de solo lectura sin interrumpir el turno principal (/atw <pregunta>)",
      "hint": "<pregunta> | copy | clear | help"
    },
    "tsl": {
      "description": "Traducción clara con Gemini: reescribe la respuesta en lenguaje sencillo (/tsl [turno] [--full] [--print] | auto on|off)",
      "hint": "[turno] [--full] [--print] [--model id] [--effort x] | auto [on|off|status] | help"
    },
    "aplan": {
      "description": "Modo de planificación de solo lectura: diseña un plan bloqueando ediciones en este turno (/aplan [objetivo])",
      "hint": "[objetivo del plan]"
    },
    "agoal": {
      "description": "Objetivo prolongado de Antigravity: crea e inicia ejecución o controla status/pause/resume/complete (/agoal <meta>)",
      "hint": "<objetivo> | status | pause | resume | complete | clear"
    },
    "agrill": {
      "description": "Entrevista de diseño (/grill-me): preguntas interactivas para alinear arquitectura y decisiones (/agrill [tema])",
      "hint": "[tema o alcance]"
    },
    "aboost": {
      "description": "Modo profundo (/boost): análisis profundo, múltiples perspectivas y verificación estricta (/aboost [tarea])",
      "hint": "[tarea compleja]"
    },
    "aswarm": {
      "description": "Enjambre Antigravity (/swarm): lanza tareas paralelas o consulta el progreso en solo lectura (/aswarm <tarea> | status | board)",
      "hint": "<tarea> | status [minutos] | board [minutos]"
    },
    "ateamwork": {
      "description": "Trabajo en equipo multiagente (/teamwork): coordina proyectos grandes con tablero compartido (/ateamwork <tarea>)",
      "hint": "<tarea del proyecto>"
    },
    "aschedule": {
      "description": "Temporizador y cron (/schedule): programa avisos únicos o revisiones periódicas (/aschedule <instrucción>)",
      "hint": "<instrucción programada>"
    },
    "abrowser": {
      "description": "Automatización web (/browser): interacción, extracción y verificación en navegador (/abrowser <tarea>)",
      "hint": "<tarea web>"
    },
    "acmd": {
      "description": "Pasarela de comandos nativos de Antigravity (/acmd </comando args> | list)",
      "hint": "</command [args]> | list"
    },
    "acompact": {
      "description": "Compactar sesión: resume el contexto y reinicia el vínculo de conversación agy (/acompact [enfoque])",
      "hint": "[enfoque a conservar]"
    },
    "afork": {
      "description": "Bifurcar conversación: guarda, lista, restaura o abre una rama (/afork [list|restore <id>|<consulta>])",
      "hint": "[list | restore <id> | consulta de rama]"
    },
    "alearn": {
      "description": "Extraer aprendizaje: destila normas de la sesión y opcionalmente escribe en .agents/ (/alearn [--apply] [enfoque])",
      "hint": "[--apply] [enfoque]"
    }
  },
  "atwHelp": "**/atw** — Preguntas laterales de solo lectura sin interrumpir el turno ni alterar el historial\n- `/atw <pregunta>` — Lanzar pregunta lateral (incluso con un turno activo; se muestra en la tarjeta `/atw` en Web)\n- `/atw` — Abrir o restaurar la tarjeta `/atw` de esta sesión\n- `/atw --new <pregunta>` — Iniciar un nuevo hilo lateral sin contexto previo de `/atw`\n- `/atw --wait <pregunta>` / `/atw --inline <pregunta>` — Esperar y mostrar la respuesta en línea (ideal para DSH Go móvil; activa `btwInline: true` por defecto)\n- `/atw --card <pregunta>` — Forzar la tarjeta flotante web (anula `btwInline: true`)\n- `/atw --model <id> --effort <low|medium|high> <pregunta>` — Sobrescribir modelo o esfuerzo\n- `/atw copy` — Imprimir la respuesta actual de `/atw`\n- `/atw dismiss` / `/atw clear` — Ocultar tarjeta / borrar historial de `/atw`\n- `/atw help` — Mostrar esta ayuda",
  "tslHelp": "**/tsl** — Reescribe la salida en lenguaje claro con Gemini (por defecto `gemini-4-hydrogen` · low)\n- `/tsl` — Traduce el último turno completado y añade una tarjeta debajo\n- `/tsl 3` — Traduce el turno 3\n- `/tsl --full` — Incluye narración intermedia\n- `/tsl --text <texto>` — Traduce texto libre sin guardar tarjeta\n- `/tsl --model <id> --effort <low|medium|high>` — Sobrescribe modelo/esfuerzo\n- `/tsl --print` — Muestra la traducción en la salida del comando\n- `/tsl --no-persist` / `--force` — Sin tarjeta / ignorar caché\n- `/tsl auto [on|off|status]` — Activar/desactivar traducción automática en esta sesión\n- `/tsl help` — Mostrar esta ayuda"
}
