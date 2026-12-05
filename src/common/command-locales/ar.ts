import type { CommandLocalePack } from './types.ts'

export const AR_PACK: CommandLocalePack = {
  "commands": {
    "atw": {
      "description": "سؤال Antigravity جانبي: سؤال وجواب فوري للقراءة فقط دون مقاطعة الدور الرئيسي (/atw <سؤال>)",
      "hint": "<سؤال> | copy | clear | help"
    },
    "tsl": {
      "description": "ترجمة Gemini بلغة مبسّطة: إعادة صياغة مخرجات الجلسة بوضوح (/tsl [turn] [--full] [--print] | auto on|off)",
      "hint": "[الدور] [--full] [--print] [--model id] [--effort x] | auto [on|off|status] | help"
    },
    "aplan": {
      "description": "وضع التخطيط للقراءة فقط في Antigravity: صياغة خطة مع حظر تعديلات الملفات لهذا الدور (/aplan [مهمة])",
      "hint": "[هدف التخطيط]"
    },
    "agoal": {
      "description": "هدف طويل الأمد في Antigravity: إنشاء التنفيذ وبدؤه، أو التحكّم عبر status/pause/resume/complete (/agoal <هدف>)",
      "hint": "<هدف> | status | pause | resume | complete | clear"
    },
    "agrill": {
      "description": "مقابلة تصميم Antigravity (/grill-me): سؤال وجواب تفاعلي للمواءمة حول البنية والقرارات (/agrill [موضوع])",
      "hint": "[الموضوع أو نطاق القرار]"
    },
    "aboost": {
      "description": "التعزيز العميق في Antigravity (/boost): تفكير عميق ومراجعة متعددة الزوايا وتحقق صارم (/aboost [مهمة])",
      "hint": "[مهمة معقدة]"
    },
    "aswarm": {
      "description": "سرب Antigravity (/swarm): إطلاق عمّال متوازين أو فحص التقدّم المباشر للقراءة فقط (/aswarm <مهمة> | status | board)",
      "hint": "<مهمة> | status [دقائق] | board [دقائق]"
    },
    "ateamwork": {
      "description": "العمل الجماعي متعدد الوكلاء في Antigravity (/teamwork): تنسيق المشاريع الكبيرة عبر لوحة مشتركة (/ateamwork <مهمة>)",
      "hint": "<مهمة المشروع>"
    },
    "aschedule": {
      "description": "المؤقّت والمهام المجدولة في Antigravity (/schedule): ضبط مؤقّتات لمرة واحدة أو فحوصات متكررة (/aschedule <تعليمات>)",
      "hint": "<تعليمات الجدولة>"
    },
    "abrowser": {
      "description": "أتمتة المتصفح في Antigravity (/browser): التفاعل مع الويب والاستخلاص والتحقق (/abrowser <مهمة>)",
      "hint": "<مهمة ويب>"
    },
    "acmd": {
      "description": "تمرير أوامر مائلة خام إلى Antigravity (/acmd </command args> | list)",
      "hint": "</command [args]> | list"
    },
    "acompact": {
      "description": "ضغط جلسة Antigravity: تلخيص السياق وإعادة ضبط ربط محادثة agy (/acompact [تركيز])",
      "hint": "[التركيز المطلوب الاحتفاظ به]"
    },
    "afork": {
      "description": "تفريع محادثة Antigravity: أخذ لقطة أو سرد أو استعادة أو تفريع جلسة (/afork [list|restore <id>|<موجه>])",
      "hint": "[list | restore <id> | موجه التفرّع]"
    },
    "alearn": {
      "description": "استخلاص مهارات Antigravity: استخلاص دروس الجلسة وكتابتها اختيارياً في .agents/ (/alearn [--apply] [تركيز])",
      "hint": "[--apply] [التركيز]"
    }
  },
  "atwHelp": "**/atw** — أسئلة جانبية للقراءة فقط دون مقاطعة الدور الرئيسي أو تعديل السجل الرئيسي\n- `/atw <سؤال>` — اطرح سؤالاً جانبياً (يعمل أثناء الدور؛ يُبث في بطاقة `/atw` العائمة على ويب سطح المكتب)\n- `/atw` — فتح أو استعادة بطاقة `/atw` لهذه الجلسة\n- `/atw --new <سؤال>` — بدء مسار جانبي جديد دون سياق `/atw` السابق\n- `/atw --wait <سؤال>` / `/atw --inline <سؤال>` — الانتظار وطباعة الإجابة الكاملة مضمّنةً (مثالي لـ DSH Go على الجوال؛ اضبط `btwInline: true` لجعله افتراضياً)\n- `/atw --card <سؤال>` — فرض البطاقة العائمة على ويب سطح المكتب (يتجاوز `btwInline: true`)\n- `/atw --model <id> --effort <low|medium|high> <سؤال>` — تجاوز النموذج أو الجهد لهذا الاستدعاء\n- `/atw copy` — طباعة نص إجابة `/atw` الحالية\n- `/atw dismiss` / `/atw clear` — إخفاء البطاقة / مسح سجل `/atw` لهذه الجلسة\n- `/atw help` — عرض هذه المساعدة",
  "tslHelp": "**/tsl** — إعادة صياغة مخرجات الجلسة بلغة مبسّطة باستخدام Gemini (الافتراضي `gemini-4-hydrogen` · low؛ استخدم `--effort medium` لإعادة صياغة أعمق)\n- `/tsl` — ترجمة **آخر دور مكتمل** وإرفاق بطاقة ترجمة أسفله\n- `/tsl 3` — ترجمة الدور 3 (تُثبَّت البطاقة أسفل ذلك الرد)\n- `/tsl --full` — تضمين السرد الوسيط (الافتراضي يترجم الرد النهائي فقط)\n- `/tsl --text <أي نص>` — ترجمة أي نص مباشرةً (دون حفظ بطاقة)\n- `/tsl --model <id> --effort <low|medium|high>` — تجاوز النموذج أو جهد الاستدلال لمرة واحدة\n- `/tsl --print` — طباعة النص المترجم أيضاً في مخرجات الأمر\n- `/tsl --no-persist` / `--force` — تخطّي حفظ البطاقة / تجاوز ذاكرة التخزين المؤقت للترجمة\n- `/tsl auto [on|off|status]` — تبديل الترجمة التلقائية لكل جلسة (يأخذ القيمة الافتراضية من إعدادات الملحق)\n- `/tsl help` — عرض هذه المساعدة"
}
