import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  COMMAND_LOCALE_SETTINGS,
  getCommandCopy,
  normalizeCommandLocale,
  resolveCommandLocale,
  type ResolvedCommandLocale,
} from '../../src/common/command-locales.ts'
import { resolveConfig } from '../../src/common/config.ts'
import { defaultConfig } from '../../src/common/types.ts'
import { ALL_CLIENT_LOCALES, en as enUi } from '../../src/client/locales.ts'
import { agySlashCommandDefinitions } from '../../src/host/agy-slash-commands.ts'
import { btwCommandDefinition } from '../../src/host/btw-command.ts'
import { tslCommandDefinition } from '../../src/host/tsl-command.ts'

const CJK_RE = /[\u4e00-\u9fff]/
const ALL_12: readonly ResolvedCommandLocale[] = ['en', 'zh', 'es', 'pt-BR', 'ja', 'ko', 'fr', 'de', 'ru', 'hi', 'bn', 'ar']

test('normalizeCommandLocale and resolveCommandLocale handle auto, env detection, and all 12 locales', () => {
  assert.deepEqual([...COMMAND_LOCALE_SETTINGS], ['auto', ...ALL_12])
  assert.equal(normalizeCommandLocale('EN'), 'en')
  assert.equal(normalizeCommandLocale('zh-CN'), 'zh')
  assert.equal(normalizeCommandLocale('pt_br'), 'pt-BR')
  assert.equal(normalizeCommandLocale('ja-JP'), 'ja')
  assert.equal(normalizeCommandLocale('ko_KR'), 'ko')
  assert.equal(normalizeCommandLocale('fr-CA'), 'fr')
  assert.equal(normalizeCommandLocale('de_DE'), 'de')
  assert.equal(normalizeCommandLocale('ru'), 'ru')
  assert.equal(normalizeCommandLocale('hi-IN'), 'hi')
  assert.equal(normalizeCommandLocale('bn_BD'), 'bn')
  assert.equal(normalizeCommandLocale('ar-SA'), 'ar')
  assert.equal(normalizeCommandLocale('invalid'), undefined)

  // Auto defaults to English on empty / C / POSIX / English locales
  assert.equal(resolveCommandLocale('auto', {}), 'en')
  assert.equal(resolveCommandLocale('auto', { LANG: 'C.UTF-8' }), 'en')
  assert.equal(resolveCommandLocale('auto', { LANG: 'en_AU.UTF-8' }), 'en')

  // Auto follows system locale for every supported language
  for (const [envVal, expected] of [
    ['zh_CN.UTF-8', 'zh'],
    ['es_ES.UTF-8', 'es'],
    ['pt_BR.UTF-8', 'pt-BR'],
    ['ja_JP.UTF-8', 'ja'],
    ['ko_KR.UTF-8', 'ko'],
    ['fr_FR.UTF-8', 'fr'],
    ['de_DE.UTF-8', 'de'],
    ['ru_RU.UTF-8', 'ru'],
    ['hi_IN.UTF-8', 'hi'],
    ['bn_BD.UTF-8', 'bn'],
    ['ar_SA.UTF-8', 'ar'],
  ] as const) {
    assert.equal(resolveCommandLocale('auto', { LANG: envVal }), expected, `LANG=${envVal}`)
  }

  // Explicit override ignores LANG
  for (const loc of ALL_12) {
    assert.equal(resolveCommandLocale(loc, { LANG: 'zh_CN.UTF-8' }), loc)
  }
})

