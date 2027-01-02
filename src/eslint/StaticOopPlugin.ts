import { TypeInformation } from '../analysis/TypeInformation.js'
import ts from 'typescript'
import { relative, resolve } from 'node:path'
import type { Rule, Linter, SourceCode } from 'eslint'
import { AccessRules } from '../rules/AccessRules.js'
import { ReadConvergence } from '../rules/ReadConvergence.js'
import { CheckedExceptionRules } from '../rules/CheckedExceptionRules.js'
import { FallbackRule } from '../rules/FallbackRule.js'
import { OptionFlow } from '../analysis/OptionFlow.js'
import { FieldPresence } from '../rules/FieldPresence.js'
import { NestedOption } from '../rules/NestedOption.js'
import { NullComparison } from '../rules/NullComparison.js'
import { BooleanOperands } from '../rules/BooleanOperands.js'
import {
  StaticOop,
  type RestrictedSelector,
  type SyntaxChecks,
  type SyntaxBundle,
  type CaughtErrorClassName,
} from './StaticOop.js'
import { JsDocExempt, type ReviewRange } from '../analysis/JsDocExempt.js'
import { StaticRules, StyleRule, type BoundaryContext } from '../rules/StaticRules.js'
import { ArrowTypeRules } from '../rules/ArrowTypeRules.js'
import { ArrowCaptures } from '../rules/ArrowCaptures.js'
import { TypeRules } from '../rules/TypeRules.js'
import { ClosedWorld, type LibraryAllow } from '../rules/ClosedWorld.js'

import { Option } from '../runtime/Boxed.js'

export interface PluginOptions {
  readonly files: readonly string[]
  readonly tests: readonly string[]
  readonly ignores: readonly string[]
  readonly typed: boolean
  readonly parserOptions: Linter.ParserOptions
  readonly errorClassNames: readonly CaughtErrorClassName[]
  readonly baseline: ReadonlyMap<string, string>
  readonly strict: boolean
  readonly topLevelExceptions: string
  readonly exportExceptions: string
  readonly allowDefaultFunction: boolean
  readonly syntax: Partial<SyntaxChecks>
  readonly dictionaryTag: string
  readonly externalInputTag: string
  readonly modulePathTag: string
  readonly whitelist: ReadonlyMap<string, LibraryAllow>
  readonly syntaxWhitelist: readonly ts.SyntaxKind[]
}

