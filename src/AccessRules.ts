import ts from 'typescript'
import { Option } from '@bloodyowl/boxed'
import { StaticRules } from './StaticRules.js'
import { Diagnostic } from './Diagnostic.js'
import type { Rule } from 'eslint'

export class AccessRules {
  private constructor() {}
  public static readonly listSubscript: Rule.RuleModule = {
    meta: {
      type: 'problem',
      docs: { description: 'Restrict numeric subscript access to list types.' },
      schema: [],
      messages: { numericIndex: 'Numeric subscript access requires a list type.' },
    },
    create(context: Rule.RuleContext): Rule.RuleListener {
      const program = context.sourceCode.parserServices?.program
      if (!program) throw new TypeError('Typed ESLint parser services are required.')
      const source = program.getSourceFile(context.filename)
      if (!source)
        throw new TypeError('The current source is missing from the TypeScript program.')
      return {
        Program(): void {
          for (const issue of AccessRules.listSubscripts(program, source)) {
            context.report({
              loc: { line: issue.line, column: issue.column - 1 },
              messageId: 'numericIndex',
            })
          }
        },
      }
    },
  }
  private static readonly objectReflection: ReadonlySet<string> = new Set([
    'hasOwn',
    'keys',
    'entries',
    'values',
    'getOwnPropertyDescriptor',
    'getOwnPropertyDescriptors',
    'getOwnPropertyNames',
    'getOwnPropertySymbols',
    'getPrototypeOf',
    'setPrototypeOf',
    'defineProperty',
    'defineProperties',
  ])

