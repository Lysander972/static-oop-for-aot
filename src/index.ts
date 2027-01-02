import type { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import unicorn from 'eslint-plugin-unicorn'
import eslintComments from '@eslint-community/eslint-plugin-eslint-comments'
import jsdoc from 'eslint-plugin-jsdoc'
import { StaticOop } from './eslint/StaticOop.js'
import { StaticOopPlugin, type PluginOptions, type Plugin } from './eslint/StaticOopPlugin.js'
import { StaticDispatch } from './analysis/StaticDispatch.js'

import { Option } from './runtime/Boxed.js'

class RuleConfigurationError extends TypeError {
  private readonly ids: readonly string[]
  public constructor(reason: string, ids: readonly string[]) {
    super(reason + ids.join(', '))
    this.ids = ids
  }
}
export class Preset {
  private constructor() {}
  private static readonly typescript: string[] = ['**/*.{ts,tsx,mts,cts}']
  private static rule(name: string): string {
    return StaticDispatch.pluginNamespace + '/' + name
  }
  private static readonly implementationRules: ReadonlyMap<string, Linter.RuleEntry> = new Map<
    string,
    Linter.RuleEntry
  >([
    ['static-oop/named-errors', 'error'],
    ['static-oop/no-inline-object', 'error'],
    ['static-oop/nominal-class', 'error'],
    ['static-oop/typed-dictionary', 'error'],
    ['static-oop/no-type-alias', 'error'],
    ['static-oop/no-any', 'error'],
    ['static-oop/no-computed-type', 'error'],
    ['static-oop/no-redundant-arrow-type', 'error'],
    ['static-oop/no-mutable-arrow-capture', 'error'],
    ['static-oop/no-reflection', 'error'],
    ['static-oop/closed-world', 'error'],
    ['static-oop/no-internal-unknown', 'error'],
    ['static-oop/catch-dispatch', 'error'],
    ['unicorn/no-useless-fallback-in-spread', 'error'],
  ])
  private static readonly typedImplementationRules: ReadonlyMap<string, Linter.RuleEntry> = new Map<
    string,
    Linter.RuleEntry
  >([
    ['static-oop/list-subscript', 'error'],
    ['static-oop/read-convergence', 'error'],
    ['static-oop/checked-exceptions', 'error'],
    ['static-oop/no-redundant-throws', 'error'],
    ['static-oop/no-nested-option', 'error'],
    ['static-oop/no-redundant-option', 'error'],
    ['static-oop/no-redundant-option-check', 'error'],
    ['static-oop/no-redundant-nullable', 'error'],
    ['static-oop/no-redundant-null-check', 'error'],
    ['static-oop/boolean-operands', 'error'],
  ])
  /**
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   * @fallback When the Option has no value, use the explicitly supplied Preset.typescript to continue this analysis.
   * @fallback An unrecorded sequence starts empty so analysis does not retain stale entries.
   * @fallback An unrecorded sequence starts empty so analysis does not retain stale entries.
   * @fallback When the Option has no value, use the explicitly supplied typed ? { projectService: true } : {} to continue this analysis.
   * @fallback An unrecorded sequence starts empty so analysis does not retain stale entries.
   */
  public static configure(
    options: Partial<PluginOptions>,
    all: boolean,
    override: ReadonlyMap<string, Linter.RuleEntry>,
    metadata: Plugin['meta'],
  ): Linter.Config[] {
    const unknown: Set<string> = new Set(override.keys())
    const typed: boolean = Option.fromUndefined(options.typed).getOr(true)
    const select = /**
     * @fallback When the Option has no value, use the explicitly supplied all ? 'error' : setting to continue this analysis.
     */ (
      rules: ReadonlyMap<string, Linter.RuleEntry>,
      typedRules: ReadonlyMap<string, Linter.RuleEntry>,
    ): Linter.RulesRecord => {
      const settings: Map<string, Linter.RuleEntry> = new Map()
      for (const [id, setting] of [...rules, ...typedRules]) {
        unknown.delete(id)
        if (!typed && typedRules.has(id)) continue
        const selected: Linter.RuleEntry = Option.fromUndefined(override.get(id)).getOr(
          all ? 'error' : setting,
        )
        settings.set(id, selected === 'error' && setting !== 'off' ? setting : selected)
      }
      // eslint-disable-next-line static-oop/no-reflection -- ESLint RulesRecord 需要规则键对象
      return Object.fromEntries(settings)
    }
    const current: Plugin = StaticOopPlugin.create(options, metadata)
    const implementation: readonly string[] = Option.fromUndefined(options.files).getOr(
      Preset.typescript,
    )
    const tests: readonly string[] = Option.fromUndefined(options.tests).getOr([])
    const files: string[] = [...implementation, ...tests]
    const ignores: string[] = [...Option.fromUndefined(options.ignores).getOr([])]
    const parserOptions: Linter.ParserOptions = Option.fromUndefined(options.parserOptions).getOr(
      typed ? { projectService: true } : {},
    )
    const configs: Linter.Config[] = [
      {
        name: Preset.rule('plugins'),
        files,
        ignores,
        plugins: {
          'static-oop': { ...current, rules: { ...current.rules } },
          unicorn,
          'eslint-comments': eslintComments,
          jsdoc,
        },
      },
      {
        name: Preset.rule('typescript'),
        files,
        ignores,
        languageOptions: {
          parser: tseslint.parser,
          parserOptions: { jsDocParsingMode: 'all', ...parserOptions },
        },
        plugins: { '@typescript-eslint': tseslint.plugin },
        settings: { jsdoc: { mode: 'typescript' } },
        rules: select(
          new Map<string, Linter.RuleEntry>([
            ...StaticOop.rules,
            ['eslint-comments/no-use', ['error', { allow: ['eslint-disable-next-line'] }]],
            ['eslint-comments/require-description', 'error'],
            ['static-oop/declarations', 'error'],
            ['static-oop/no-type-assertion', 'error'],
            ['static-oop/named-exports', 'error'],
            ['static-oop/no-union', 'error'],
            ['static-oop/require-fallback-reason', 'error'],
          ]),
          StaticOop.typedRules,
        ),
      },
      {
        name: Preset.rule('implementation'),
        files: [...implementation],
        ignores: [...ignores, ...tests],
        rules: select(
          new Map([
            ...Preset.implementationRules,
            ...StaticOop.catchRules(Option.fromUndefined(options.errorClassNames).getOr([])),
          ]),
          Preset.typedImplementationRules,
        ),
      },
    ]
    if (unknown.size > 0)
      throw new RuleConfigurationError('Unknown static-oop rules: ', [...unknown])
    return configs.filter(
      (entry: Linter.Config): boolean =>
        Option.fromUndefined(entry.files).mapOr(
          true,
          (files: NonNullable<Linter.Config['files']>): boolean => files.length !== 0,
        ),
    )
  }
}
