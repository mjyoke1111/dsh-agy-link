import type { CommandLocalePack } from './types.ts'

export const ZH_PACK: CommandLocalePack = {
  "commands": {
    "atw": {
      "description": "Antigravity 旁路提问：不打断主回合、不污染会话历史的只读即时问答（/atw <问题>）",
      "hint": "<问题> | copy | clear | help"
    },
    "tsl": {
      "description": "Gemini 人话翻译：把当前会话的输出改写成大白话（/tsl [回合] [--full] [--print] | /tsl auto on|off）",
      "hint": "[turn] [--full] [--print] [--model id] [--effort x] | auto [on|off|status] | help"
    },
    "aplan": {
      "description": "Antigravity 只读规划模式：制定方案，本轮强制禁用写文件修改（/aplan [任务]）",
      "hint": "[规划目标]"
    },
    "agoal": {
      "description": "Antigravity 长程目标：创建并立即启动首轮执行，或控制 status/pause/resume/complete（/agoal <目标>）",
      "hint": "<目标描述> | status | pause | resume | complete | clear"
    },
    "agrill": {
      "description": "Antigravity 设计拷问（/grill-me）：在当前对话发起交互式追问对齐方案（/agrill [主题]）",
      "hint": "[主题或决策范围]"
    },
    "aboost": {
      "description": "Antigravity 深度增强（/boost）：开启深度思考、多视角分析与严格验证（/aboost [任务]）",
      "hint": "[复杂任务]"
    },
    "aswarm": {
      "description": "Antigravity 蜂群协作（/swarm）：启动任务或免打断只读查看进度（/aswarm <任务> | status | board）",
      "hint": "<任务描述> | status [分钟] | board [分钟]"
    },
    "ateamwork": {
      "description": "Antigravity 多代理协同（/teamwork）：以共享黑板协同执行大项目（/ateamwork <任务>）",
      "hint": "<项目任务>"
    },
    "aschedule": {
      "description": "Antigravity 定时/周期任务（/schedule）：设置计时器或定期巡检（/aschedule <指令>）",
      "hint": "<定时说明>"
    },
    "abrowser": {
      "description": "Antigravity 浏览器自动化（/browser）：启用网页交互、抓取与核验工作流（/abrowser <任务>）",
      "hint": "<网页任务>"
    },
    "acmd": {
      "description": "Antigravity 原生斜杠命令直通车（/acmd </命令 参数> | list）",
      "hint": "</command [args]> | list"
    },
    "acompact": {
      "description": "Antigravity 压缩会话：生成摘要并重置 agy 会话绑定（/acompact [焦点]）",
      "hint": "[保留焦点]"
    },
    "afork": {
      "description": "Antigravity 会话分叉与回溯：保存/列出/切换或新开分支（/afork [list|restore <id>|<探索问题>]）",
      "hint": "[list | restore <id> | 分支探索问题]"
    },
    "alearn": {
      "description": "Antigravity 经验沉淀：提炼当前会话规范并可选写入 .agents/（/alearn [--apply] [焦点]）",
      "hint": "[--apply] [提炼方向]"
    }
  },
  "atwHelp": "**/atw** — 不中断当前主回合、不写入主会话历史的旁路只读提问\n- `/atw <问题>` — 发起旁路提问（主回合运行中亦可；答案流式显示在输入框上方 `/atw` 卡片）\n- `/atw` — 打开或切回本会话的 `/atw` 卡片\n- `/atw --new <问题>` — 开启新旁路线程（不沿用上一条 `/atw` 上下文）\n- `/atw --wait <问题>` / `/atw --inline <问题>` — 同步等待完整答复并直接内联输出（适合移动端 DSH Go；也可配置 `btwInline: true` 默认开启）\n- `/atw --card <问题>` — 强制使用网页浮动卡片模式（覆盖 `btwInline: true`）\n- `/atw --model <id> --effort <low|medium|high> <问题>` — 临时指定模型/思考档\n- `/atw copy` — 输出当前 `/atw` 答复全文\n- `/atw dismiss` / `/atw clear` — 收起卡片 / 清空本会话 `/atw` 记录\n- `/atw help` — 本说明",
  "tslHelp": "**/tsl** — 用 Gemini 把当前会话的输出翻成人话（默认 `gemini-4-hydrogen` · low；`--effort medium` 更细）\n- `/tsl` — 翻译当前会话**最后一个已完成回合**，并在该回复下方生成译文卡片\n- `/tsl 3` — 翻译第 3 回合（卡片锚在那条回复下方）\n- `/tsl --full` — 连本回合的中间解释一起翻（默认只翻最终答复）\n- `/tsl --text 任意文本…` — 直接翻译给定文本（不落卡片）\n- `/tsl --model <id> --effort <low|medium|high>` — 本次临时换模型/档位\n- `/tsl --print` — 命令结果里也回显译文全文\n- `/tsl --no-persist` / `--force` — 不写卡片 / 忽略缓存重译\n- `/tsl auto [on|off|status]` — 本会话的自动翻译开关（默认跟随插件设置，关闭）\n- `/tsl help` — 本说明"
}
