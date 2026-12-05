import type { CommandLocalePack } from './types.ts'

export const FR_PACK: CommandLocalePack = {
  "commands": {
    "atw": {
      "description": "Question annexe Antigravity : Q&R instantanée en lecture seule sans interrompre le tour principal (/atw <question>)",
      "hint": "<question> | copy | clear | help"
    },
    "tsl": {
      "description": "Traduction en langage clair Gemini : reformuler clairement la sortie de session (/tsl [tour] [--full] [--print] | auto on|off)",
      "hint": "[tour] [--full] [--print] [--model id] [--effort x] | auto [on|off|status] | help"
    },
    "aplan": {
      "description": "Mode planification en lecture seule Antigravity : rédiger un plan tout en bloquant les modifications de fichiers pour ce tour (/aplan [tâche])",
      "hint": "[objectif de planification]"
    },
    "agoal": {
      "description": "Objectif longue durée Antigravity : créer et lancer l'exécution, ou contrôler status/pause/resume/complete (/agoal <objectif>)",
      "hint": "<objectif> | status | pause | resume | complete | clear"
    },
    "agrill": {
      "description": "Entretien de conception Antigravity (/grill-me) : Q&R interactive pour s'aligner sur l'architecture et les décisions (/agrill [sujet])",
      "hint": "[sujet ou périmètre de décision]"
    },
    "aboost": {
      "description": "Mode boost approfondi Antigravity (/boost) : réflexion approfondie, revue multi-perspectives et vérification stricte (/aboost [tâche])",
      "hint": "[tâche complexe]"
    },
    "aswarm": {
      "description": "Essaim Antigravity (/swarm) : lancer des travailleurs en parallèle ou inspecter la progression en lecture seule (/aswarm <tâche> | status | board)",
      "hint": "<tâche> | status [minutes] | board [minutes]"
    },
    "ateamwork": {
      "description": "Travail d'équipe multi-agents Antigravity (/teamwork) : coordonner de grands projets via un tableau partagé (/ateamwork <tâche>)",
      "hint": "<tâche projet>"
    },
    "aschedule": {
      "description": "Minuteur et cron Antigravity (/schedule) : définir des minuteurs ponctuels ou des vérifications récurrentes (/aschedule <instruction>)",
      "hint": "<instruction de planification>"
    },
    "abrowser": {
      "description": "Automatisation navigateur Antigravity (/browser) : interaction web, extraction et vérification (/abrowser <tâche>)",
      "hint": "<tâche web>"
    },
    "acmd": {
      "description": "Transmission directe de commande slash Antigravity (/acmd </commande args> | list)",
      "hint": "</commande [args]> | list"
    },
    "acompact": {
      "description": "Compacter la session Antigravity : résumer le contexte et réinitialiser la liaison de conversation agy (/acompact [focus])",
      "hint": "[focus à conserver]"
    },
    "afork": {
      "description": "Bifurcation de conversation Antigravity : instantané, list, restore ou branche d'une session (/afork [list|restore <id>|<prompt>])",
      "hint": "[list | restore <id> | prompt de branche]"
    },
    "alearn": {
      "description": "Extraction de skills Antigravity : distiller les leçons de la session et écrire optionnellement dans .agents/ (/alearn [--apply] [focus])",
      "hint": "[--apply] [focus]"
    }
  },
  "atwHelp": "**/atw** — Questions annexes en lecture seule sans interrompre le tour principal ni modifier l'historique principal\n- `/atw <question>` — Poser une question annexe (fonctionne en cours de tour ; s'affiche en streaming dans la carte flottante `/atw` sur le Web de bureau)\n- `/atw` — Ouvrir ou restaurer la carte `/atw` de cette session\n- `/atw --new <question>` — Démarrer un nouveau fil annexe sans contexte `/atw` préalable\n- `/atw --wait <question>` / `/atw --inline <question>` — Attendre et afficher la réponse complète en ligne (idéal pour DSH Go mobile ; définir `btwInline: true` par défaut)\n- `/atw --card <question>` — Forcer la carte flottante Web de bureau (outrepasse `btwInline: true`)\n- `/atw --model <id> --effort <low|medium|high> <question>` — Surcharger le modèle ou l'effort pour cet appel\n- `/atw copy` — Afficher le texte de la réponse `/atw` actuelle\n- `/atw dismiss` / `/atw clear` — Masquer la carte / effacer l'historique `/atw` de cette session\n- `/atw help` — Afficher cette aide",
  "tslHelp": "**/tsl** — Reformuler la sortie de session en langage clair avec Gemini (`gemini-4-hydrogen` · low par défaut ; `--effort medium` pour des reformulations plus approfondies)\n- `/tsl` — Traduire le **dernier tour terminé** et attacher une carte de traduction en dessous\n- `/tsl 3` — Traduire le tour 3 (carte ancrée sous cette réponse)\n- `/tsl --full` — Inclure la narration intermédiaire (par défaut, traduit uniquement la réponse finale)\n- `/tsl --text <texte quelconque>` — Traduire directement un texte quelconque (aucune carte enregistrée)\n- `/tsl --model <id> --effort <low|medium|high>` — Surcharger le modèle ou l'effort de raisonnement pour cet appel\n- `/tsl --print` — Afficher également le texte traduit dans la sortie de commande\n- `/tsl --no-persist` / `--force` — Ne pas enregistrer la carte / contourner le cache de traduction\n- `/tsl auto [on|off|status]` — Bascule de traduction automatique par session (utilise la configuration du plugin par défaut)\n- `/tsl help` — Afficher cette aide"
}
