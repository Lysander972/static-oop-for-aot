import { Option } from '@bloodyowl/boxed'
import ts from 'typescript'

export class Expression {
  private constructor() {}

  public static readonly equality: ReadonlySet<ts.SyntaxKind> = new Set([
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ])

  /** Numeric constant from a compile-time expression, when it can be resolved. */
  public static number(
    expression: ts.Expression,
    checker: ts.TypeChecker,
    seen: Set<ts.Node> = new Set<ts.Node>(),
  ): ReturnType<Option<number>['toUndefined']> {
    const node: ts.Expression = Expression.constant(expression, checker)
    if (seen.has(node)) return undefined
    const type: ts.Type = checker.getTypeAtLocation(node)
    if (type.isNumberLiteral()) return type.value
    if (!ts.isBinaryExpression(node)) return undefined
    seen.add(node)
    const left: Option<number> = Option.fromUndefined(Expression.number(node.left, checker, seen))
    const right: Option<number> = Option.fromUndefined(Expression.number(node.right, checker, seen))
    seen.delete(node)
    if (left.isNone() || right.isNone()) return undefined
    const op: ts.SyntaxKind = node.operatorToken.kind
    if (op === ts.SyntaxKind.PlusToken) return left.value + right.value
    if (op === ts.SyntaxKind.MinusToken) return left.value - right.value
    if (op === ts.SyntaxKind.AsteriskToken) return left.value * right.value
    if (op === ts.SyntaxKind.SlashToken) return left.value / right.value
    if (op === ts.SyntaxKind.PercentToken) return left.value % right.value
    if (op === ts.SyntaxKind.AsteriskAsteriskToken) return left.value ** right.value
    return undefined
  }

  public static constraint(type: ts.Type, checker: ts.TypeChecker): ts.Type {
    if (!type.isTypeParameter()) return type
    const bound: Option<ts.Type> = Option.fromUndefined(checker.getBaseConstraintOfType(type))
    return bound.isSome() ? bound.value : type
  }

  public static constant(expression: ts.Expression, checker: ts.TypeChecker): ts.Expression {
    let value: ts.Expression = Expression.memberExpression(expression)
    const visited: Set<ts.Expression> = new Set<ts.Expression>()
    while (ts.isIdentifier(value) && !visited.has(value)) {
      visited.add(value)
      const symbol: Option<ts.Symbol> = Option.fromUndefined(checker.getSymbolAtLocation(value))
      if (symbol.isNone()) break
      const resolved: ts.Symbol =
        (symbol.value.flags & ts.SymbolFlags.Alias) !== 0
          ? checker.getAliasedSymbol(symbol.value)
          : symbol.value
      const variable: Option<ts.Declaration> = Option.fromUndefined(resolved.valueDeclaration)
      if (
        variable.isNone() ||
        !ts.isVariableDeclaration(variable.value) ||
        !ts.isVariableDeclarationList(variable.value.parent) ||
        (variable.value.parent.flags & ts.NodeFlags.Const) === 0
      )
        break
      const initializer: Option<ts.Expression> = Option.fromUndefined(variable.value.initializer)
      if (initializer.isNone()) break
      value = Expression.memberExpression(initializer.value)
    }
    return value
  }

  public static memberExpression(this: void, expression: ts.Expression): ts.Expression {
    let value: ts.Expression = expression
    while (
      ts.isParenthesizedExpression(value) ||
      ts.isAsExpression(value) ||
      ts.isTypeAssertionExpression(value) ||
      ts.isNonNullExpression(value) ||
      ts.isSatisfiesExpression(value)
    )
      value = value.expression
    return value
  }
}