test('all 12 locales provide complete command copy and preserve all flags & English zero-CJK invariant', () => {
  const cmdKeys = [
    'atw', 'tsl', 'aplan', 'agoal', 'agrill', 'aboost', 'aswarm',
    'ateamwork', 'aschedule', 'abrowser', 'acmd', 'acompact', 'afork', 'alearn',
  ] as const

  for (const loc of ALL_12) {
    const copy = getCommandCopy(loc)
    for (const k of cmdKeys) {
      assert.ok(copy.commands[k].description.trim().length > 5, `${loc}:${k} description missing`)
      assert.ok(copy.commands[k].hint.trim().length > 2, `${loc}:${k} hint missing`)
    }
    assert.match(copy.atwHelp, /\/atw/)
    assert.doesNotMatch(copy.atwHelp, /\/btw\b/)
    for (const flag of ['--inline', '--card', '--wait', '--new', '--model', '--effort', 'btwInline']) {
      assert.ok(copy.atwHelp.includes(flag), `${loc} atwHelp missing ${flag}`)
    }
    assert.match(copy.tslHelp, /\/tsl/)
    for (const flag of ['--full', '--text', '--model', '--effort', '--print', '--no-persist', '--force', 'auto']) {
      assert.ok(copy.tslHelp.includes(flag), `${loc} tslHelp missing ${flag}`)
    }
  }

  const en = getCommandCopy('en')
  for (const k of cmdKeys) {
    assert.doesNotMatch(en.commands[k].description, CJK_RE, `en:${k} description leaked CJK`)
    assert.doesNotMatch(en.commands[k].hint, CJK_RE, `en:${k} hint leaked CJK`)
  }
  assert.doesNotMatch(en.atwHelp, CJK_RE)
  assert.doesNotMatch(en.tslHelp, CJK_RE)
})

test('all 12 client UI dictionaries share 100% key and {placeholder} parity with English', () => {
  const placeholdersOf = (s: string) => [...s.matchAll(/\{[A-Za-z0-9_]+\}/g)].map((m) => m[0]).sort()
  const enKeys = Object.keys(enUi).sort()
  for (const loc of ALL_12) {
    const dict = ALL_CLIENT_LOCALES[loc] as Record<string, string> | undefined
    assert.ok(dict, `missing client dictionary for ${loc}`)
    assert.deepEqual(Object.keys(dict).sort(), enKeys, `key mismatch for ${loc}`)
    for (const k of enKeys) {
      assert.ok(dict[k]!.trim().length > 0, `${loc}:${k} must be non-empty`)
      assert.deepEqual(
        placeholdersOf(dict[k]!),
        placeholdersOf((enUi as Record<string, string>)[k]!),
        `placeholder mismatch in ${loc}:${k}`,
      )
    }
  }
})

test('resolveConfig resolves commandLocale from defaults, overrides, and DSH_AGY_COMMAND_LOCALE', () => {
  assert.equal(defaultConfig().commandLocale, 'auto')
  assert.equal(resolveConfig(undefined, {}).commandLocale, 'auto')
  assert.equal(resolveConfig({ commandLocale: 'ja' }, {}).commandLocale, 'ja')
  assert.equal(resolveConfig({ commandLocale: 'es' }, { DSH_AGY_COMMAND_LOCALE: 'bn' }).commandLocale, 'bn')
  assert.equal(resolveConfig({ commandLocale: 'zh' }, { DSH_AGY_COMMAND_LOCALE: 'bogus' }).commandLocale, 'zh')
})

test('slash command definitions localize descriptions, hints, and help output per commandLocale', async () => {
  const makeDeps = (commandLocale: ResolvedCommandLocale) => ({
    cfg: () => ({ ...defaultConfig(), commandLocale }),
    bin: () => 'agy',
    version: () => '1.5.24',
    auth: () => null,
    catalog: () => ({} as never),
    store: () => ({} as never),
    lastRun: () => null,
    setOverride: () => {},
    runDoctor: async () => '',
  })

  const enDefs = agySlashCommandDefinitions({ deps: () => makeDeps('en'), armForcedPlan: () => {} })
  for (const def of enDefs) {
    assert.doesNotMatch(def.description, CJK_RE, `/a* ${def.name} description should be English`)
    assert.doesNotMatch(def.input?.hint ?? '', CJK_RE, `/a* ${def.name} hint should be English`)
  }

  const jaDefs = agySlashCommandDefinitions({ deps: () => makeDeps('ja'), armForcedPlan: () => {} })
  assert.notEqual(jaDefs.find((d) => d.name === 'aswarm')!.description, enDefs.find((d) => d.name === 'aswarm')!.description)

  const btwEn = btwCommandDefinition({ btw: () => ({} as never), locale: () => 'en' })
  assert.doesNotMatch(btwEn.description, CJK_RE)
  const btwHelp = await btwEn.handler({ rawInput: 'help' } as never)
  assert.equal(btwHelp.kind, 'success')
  assert.doesNotMatch(btwHelp.text ?? '', CJK_RE)
  assert.match(btwHelp.text ?? '', /\/atw/)

  const tslBn = tslCommandDefinition({
    cfg: () => ({ ...defaultConfig(), commandLocale: 'bn' }),
    translate: () => ({} as never),
    setOverride: () => {},
    sessionAuto: { get: () => undefined, set: () => {} },
  })
  assert.match(tslBn.description, /[\u0980-\u09ff]/)
  const tslHelp = await tslBn.handler({ rawInput: 'help' } as never)
  assert.equal(tslHelp.kind, 'success')
  assert.match(tslHelp.text ?? '', /\/tsl/)
})

