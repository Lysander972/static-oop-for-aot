import ts from 'typescript'
import { unionConstituents } from 'ts-api-utils'
import { Expression } from '../analysis/Expression.js'
import { TypeInformation } from '../analysis/TypeInformation.js'

export class NullComparison {
  private constructor() {}

  private static readonly ordering: ReadonlySet<ts.SyntaxKind> = new Set([
    ts.SyntaxKind.LessThanToken,
    ts.SyntaxKind.LessThanEqualsToken,
    ts.SyntaxKind.GreaterThanToken,
    ts.SyntaxKind.GreaterThanEqualsToken,
  ])

  public static check(
    program: ts.Program,
    source: ts.SourceFile,
    report: (position: number, message: string) => void,
  ): void {
    const checker: ts.TypeChecker = program.getTypeChecker()
    const redundant = (value: ts.Expression, other: ts.Type, equality: boolean): boolean => {
      if (equality && other.isStringLiteral() && other.value === 'undefined') {
        const operand: ts.Expression = Expression.memberExpression(value)
        return (
          ts.isTypeOfExpression(operand) &&
          TypeInformation.isNonNull(checker.getTypeAtLocation(operand.expression), checker)
        )
      }
      return (
        unionConstituents(Expression.constraint(other, checker)).every(
          (part: ts.Type): boolean =>
            (part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0,
        ) && TypeInformation.isNonNull(checker.getTypeAtLocation(value), checker)
      )
    }
    const compare = (
      node: ts.Node,
      left: ts.Expression,
      right: ts.Expression,
      equality: boolean,
    ): void => {
      if (
        redundant(left, checker.getTypeAtLocation(right), equality) ||
        redundant(right, checker.getTypeAtLocation(left), equality)
      )
        report(node.getStart(source), '非空类型禁止与 null 或 undefined 比较，请移除冗余判空。')
    }
    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node)) {
        const operator: ts.SyntaxKind = node.operatorToken.kind
        const equality: boolean = Expression.equality.has(operator)
        if (equality || NullComparison.ordering.has(operator))
          compare(node, node.left, node.right, equality)
      } else if (ts.isCaseClause(node)) {
        compare(node.expression, node.parent.parent.expression, node.expression, true)
      } else if (ts.isCallExpression(node)) {
        const [left, right]: ts.NodeArray<ts.Expression> = node.arguments
        if (
          typeof left !== 'undefined' &&
          typeof right !== 'undefined' &&
          TypeInformation.isObjectMethod(checker.getResolvedSignature(node)?.declaration, 'is')
        )
          compare(node, left, right, true)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
}
