import ts from 'typescript'
import { Option } from '@bloodyowl/boxed'
import { Expression } from '../analysis/Expression.js'
import { StaticDispatch } from '../analysis/StaticDispatch.js'
import { ArrayLengths } from './ArrayLengths.js'

export class AccessRules {
  private constructor() {}
  private static readonly objectReflection: ReadonlySet<string> = new Set([
    'hasOwn',
    'keys',
    'entries',
    'values',
    'getOwnPropertyDescriptor',
    'getOwnPropertyDescriptors',
    'getOwnPropertyNames',
    'getOwnPropertySymbols',
  ])

  public static listSubscripts(program: ts.Program, source: ts.SourceFile, report: (position: number, message: string) => void): void {
    const checker: ts.TypeChecker = program.getTypeChecker()
    new ArrayLengths(checker, report).check(source)
    const visit: (node: ts.Node) => void = (node: ts.Node): void => {
      if (ts.isArrayLiteralExpression(node)) {
        if (node.elements.some(ts.isOmittedExpression))
          report(node.getStart(source), '数组字面量不能跳过元素。')
      }
      if (ts.isNewExpression(node) && node.arguments?.length === 1 &&
          checker.getTypeAtLocation(node.expression).getSymbol()?.name === 'ArrayConstructor') {
        const size = node.arguments[0]
        if (size && AccessRules.isNumericIndex(checker.getTypeAtLocation(size), checker))
          report(node.getStart(source), '禁止按长度构造空洞数组，请显式初始化元素。')
      }
      if (ts.isElementAccessExpression(node)) {
        const key: ts.Expression = Expression.memberExpression(node.argumentExpression)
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
          report(node.getStart(source), '数值下标只用于列表。字典请使用 Map 或 ReadonlyMap。')
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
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
    if (StaticDispatch.violates(node, () => getChecker(sourceFile))) return true
    if (ts.isForInStatement(node) || ts.isDeleteExpression(node)) return true
    if (ts.isBinaryExpression(node))
      return (
        node.operatorToken.kind === ts.SyntaxKind.InKeyword ||
        AccessRules.checksMemberPresence(node)
      )
    if (ts.isElementAccessExpression(node)) {
      const key: ts.Expression = Expression.memberExpression(node.argumentExpression)
      if (ts.isNumericLiteral(key) || AccessRules.isProtocolKey(key)) return false
      const checker = getChecker(sourceFile)
      return !AccessRules.isNumericIndex(
        checker.getTypeAtLocation(node.argumentExpression),
        checker,
      )
    }
    if (ts.isComputedPropertyName(node))
      return (
        !AccessRules.isProtocolKey(Expression.memberExpression(node.expression)) &&
        !AccessRules.isReferenceTrackerKey(node.expression, sourceFile)
      )
    if (ts.isPropertyAccessExpression(node)) {
      const name: string = node.name.text
      return (
        ['hasOwnProperty', 'propertyIsEnumerable', 'isPrototypeOf'].includes(name) ||
        (AccessRules.objectReflection.has(name) &&
          AccessRules.isObjectConstructor(node.expression, getChecker(sourceFile)))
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
        AccessRules.isObjectConstructor(binding.initializer, getChecker(sourceFile))
      )
    }
    // Decorator factories are already checked by import identity on the decorator.
    // Inspecting the factory type here asks TypeScript to serialize an invalid decorator signature.
    if ((ts.isCallExpression(node) && !ts.isDecorator(node.parent)) || ts.isNewExpression(node)) {
      const owner = getChecker(sourceFile).getTypeAtLocation(node.expression).getSymbol()
      if (owner?.name === 'FunctionConstructor' &&
          owner.declarations?.some(d => d.getSourceFile().isDeclarationFile)) return true
    }
    return (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      !moduleBoundaries.some(
        (range): boolean => node.pos >= range.start && node.end <= range.end,
      ) &&
      !!node.arguments[0] &&
      !ts.isStringLiteralLike(Expression.memberExpression(node.arguments[0]))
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
      Expression.memberExpression,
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
        const value: ts.Expression = Expression.memberExpression(operand.expression)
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

  private static isObjectConstructor(input: ts.Expression, checker: ts.TypeChecker): boolean {
    const expression = Expression.constant(input, checker)
    const type = checker.getTypeAtLocation(expression).getSymbol()
    if (type) return type.name === 'ObjectConstructor'
    return ts.isIdentifier(expression)
      ? expression.text === 'Object'
      : ts.isPropertyAccessExpression(expression) &&
          expression.name.text === 'Object' &&
          ts.isIdentifier(expression.expression) &&
          expression.expression.text === 'globalThis'
  }
}
