import type { CommandLocalePack } from './types.ts'

export const HI_PACK: CommandLocalePack = {
  "commands": {
    "atw": {
      "description": "Antigravity साइड प्रश्न: मुख्य टर्न को बाधित किए बिना केवल-पठन त्वरित प्रश्नोत्तर (/atw <प्रश्न>)",
      "hint": "<प्रश्न> | copy | clear | help"
    },
    "tsl": {
      "description": "Gemini सरल-भाषा अनुवाद: सेशन आउटपुट को स्पष्ट रूप से पुनः लिखें (/tsl [टर्न] [--full] [--print] | auto on|off)",
      "hint": "[टर्न] [--full] [--print] [--model id] [--effort x] | auto [on|off|status] | help"
    },
    "aplan": {
      "description": "Antigravity केवल-पठन योजना मोड: इस टर्न के लिए फ़ाइल संपादन रोकते हुए योजना तैयार करें (/aplan [कार्य])",
      "hint": "[योजना लक्ष्य]"
    },
    "agoal": {
      "description": "Antigravity दीर्घकालिक लक्ष्य: लक्ष्य बनाएं और निष्पादन शुरू करें, या status/pause/resume/complete नियंत्रित करें (/agoal <लक्ष्य>)",
      "hint": "<लक्ष्य> | status | pause | resume | complete | clear"
    },
    "agrill": {
      "description": "Antigravity डिज़ाइन साक्षात्कार (/grill-me): आर्किटेक्चर और निर्णयों पर संरेखण के लिए इंटरैक्टिव प्रश्नोत्तर (/agrill [विषय])",
      "hint": "[विषय या निर्णय का दायरा]"
    },
    "aboost": {
      "description": "Antigravity डीप बूस्ट (/boost): गहन चिंतन, बहु-दृष्टिकोण समीक्षा और सख्त सत्यापन (/aboost [कार्य])",
      "hint": "[जटिल कार्य]"
    },
    "aswarm": {
      "description": "Antigravity स्वॉर्म (/swarm): समानांतर वर्कर्स लॉन्च करें या लाइव प्रगति को केवल-पठन रूप में देखें (/aswarm <कार्य> | status | board)",
      "hint": "<कार्य> | status [मिनट] | board [मिनट]"
    },
    "ateamwork": {
      "description": "Antigravity मल्टी-एजेंट टीमवर्क (/teamwork): साझा बोर्ड के माध्यम से बड़े प्रोजेक्ट्स का समन्वय करें (/ateamwork <कार्य>)",
      "hint": "<प्रोजेक्ट कार्य>"
    },
    "aschedule": {
      "description": "Antigravity टाइमर और क्रॉन (/schedule): एक-बार के टाइमर या आवर्ती जांच सेट करें (/aschedule <निर्देश>)",
      "hint": "<शेड्यूल निर्देश>"
    },
    "abrowser": {
      "description": "Antigravity ब्राउज़र स्वचालन (/browser): वेब इंटरैक्शन, डेटा निष्कर्षण और सत्यापन (/abrowser <कार्य>)",
      "hint": "<वेब कार्य>"
    },
    "acmd": {
      "description": "Antigravity रॉ स्लैश कमांड पासथ्रू (/acmd </command args> | list)",
      "hint": "</command [args]> | list"
    },
    "acompact": {
      "description": "Antigravity कॉम्पैक्ट सेशन: संदर्भ को संक्षिप्त करें और agy वार्तालाप बाइंडिंग को रीसेट करें (/acompact [फोकस])",
      "hint": "[सुरक्षित रखने के लिए फोकस]"
    },
    "afork": {
      "description": "Antigravity वार्तालाप फ़ॉर्क: सेशन का स्नैपशॉट लें, सूचीबद्ध करें, पुनर्स्थापित करें या ब्रांच बनाएं (/afork [list|restore <id>|<प्रॉम्प्ट>])",
      "hint": "[list | restore <id> | ब्रांच प्रॉम्प्ट]"
    },
    "alearn": {
      "description": "Antigravity स्किल निष्कर्षण: सेशन के अनुभवों को संकलित करें और वैकल्पिक रूप से .agents/ में लिखें (/alearn [--apply] [फोकस])",
      "hint": "[--apply] [फोकस]"
    }
  },
  "atwHelp": "**/atw** — मुख्य टर्न को बाधित किए या मुख्य इतिहास को बदले बिना केवल-पठन साइड प्रश्न\n- `/atw <प्रश्न>` — एक साइड प्रश्न पूछें (टर्न के बीच में भी काम करता है; डेस्कटॉप Web पर `/atw` डॉक कार्ड में स्ट्रीम होता है)\n- `/atw` — इस सेशन का `/atw` कार्ड खोलें या पुनर्स्थापित करें\n- `/atw --new <प्रश्न>` — पिछले `/atw` संदर्भ के बिना एक नया साइड थ्रेड शुरू करें\n- `/atw --wait <प्रश्न>` / `/atw --inline <प्रश्न>` — प्रतीक्षा करें और पूरा उत्तर इनलाइन प्रिंट करें (DSH Go मोबाइल के लिए उपयुक्त; डिफ़ॉल्ट बनाने के लिए `btwInline: true` सेट करें)\n- `/atw --card <प्रश्न>` — डेस्कटॉप Web फ़्लोटिंग कार्ड को बाध्य करें (`btwInline: true` को ओवरराइड करता है)\n- `/atw --model <id> --effort <low|medium|high> <प्रश्न>` — इस कॉल के लिए मॉडल या प्रयास स्तर बदलें\n- `/atw copy` — वर्तमान `/atw` उत्तर का टेक्स्ट प्रिंट करें\n- `/atw dismiss` / `/atw clear` — इस सेशन के लिए कार्ड छिपाएं / `/atw` इतिहास साफ़ करें\n- `/atw help` — यह सहायता दिखाएं",
  "tslHelp": "**/tsl** — Gemini के साथ सेशन आउटपुट को सरल भाषा में पुनः लिखें (डिफ़ॉल्ट `gemini-4-hydrogen` · low; गहन पुनर्लेखन के लिए `--effort medium`)\n- `/tsl` — **अंतिम पूर्ण टर्न** का अनुवाद करें और उसके नीचे एक अनुवाद कार्ड संलग्न करें\n- `/tsl 3` — टर्न 3 का अनुवाद करें (कार्ड उस उत्तर के नीचे जुड़ा रहता है)\n- `/tsl --full` — मध्यवर्ती विवरण शामिल करें (डिफ़ॉल्ट केवल अंतिम उत्तर का अनुवाद करता है)\n- `/tsl --text <कोई भी टेक्स्ट>` — किसी भी टेक्स्ट का सीधे अनुवाद करें (कोई कार्ड सहेजा नहीं जाता)\n- `/tsl --model <id> --effort <low|medium|high>` — एक बार के लिए मॉडल या रीज़निंग प्रयास स्तर बदलें\n- `/tsl --print` — कमांड आउटपुट में भी अनुवादित टेक्स्ट दिखाएं\n- `/tsl --no-persist` / `--force` — कार्ड सहेजना छोड़ें / अनुवाद कैश को बायपास करें\n- `/tsl auto [on|off|status]` — प्रति-सेशन ऑटो-अनुवाद टॉगल (डिफ़ॉल्ट प्लगइन कॉन्फ़िगरेशन के अनुसार)\n- `/tsl help` — यह सहायता दिखाएं"
}
