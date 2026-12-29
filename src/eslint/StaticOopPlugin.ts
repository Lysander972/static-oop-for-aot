import { isolatedChecker, isThrows } from '../analysis/TypeInformation.js'
import ts from 'typescript'
import { relative, resolve, matchesGlob } from 'node:path'
import type { Rule, Linter, Scope } from 'eslint'
import { AccessRules } from '../rules/AccessRules.js'
import { CheckedExceptionRules } from '../rules/CheckedExceptionRules.js'
import { FallbackRule } from '../rules/FallbackRule.js'
import { FieldPresence } from '../rules/FieldPresence.js'
import { StaticOop, type RestrictedSelector } from './StaticOop.js'
import { JsDocExempt } from '../analysis/JsDocExempt.js'
import { StaticRules, StyleRule } from '../rules/StaticRules.js'
import { TypeRules } from '../rules/TypeRules.js'

export interface PluginOptions {
  files?: readonly string[]
  tests?: readonly string[]
  typed?: boolean
  parserOptions?: Linter.ParserOptions
  errorClassNames?: readonly { name: string; argumentPosition: number }[]
  baseline?: ReadonlyMap<string, string>
  strict?: boolean
  topLevelExceptions?: string
  exportExceptions?: string
  allowDefaultFunction?: boolean
  dictionaryTag?: string
  externalInputTag?: string
  modulePathTag?: string
}

type Report = (position: number, message: string) => void
interface TypeScriptServices {
  readonly program?: ts.Program
  readonly esTreeNodeToTSNodeMap: { get(node: object): ts.Node }
  readonly tsNodeToESTreeNodeMap: { get(node: ts.Node): Rule.Node }
}

/** @externalInput ESLint supplies parser services from the configured parser. */
function parserServices(context: Rule.RuleContext): TypeScriptServices {
  const services: unknown = context.sourceCode.parserServices
  if (!isTypeScriptServices(services)) throw new TypeError(context.id + ' requires the TypeScript parser.')
  return services
}

/** @externalInput Validate the two AST maps provided by the TypeScript parser. */
function isTypeScriptServices(value: unknown): value is TypeScriptServices {
  return typeof value === 'object' && value !== null &&
    'esTreeNodeToTSNodeMap' in value && 'tsNodeToESTreeNodeMap' in value
}

type Check = (source: ts.SourceFile, report: Report, context: Rule.RuleContext) => void

function sourceRule(description: string, check: Check): Rule.RuleModule {
  return {
    meta: { type: 'problem', docs: { description }, schema: [] },
    create(context) {
      return {
        Program() {
          const source = parserServices(context).esTreeNodeToTSNodeMap.get(context.sourceCode.ast).getSourceFile()
          check(
            source,
            (position, message) => {
              context.report({ loc: context.sourceCode.getLocFromIndex(position), message })
            },
            context,
          )
        },
      }
    },
  }
}

function syntaxRule(...restrictions: RestrictedSelector[]): Rule.RuleModule {
  return {
    meta: { type: 'problem', docs: { description: restrictions.map(r => r.message).join(' ') }, schema: [] },
    create(context) {
      const listeners: Rule.RuleListener = {}
      for (const {selector, message} of restrictions)
        listeners[selector] = (node: Rule.Node) => context.report({node, message})
      return listeners
    },
  }
}

function typed(context: Rule.RuleContext): ts.Program {
  const program = parserServices(context).program
  if (!program) throw new TypeError(context.id + ' requires TypeScript type information.')
  return program
}