  public static listSubscripts(program: ts.Program, source: ts.SourceFile): Diagnostic[] {
    const findings: Diagnostic[] = []
    const checker: ts.TypeChecker = program.getTypeChecker()
    const visit: (node: ts.Node) => void = (node: ts.Node): void => {
      if (ts.isElementAccessExpression(node)) {
        const key: ts.Expression = StaticRules.memberExpression(node.argumentExpression)
        const type: ts.Type = checker.getTypeAtLocation(node.argumentExpression)
        if (
          !AccessRules.isProtocolKey(key) &&
          (ts.isNumericLiteral(key) || AccessRules.isNumericIndex(type, checker)) &&
          !AccessRules.isList(
            ts.isOptionalChain(node)
              ? checker.getNonNullableType(checker.getTypeAtLocation(node.expression))
              : checker.getTypeAtLocation(node.expression),
            program,
          )
        ) {
          findings.push(
            new Diagnostic(
              source,
              node.getStart(source),
              'java-style/list-subscript',
              '数值下标只用于列表。字典请使用 Map 或 ReadonlyMap。',
            ),
          )
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    return findings
  }
  private static isNumericIndex(type: ts.Type, checker: ts.TypeChecker): boolean {
    return (
      (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never)) === 0 &&
      checker.isTypeAssignableTo(type, checker.getNumberType())
    )
  }

  private static readonly binaryLists: ReadonlySet<string> = new Set([
    'Int8Array',
    'Uint8Array',
    'Uint8ClampedArray',
    'Int16Array',
    'Uint16Array',
    'Int32Array',
    'Uint32Array',
    'Float16Array',
    'Float32Array',
    'Float64Array',
    'BigInt64Array',
    'BigUint64Array',
  ])

  private static isList(type: ts.Type, program: ts.Program): boolean {
    const checker: ts.TypeChecker = program.getTypeChecker()
    const constraint: Option<ts.Type> = Option.fromUndefined(
      checker.getBaseConstraintOfType(type),
    )
    if (constraint.isSome() && constraint.value !== type)
      return AccessRules.isList(constraint.value, program)
    if (type.isUnion())
      return type.types.every((member: ts.Type): boolean => AccessRules.isList(member, program))
    if (type.isIntersection())
      return type.types.some((member: ts.Type): boolean => AccessRules.isList(member, program))
    if (checker.isArrayType(type) || checker.isTupleType(type)) return true
    const symbol: Option<ts.Symbol> = Option.fromUndefined(type.getSymbol())
    if (symbol.isNone()) return false
    if (
      AccessRules.binaryLists.has(symbol.value.name) &&
      symbol.value.declarations?.some((node: ts.Declaration): boolean =>
        program.isSourceFileDefaultLibrary(node.getSourceFile()),
      ) === true
    )
      return true
    const declared: ts.Type = checker.getDeclaredTypeOfSymbol(symbol.value)
    return (
      declared.isClassOrInterface() &&
      checker
        .getBaseTypes(declared)
        .some((base: ts.Type): boolean => AccessRules.isList(base, program))
    )
  }

  public static isRuntimeReflection(
    node: ts.Node,
    sourceFile: ts.SourceFile,
    getChecker: (source: ts.SourceFile) => ts.TypeChecker,
    moduleBoundaries: readonly { start: number; end: number }[] = [],
  ): boolean {
    if (ts.isForInStatement(node) || ts.isDeleteExpression(node)) return true
    if (ts.isBinaryExpression(node))
      return (
        node.operatorToken.kind === ts.SyntaxKind.InKeyword ||
        AccessRules.checksMemberPresence(node)
      )
    if (ts.isElementAccessExpression(node)) {
      const key: ts.Expression = StaticRules.memberExpression(node.argumentExpression)
      if (ts.isNumericLiteral(key) || AccessRules.isProtocolKey(key)) return false
      const checker = getChecker(sourceFile)
      return !AccessRules.isNumericIndex(
        checker.getTypeAtLocation(node.argumentExpression),
        checker,
      )
    }
    if (ts.isComputedPropertyName(node))
      return (
        !AccessRules.isProtocolKey(StaticRules.memberExpression(node.expression)) &&
        !AccessRules.isReferenceTrackerKey(node.expression, sourceFile)
      )
    if (ts.isPropertyAccessExpression(node)) {
      const name: string = node.name.text
      return (
        ['hasOwnProperty', 'propertyIsEnumerable', 'isPrototypeOf', '__proto__'].includes(name) ||
        (AccessRules.objectReflection.has(name) &&
          AccessRules.isObjectConstructor(StaticRules.memberExpression(node.expression)))
      )
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const binding: ts.Node = node.parent.parent
      const name = node.propertyName ?? node.name
      return (
        (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) &&
        AccessRules.objectReflection.has(name.text) &&
        ts.isVariableDeclaration(binding) &&
        !!binding.initializer &&
        AccessRules.isObjectConstructor(StaticRules.memberExpression(binding.initializer))
      )
    }
    return (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      !moduleBoundaries.some(
        (range): boolean => node.pos >= range.start && node.end <= range.end,
      ) &&
      !!node.arguments[0] &&
      !ts.isStringLiteralLike(StaticRules.memberExpression(node.arguments[0]))
    )
  }

  private static checksMemberPresence(node: ts.BinaryExpression): boolean {
    if (
      ![
        ts.SyntaxKind.EqualsEqualsToken,
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsToken,
        ts.SyntaxKind.ExclamationEqualsEqualsToken,
      ].includes(node.operatorToken.kind)
    )
      return false
    const operands: readonly ts.Expression[] = [node.left, node.right].map(
      StaticRules.memberExpression,
    )
    const missing: boolean = operands.some(
      (operand: ts.Expression): boolean =>
        ts.isIdentifier(operand) && operand.text === 'undefined',
    )
    const capability: boolean = operands.some(
      (operand: ts.Expression): boolean =>
        ts.isStringLiteralLike(operand) && ['undefined', 'function'].includes(operand.text),
    )
    if (missing) return true
    return operands.some((operand: ts.Expression): boolean => {
      if (ts.isTypeOfExpression(operand)) {
        const value: ts.Expression = StaticRules.memberExpression(operand.expression)
        return (
          capability &&
          (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value))
        )
      }
      return false
    })
  }

  private static isReferenceTrackerKey(key: ts.Expression, source: ts.SourceFile): boolean {
    if (!ts.isIdentifier(key) || !['READ', 'CALL'].includes(key.text)) return false
    return source.statements.some(
      (statement: ts.Statement): boolean =>
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text === '@eslint-community/eslint-utils' &&
        !!statement.importClause?.namedBindings &&
        ts.isNamedImports(statement.importClause.namedBindings) &&
        statement.importClause.namedBindings.elements.some(
          (item: ts.ImportSpecifier): boolean =>
            item.name.text === key.text && (item.propertyName ?? item.name).text === key.text,
        ),
    )
  }

  private static isProtocolKey(key: ts.Expression): boolean {
    return (
      ts.isPropertyAccessExpression(key) &&
      ts.isIdentifier(key.expression) &&
      key.expression.text === 'Symbol' &&
      [
        'asyncDispose',
        'asyncIterator',
        'dispose',
        'hasInstance',
        'isConcatSpreadable',
        'iterator',
        'match',
        'matchAll',
        'replace',
        'search',
        'species',
        'split',
        'toPrimitive',
        'toStringTag',
        'unscopables',
      ].includes(key.name.text)
    )
  }

  private static isObjectConstructor(expression: ts.Expression): boolean {
    return ts.isIdentifier(expression)
      ? expression.text === 'Object'
      : ts.isPropertyAccessExpression(expression) &&
          expression.name.text === 'Object' &&
          ts.isIdentifier(expression.expression) &&
          expression.expression.text === 'globalThis'
  }
}
