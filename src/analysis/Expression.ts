import ts from 'typescript'

export class Expression {
  private constructor() {}

  public static number(expression: ts.Expression, checker: ts.TypeChecker, seen = new Set<ts.Node>()): number | undefined {
    const node = Expression.constant(expression,checker)
    if (seen.has(node)) return
    const type = checker.getTypeAtLocation(node)
    if (type.isNumberLiteral()) return type.value
    if (!ts.isBinaryExpression(node)) return
    seen.add(node)
    const left = Expression.number(node.left,checker,seen)
    const right = Expression.number(node.right,checker,seen)
    seen.delete(node)
    if (left === undefined || right === undefined) return
    const op = node.operatorToken.kind
    if (op === ts.SyntaxKind.PlusToken) return left + right
    if (op === ts.SyntaxKind.MinusToken) return left - right
    if (op === ts.SyntaxKind.AsteriskToken) return left * right
    if (op === ts.SyntaxKind.SlashToken) return left / right
    if (op === ts.SyntaxKind.PercentToken) return left % right
    if (op === ts.SyntaxKind.AsteriskAsteriskToken) return left ** right
  }

  public static constraint(type: ts.Type, checker: ts.TypeChecker): ts.Type {
    return type.isTypeParameter() ? checker.getBaseConstraintOfType(type) ?? type : type
  }

  public static constant(expression: ts.Expression, checker: ts.TypeChecker): ts.Expression {
    let value = Expression.memberExpression(expression)
    const visited = new Set<ts.Expression>()
    while (ts.isIdentifier(value) && !visited.has(value)) {
      visited.add(value)
      const symbol = checker.getSymbolAtLocation(value)
      const variable = symbol && (symbol.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(symbol) : symbol).valueDeclaration
      if (!variable || !ts.isVariableDeclaration(variable) || !variable.initializer ||
          !ts.isVariableDeclarationList(variable.parent) || !(variable.parent.flags & ts.NodeFlags.Const)) break
      value = Expression.memberExpression(variable.initializer)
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
