import { Option } from '../runtime/Boxed.js'
import ts from 'typescript'
import { intersectionConstituents, unionConstituents } from 'ts-api-utils'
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

  private static readonly primitives: ReadonlyMap<string, ts.TypeFlags> = new Map([
    ['string', ts.TypeFlags.StringLike],
    ['number', ts.TypeFlags.NumberLike],
    ['boolean', ts.TypeFlags.BooleanLike],
    ['bigint', ts.TypeFlags.BigIntLike],
    ['symbol', ts.TypeFlags.ESSymbolLike],
    ['undefined', ts.TypeFlags.VoidLike],
  ])

  private static typeOf(type: ts.Type, program: ts.Program): Option<string> {
    // A branded primitive keeps its runtime tag even with an object intersection.
    for (const part of intersectionConstituents(type))
      for (const [tag, flags] of NullComparison.primitives)
        if ((part.flags & flags) !== 0) return Option.Some(tag)
    if ((type.flags & (ts.TypeFlags.Null | ts.TypeFlags.NonPrimitive)) !== 0)
      return Option.Some('object')
    if ((type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) === 0)
      return Option.None()
    const symbol: Option<ts.Symbol> = Option.fromUndefined(type.getSymbol())
    if (
      type.getCallSignatures().length > 0 ||
      type.getConstructSignatures().length > 0 ||
      (symbol.isSome() &&
        symbol.value.name === 'Function' &&
        Expression.declarations(symbol.value).mapOr(
          false,
          (declarations: readonly ts.Declaration[]): boolean =>
            declarations.some((declaration: ts.Declaration): boolean =>
              program.isSourceFileDefaultLibrary(declaration.getSourceFile()),
            ),
        ))
    )
      return Option.Some('function')
    // An empty structural type also accepts primitives.
    if (
      type.getProperties().length === 0 &&
      program.getTypeChecker().getIndexInfosOfType(type).length === 0
    )
      return Option.None()
    return Option.Some('object')
  }

  public static check(
    program: ts.Program,
    source: ts.SourceFile,
    report: (position: number, message: string) => void,
  ): void {
    const checker: ts.TypeChecker = program.getTypeChecker()
    const redundantTypeOf = /**
     * @fallback When the Option has no value, use the explicitly supplied type to continue this analysis.
     */ (value: ts.Expression, other: ts.Type): boolean => {
      if (!other.isStringLiteral()) return false
      const operand: ts.Expression = Expression.memberExpression(value)
      if (!ts.isTypeOfExpression(operand)) return false
      const type: ts.Type = checker.getTypeAtLocation(operand.expression)
      const bound: ts.Type = Option.fromUndefined(checker.getBaseConstraintOfType(type)).getOr(type)
      const tags: Set<string> = new Set()
      for (const part of unionConstituents(bound)) {
        const tag: Option<string> = NullComparison.typeOf(part, program)
        if (tag.isNone())
          return other.value === 'undefined' && TypeInformation.isNonNull(type, checker)
        tags.add(tag.value)
      }
      return tags.size === 1 || !tags.has(other.value)
    }
    const redundantNull = (value: ts.Type, other: ts.Type): boolean => {
      return (
        unionConstituents(Expression.constraint(other, checker)).every(
          (part: ts.Type): boolean =>
            (part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0,
        ) && TypeInformation.isNonNull(value, checker)
      )
    }
    const compare = (
      node: ts.Node,
      left: ts.Expression,
      right: ts.Expression,
      equality: boolean,
    ): void => {
      const leftType: ts.Type = checker.getTypeAtLocation(left)
      const rightType: ts.Type = checker.getTypeAtLocation(right)
      if (equality && (redundantTypeOf(left, rightType) || redundantTypeOf(right, leftType)))
        report(node.getStart(source), '当前类型已确定 typeof 比较的结果，请移除冗余类型判断。')
      else if (redundantNull(leftType, rightType) || redundantNull(rightType, leftType))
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
        const left: Option<ts.Expression> = Expression.item(node.arguments, 0)
        const right: Option<ts.Expression> = Expression.item(node.arguments, 1)
        if (
          left.isSome() &&
          right.isSome() &&
          TypeInformation.isObjectMethod(
            Expression.signature(node, checker).flatMap(
              (signature: ts.Signature): Option<ts.Node> =>
                Option.fromUndefined(signature.declaration),
            ),
            'is',
          )
        )
          compare(node, left.value, right.value, true)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
}
