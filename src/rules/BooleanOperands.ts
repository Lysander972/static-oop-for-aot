import { Option } from '../runtime/Boxed.js'
import ts from 'typescript'
import { Expression } from '../analysis/Expression.js'

export class BooleanOperands {
  private constructor() {}

  public static readonly message: string =
    '布尔运算只能用于布尔值。禁止用 &&、||、!、条件或 Boolean 转换做判空或真值判断。'

  // jscpd:ignore-start
  public static check(
    program: ts.Program,
    source: ts.SourceFile,
    report: (position: number, message: string) => void,
  ): void {
    const checker: ts.TypeChecker = program.getTypeChecker()
    const visit = (node: ts.Node): void => {
      const operand: Option<ts.Expression> = BooleanOperands.operand(node)
      if (operand.isSome() && !BooleanOperands.boolean(operand.value, checker))
        report(operand.value.getStart(source), BooleanOperands.message)
      if (ts.isBinaryExpression(node) && BooleanOperands.logical(node.operatorToken.kind)) {
        if (!BooleanOperands.boolean(node.left, checker))
          report(node.left.getStart(source), BooleanOperands.message)
        if (!BooleanOperands.boolean(node.right, checker))
          report(node.right.getStart(source), BooleanOperands.message)
      }
      if (BooleanOperands.booleanCall(node, checker))
        report(node.getStart(source), BooleanOperands.message)
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  // jscpd:ignore-end

  private static operand(node: ts.Node): Option<ts.Expression> {
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken)
      return Option.Some(node.operand)
    if (ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node))
      return Option.Some(node.expression)
    if (ts.isForStatement(node)) return Option.fromUndefined(node.condition)
    if (ts.isConditionalExpression(node)) return Option.Some(node.condition)
    return Option.None()
  }

  private static logical(kind: ts.SyntaxKind): boolean {
    return (
      kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      kind === ts.SyntaxKind.BarBarToken ||
      kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken ||
      kind === ts.SyntaxKind.BarBarEqualsToken
    )
  }

  private static boolean(expression: ts.Expression, checker: ts.TypeChecker): boolean {
    return BooleanOperands.booleanType(
      Expression.constraint(checker.getTypeAtLocation(expression), checker),
      checker,
    )
  }

  private static booleanType(type: ts.Type, checker: ts.TypeChecker): boolean {
    if (type.isUnion())
      return type.types.every((part: ts.Type): boolean =>
        BooleanOperands.booleanType(part, checker),
      )
    const base: ts.Type = checker.getBaseTypeOfLiteralType(type)
    return (base.flags & ts.TypeFlags.BooleanLike) !== 0
  }

  private static booleanCall(node: ts.Node, checker: ts.TypeChecker): boolean {
    if (!ts.isCallExpression(node)) return false
    const callee: ts.Expression = Expression.memberExpression(node.expression)
    if (!ts.isIdentifier(callee) || callee.text !== 'Boolean') return false
    const symbol: Option<ts.Symbol> = Expression.symbol(callee, checker)
    if (symbol.isNone()) return true
    const declarations: Option<readonly ts.Declaration[]> = Expression.declarations(symbol.value)
    if (declarations.isNone()) return true
    return declarations.value.every((declaration: ts.Declaration): boolean =>
      declaration.getSourceFile().fileName.replaceAll('\\', '/').includes('/typescript/lib/'),
    )
  }
}
