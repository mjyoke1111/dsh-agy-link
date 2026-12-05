import type { CommandLocalePack } from './types.ts'

export const KO_PACK: CommandLocalePack = {
  "commands": {
    "atw": {
      "description": "Antigravity 보조 질문: 메인 턴을 중단하지 않고 읽기 전용으로 즉시 질의응답 (/atw <질문>)",
      "hint": "<질문> | copy | clear | help"
    },
    "tsl": {
      "description": "Gemini 쉬운 표현 번역: 세션 출력을 알기 쉽게 다시 작성 (/tsl [턴] [--full] [--print] | auto on|off)",
      "hint": "[턴] [--full] [--print] [--model id] [--effort x] | auto [on|off|status] | help"
    },
    "aplan": {
      "description": "Antigravity 읽기 전용 계획 모드: 이 턴 동안 파일 편집을 차단한 채 계획 수립 (/aplan [작업])",
      "hint": "[계획 목표]"
    },
    "agoal": {
      "description": "Antigravity 장기 실행 목표: 생성 및 실행 시작 또는 status/pause/resume/complete 제어 (/agoal <목표>)",
      "hint": "<목표> | status | pause | resume | complete | clear"
    },
    "agrill": {
      "description": "Antigravity 설계 인터뷰 (/grill-me): 아키텍처와 결정을 조율하기 위한 대화형 질의응답 (/agrill [주제])",
      "hint": "[주제 또는 결정 범위]"
    },
    "aboost": {
      "description": "Antigravity 심층 부스트 (/boost): 깊은 추론, 다각적 검토 및 엄격한 검증 (/aboost [작업])",
      "hint": "[복잡한 작업]"
    },
    "aswarm": {
      "description": "Antigravity 스웜 (/swarm): 병렬 워커 실행 또는 실시간 진행 상황 읽기 전용 조회 (/aswarm <작업> | status | board)",
      "hint": "<작업> | status [분] | board [분]"
    },
    "ateamwork": {
      "description": "Antigravity 다중 에이전트 팀워크 (/teamwork): 공유 보드를 통해 대규모 프로젝트 조율 (/ateamwork <작업>)",
      "hint": "<프로젝트 작업>"
    },
    "aschedule": {
      "description": "Antigravity 타이머 및 크론 (/schedule): 일회성 타이머 또는 주기적 점검 설정 (/aschedule <지시>)",
      "hint": "<예약 지시>"
    },
    "abrowser": {
      "description": "Antigravity 브라우저 자동화 (/browser): 웹 상호작용, 추출 및 검증 (/abrowser <작업>)",
      "hint": "<웹 작업>"
    },
    "acmd": {
      "description": "Antigravity 원시 슬래시 명령어 직접 전달 (/acmd </command 인수> | list)",
      "hint": "</command [인수]> | list"
    },
    "acompact": {
      "description": "Antigravity 세션 압축: 컨텍스트를 요약하고 agy 대화 바인딩 재설정 (/acompact [초점])",
      "hint": "[유지할 초점]"
    },
    "afork": {
      "description": "Antigravity 대화 분기: 세션 스냅샷, 목록 조회, 복원 또는 분기 (/afork [list|restore <id>|<프롬프트>])",
      "hint": "[list | restore <id> | 분기 프롬프트]"
    },
    "alearn": {
      "description": "Antigravity 스킬 추출: 세션에서 얻은 교훈을 정리하고 선택적으로 .agents/에 저장 (/alearn [--apply] [초점])",
      "hint": "[--apply] [초점]"
    }
  },
  "atwHelp": "**/atw** — 메인 턴을 중단하거나 메인 기록을 변경하지 않는 읽기 전용 보조 질문\n- `/atw <질문>` — 보조 질문하기(턴 진행 중에도 사용 가능; 데스크톱 웹의 `/atw` 독 카드에 스트리밍)\n- `/atw` — 현재 세션의 `/atw` 카드 열기 또는 복원\n- `/atw --new <질문>` — 이전 `/atw` 컨텍스트 없이 새 보조 스레드 시작\n- `/atw --wait <질문>` / `/atw --inline <질문>` — 완료까지 대기 후 전체 답변을 인라인 출력(DSH Go 모바일에 적합; `btwInline: true`로 기본값 설정 가능)\n- `/atw --card <질문>` — 데스크톱 웹 플로팅 카드 강제 표시(`btwInline: true` 재정의)\n- `/atw --model <id> --effort <low|medium|high> <질문>` — 이번 호출에 한해 모델 또는 추론 강도 재정의\n- `/atw copy` — 현재 `/atw` 답변 텍스트 출력\n- `/atw dismiss` / `/atw clear` — 카드 숨기기 / 현재 세션의 `/atw` 기록 지우기\n- `/atw help` — 이 도움말 표시",
  "tslHelp": "**/tsl** — Gemini로 세션 출력을 쉬운 표현으로 다시 작성(기본값 `gemini-4-hydrogen` · low; 더 깊이 있는 재작성은 `--effort medium`)\n- `/tsl` — **마지막으로 완료된 턴**을 번역하고 아래에 번역 카드 첨부\n- `/tsl 3` — 3번 턴 번역(해당 응답 아래에 카드 고정)\n- `/tsl --full` — 중간 설명 포함(기본값은 최종 응답만 번역)\n- `/tsl --text <임의의 텍스트>` — 임의의 텍스트를 직접 번역(카드 저장 안 함)\n- `/tsl --model <id> --effort <low|medium|high>` — 이번 호출에 한해 모델 또는 추론 강도 재정의\n- `/tsl --print` — 번역된 텍스트를 명령어 출력에도 함께 표시\n- `/tsl --no-persist` / `--force` — 카드 저장 건너뛰기 / 번역 캐시 우회\n- `/tsl auto [on|off|status]` — 세션별 자동 번역 전환(기본값은 플러그인 설정 따름)\n- `/tsl help` — 이 도움말 표시"
}
