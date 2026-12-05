import type { CommandLocalePack } from './types.ts'

export const BN_PACK: CommandLocalePack = {
  "commands": {
    "atw": {
      "description": "Antigravity পার্শ্ব প্রশ্ন: মূল টার্নে বিঘ্ন না ঘটিয়ে শুধু-পাঠযোগ্য তাৎক্ষণিক প্রশ্নোত্তর (/atw <প্রশ্ন>)",
      "hint": "<প্রশ্ন> | copy | clear | help"
    },
    "tsl": {
      "description": "Gemini সহজ-ভাষায় অনুবাদ: সেশনের আউটপুট স্পষ্টভাবে পুনরায় লিখুন (/tsl [টার্ন] [--full] [--print] | auto on|off)",
      "hint": "[টার্ন] [--full] [--print] [--model id] [--effort x] | auto [on|off|status] | help"
    },
    "aplan": {
      "description": "Antigravity শুধু-পাঠযোগ্য পরিকল্পনা মোড: এই টার্নে ফাইল সম্পাদনা বন্ধ রেখে পরিকল্পনা তৈরি করুন (/aplan [কাজ])",
      "hint": "[পরিকল্পনার লক্ষ্য]"
    },
    "agoal": {
      "description": "Antigravity দীর্ঘমেয়াদী লক্ষ্য: তৈরি ও কার্যকর শুরু করুন, অথবা status/pause/resume/complete নিয়ন্ত্রণ করুন (/agoal <লক্ষ্য>)",
      "hint": "<লক্ষ্য> | status | pause | resume | complete | clear"
    },
    "agrill": {
      "description": "Antigravity ডিজাইন ইন্টারভিউ (/grill-me): আর্কিটেকচার ও সিদ্ধান্তে একমত হতে ইন্টারেক্টিভ প্রশ্নোত্তর (/agrill [বিষয়])",
      "hint": "[বিষয় বা সিদ্ধান্তের পরিধি]"
    },
    "aboost": {
      "description": "Antigravity ডিপ বুস্ট (/boost): গভীর চিন্তন, বহুমুখী পর্যালোচনা এবং কঠোর যাচাইকরণ (/aboost [কাজ])",
      "hint": "[জটিল কাজ]"
    },
    "aswarm": {
      "description": "Antigravity সোয়ার্ম (/swarm): সমান্তরাল ওয়ার্কার চালু করুন বা শুধু-পাঠযোগ্য অবস্থায় লাইভ অগ্রগতি দেখুন (/aswarm <কাজ> | status | board)",
      "hint": "<কাজ> | status [মিনিট] | board [মিনিট]"
    },
    "ateamwork": {
      "description": "Antigravity মাল্টি-এজেন্ট টিমওয়ার্ক (/teamwork): শেয়ার্ড বোর্ডের মাধ্যমে বড় প্রজেক্ট সমন্বয় করুন (/ateamwork <কাজ>)",
      "hint": "<প্রজেক্টের কাজ>"
    },
    "aschedule": {
      "description": "Antigravity টাইমার ও ক্রন (/schedule): এককালীন টাইমার বা পুনরাবৃত্তিমূলক চেক সেট করুন (/aschedule <নির্দেশনা>)",
      "hint": "<শিডিউল নির্দেশনা>"
    },
    "abrowser": {
      "description": "Antigravity ব্রাউজার অটোমেশন (/browser): ওয়েব ইন্টারঅ্যাকশন, তথ্য সংগ্রহ ও যাচাইকরণ (/abrowser <কাজ>)",
      "hint": "<ওয়েব কাজ>"
    },
    "acmd": {
      "description": "Antigravity র স্ল্যাশ কমান্ড পাসথ্রু (/acmd </command args> | list)",
      "hint": "</command [args]> | list"
    },
    "acompact": {
      "description": "Antigravity সেশন কমপ্যাক্ট: কনটেক্সট সারসংক্ষেপ করুন এবং agy কথোপকথন বাইন্ডিং রিসেট করুন (/acompact [মূল বিষয়])",
      "hint": "[রাখার মতো মূল বিষয়]"
    },
    "afork": {
      "description": "Antigravity কথোপকথন ফর্ক: স্ন্যাপশট, list, restore বা সেশন ব্রাঞ্চ করুন (/afork [list|restore <id>|<প্রম্পট>])",
      "hint": "[list | restore <id> | ব্রাঞ্চ প্রম্পট]"
    },
    "alearn": {
      "description": "Antigravity স্কিল আহরণ: সেশনের শিক্ষাগুলো সংকলন করুন এবং ঐচ্ছিকভাবে .agents/-এ লিখুন (/alearn [--apply] [মূল বিষয়])",
      "hint": "[--apply] [মূল বিষয়]"
    }
  },
  "atwHelp": "**/atw** — মূল টার্নে বিঘ্ন না ঘটিয়ে বা মূল ইতিহাস পরিবর্তন না করে শুধু-পাঠযোগ্য পার্শ্ব প্রশ্ন\n- `/atw <প্রশ্ন>` — একটি পার্শ্ব প্রশ্ন করুন (টার্নের মাঝেই কাজ করে; ডেস্কটপ Web-এ `/atw` ডক কার্ডে স্ট্রিম হয়)\n- `/atw` — এই সেশনের `/atw` কার্ড খুলুন বা পুনরুদ্ধার করুন\n- `/atw --new <প্রশ্ন>` — পূর্ববর্তী `/atw` কনটেক্সট ছাড়া একটি নতুন সাইড থ্রেড শুরু করুন\n- `/atw --wait <প্রশ্ন>` / `/atw --inline <প্রশ্ন>` — অপেক্ষা করুন এবং সম্পূর্ণ উত্তর ইনলাইনে প্রিন্ট করুন (DSH Go মোবাইলের জন্য আদর্শ; ডিফল্ট করতে `btwInline: true` সেট করুন)\n- `/atw --card <প্রশ্ন>` — জোরপূর্বক ডেস্কটপ Web ফ্লোটিং কার্ড ব্যবহার করুন (`btwInline: true`-কে ওভাররাইড করে)\n- `/atw --model <id> --effort <low|medium|high> <প্রশ্ন>` — এই কলের জন্য মডেল বা চিন্তার মাত্রা পরিবর্তন করুন\n- `/atw copy` — বর্তমান `/atw` উত্তরের লেখাটি প্রিন্ট করুন\n- `/atw dismiss` / `/atw clear` — কার্ড লুকান / এই সেশনের `/atw` ইতিহাস মুছুন\n- `/atw help` — এই সহায়তা দেখুন",
  "tslHelp": "**/tsl** — Gemini দিয়ে সেশনের আউটপুট সহজ ভাষায় পুনরায় লিখুন (ডিফল্ট `gemini-4-hydrogen` · low; গভীর অনুবাদের জন্য `--effort medium`)\n- `/tsl` — **সর্বশেষ সম্পন্ন টার্ন** অনুবাদ করুন এবং তার নিচে একটি অনুবাদ কার্ড যুক্ত করুন\n- `/tsl 3` — ৩ নম্বর টার্ন অনুবাদ করুন (সেই উত্তরের নিচে কার্ড যুক্ত হবে)\n- `/tsl --full` — মধ্যবর্তী বর্ণনাও অন্তর্ভুক্ত করুন (ডিফল্টভাবে শুধু চূড়ান্ত উত্তর অনুবাদ হয়)\n- `/tsl --text <যেকোনো লেখা>` — যেকোনো লেখা সরাসরি অনুবাদ করুন (কোনো কার্ড সংরক্ষিত হবে না)\n- `/tsl --model <id> --effort <low|medium|high>` — একবারের জন্য মডেল বা রিজনিং মাত্রা পরিবর্তন করুন\n- `/tsl --print` — কমান্ড আউটপুটেও অনুবাদিত লেখাটি দেখান\n- `/tsl --no-persist` / `--force` — কার্ড সংরক্ষণ এড়িয়ে যান / অনুবাদ ক্যাশ বাইপাস করুন\n- `/tsl auto [on|off|status]` — প্রতি-সেশন স্বয়ংক্রিয় অনুবাদ টগল (প্লাগইন কনফিগ থেকে ডিফল্ট নেয়)\n- `/tsl help` — এই সহায়তা দেখুন"
}
