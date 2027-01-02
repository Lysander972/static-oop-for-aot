import { Option } from '../runtime/Boxed.js'
import type { Linter } from 'eslint'
export interface RestrictedSelector {
  readonly selector: string
  readonly message: string
}

export interface CaughtErrorClassName {
  readonly name: string
  readonly argumentPosition: number
}

export interface SyntaxChecks {
  readonly typeAssertions: boolean
  readonly definiteAssignmentAssertions: boolean
  readonly typePredicates: boolean
  readonly optionalParameters: boolean
  readonly optionalMembers: boolean
  readonly undefinedTypes: boolean
  readonly readonlyFields: boolean
  readonly readonlyInputs: boolean
  readonly topLevel: boolean
  readonly standaloneFunctions: boolean
}

export interface SyntaxBundle {
  readonly assertions: readonly RestrictedSelector[]
  readonly exportedDeclarations: RestrictedSelector
  readonly restrictedSyntax: readonly RestrictedSelector[]
  readonly namedFailure: RestrictedSelector
}

export class StaticOop {
  private constructor() {}

  public static readonly rules: ReadonlyMap<string, Linter.RuleEntry> = new Map<
    string,
    Linter.RuleEntry
  >([
    ['no-eval', 'error'],
    ['eqeqeq', ['error', 'always']],
    ['no-constant-binary-expression', 'error'],
    ['no-duplicate-case', 'error'],
    ['no-fallthrough', 'error'],
    ['no-unreachable', 'error'],
    ['no-unreachable-loop', 'error'],
    ['no-unsafe-negation', 'error'],
    ['no-self-assign', 'error'],
    ['no-self-compare', 'error'],
    ['no-sequences', 'error'],
    ['no-plusplus', 'error'],
    ['no-new-wrappers', 'error'],
    ['no-promise-executor-return', 'error'],
    ['array-callback-return', 'error'],
    ['no-loss-of-precision', 'error'],
    ['no-compare-neg-zero', 'error'],
    ['unicorn/no-useless-collection-argument', 'error'],
    ['unicorn/no-unnecessary-string-trim', 'error'],
    ['unicorn/prefer-string-slice', 'error'],
    ['unicorn/prefer-code-point', 'error'],
    ['unicorn/no-hex-escape', 'error'],
    ['unicorn/escape-case', 'error'],
    ['unicorn/throw-new-error', 'error'],
    ['unicorn/no-instanceof-array', 'error'],
    ['no-template-curly-in-string', 'error'],
    ['no-var', 'error'],
    ['no-param-reassign', ['error', { props: true }]],
    ['@typescript-eslint/no-unused-vars', 'error'],
    ['jsdoc/no-undefined-types', 'error'],
    ['jsdoc/require-throws-type', 'error'],
    ['no-unsafe-finally', 'error'],
    ['no-implicit-coercion', ['error', { boolean: false }]],
    [
      '@typescript-eslint/ban-ts-comment',
      ['error', { 'ts-expect-error': true, 'ts-ignore': true, 'ts-nocheck': true }],
    ],
    ['@typescript-eslint/explicit-member-accessibility', ['error', { accessibility: 'explicit' }]],
    [
      '@typescript-eslint/explicit-function-return-type',
      ['error', { allowExpressions: false, allowTypedFunctionExpressions: false }],
    ],
    [
      '@typescript-eslint/typedef',
      [
        'error',
        {
          parameter: true,
          arrowParameter: true,
          memberVariableDeclaration: true,
          variableDeclaration: true,
          variableDeclarationIgnoreFunction: true,
          arrayDestructuring: true,
          objectDestructuring: true,
        },
      ],
    ],
    ['@typescript-eslint/no-invalid-void-type', ['error', { allowAsThisParameter: true }]],
    ['@typescript-eslint/no-non-null-assertion', 'error'],
  ])

  public static readonly typedRules: ReadonlyMap<string, Linter.RuleEntry> = new Map<
    string,
    Linter.RuleEntry
  >([
    ['@typescript-eslint/prefer-readonly', 'error'],
    ['@typescript-eslint/require-array-sort-compare', 'error'],
    ['@typescript-eslint/switch-exhaustiveness-check', 'error'],
    ['@typescript-eslint/no-unsafe-type-assertion', 'error'],
    ['@typescript-eslint/no-unsafe-assignment', 'error'],
    ['@typescript-eslint/no-unsafe-argument', 'error'],
    ['@typescript-eslint/no-unsafe-call', 'error'],
    ['@typescript-eslint/no-unsafe-member-access', 'error'],
    ['@typescript-eslint/no-unsafe-return', 'error'],
    [
      '@typescript-eslint/strict-boolean-expressions',
      [
        'error',
        {
          allowAny: false,
          allowString: false,
          allowNumber: false,
          allowNullableObject: false,
          allowNullableBoolean: false,
          allowNullableString: false,
          allowNullableNumber: false,
        },
      ],
    ],
    ['@typescript-eslint/no-unnecessary-condition', 'error'],
  ])

  public static catchRules(
    errorClassNames: readonly CaughtErrorClassName[] = [],
  ): ReadonlyMap<string, Linter.RuleEntry> {
    return new Map<string, Linter.RuleEntry>([
      ['no-empty', ['error', { allowEmptyCatch: false }]],
      ['no-useless-catch', 'error'],
      [
        'preserve-caught-error',
        [
          'error',
          {
            requireCatchParameter: true,
            ...(errorClassNames.length > 0 ? { errorClassNames } : {}),
          },
        ],
      ],
    ])
  }

