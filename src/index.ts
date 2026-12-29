import type { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import unicorn from 'eslint-plugin-unicorn'
import eslintComments from '@eslint-community/eslint-plugin-eslint-comments'
import { StaticOop } from './eslint/StaticOop.js'
import { createPlugin, type PluginOptions } from './eslint/StaticOopPlugin.js'
import { pluginNamespace } from './analysis/StaticDispatch.js'

export { pluginNamespace, StaticDispatch } from './analysis/StaticDispatch.js'
export { DispatchPlan } from './analysis/DispatchPlan.js'
const plugin = createPlugin({})
const typescript = ['**/*.{ts,tsx,mts,cts}']
type PluginRule = keyof typeof plugin.rules
export type RuleId =
  | `static-oop/${PluginRule}`
  | keyof typeof StaticOop.rules
  | keyof ReturnType<typeof StaticOop.catchRules>
  | 'eslint-comments/no-use'
  | 'eslint-comments/require-description'
  | 'unicorn/no-useless-fallback-in-spread'

export interface StaticOopOptions extends PluginOptions {
  readonly rules?: 'all' | Partial<Record<RuleId, boolean>>
}

const rule = (name: string): string => pluginNamespace + '/' + name

export function staticOop(options?: StaticOopOptions): Linter.Config[] {
  const current = options ? createPlugin(options) : plugin
  const implementation = options?.files ?? typescript
  const typed = options?.typed ?? true
  const rules = Object.fromEntries(Object.keys(current.rules).map(name => [rule(name), 'error' as const]))
  const configs: Linter.Config[] = [
    {
      name: rule('plugins'),
      plugins: { [pluginNamespace]: current, unicorn, 'eslint-comments': eslintComments },
    },
    {
      name: rule('typescript'),
      files: typescript,
      languageOptions: {
        parser: tseslint.parser,
        parserOptions: { jsDocParsingMode: 'all', ...(options?.parserOptions ?? (typed ? {projectService: true} : {})) },
      },
      plugins: {'@typescript-eslint': tseslint.plugin},
      rules: {
        ...StaticOop.rules,
        'eslint-comments/no-use': ['error', { allow: ['eslint-disable-next-line'] }],
        'eslint-comments/require-description': 'error',
        [rule('declarations')]: 'error',
        [rule('no-type-assertion')]: 'error',
        [rule('named-exports')]: 'error',
        [rule('no-union')]: 'error',
      },
    },
    {
      name: rule('fallback'),
      files: [...implementation, ...(options?.tests ?? [])],
      rules: {[rule('require-fallback-reason')]: 'error'},
    },
    {
      name: rule('implementation'),
      files: [...implementation],
      rules: {
        ...rules,
        ...StaticOop.catchRules(options?.errorClassNames),
        'unicorn/no-useless-fallback-in-spread': 'error',
      },
    },
  ]
  const switches = options?.rules ?? {}
  const overrides = new Map(Object.entries(switches === 'all' ? {} : switches))
  const unknown = new Set(overrides.keys())
  for (const entry of configs) {
    if (!entry.rules) continue
    for (const [id, setting] of Object.entries(entry.rules)) {
      const enabled = switches === 'all' ? true : overrides.get(id)
      if (enabled === undefined) continue
      if (typeof enabled !== 'boolean') throw new TypeError('Invalid static-oop rule switch: ' + id)
      unknown.delete(id)
      if (!enabled) entry.rules[id] = 'off'
      if (enabled && setting === 'off') entry.rules[id] = 'error'
    }
  }
  if (unknown.size) throw new TypeError('Unknown static-oop rules: ' + [...unknown].join(', '))
  if (!typed) configs.push({
    ...tseslint.configs.disableTypeChecked,
    files: typescript,
    rules: {
      ...tseslint.configs.disableTypeChecked.rules,
      [rule('checked-exceptions')]: 'off',
      [rule('no-redundant-throws')]: 'off',
      [rule('list-subscript')]: 'off',
      [rule('no-redundant-option')]: 'off',
      [rule('no-redundant-nullable')]: 'off',
    },
  })
  return configs.filter(entry => entry.files?.length !== 0)
}

const eslintPlugin: ReturnType<typeof createPlugin> & {configs: {recommended: Linter.Config[]}} =
  Object.assign(plugin, { configs: { recommended: staticOop() } })

export default eslintPlugin
