import type { ReviewRange } from '../analysis/JsDocExempt.js'
import ts from 'typescript'
import { Option } from '../runtime/Boxed.js'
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
    'fromEntries',
    'seal',
    'freeze',
    'preventExtensions',
    'isSealed',
    'isFrozen',
    'isExtensible',
    'groupBy',
  ])

  public static listSubscripts(
    program: ts.Program,
    source: ts.SourceFile,
    report: (position: number, message: string) => void,
  ): void {
    const checker: ts.TypeChecker = program.getTypeChecker()
    new ArrayLengths(checker, report).check(source)
    const visit = (node: ts.Node): void => {
      if (ts.isArrayLiteralExpression(node)) {
        if (node.elements.some(ts.isOmittedExpression))
          report(node.getStart(source), '数组字面量不能跳过元素。')
      }
      const args: Option<ts.NodeArray<ts.Expression>> = ts.isNewExpression(node)
        ? Option.fromUndefined(node.arguments)
        : Option.None()
      if (
        ts.isNewExpression(node) &&
        args.mapOr(false, (items: ts.NodeArray<ts.Expression>): boolean => items.length === 1) &&
        Expression.typeSymbol(checker.getTypeAtLocation(node.expression)).mapOr(
          false,
          (symbol: ts.Symbol): boolean => symbol.name === 'ArrayConstructor',
        )
      ) {
        const size: Option<ts.Expression> = args.flatMap(
          (items: ts.NodeArray<ts.Expression>): Option<ts.Expression> => Expression.item(items, 0),
        )
        if (
          size.isSome() &&
          AccessRules.isNumericIndex(checker.getTypeAtLocation(size.value), checker)
        )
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

  public static isList(type: ts.Type, program: ts.Program): boolean {
    const checker: ts.TypeChecker = program.getTypeChecker()
    const constraint: Option<ts.Type> = Option.fromUndefined(checker.getBaseConstraintOfType(type))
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
      Expression.declarations(symbol.value).mapOr(
        false,
        (declarations: readonly ts.Declaration[]): boolean =>
          declarations.some((node: ts.Declaration): boolean =>
            program.isSourceFileDefaultLibrary(node.getSourceFile()),
          ),
      )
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

  /** @fallback A shorthand binding uses its own name. */
  public static isRuntimeReflection(
    node: ts.Node,
    sourceFile: ts.SourceFile,
    getChecker: (source: ts.SourceFile) => ts.TypeChecker,
    moduleBoundaries: readonly ReviewRange[] = [],
  ): boolean {
    if (StaticDispatch.violates(node, (): ts.TypeChecker => getChecker(sourceFile))) return true
    if (ts.isForInStatement(node) || ts.isDeleteExpression(node)) return true
    if (ts.isBinaryExpression(node))
      return (
        node.operatorToken.kind === ts.SyntaxKind.InKeyword ||
        AccessRules.checksMemberPresence(node)
      )
    if (ts.isElementAccessExpression(node)) {
      const key: ts.Expression = Expression.memberExpression(node.argumentExpression)
      if (ts.isNumericLiteral(key) || AccessRules.isProtocolKey(key)) return false
      const checker: ts.TypeChecker = getChecker(sourceFile)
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
      const initial: Option<ts.Expression> = ts.isVariableDeclaration(binding)
        ? Option.fromUndefined(binding.initializer)
        : Option.None()
      const property: Option<ts.PropertyName> = Option.fromUndefined(node.propertyName)
      const name: ts.Node = property.isSome() ? property.value : node.name
      return (
        (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) &&
        AccessRules.objectReflection.has(name.text) &&
        initial.isSome() &&
        AccessRules.isObjectConstructor(initial.value, getChecker(sourceFile))
      )
    }
    // Decorator factories are already checked by import identity on the decorator.
    // Inspecting the factory type here asks TypeScript to serialize an invalid decorator signature.
    if ((ts.isCallExpression(node) && !ts.isDecorator(node.parent)) || ts.isNewExpression(node)) {
      if (AccessRules.isObjectConstructor(node.expression, getChecker(sourceFile))) return true
      const owner: Option<ts.Symbol> = Option.fromUndefined(
        getChecker(sourceFile).getTypeAtLocation(node.expression).getSymbol(),
      )
      if (
        owner.isSome() &&
        owner.value.name === 'FunctionConstructor' &&
        Expression.declarations(owner.value).mapOr(
          false,
          (declarations: readonly ts.Declaration[]): boolean =>
            declarations.some((d: ts.Declaration): boolean => d.getSourceFile().isDeclarationFile),
        )
      )
        return true
    }
    if (!ts.isCallExpression(node)) return false
    const specifier: Option<ts.Expression> = Option.fromUndefined(node.arguments[0])
    return (
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      !moduleBoundaries.some(
        (range: ReviewRange): boolean => node.pos >= range.start && node.end <= range.end,
      ) &&
      specifier.isSome() &&
      !ts.isStringLiteralLike(Expression.memberExpression(specifier.value))
    )
  }

  private static checksMemberPresence(node: ts.BinaryExpression): boolean {
    if (!Expression.equality.has(node.operatorToken.kind)) return false
    const operands: readonly ts.Expression[] = [node.left, node.right].map(
      Expression.memberExpression,
    )
    const missing: boolean = operands.some(
      (operand: ts.Expression): boolean => ts.isIdentifier(operand) && operand.text === 'undefined',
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
      /**
       * @fallback No proven match stays false so analysis does not invent a branch.
       */ (statement: ts.Statement): boolean =>
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text === '@eslint-community/eslint-utils' &&
        Option.fromUndefined(statement.importClause)
          .flatMap(
            (clause: ts.ImportClause): Option<ts.NamedImportBindings> =>
              Option.fromUndefined(clause.namedBindings),
          )
          .map(
            (bindings: ts.NamedImportBindings): boolean =>
              ts.isNamedImports(bindings) &&
              bindings.elements.some(
                /**
                 * @fallback When the Option has no value, use the explicitly supplied item.name to continue this analysis.
                 */ (item: ts.ImportSpecifier): boolean =>
                  item.name.text === key.text &&
                  Option.fromUndefined(item.propertyName).getOr(item.name).text === key.text,
              ),
          )
          .getOr(false),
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
    const expression: ts.Expression = Expression.constant(input, checker)
    const type: Option<ts.Symbol> = Option.fromUndefined(
      checker.getTypeAtLocation(expression).getSymbol(),
    )
    if (type.isSome()) return type.value.name === 'ObjectConstructor'
    return ts.isIdentifier(expression)
      ? expression.text === 'Object'
      : ts.isPropertyAccessExpression(expression) &&
          expression.name.text === 'Object' &&
          ts.isIdentifier(expression.expression) &&
          expression.expression.text === 'globalThis'
  }
}
