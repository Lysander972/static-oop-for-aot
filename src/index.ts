import type { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import unicorn from 'eslint-plugin-unicorn'
import eslintComments from '@eslint-community/eslint-plugin-eslint-comments'
import { StaticOop } from './eslint/StaticOop.js'
import { StaticOopPlugin, type PluginOptions, type Plugin } from './eslint/StaticOopPlugin.js'
import { StaticDispatch } from './analysis/StaticDispatch.js'

import { Option } from '@bloodyowl/boxed'

class RuleConfigurationError extends TypeError {
  private readonly ids: readonly string[]
  public constructor(reason: string, ids: readonly string[]) {
    super(reason + ids.join(', '))
    this.ids = ids
  }
}
export class Preset {
  private constructor() {}
  public static readonly plugin: Plugin = StaticOopPlugin.create({})
  private static readonly typescript: string[] = ['**/*.{ts,tsx,mts,cts}']
  private static rule(name: string): string {
    return StaticDispatch.pluginNamespace + '/' + name
  }
  private static readonly implementationRules: ReadonlyMap<string, Linter.RuleEntry> = new Map<
    string,
    Linter.RuleEntry
  >([
    ['static-oop/declarations', 'error'],
    ['static-oop/no-type-assertion', 'error'],
    ['static-oop/named-exports', 'error'],
    ['static-oop/named-errors', 'error'],
    ['static-oop/no-inline-object', 'error'],
    ['static-oop/nominal-class', 'error'],
    ['static-oop/typed-dictionary', 'error'],
    ['static-oop/no-type-alias', 'error'],
    ['static-oop/no-any', 'error'],
    ['static-oop/no-computed-type', 'error'],
    ['static-oop/no-redundant-arrow-type', 'error'],
    ['static-oop/no-union', 'error'],
    ['static-oop/no-reflection', 'error'],
    ['static-oop/no-internal-unknown', 'error'],
    ['static-oop/catch-dispatch', 'error'],
    ['static-oop/require-fallback-reason', 'error'],
    ['static-oop/list-subscript', 'error'],
    ['static-oop/checked-exceptions', 'error'],
    ['static-oop/no-redundant-throws', 'error'],
    ['static-oop/no-redundant-option', 'error'],
    ['static-oop/no-redundant-nullable', 'error'],
    ['static-oop/no-redundant-null-check', 'error'],
    ['unicorn/no-useless-fallback-in-spread', 'error'],
  ])
  public static configure(
    options: Partial<PluginOptions>,
    all: boolean,
    override: ReadonlyMap<string, boolean>,
  ): Linter.Config[] {
    const unknown: Set<string> = new Set(override.keys())
    const select = (rules: ReadonlyMap<string, Linter.RuleEntry>): Linter.RulesRecord => {
      const settings: Map<string, Linter.RuleEntry> = new Map()
      for (const [id, setting] of rules) {
        const enabled: Option<boolean> = all
          ? Option.Some(true)
          : Option.fromUndefined(override.get(id))
        if (enabled.isNone()) {
          settings.set(id, setting)
          continue
        }
        if (typeof enabled.value !== 'boolean')
          throw new RuleConfigurationError('Invalid static-oop rule switch: ', [id])
        unknown.delete(id)
        settings.set(id, enabled.value ? (setting === 'off' ? 'error' : setting) : 'off')
      }
      return Object.fromEntries(settings)
    }
    const current: Plugin = StaticOopPlugin.create(options)
    const implementation: readonly string[] = Option.fromUndefined(options.files).getOr(
      Preset.typescript,
    )
    const typed: boolean = options.typed !== false
    const parserOptions: Linter.ParserOptions = Option.fromUndefined(options.parserOptions).getOr(
      typed ? { projectService: true } : {},
    )
    const configs: Linter.Config[] = [
      {
        name: Preset.rule('plugins'),
        plugins: {
          'static-oop': { ...current, rules: { ...current.rules } },
          unicorn,
          'eslint-comments': eslintComments,
        },
      },
      {
        name: Preset.rule('typescript'),
        files: Preset.typescript,
        languageOptions: {
          parser: tseslint.parser,
          parserOptions: { jsDocParsingMode: 'all', ...parserOptions },
        },
        plugins: { '@typescript-eslint': tseslint.plugin },
        rules: select(
          new Map<string, Linter.RuleEntry>([
            ...StaticOop.rules,
            ['eslint-comments/no-use', ['error', { allow: ['eslint-disable-next-line'] }]],
            ['eslint-comments/require-description', 'error'],
            ['static-oop/declarations', 'error'],
            ['static-oop/no-type-assertion', 'error'],
            ['static-oop/named-exports', 'error'],
            ['static-oop/no-union', 'error'],
          ]),
        ),
      },
      {
        name: Preset.rule('fallback'),
        files: [...implementation, ...Option.fromUndefined(options.tests).getOr([])],
        rules: select(
          new Map<string, Linter.RuleEntry>([['static-oop/require-fallback-reason', 'error']]),
        ),
      },
      {
        name: Preset.rule('implementation'),
        files: [...implementation],
        rules: select(
          new Map([
            ...Preset.implementationRules,
            ...StaticOop.catchRules(options.errorClassNames),
          ]),
        ),
      },
    ]
    if (unknown.size > 0)
      throw new RuleConfigurationError('Unknown static-oop rules: ', [...unknown])
    if (!typed)
      configs.push({
        ...tseslint.configs.disableTypeChecked,
        files: Preset.typescript,
        rules: {
          ...tseslint.configs.disableTypeChecked.rules,
          'static-oop/checked-exceptions': 'off',
          'static-oop/no-redundant-throws': 'off',
          'static-oop/list-subscript': 'off',
          'static-oop/no-redundant-option': 'off',
          'static-oop/no-redundant-nullable': 'off',
          'static-oop/no-redundant-null-check': 'off',
        },
      })
    return configs.filter((entry: Linter.Config): boolean => entry.files?.length !== 0)
  }
}
