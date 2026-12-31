import type { Linter, ESLint } from 'eslint'
import type { Plugin, PluginOptions, PluginRules } from './dist/eslint/StaticOopPlugin.js'

export { StaticDispatch } from './dist/analysis/StaticDispatch.js'
export { DispatchPlan } from './dist/analysis/DispatchPlan.js'
export { CheckedExceptionRules } from './dist/rules/CheckedExceptionRules.js'
export { CheckedException } from './dist/runtime/CheckedException.js'
export { UncheckedException } from './dist/runtime/UncheckedException.js'
export { Dict, Option, Result } from './dist/runtime/Boxed.js'
export declare const pluginNamespace: 'static-oop'
export type RuleId =
  | `static-oop/${keyof PluginRules}`
  | 'no-eval'
  | 'eqeqeq'
  | 'no-constant-binary-expression'
  | 'no-duplicate-case'
  | 'no-fallthrough'
  | 'no-unreachable'
  | 'no-unreachable-loop'
  | 'no-unsafe-negation'
  | 'no-self-assign'
  | 'no-self-compare'
  | 'no-sequences'
  | 'no-plusplus'
  | 'no-new-wrappers'
  | 'no-promise-executor-return'
  | 'array-callback-return'
  | 'no-loss-of-precision'
  | 'no-compare-neg-zero'
  | 'unicorn/no-useless-collection-argument'
  | 'unicorn/no-unnecessary-string-trim'
  | 'unicorn/prefer-string-slice'
  | 'unicorn/prefer-code-point'
  | 'unicorn/no-hex-escape'
  | 'unicorn/escape-case'
  | 'unicorn/throw-new-error'
  | 'unicorn/no-instanceof-array'
  | 'no-template-curly-in-string'
  | 'no-var'
  | 'no-param-reassign'
  | '@typescript-eslint/prefer-readonly'
  | '@typescript-eslint/no-unused-vars'
  | 'jsdoc/no-undefined-types'
  | 'jsdoc/require-throws-type'
  | 'no-unsafe-finally'
  | 'no-implicit-coercion'
  | '@typescript-eslint/require-array-sort-compare'
  | '@typescript-eslint/switch-exhaustiveness-check'
  | '@typescript-eslint/no-unsafe-type-assertion'
  | '@typescript-eslint/no-unsafe-assignment'
  | '@typescript-eslint/no-unsafe-argument'
  | '@typescript-eslint/no-unsafe-call'
  | '@typescript-eslint/no-unsafe-member-access'
  | '@typescript-eslint/no-unsafe-return'
  | '@typescript-eslint/ban-ts-comment'
  | '@typescript-eslint/explicit-member-accessibility'
  | '@typescript-eslint/explicit-function-return-type'
  | '@typescript-eslint/typedef'
  | '@typescript-eslint/no-extraneous-class'
  | '@typescript-eslint/no-invalid-void-type'
  | '@typescript-eslint/strict-boolean-expressions'
  | '@typescript-eslint/no-unnecessary-condition'
  | '@typescript-eslint/no-non-null-assertion'
  | 'no-empty'
  | 'no-useless-catch'
  | 'preserve-caught-error'
  | 'eslint-comments/no-use'
  | 'eslint-comments/require-description'
  | 'unicorn/no-useless-fallback-in-spread'

export interface UserWhitelist {
  readonly [library: string]: true | readonly string[]
}
export interface StaticOopOptions extends Omit<Partial<PluginOptions>, 'whitelist'> {
  readonly rules?:
    | 'all'
    | Partial<Record<RuleId, boolean | readonly [Linter.RuleSeverity, ...unknown[]]>>
  readonly whitelist?: UserWhitelist
}
export declare function staticOop(options?: StaticOopOptions): Linter.Config[]
declare const plugin: ESLint.Plugin &
  Plugin & { configs: { recommended: Linter.Config[] } }
export default plugin