export function createPlugin(options: PluginOptions) {
  const syntax = StaticOop.syntax(options.topLevelExceptions, options.exportExceptions, options.allowDefaultFunction)
  const exceptions = new WeakMap<ts.Program, CheckedExceptionRules>()
  const exceptionRule = (description: string, group: 'entries' | 'redundant') =>
    sourceRule(description, (source, report, context) => {
      const program = typed(context)
      let checker = exceptions.get(program)
      if (!checker) {
        checker = new CheckedExceptionRules(program)
        exceptions.set(program, checker)
      }
      for (const item of checker.check(source)[group]) report(item.position, item.message)
    })
  const fields = new WeakMap<ts.Program, ReturnType<typeof FieldPresence.check>>()
  const paths = new Set(options.files)
  const patterns = (options.files ?? []).filter(path => /[*?{\[]/.test(path))
  const ranges = (file: ts.SourceFile, tag?: string) => tag ? JsDocExempt.ranges(file, tag) : []
  const typeRule = (selector: string, description: string): Rule.RuleModule => ({
    meta: {type: 'problem', docs: {description}, schema: []},
    create(context) {
      const nodes = parserServices(context).esTreeNodeToTSNodeMap
      let exempt: ReturnType<typeof ranges> | undefined
      return {
        [selector](node: Rule.Node) {
          const item: ts.Node = nodes.get(node)
          TypeRules.checkNode(item, message => context.report({node, message}), value => {
            exempt ??= ranges(value.getSourceFile(), options.dictionaryTag)
            return exempt.some(range => value.getStart() >= range.start && value.end <= range.end)
          })
        },
      }
    },
  })
  const staticRule = (rule: StyleRule, description: string) => sourceRule(description, (source, report, context) => {
    const path = relative(context.cwd, resolve(context.cwd, context.filename)).replaceAll('\\', '/')
    const before = options.strict && rule !== StyleRule.Union ? '' : options.baseline?.get(path) ?? ''
    StaticRules.check(source, before, rule, report, file => {
      const imports = rule === StyleRule.Runtime ? ranges(file, options.modulePathTag) : []
      let checker: ts.TypeChecker | undefined
      return {
        externalInputs: rule === StyleRule.Unknown ? ranges(file, options.externalInputTag) : [],
        isRuntimeReflection: node => {
          const services = parserServices(context)
          if (file === source && ts.isDecorator(node)) {
            return !isThrows(node, local => {
              const reference = services.tsNodeToESTreeNodeMap.get(local)
              for (let scope: Scope.Scope | null = context.sourceCode.getScope(reference); scope; scope = scope.upper) {
                const variable = scope.set.get(local.text)
                if (variable) {
                  const definition = variable.defs[0]
                  return definition?.type === 'ImportBinding'
                    ? services.esTreeNodeToTSNodeMap.get(definition.node)
                    : undefined
                }
              }
            })
          }
          return AccessRules.isRuntimeReflection(node, file,
            () => checker ??= file === source && services.program
              ? typed(context).getTypeChecker() : isolatedChecker(file), imports)
        },
      }
    })
  })
  return {
    meta: {name: 'static-oop-for-aot', version: '0.6.0'},
    rules: {
      'declarations': syntaxRule(...syntax.restrictedSyntax),
      'no-type-assertion': syntaxRule(syntax.typeAssertion, syntax.fieldAssertion),
      'named-exports': syntaxRule(syntax.exportedDeclarations),
      'named-errors': syntaxRule(syntax.namedFailure),
      'no-inline-object': typeRule('TSTypeLiteral', 'Require named object contracts.'),
      'nominal-class': typeRule('ClassDeclaration', 'Require a private member or constructor.'),
      'typed-dictionary': typeRule('TSTypeReference, TSIndexSignature', 'Require concrete key and value types.'),
      'no-type-alias': typeRule('TSTypeAliasDeclaration', 'Reject type aliases.'),
      'no-any': typeRule('TSAnyKeyword', 'Reject explicit any.'),
      'no-computed-type': typeRule('TSConditionalType, TSInferType, TSMappedType, TSTemplateLiteralType', 'Reject computed types.'),
      [StyleRule.Union]: staticRule(StyleRule.Union, 'Reject new unions and union projections.'),
      [StyleRule.Runtime]: staticRule(StyleRule.Runtime, 'Require static member access.'),
      [StyleRule.Unknown]: staticRule(StyleRule.Unknown, 'Limit unknown to input and catch boundaries.'),
      [StyleRule.Catch]: staticRule(StyleRule.Catch, 'Require typed dispatch and final rethrow.'),
      'require-fallback-reason': sourceRule('Document each nullish default.', FallbackRule.check),
      'list-subscript': sourceRule('Restrict numeric indexing to lists.', (source, report, context) => {
        AccessRules.listSubscripts(typed(context), source, report)
      }),
      'checked-exceptions': exceptionRule('Enforce @throws declarations and catch coverage.', 'entries'),
      'no-redundant-throws': exceptionRule('Reject unnecessary @throws declarations.', 'redundant'),
      'no-redundant-option': sourceRule('Reject optional fields with only present writes.', (source, report, context) => {
        const program = typed(context)
        let byFile = fields.get(program)
        if (!byFile) {
          const files = program.getSourceFiles().filter(file => {
            if (file.isDeclarationFile || program.isSourceFileFromExternalLibrary(file)) return false
            if (!options.files) return true
            const path = relative(context.cwd, file.fileName).replaceAll('\\', '/')
            return paths.has(path) || patterns.some(pattern => matchesGlob(path, pattern))
          })
          byFile = FieldPresence.check(program, files)
          fields.set(program, byFile)
        }
        for (const field of byFile.get(source) ?? [])
          report(field.getStart(source), '字段 ' + field.name.getText() + ' 的所有写入均有值，移除 Option 包装。')
      }),
    },
  }
}