interface Report {
  (position: number, message: string): void
}
interface Check {
  (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void
}
interface NodeMap<K, V> {
  get(node: K): V
}
interface Services {
  readonly program: ts.Program
  readonly esTreeNodeToTSNodeMap: NodeMap<object, ts.Node>
  readonly tsNodeToESTreeNodeMap: NodeMap<ts.Node, Rule.Node>
}
interface ParserSource extends SourceCode {
  readonly parserServices: Partial<Services>
}
interface ParserContext extends Rule.RuleContext {
  readonly sourceCode: ParserSource
}
interface PluginMetadata {
  readonly name: string
  readonly version: string
}
export interface PluginRules {
  readonly declarations: Rule.RuleModule
  readonly 'no-type-assertion': Rule.RuleModule
  readonly 'named-exports': Rule.RuleModule
  readonly 'named-errors': Rule.RuleModule
  readonly 'no-inline-object': Rule.RuleModule
  readonly 'nominal-class': Rule.RuleModule
  readonly 'typed-dictionary': Rule.RuleModule
  readonly 'no-type-alias': Rule.RuleModule
  readonly 'no-any': Rule.RuleModule
  readonly 'no-computed-type': Rule.RuleModule
  readonly 'no-redundant-arrow-type': Rule.RuleModule
  readonly 'no-mutable-arrow-capture': Rule.RuleModule
  readonly 'no-union': Rule.RuleModule
  readonly 'no-reflection': Rule.RuleModule
  readonly 'no-internal-unknown': Rule.RuleModule
  readonly 'catch-dispatch': Rule.RuleModule
  readonly 'require-fallback-reason': Rule.RuleModule
  readonly 'list-subscript': Rule.RuleModule
  readonly 'read-convergence': Rule.RuleModule
  readonly 'checked-exceptions': Rule.RuleModule
  readonly 'no-redundant-throws': Rule.RuleModule
  readonly 'no-nested-option': Rule.RuleModule
  readonly 'no-redundant-option': Rule.RuleModule
  readonly 'no-redundant-option-check': Rule.RuleModule
  readonly 'no-redundant-nullable': Rule.RuleModule
  readonly 'no-redundant-null-check': Rule.RuleModule
  readonly 'boolean-operands': Rule.RuleModule
  readonly 'closed-world': Rule.RuleModule
}
export interface Plugin {
  readonly meta: PluginMetadata
  readonly rules: PluginRules
}
class ParserError extends TypeError {
  private readonly rule: string
  public constructor(rule: string, requirement: string) {
    super(rule + ' requires ' + requirement + '.')
    this.rule = rule
  }
}
export class StaticOopPlugin {
  private constructor() {}
  private static services(context: ParserContext): Partial<Services> {
    const source: ParserSource = context.sourceCode
    return source.parserServices
  }
  private static maps(context: Rule.RuleContext): Omit<Services, 'program'> {
    const services: Partial<Services> = StaticOopPlugin.services(context)
    const forward: Option<Services['esTreeNodeToTSNodeMap']> = Option.fromUndefined(
      services.esTreeNodeToTSNodeMap,
    )
    const reverse: Option<Services['tsNodeToESTreeNodeMap']> = Option.fromUndefined(
      services.tsNodeToESTreeNodeMap,
    )
    if (forward.isNone() || reverse.isNone())
      throw new ParserError(context.id, 'the TypeScript parser')
    return { esTreeNodeToTSNodeMap: forward.value, tsNodeToESTreeNodeMap: reverse.value }
  }
  private static typed(context: Rule.RuleContext): ts.Program {
    const program: Option<ts.Program> = Option.fromNullable(
      StaticOopPlugin.services(context).program,
    )
    if (program.isNone()) throw new ParserError(context.id, 'TypeScript type information')
    return program.value
  }
  private static sourceRule(description: string, check: Check): Rule.RuleModule {
    return {
      meta: { type: 'problem', docs: { description }, schema: [] },
      create(context: Rule.RuleContext): Rule.RuleListener {
        return {
          Program(): void {
            const source: ts.SourceFile = StaticOopPlugin.maps(context)
              .esTreeNodeToTSNodeMap.get(context.sourceCode.ast)
              .getSourceFile()
            check(
              source,
              (position: number, message: string): void => {
                context.report({ loc: context.sourceCode.getLocFromIndex(position), message })
              },
              context,
            )
          },
        }
      },
    }
  }
  private static syntaxRule(...restrictions: readonly RestrictedSelector[]): Rule.RuleModule {
    return {
      meta: {
        type: 'problem',
        docs: {
          description: restrictions.map((r: RestrictedSelector): string => r.message).join(' '),
        },
        schema: [],
      },
      create(context: Rule.RuleContext): Rule.RuleListener {
        const listeners: Map<string, (node: Rule.Node) => void> = new Map()
        for (const { selector, message } of restrictions)
          listeners.set(selector, (node: Rule.Node): void => context.report({ node, message }))
        // eslint-disable-next-line static-oop/no-reflection -- ESLint RuleListener 需要选择器键对象
        return Object.fromEntries(listeners)
      },
    }
  }
  private static ranges(file: ts.SourceFile, tag: string = ''): readonly ReviewRange[] {
    return tag.length > 0 ? JsDocExempt.ranges(file, tag) : []
  }
  /**
   * @fallback An unrecorded sequence starts empty so analysis does not retain stale entries.
   * @fallback An absent name stays empty so it cannot accidentally match a symbol.
   * @fallback An absent name stays empty so it cannot accidentally match a symbol.
   * @fallback No proven match stays false so analysis does not invent a branch.
   * @fallback An absent record uses an empty record so no undeclared state is inferred.
   */
  public static create(options: Partial<PluginOptions>, metadata: PluginMetadata): Plugin {
    const syntaxWhitelist: ReadonlySet<ts.SyntaxKind> = new Set(
      Option.fromUndefined(options.syntaxWhitelist).getOr([]),
    )
    const syntax: SyntaxBundle = StaticOop.syntax(
      Option.fromUndefined(options.topLevelExceptions).getOr(''),
      Option.fromUndefined(options.exportExceptions).getOr(''),
      Option.fromUndefined(options.allowDefaultFunction).getOr(false),
      Option.fromUndefined(options.syntax).getOr({}),
    )
    const perProgram = <T>(
      analyze: (program: ts.Program) => T,
    ): ((context: Rule.RuleContext) => T) => {
      const cache: WeakMap<ts.Program, T> = new WeakMap()
      return (context: Rule.RuleContext): T => {
        const program: ts.Program = StaticOopPlugin.typed(context)
        const cached: Option<T> = Option.fromUndefined(cache.get(program))
        if (cached.isSome()) return cached.value
        const analysis: T = analyze(program)
        cache.set(program, analysis)
        return analysis
      }
    }
    const exceptions: (context: Rule.RuleContext) => CheckedExceptionRules = perProgram(
      (program: ts.Program): CheckedExceptionRules => new CheckedExceptionRules(program),
    )
    const exceptionRule = (description: string, redundant: boolean): Rule.RuleModule =>
      StaticOopPlugin.sourceRule(
        description,
        (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
          const findings: ReturnType<CheckedExceptionRules['check']> =
            exceptions(context).check(source)
          for (const item of redundant ? findings.redundant : findings.entries)
            report(item.position, item.message)
        },
      )
    const fields: (context: Rule.RuleContext) => FieldPresence = perProgram(FieldPresence.check)
    const presenceRule = (description: string, boxed: boolean): Rule.RuleModule =>
      StaticOopPlugin.sourceRule(
        description,
        (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
          for (const item of fields(context).findings(source, boxed))
            report(item.position, item.message)
        },
      )
    const dictionaries: WeakMap<ts.SourceFile, readonly ReviewRange[]> = new WeakMap()
    const exempted = /**
     * @fallback An absent name stays empty so it cannot accidentally match a symbol.
     */ (value: ts.Node): boolean => {
      const file: ts.SourceFile = value.getSourceFile()
      const cached: Option<readonly ReviewRange[]> = Option.fromUndefined(dictionaries.get(file))
      const ranges: readonly ReviewRange[] = cached.isSome()
        ? cached.value
        : StaticOopPlugin.ranges(file, Option.fromUndefined(options.dictionaryTag).getOr(''))
      if (cached.isNone()) dictionaries.set(file, ranges)
      return ranges.some(
        (range: ReviewRange): boolean => value.getStart() >= range.start && value.end <= range.end,
      )
    }
    const typeRule = (selector: string, description: string): Rule.RuleModule => ({
      meta: { type: 'problem', docs: { description }, schema: [] },
      create(context: Rule.RuleContext): Rule.RuleListener {
        const nodes: Services['esTreeNodeToTSNodeMap'] =
          StaticOopPlugin.maps(context).esTreeNodeToTSNodeMap
        const check = (node: Rule.Node): void => {
          const item: ts.Node = nodes.get(node)
          TypeRules.checkNode(item, (message: string): void => context.report({ node, message }), exempted)
        }
        // eslint-disable-next-line static-oop/no-reflection -- ESLint RuleListener 需要选择器键对象
        return Object.fromEntries([[selector, check]])
      },
    })
    const staticRule = (rule: StyleRule, description: string): Rule.RuleModule =>
      StaticOopPlugin.sourceRule(
        description,
        /**
         * @fallback No proven match stays false so analysis does not invent a branch.
         * @fallback An absent name stays empty so it cannot accidentally match a symbol.
         */ (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
          const path: string = relative(
            context.cwd,
            resolve(context.cwd, context.filename),
          ).replaceAll('\\', '/')
          const before: string = Option.fromUndefined(options.strict).getOr(false)
            ? ''
            : Option.fromUndefined(options.baseline)
                .flatMap((baseline: ReadonlyMap<string, string>): Option<string> =>
                  Option.fromUndefined(baseline.get(path)),
                )
                .getOr('')
          const checkers: WeakMap<ts.SourceFile, ts.TypeChecker> = new WeakMap()
          StaticRules.check(
            source,
            before,
            rule,
            report,
            /**
             * @fallback An absent name stays empty so it cannot accidentally match a symbol.
             * @fallback An absent name stays empty so it cannot accidentally match a symbol.
             */ (file: ts.SourceFile): BoundaryContext => {
              const imports: readonly ReviewRange[] =
                rule === StyleRule.Runtime
                  ? StaticOopPlugin.ranges(
                      file,
                      Option.fromUndefined(options.modulePathTag).getOr(''),
                    )
                  : []
              return {
                externalInputs:
                  rule === StyleRule.Unknown
                    ? StaticOopPlugin.ranges(
                        file,
                        Option.fromUndefined(options.externalInputTag).getOr(''),
                      )
                    : [],
                isRuntimeReflection: (node: ts.Node): boolean => {
                  if (file === source && ts.isDecorator(node)) return true
                  return AccessRules.isRuntimeReflection(
                    node,
                    file,
                    (): ts.TypeChecker => {
                      const cached: Option<ts.TypeChecker> = Option.fromUndefined(checkers.get(file))
                      if (cached.isSome()) return cached.value
                      const program: Option<ts.Program> = Option.fromNullable(
                        StaticOopPlugin.services(context).program,
                      )
                      const current: ts.TypeChecker =
                        file === source && program.isSome()
                          ? program.value.getTypeChecker()
                          : TypeInformation.isolatedChecker(file)
                      checkers.set(file, current)
                      return current
                    },
                    imports,
                  )
                },
              }
            },
          )
        },
      )
    return {
      meta: { name: metadata.name, version: metadata.version },
      rules: {
        declarations: StaticOopPlugin.syntaxRule(...syntax.restrictedSyntax),
        'no-type-assertion': StaticOopPlugin.syntaxRule(...syntax.assertions),
        'named-exports': StaticOopPlugin.syntaxRule(syntax.exportedDeclarations),
        'named-errors': StaticOopPlugin.syntaxRule(syntax.namedFailure),
        'no-inline-object': typeRule('TSTypeLiteral', 'Require named object contracts.'),
        'nominal-class': typeRule('ClassDeclaration', 'Require a private member or constructor.'),
        'typed-dictionary': typeRule(
          'TSTypeReference, TSIndexSignature',
          'Reject Record, index signatures, and opaque dictionary types.',
        ),
        'no-type-alias': typeRule('TSTypeAliasDeclaration', 'Reject type aliases.'),
        'no-any': typeRule('TSAnyKeyword', 'Reject explicit any.'),
        'no-computed-type': typeRule(
          'TSConditionalType, TSInferType, TSMappedType, TSTemplateLiteralType',
          'Reject computed types.',
        ),
        'no-redundant-arrow-type': StaticOopPlugin.sourceRule(
          'Reject duplicate function types beside fully typed arrows.',
          ArrowTypeRules.check,
        ),
        'no-mutable-arrow-capture': {
          meta: {
            type: 'problem',
            docs: { description: 'Require effectively final bindings in arrow functions.' },
            schema: [],
          },
          create(context: Rule.RuleContext): Rule.RuleListener {
            const nodes: Services['esTreeNodeToTSNodeMap'] =
              StaticOopPlugin.maps(context).esTreeNodeToTSNodeMap
            return ArrowCaptures.create(context, (node: object): ts.Node => nodes.get(node))
          },
        },
        'no-union': staticRule(StyleRule.Union, 'Reject new unions and union projections.'),
        'no-reflection': staticRule(StyleRule.Runtime, 'Require static member access.'),
        'no-internal-unknown': staticRule(
          StyleRule.Unknown,
          'Limit unknown to input and catch boundaries.',
        ),
        'catch-dispatch': staticRule(StyleRule.Catch, 'Require typed dispatch and final rethrow.'),
        'require-fallback-reason': StaticOopPlugin.sourceRule(
          'Document every nullish default and getOr call.',
          FallbackRule.check,
        ),
        'list-subscript': StaticOopPlugin.sourceRule(
          'Restrict numeric indexing to lists.',
          (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
            AccessRules.listSubscripts(StaticOopPlugin.typed(context), source, report)
          },
        ),
        'read-convergence': StaticOopPlugin.sourceRule(
          'Require immediate boxing, proven narrowing, or fail-closed nullable inference.',
          (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
            ReadConvergence.check(StaticOopPlugin.typed(context), source, report)
          },
        ),
        'checked-exceptions': exceptionRule(
          'Enforce @throws declarations and catch coverage.',
          false,
        ),
        'no-redundant-throws': exceptionRule('Reject unnecessary @throws declarations.', true),
        'no-nested-option': StaticOopPlugin.sourceRule(
          'Reject adjacent Option layers in declared and inferred types.',
          (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
            NestedOption.check(StaticOopPlugin.typed(context), source, report)
          },
        ),
        'no-redundant-option': presenceRule(
          'Reject Option wrappers with only present writes.',
          true,
        ),
        'no-redundant-option-check': StaticOopPlugin.sourceRule(
          'Reject Option checks whose outcome is already known.',
          (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
            const flow: OptionFlow = new OptionFlow(StaticOopPlugin.typed(context).getTypeChecker())
            const visit = (node: ts.Node): void => {
              const result: Option<boolean> = flow.test(node)
              if (result.isSome()) {
                const position: ts.Node = ts.isCaseClause(node) ? node.expression : node
                report(position.getStart(source), '当前 Option 判空结果恒为 ' + String(result.value) + '，请移除冗余判断。')
              }
              ts.forEachChild(node, visit)
            }
            visit(source)
          },
        ),
        'no-redundant-nullable': presenceRule(
          'Reject nullable declarations with only non-null writes.',
          false,
        ),
        'no-redundant-null-check': StaticOopPlugin.sourceRule(
          'Reject redundant null, undefined and typeof comparisons.',
          (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
            NullComparison.check(StaticOopPlugin.typed(context), source, report)
          },
        ),
        'boolean-operands': StaticOopPlugin.sourceRule(
          'Require boolean operands for boolean operators and conditions.',
          (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
            BooleanOperands.check(StaticOopPlugin.typed(context), source, report)
          },
        ),
        'closed-world': StaticOopPlugin.sourceRule(
          'Reject syntax and library symbols outside the closed whitelist.',
          /**
           * @fallback An untracked lookup starts empty so stale keys are not carried forward.
           */ (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
            const program: Option<ts.Program> = Option.fromNullable(
              StaticOopPlugin.services(context).program,
            )
            ClosedWorld.check(
              source,
              program,
              Option.fromUndefined(options.whitelist).getOr(new Map()),
              report,
              syntaxWhitelist,
            )
          },
        ),
      },
    }
  }
}