test('createLocalizedCommandsController re-registers all commands live when commandLocale changes', async () => {
  const { createLocalizedCommandsController } = await import('../../src/host/command-registration.ts')
  let activeLocale: 'auto' | ResolvedCommandLocale = 'en'
  const registered = new Map<string, { description: string }>()
  let disposeCount = 0

  const ctrl = createLocalizedCommandsController({
    commands: {
      register: (def) => {
        registered.set(def.name, { description: def.description })
        return () => {
          disposeCount++
          registered.delete(def.name)
        }
      },
    },
    getConfig: () => ({ ...defaultConfig(), commandLocale: activeLocale }),
    agyDeps: () => ({
      cfg: () => ({ ...defaultConfig(), commandLocale: activeLocale }),
      bin: () => 'agy',
      version: () => '1.5.24',
      auth: () => null,
      catalog: () => ({} as never),
      store: () => ({} as never),
      lastRun: () => null,
      setOverride: () => {},
      runDoctor: async () => '',
    }),
    armForcedPlan: () => {},
    clearForcedPlan: () => {},
    planMode: () => undefined,
    btw: () => ({} as never),
    isWebActive: () => false,
    translation: () => ({} as never),
    setOverride: () => {},
    sessionAuto: { get: () => undefined, set: () => {} },
    sessions: () => undefined,
  })

  ctrl.sync()
  assert.equal(registered.size, 14)
  assert.doesNotMatch(registered.get('atw')!.description, CJK_RE)

  activeLocale = 'de'
  ctrl.sync()
  assert.equal(disposeCount, 14, 'all previous command registrations must be disposed cleanly')
  assert.equal(registered.size, 14)

  activeLocale = 'ar'
  ctrl.sync()
  assert.match(registered.get('atw')!.description, /[\u0600-\u06ff]/)

  ctrl.dispose()
  assert.equal(registered.size, 0)
})

test('setClientLocaleOverride updates translateOr across all 12 locales and notifies subscribers immediately', async () => {
  const { resetTranslatorForTest, setClientLocaleOverride, subscribeLocaleOverride, translateOr } = await import('../../src/client/i18n-bridge.ts')
  let notifications = 0
  const unsub = subscribeLocaleOverride(() => { notifications++ })
  try {
    resetTranslatorForTest()
    assert.equal(translateOr('config.on', 'Fallback On'), 'Fallback On')
    setClientLocaleOverride('ja')
    assert.equal(notifications, 1)
    assert.equal(translateOr('config.commandLocale', 'Fallback'), (ALL_CLIENT_LOCALES.ja as Record<string, string>)['config.commandLocale'])
    setClientLocaleOverride('bn')
    assert.equal(notifications, 2)
    assert.equal(translateOr('config.commandLocale', 'Fallback'), (ALL_CLIENT_LOCALES.bn as Record<string, string>)['config.commandLocale'])
    setClientLocaleOverride('auto')
    assert.equal(notifications, 3)
    assert.equal(translateOr('config.on', 'Fallback On'), 'Fallback On')
  } finally {
    unsub()
    resetTranslatorForTest()
  }
})
