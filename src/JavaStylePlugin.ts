import ts from 'typescript'
import { relative, resolve, matchesGlob } from 'node:path'
import type { Rule, Linter } from 'eslint'
import { AccessRules } from './AccessRules.js'
import { CheckedExceptionRules } from './CheckedExceptionRules.js'
import { FallbackRule } from './FallbackRule.js'
import { FieldPresence, type OptionContract } from './FieldPresence.js'
import { JavaStyle, type RestrictedSelector } from './JavaStyle.js'
import { JsDocExempt } from './JsDocExempt.js'
import { StaticRules, StyleRule } from './StaticRules.js'
import { TypeRules } from './TypeRules.js'

export interface JavaStyleOptions {
  files?: readonly string[]
  tests?: readonly string[]
  typed?: boolean
  parserOptions?: Linter.ParserOptions
  exceptionRoot?: { file: string; name: string }
  errorClassNames?: readonly { name: string; argumentPosition: number }[]
  optionContract?: OptionContract
  baseline?: ReadonlyMap<string, string>
  strict?: boolean
  topLevelExceptions?: string
  exportExceptions?: string
  dictionaryTag?: string
  externalInputTag?: string
  modulePathTag?: string
}

type Report = (position: number, message: string) => void
type Check = (source: ts.SourceFile, report: Report, context: Rule.RuleContext) => void

function programSource(context: Rule.RuleContext): ts.SourceFile {
  const services = context.sourceCode.parserServices
  if (services !== undefined) {
    const map = services.esTreeNodeToTSNodeMap
    if (map !== undefined) {
      const mapped: ts.Node | undefined = map.get(context.sourceCode.ast)
      if (mapped !== undefined) {
        if (ts.isSourceFile(mapped)) return mapped
        return mapped.getSourceFile()
      }
    }
  }
  return ts.createSourceFile(
    context.filename,
    context.sourceCode.text,
    ts.ScriptTarget.Latest,
    true,
  )
}

function sourceRule(description: string, check: Check): Rule.RuleModule {
  return {
    meta: { type: 'problem', docs: { description }, schema: [] },
    create(context) {
      return {
        Program() {
          const source: ts.SourceFile = programSource(context)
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
  const program = context.sourceCode.parserServices.program
  if (!program) throw new TypeError(context.id + ' requires TypeScript type information.')
  return program
}

function exceptionType(program: ts.Program, cwd: string, root: JavaStyleOptions['exceptionRoot']): ts.Type {
  const checker = program.getTypeChecker()
  if (!root) {
    const error = checker.resolveName('Error', undefined, ts.SymbolFlags.Type, false)
    if (!error) throw new TypeError('The TypeScript project must include the Error declaration.')
    return checker.getDeclaredTypeOfSymbol(error)
  }
  const file = program.getSourceFile(resolve(cwd, root.file))
  const declaration = file?.statements.filter(ts.isClassDeclaration).find(cls => cls.name?.text === root.name)
  if (!declaration?.name) throw new TypeError('Missing exception class ' + root.name + ' in ' + root.file)
  return checker.getTypeAtLocation(declaration.name)
}

function isolatedChecker(file: ts.SourceFile): ts.TypeChecker {
  const options: ts.CompilerOptions = { noLib: true, noResolve: true, types: [] }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = name => name === file.fileName ? file : undefined
  return ts.createProgram([file.fileName], options, host).getTypeChecker()
}

export function createPlugin(options: JavaStyleOptions) {
  const syntax = JavaStyle.syntax(options.topLevelExceptions, options.exportExceptions)
  const exceptions = new WeakMap<ts.Program, CheckedExceptionRules>()
  const fields = new WeakMap<ts.Program, ReturnType<typeof FieldPresence.check>>()
  const paths = new Set(options.files)
  const patterns = (options.files ?? []).filter(path => /[*?{\[]/.test(path))
  const ranges = (file: ts.SourceFile, tag?: string) => tag ? JsDocExempt.ranges(file, tag) : []
  const typeRule = (selector: string, description: string): Rule.RuleModule => ({
    meta: {type: 'problem', docs: {description}, schema: []},
    create(context) {
      const nodes = context.sourceCode.parserServices.esTreeNodeToTSNodeMap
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
    const path = relative(context.cwd, context.filename).replaceAll('\\', '/')
    const before = options.strict && rule !== StyleRule.Union ? '' : options.baseline?.get(path) ?? ''
    StaticRules.check(source, before, rule, report, file => {
      const imports = rule === StyleRule.Runtime ? ranges(file, options.modulePathTag) : []
      let checker: ts.TypeChecker | undefined
      return {
        externalInputs: rule === StyleRule.Unknown ? ranges(file, options.externalInputTag) : [],
        isRuntimeReflection: node => AccessRules.isRuntimeReflection(node, file,
          () => checker ??= file === source && context.sourceCode.parserServices.program
            ? typed(context).getTypeChecker() : isolatedChecker(file), imports),
      }
    })
  })
  return {
    meta: {name: 'ts-java-rules', version: '0.2.0'},
    rules: {
      'declarations': syntaxRule(...syntax.restrictedSyntax),
      'no-type-assertion': syntaxRule(syntax.typeAssertion),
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
      'checked-exceptions': sourceRule('Enforce throws contracts and catch coverage.', (source, report, context) => {
        const program = typed(context)
        let checker = exceptions.get(program)
        if (!checker) {
          checker = new CheckedExceptionRules(program, exceptionType(program, context.cwd, options.exceptionRoot))
          exceptions.set(program, checker)
        }
        for (const item of checker.check(source)) report(item.position, item.message)
      }),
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
          byFile = FieldPresence.check(program, files, options.optionContract)
          fields.set(program, byFile)
        }
        for (const field of byFile.get(source) ?? [])
          report(field.getStart(source), '字段 ' + field.name.getText() + ' 的所有写入均有值，移除 Option 包装。')
      }),
    },
  }
}
