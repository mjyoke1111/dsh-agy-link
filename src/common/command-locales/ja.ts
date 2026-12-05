import type { CommandLocalePack } from './types.ts'

export const JA_PACK: CommandLocalePack = {
  "commands": {
    "atw": {
      "description": "Antigravity サイド質問: メインターンを中断せずに読み取り専用の即時 Q&A を実行 (/atw <質問>)",
      "hint": "<質問> | copy | clear | help"
    },
    "tsl": {
      "description": "Gemini 平易表現翻訳: セッション出力をわかりやすく書き直す (/tsl [ターン] [--full] [--print] | auto on|off)",
      "hint": "[ターン] [--full] [--print] [--model id] [--effort x] | auto [on|off|status] | help"
    },
    "aplan": {
      "description": "Antigravity 読み取り専用プランモード: このターンのファイル編集を禁止して計画を作成 (/aplan [タスク])",
      "hint": "[計画目標]"
    },
    "agoal": {
      "description": "Antigravity 長時間ゴール: 作成して実行開始、または status/pause/resume/complete を制御 (/agoal <ゴール>)",
      "hint": "<ゴール> | status | pause | resume | complete | clear"
    },
    "agrill": {
      "description": "Antigravity 設計インタビュー (/grill-me): アーキテクチャと設計判断をすり合わせる対話型 Q&A (/agrill [トピック])",
      "hint": "[トピックまたは決定範囲]"
    },
    "aboost": {
      "description": "Antigravity ディープブースト (/boost): 深い思考、多角的レビュー、厳格な検証を実施 (/aboost [タスク])",
      "hint": "[複雑なタスク]"
    },
    "aswarm": {
      "description": "Antigravity スウォーム (/swarm): 並列ワーカーを起動、またはライブ進捗を読み取り専用で確認 (/aswarm <タスク> | status | board)",
      "hint": "<タスク> | status [分] | board [分]"
    },
    "ateamwork": {
      "description": "Antigravity マルチエージェント協調 (/teamwork): 共有ボード経由で大規模プロジェクトを調整 (/ateamwork <タスク>)",
      "hint": "<プロジェクトタスク>"
    },
    "aschedule": {
      "description": "Antigravity タイマー＆cron (/schedule): 単発タイマーまたは定期チェックを設定 (/aschedule <指示>)",
      "hint": "<スケジュール指示>"
    },
    "abrowser": {
      "description": "Antigravity ブラウザ自動化 (/browser): Web 操作、抽出、検証を実行 (/abrowser <タスク>)",
      "hint": "<Web タスク>"
    },
    "acmd": {
      "description": "Antigravity 生スラッシュコマンドパススルー (/acmd </command 引数> | list)",
      "hint": "</command [引数]> | list"
    },
    "acompact": {
      "description": "Antigravity セッション圧縮: コンテキストを要約して agy 会話バインディングをリセット (/acompact [焦点])",
      "hint": "[保持する焦点]"
    },
    "afork": {
      "description": "Antigravity 会話フォーク: セッションのスナップショット、一覧、復元、または分岐を作成 (/afork [list|restore <id>|<プロンプト>])",
      "hint": "[list | restore <id> | 分岐プロンプト]"
    },
    "alearn": {
      "description": "Antigravity スキル抽出: セッションの知見を蒸留し、必要に応じて .agents/ に保存 (/alearn [--apply] [焦点])",
      "hint": "[--apply] [焦点]"
    }
  },
  "atwHelp": "**/atw** — メインターンの妨げやメイン履歴の変更なしに行う読み取り専用サイド質問\n- `/atw <質問>` — サイド質問を送信（ターン途中でも動作。デスクトップ Web では `/atw` ドックカードにストリーミング表示）\n- `/atw` — このセッションの `/atw` カードを開く、または復元\n- `/atw --new <質問>` — 以前の `/atw` コンテキストを引き継がず新しいサイドスレッドを開始\n- `/atw --wait <質問>` / `/atw --inline <質問>` — 完了まで待機し、回答全文をインライン出力（DSH Go モバイルに最適。`btwInline: true` で既定化可能）\n- `/atw --card <質問>` — デスクトップ Web のフローティングカードを強制表示（`btwInline: true` を上書き）\n- `/atw --model <id> --effort <low|medium|high> <質問>` — この呼び出しのみモデルまたは思考レベルを上書き\n- `/atw copy` — 現在の `/atw` 回答テキストを出力\n- `/atw dismiss` / `/atw clear` — カードを非表示 / このセッションの `/atw` 履歴を消去\n- `/atw help` — このヘルプを表示",
  "tslHelp": "**/tsl** — Gemini でセッション出力を平易な表現に書き直し（既定 `gemini-4-hydrogen` · low。より深い書き直しには `--effort medium`）\n- `/tsl` — **直近の完了ターン**を翻訳し、その下に翻訳カードを添付\n- `/tsl 3` — ターン 3 を翻訳（その返信の下にカードを固定）\n- `/tsl --full` — 途中のナレーションも含める（既定は最終返信のみ翻訳）\n- `/tsl --text <任意のテキスト>` — 任意のテキストを直接翻訳（カードは永続化しない）\n- `/tsl --model <id> --effort <low|medium|high>` — モデルまたは推論レベルを1回限り上書き\n- `/tsl --print` — コマンド出力にも翻訳テキストを表示\n- `/tsl --no-persist` / `--force` — カード保存をスキップ / 翻訳キャッシュをバイパス\n- `/tsl auto [on|off|status]` — セッション単位の自動翻訳トグル（既定はプラグイン設定に従う）\n- `/tsl help` — このヘルプを表示"
}
