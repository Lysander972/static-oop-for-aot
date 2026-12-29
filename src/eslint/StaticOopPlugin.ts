import { TypeInformation } from '../analysis/TypeInformation.js'
import ts from 'typescript'
import { relative, resolve } from 'node:path'
import type { Rule, Linter, Scope } from 'eslint'
import { AccessRules } from '../rules/AccessRules.js'
import { CheckedExceptionRules } from '../rules/CheckedExceptionRules.js'
import { FallbackRule } from '../rules/FallbackRule.js'
import { FieldPresence } from '../rules/FieldPresence.js'
import { NullComparison } from '../rules/NullComparison.js'
import {
  StaticOop,
  type RestrictedSelector,
  type SyntaxBundle,
  type CaughtErrorClassName,
} from './StaticOop.js'
import { JsDocExempt, type ReviewRange } from '../analysis/JsDocExempt.js'
import { StaticRules, StyleRule, type BoundaryContext } from '../rules/StaticRules.js'
import { ArrowTypeRules } from '../rules/ArrowTypeRules.js'
import { TypeRules } from '../rules/TypeRules.js'

import { Option } from '@bloodyowl/boxed'

export interface PluginOptions {
  readonly files: readonly string[]
  readonly tests: readonly string[]
  readonly typed: boolean
  readonly parserOptions: Linter.ParserOptions
  readonly errorClassNames: readonly CaughtErrorClassName[]
  readonly baseline: ReadonlyMap<string, string>
  readonly strict: boolean
  readonly topLevelExceptions: string
  readonly exportExceptions: string
  readonly allowDefaultFunction: boolean
  readonly dictionaryTag: string
  readonly externalInputTag: string
  readonly modulePathTag: string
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
interface ParserContext extends Rule.RuleContext {
  readonly sourceCode: Rule.RuleContext['sourceCode'] & ServiceSource
}
interface ServiceSource {
  readonly parserServices: Partial<Services>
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
  readonly 'no-union': Rule.RuleModule
  readonly 'no-reflection': Rule.RuleModule
  readonly 'no-internal-unknown': Rule.RuleModule
  readonly 'catch-dispatch': Rule.RuleModule
  readonly 'require-fallback-reason': Rule.RuleModule
  readonly 'list-subscript': Rule.RuleModule
  readonly 'checked-exceptions': Rule.RuleModule
  readonly 'no-redundant-throws': Rule.RuleModule
  readonly 'no-redundant-option': Rule.RuleModule
  readonly 'no-redundant-nullable': Rule.RuleModule
  readonly 'no-redundant-null-check': Rule.RuleModule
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
    const source: ServiceSource = context.sourceCode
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
        return Object.fromEntries(listeners)
      },
    }
  }
  private static ranges(file: ts.SourceFile, tag: string = ''): readonly ReviewRange[] {
    return tag.length > 0 ? JsDocExempt.ranges(file, tag) : []
  }
  private static importBinding(
    context: Rule.RuleContext,
    local: ts.Identifier,
  ): ts.Symbol['valueDeclaration'] {
    const maps: Omit<Services, 'program'> = StaticOopPlugin.maps(context)
    const reference: Rule.Node = maps.tsNodeToESTreeNodeMap.get(local)
    let scope: Option<Scope.Scope> = Option.Some(context.sourceCode.getScope(reference))
    while (scope.isSome()) {
      const variable: Option<Scope.Variable> = Option.fromUndefined(scope.value.set.get(local.text))
      if (variable.isSome()) {
        const definition: Option<Scope.Definition> = Option.fromUndefined(variable.value.defs[0])
        if (definition.isSome() && definition.value.type === 'ImportBinding') {
          const binding: ts.Node = maps.esTreeNodeToTSNodeMap.get(definition.value.node)
          if (ts.isImportSpecifier(binding) || ts.isNamespaceImport(binding)) return binding
        }
        return
      }
      scope = Option.fromNullable(scope.value.upper)
    }
  }
  public static create(options: Partial<PluginOptions>): Plugin {
    const syntax: SyntaxBundle = StaticOop.syntax(
      options.topLevelExceptions,
      options.exportExceptions,
      options.allowDefaultFunction,
    )
    const exceptions: WeakMap<ts.Program, CheckedExceptionRules> = new WeakMap()
    const exceptionRule = (description: string, redundant: boolean): Rule.RuleModule =>
      StaticOopPlugin.sourceRule(
        description,
        (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
          const program: ts.Program = StaticOopPlugin.typed(context)
          const cached: Option<CheckedExceptionRules> = Option.fromUndefined(
            exceptions.get(program),
          )
          const checker: CheckedExceptionRules = cached.isSome()
            ? cached.value
            : new CheckedExceptionRules(program)
          if (cached.isNone()) exceptions.set(program, checker)
          const findings: ReturnType<CheckedExceptionRules['check']> = checker.check(source)
          for (const item of redundant ? findings.redundant : findings.entries)
            report(item.position, item.message)
        },
      )
    const fields: WeakMap<ts.Program, FieldPresence> = new WeakMap()
    const presenceRule = (description: string, boxed: boolean): Rule.RuleModule =>
      StaticOopPlugin.sourceRule(
        description,
        (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
          const program: ts.Program = StaticOopPlugin.typed(context)
          const cached: Option<FieldPresence> = Option.fromUndefined(fields.get(program))
          const analysis: FieldPresence = cached.isSome()
            ? cached.value
            : FieldPresence.check(program)
          if (cached.isNone()) fields.set(program, analysis)
          for (const item of analysis.findings(source, boxed)) report(item.position, item.message)
        },
      )
    const typeRule = (selector: string, description: string): Rule.RuleModule => ({
      meta: { type: 'problem', docs: { description }, schema: [] },
      create(context: Rule.RuleContext): Rule.RuleListener {
        const nodes: Services['esTreeNodeToTSNodeMap'] =
          StaticOopPlugin.maps(context).esTreeNodeToTSNodeMap
        let exempt: Option<readonly ReviewRange[]> = Option.None()
        const check = (node: Rule.Node): void => {
          const item: ts.Node = nodes.get(node)
          TypeRules.checkNode(
            item,
            (message: string): void => context.report({ node, message }),
            (value: ts.Node): boolean => {
              const ranges: readonly ReviewRange[] = exempt.isSome()
                ? exempt.value
                : StaticOopPlugin.ranges(value.getSourceFile(), options.dictionaryTag)
              if (exempt.isNone()) exempt = Option.Some(ranges)
              return ranges.some(
                (range: ReviewRange): boolean =>
                  value.getStart() >= range.start && value.end <= range.end,
              )
            },
          )
        }
        return Object.fromEntries([[selector, check]])
      },
    })
    const staticRule = (rule: StyleRule, description: string): Rule.RuleModule =>
      StaticOopPlugin.sourceRule(
        description,
        (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
          const path: string = relative(
            context.cwd,
            resolve(context.cwd, context.filename),
          ).replaceAll('\\', '/')
          const before: string =
            options.strict === true && rule !== StyleRule.Union
              ? ''
              : Option.fromUndefined(options.baseline?.get(path)).getOr('')
          StaticRules.check(
            source,
            before,
            rule,
            report,
            (file: ts.SourceFile): BoundaryContext => {
              const imports: readonly ReviewRange[] =
                rule === StyleRule.Runtime
                  ? StaticOopPlugin.ranges(file, options.modulePathTag)
                  : []
              let checker: Option<ts.TypeChecker> = Option.None()
              return {
                externalInputs:
                  rule === StyleRule.Unknown
                    ? StaticOopPlugin.ranges(file, options.externalInputTag)
                    : [],
                isRuntimeReflection: (node: ts.Node): boolean => {
                  if (file === source && ts.isDecorator(node))
                    return !TypeInformation.isThrows(
                      node,
                      (local: ts.Identifier): ts.Symbol['valueDeclaration'] =>
                        StaticOopPlugin.importBinding(context, local),
                    )
                  return AccessRules.isRuntimeReflection(
                    node,
                    file,
                    (): ts.TypeChecker => {
                      if (checker.isSome()) return checker.value
                      const program: Option<ts.Program> = Option.fromNullable(
                        StaticOopPlugin.services(context).program,
                      )
                      const current: ts.TypeChecker =
                        file === source && program.isSome()
                          ? program.value.getTypeChecker()
                          : TypeInformation.isolatedChecker(file)
                      checker = Option.Some(current)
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
      meta: { name: 'static-oop-for-aot', version: '0.8.0' },
      rules: {
        declarations: StaticOopPlugin.syntaxRule(...syntax.restrictedSyntax),
        'no-type-assertion': StaticOopPlugin.syntaxRule(
          syntax.typeAssertion,
          syntax.fieldAssertion,
        ),
        'named-exports': StaticOopPlugin.syntaxRule(syntax.exportedDeclarations),
        'named-errors': StaticOopPlugin.syntaxRule(syntax.namedFailure),
        'no-inline-object': typeRule('TSTypeLiteral', 'Require named object contracts.'),
        'nominal-class': typeRule('ClassDeclaration', 'Require a private member or constructor.'),
        'typed-dictionary': typeRule(
          'TSTypeReference, TSIndexSignature',
          'Require concrete key and value types.',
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
        'no-union': staticRule(StyleRule.Union, 'Reject new unions and union projections.'),
        'no-reflection': staticRule(StyleRule.Runtime, 'Require static member access.'),
        'no-internal-unknown': staticRule(
          StyleRule.Unknown,
          'Limit unknown to input and catch boundaries.',
        ),
        'catch-dispatch': staticRule(StyleRule.Catch, 'Require typed dispatch and final rethrow.'),
        'require-fallback-reason': StaticOopPlugin.sourceRule(
          'Document each nullish default.',
          FallbackRule.check,
        ),
        'list-subscript': StaticOopPlugin.sourceRule(
          'Restrict numeric indexing to lists.',
          (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
            AccessRules.listSubscripts(StaticOopPlugin.typed(context), source, report)
          },
        ),
        'checked-exceptions': exceptionRule(
          'Enforce @throws declarations and catch coverage.',
          false,
        ),
        'no-redundant-throws': exceptionRule('Reject unnecessary @throws declarations.', true),
        'no-redundant-option': presenceRule(
          'Reject Option wrappers with only present writes.',
          true,
        ),
        'no-redundant-nullable': presenceRule(
          'Reject nullable declarations with only non-null writes.',
          false,
        ),
        'no-redundant-null-check': StaticOopPlugin.sourceRule(
          'Reject comparisons of non-nullable values with null or undefined.',
          (source: ts.SourceFile, report: Report, context: Rule.RuleContext): void => {
            NullComparison.check(StaticOopPlugin.typed(context), source, report)
          },
        ),
      },
    }
  }
}
