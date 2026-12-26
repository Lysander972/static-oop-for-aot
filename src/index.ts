import type { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import unicorn from 'eslint-plugin-unicorn'
import eslintComments from '@eslint-community/eslint-plugin-eslint-comments'
import { JavaStyle } from './JavaStyle.js'
import { createPlugin, type JavaStyleOptions } from './JavaStylePlugin.js'

export type { JavaStyleOptions }
export { StaticDispatch } from './StaticDispatch.js'
const plugin = createPlugin({})
const typescript = ['**/*.{ts,tsx,mts,cts}']

export function javaStyle(options?: JavaStyleOptions): Linter.Config[] {
  const current = options ? createPlugin(options) : plugin
  const implementation = options?.files ?? typescript
  const typed = options?.typed ?? true
  const rules = Object.fromEntries(Object.keys(current.rules).map(name => ['java-style/' + name, 'error' as const]))
  const configs: Linter.Config[] = [
    {
      name: 'java-style/plugins',
      plugins: { 'java-style': current, unicorn, 'eslint-comments': eslintComments },
    },
    {
      name: 'java-style/typescript',
      files: typescript,
      languageOptions: {
        parser: tseslint.parser,
        parserOptions: { jsDocParsingMode: 'all', ...(options?.parserOptions ?? (typed ? {projectService: true} : {})) },
      },
      plugins: {'@typescript-eslint': tseslint.plugin},
      rules: {
        ...JavaStyle.rules,
        'eslint-comments/no-use': ['error', { allow: ['eslint-disable-next-line'] }],
        'eslint-comments/require-description': 'error',
        'java-style/declarations': 'error',
        'java-style/no-type-assertion': 'error',
        'java-style/named-exports': 'error',
        'java-style/no-union': 'error',
      },
    },
    {
      name: 'java-style/fallback',
      files: [...implementation, ...(options?.tests ?? [])],
      rules: {'java-style/require-fallback-reason': 'error'},
    },
    {
      name: 'java-style/implementation',
      files: [...implementation],
      rules: {
        ...rules,
        ...JavaStyle.catchRules(options?.errorClassNames),
        'unicorn/no-useless-fallback-in-spread': 'error',
        ...(!typed && {
          'java-style/checked-exceptions': 'off',
          'java-style/list-subscript': 'off',
          'java-style/no-redundant-option': 'off',
        }),
      },
    },
    ...(!typed ? [{...tseslint.configs.disableTypeChecked, files: typescript}] : []),
  ]
  return configs.filter(entry => entry.files?.length !== 0)
}

const eslintPlugin: ReturnType<typeof createPlugin> & {configs: {recommended: Linter.Config[]}} =
  Object.assign(plugin, { configs: { recommended: javaStyle() } })

export default eslintPlugin