  /**
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   */
  public static syntax(
    topLevelExceptions: string = '',
    exportExceptions: string = '',
    allowDefaultFunction: boolean = false,
    checks: Partial<SyntaxChecks> = {},
  ): SyntaxBundle {
    const bareErrors: readonly string[] = [
      'Error',
      'AggregateError',
      'EvalError',
      'RangeError',
      'ReferenceError',
      'SyntaxError',
      'TypeError',
      'URIError',
    ]
    const exportedDeclarations: RestrictedSelector = {
      selector:
        'ExportNamedDeclaration:not([source]):not([declaration.type="ClassDeclaration"]):not([declaration.type="TSInterfaceDeclaration"]):not([declaration.type="TSEnumDeclaration"]):not([declaration.type="TSTypeAliasDeclaration"])' +
        exportExceptions,
      message: '直接导出 class、interface、enum 或 type 别名。',
    }
    const assertions: RestrictedSelector[] = []
    if (Option.fromUndefined(checks.typeAssertions).getOr(true))
      assertions.push({
        selector: 'TSAsExpression, TSTypeAssertion',
        message: '禁止类型断言，请使用显式类型或控制流收窄。',
      })
    if (Option.fromUndefined(checks.definiteAssignmentAssertions).getOr(true))
      assertions.push({
        selector:
          'PropertyDefinition[definite=true], AccessorProperty[definite=true], VariableDeclarator[definite=true]',
        message: '禁止确定赋值断言 !，请在读取前完成初始化。',
      })
    const restrictedSyntax: RestrictedSelector[] = []
    if (Option.fromUndefined(checks.typePredicates).getOr(true))
      restrictedSyntax.push({
        selector: 'TSTypePredicate',
        message: '禁止类型谓词 is；类型判断使用 instanceof 或结构化解析。',
      })
    if (Option.fromUndefined(checks.optionalParameters).getOr(true))
      restrictedSyntax.push({
        selector: 'Identifier[optional=true]',
        message: '禁止可选形参；缺省语义经 Option 或显式重载表达。',
      })
    if (Option.fromUndefined(checks.optionalMembers).getOr(true))
      restrictedSyntax.push({
        selector: 'TSPropertySignature[optional=true], TSMethodSignature[optional=true]',
        message: '禁止可选成员；可空语义经 Option 字段表达。',
      })
    if (Option.fromUndefined(checks.undefinedTypes).getOr(true))
      restrictedSyntax.push({
        selector: 'TSUndefinedKeyword',
        message: '类型注解禁止 undefined；可空语义经 Option 包装表达。',
      })
    if (Option.fromUndefined(checks.readonlyFields).getOr(true))
      restrictedSyntax.push({
        selector:
          'PropertyDefinition[accessibility!="private"][readonly!=true], TSParameterProperty[accessibility!="private"][readonly!=true]',
        message: '可变状态必须私有；对外字段必须只读。',
      })
    if (Option.fromUndefined(checks.readonlyInputs).getOr(true)) {
      restrictedSyntax.push({
        selector:
          ':matches(FunctionExpression, ArrowFunctionExpression, TSMethodSignature, TSFunctionType) > Identifier.params > TSTypeAnnotation > TSArrayType',
        message: '数组输入必须使用 readonly 数组。',
      })
      restrictedSyntax.push({
        selector:
          ':matches(FunctionExpression, ArrowFunctionExpression, TSMethodSignature, TSFunctionType) > Identifier.params > TSTypeAnnotation > TSTypeReference' +
          StaticOop.attributes(['typeName.name'], ['Array', 'Map', 'Set']),
        message: '集合输入必须使用 ReadonlyArray、ReadonlyMap 或 ReadonlySet。',
      })
    }
    if (Option.fromUndefined(checks.topLevel).getOr(true)) {
      restrictedSyntax.push({
        selector:
          'Program > :not(ImportDeclaration):not(ClassDeclaration):not(TSInterfaceDeclaration):not(TSEnumDeclaration):not(TSTypeAliasDeclaration):not(ExportNamedDeclaration):not(ExportAllDeclaration)' +
          (allowDefaultFunction
            ? ':not(ExportDefaultDeclaration)'
            : ':not(ExportDefaultDeclaration:not([declaration.type="FunctionDeclaration"]))') +
          topLevelExceptions,
        message: '顶层只允许 import、class、interface、enum、type 别名及允许的默认导出。',
      })
      restrictedSyntax.push({
        selector: 'Program > ExportNamedDeclaration > VariableDeclaration',
        message: '禁止顶层变量声明，包括导出的变量。',
      })
    }
    if (Option.fromUndefined(checks.standaloneFunctions).getOr(true))
      restrictedSyntax.push({
        selector: allowDefaultFunction
          ? 'FunctionDeclaration:not(ExportDefaultDeclaration > FunctionDeclaration)'
          : 'FunctionDeclaration',
        message: '函数行为放入类方法。',
      })
    const namedFailure: RestrictedSelector = {
      selector: [
        ':matches(NewExpression, CallExpression)' +
          StaticOop.attributes(['callee.name'], bareErrors),
        'MemberExpression' +
          StaticOop.attributes(['object.name'], ['globalThis', 'global', 'window', 'self']) +
          StaticOop.attributes(['property.name', 'property.value'], bareErrors),
        'VariableDeclarator' + StaticOop.attributes(['init.name'], bareErrors),
      ].join(', '),
      message: '使用可按类型或代码识别的具名异常，并将诊断信息、上下文及原始原因分字段保存。',
    }
    return { assertions, exportedDeclarations, restrictedSyntax, namedFailure }
  }

  public static attributes(paths: readonly string[], names: readonly string[]): string {
    return (
      ':matches(' +
      paths
        .flatMap((path: string): string[] =>
          names.map((name: string): string => `[${path}=${JSON.stringify(name)}]`),
        )
        .join(', ') +
      ')'
    )
  }
}
