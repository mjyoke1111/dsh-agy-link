import type { CommandLocalePack } from './types.ts'

export const PT_BR_PACK: CommandLocalePack = {
  "commands": {
    "atw": {
      "description": "Pergunta lateral Antigravity: consulta instantânea somente leitura sem interromper o turno principal (/atw <pergunta>)",
      "hint": "<pergunta> | copy | clear | help"
    },
    "tsl": {
      "description": "Tradução simples com Gemini: reescreve a resposta de forma clara (/tsl [turno] [--full] [--print] | auto on|off)",
      "hint": "[turno] [--full] [--print] [--model id] [--effort x] | auto [on|off|status] | help"
    },
    "aplan": {
      "description": "Modo de planejamento somente leitura: cria um plano bloqueando edições neste turno (/aplan [objetivo])",
      "hint": "[objetivo do plano]"
    },
    "agoal": {
      "description": "Meta de longo prazo Antigravity: cria e inicia execução ou controla status/pause/resume/complete (/agoal <meta>)",
      "hint": "<meta> | status | pause | resume | complete | clear"
    },
    "agrill": {
      "description": "Entrevista de design (/grill-me): perguntas interativas para alinhar decisões técnicas (/agrill [tema])",
      "hint": "[tema ou escopo]"
    },
    "aboost": {
      "description": "Modo profundo (/boost): raciocínio aprofundado, múltiplas perspectivas e verificação rigorosa (/aboost [tarefa])",
      "hint": "[tarefa complexa]"
    },
    "aswarm": {
      "description": "Enxame Antigravity (/swarm): inicia tarefas paralelas ou consulta progresso sem interromper (/aswarm <tarefa> | status | board)",
      "hint": "<tarefa> | status [minutos] | board [minutos]"
    },
    "ateamwork": {
      "description": "Trabalho em equipe multiagente (/teamwork): coordena projetos grandes via mural compartilhado (/ateamwork <tarefa>)",
      "hint": "<tarefa do projeto>"
    },
    "aschedule": {
      "description": "Temporizador e cron (/schedule): agenda avisos únicos ou verificações periódicas (/aschedule <instrução>)",
      "hint": "<instrução agendada>"
    },
    "abrowser": {
      "description": "Automação de navegador (/browser): interação web, extração e verificação (/abrowser <tarefa>)",
      "hint": "<tarefa web>"
    },
    "acmd": {
      "description": "Repasse direto de comandos nativos do Antigravity (/acmd </comando args> | list)",
      "hint": "</command [args]> | list"
    },
    "acompact": {
      "description": "Compactar sessão: resume o contexto e reinicia o vínculo de conversa agy (/acompact [foco])",
      "hint": "[foco a manter]"
    },
    "afork": {
      "description": "Bifurcar conversa: salva, lista, restaura ou abre um ramo (/afork [list|restore <id>|<pergunta>])",
      "hint": "[list | restore <id> | consulta do ramo]"
    },
    "alearn": {
      "description": "Extrair aprendizado: destila regras da sessão e opcionalmente grava em .agents/ (/alearn [--apply] [foco])",
      "hint": "[--apply] [foco]"
    }
  },
  "atwHelp": "**/atw** — Perguntas laterais somente leitura sem interromper o turno principal nem alterar o histórico\n- `/atw <pergunta>` — Fazer pergunta lateral (funciona durante um turno; abre no cartão `/atw` na Web)\n- `/atw` — Abrir ou restaurar o cartão `/atw` desta sessão\n- `/atw --new <pergunta>` — Iniciar nova thread lateral sem contexto anterior de `/atw`\n- `/atw --wait <pergunta>` / `/atw --inline <pergunta>` — Aguardar e exibir a resposta inline (ideal para DSH Go mobile; ative `btwInline: true` como padrão)\n- `/atw --card <pergunta>` — Forçar cartão flutuante web (sobrescreve `btwInline: true`)\n- `/atw --model <id> --effort <low|medium|high> <pergunta>` — Sobrescrever modelo ou esforço\n- `/atw copy` — Imprimir a resposta atual de `/atw`\n- `/atw dismiss` / `/atw clear` — Recolher cartão / limpar histórico `/atw`\n- `/atw help` — Mostrar esta ajuda",
  "tslHelp": "**/tsl** — Reescreve a saída em linguagem clara com Gemini (padrão `gemini-4-hydrogen` · low)\n- `/tsl` — Traduz o último turno concluído e adiciona um cartão abaixo\n- `/tsl 3` — Traduz o turno 3\n- `/tsl --full` — Inclui narração intermediária\n- `/tsl --text <texto>` — Traduz texto livre sem salvar cartão\n- `/tsl --model <id> --effort <low|medium|high>` — Sobrescreve modelo/esforço\n- `/tsl --print` — Exibe a tradução na saída do comando\n- `/tsl --no-persist` / `--force` — Não salvar cartão / ignorar cache\n- `/tsl auto [on|off|status]` — Alternar tradução automática nesta sessão\n- `/tsl help` — Mostrar esta ajuda"
}
