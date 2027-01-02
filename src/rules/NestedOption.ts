import ts from 'typescript'
import { isTypeReference, unionConstituents } from 'ts-api-utils'
import { Option } from '../runtime/Boxed.js'
import { Expression } from '../analysis/Expression.js'
import { OptionFlow, OptionState } from '../analysis/OptionFlow.js'

export class NestedOption {
  private readonly checker: ts.TypeChecker
  private readonly options: OptionFlow
  private readonly results: Map<ts.Type, boolean> = new Map()

  private constructor(checker: ts.TypeChecker) {
    this.checker = checker
    this.options = new OptionFlow(checker)
  }

  public static check(
    program: ts.Program,
    source: ts.SourceFile,
    report: (position: number, message: string) => void,
  ): void {
    const analysis: NestedOption = new NestedOption(program.getTypeChecker())
    const visit = (node: ts.Node, covered: boolean): void => {
      const nested: boolean =
        NestedOption.introduces(node) && analysis.nested(analysis.checker.getTypeAtLocation(node))
      if (nested && !covered)
        report(
          node.getStart(source),
          '禁止连续嵌套 Option，请压成一层；回调返回 Option 时使用 flatMap。',
        )
      // Group adjacent layers, but keep visiting independent chains inside containers.
      const continues: boolean =
        covered &&
        (ts.isParenthesizedTypeNode(node) ||
          ts.isParenthesizedExpression(node) ||
          ts.isPropertyAccessExpression(node) ||
          ts.isElementAccessExpression(node) ||
          ts.isUnionTypeNode(node))
      ts.forEachChild(node, (child: ts.Node): void => {
        if (
          ts.isVariableDeclaration(node) ||
          ts.isPropertyDeclaration(node) ||
          ts.isParameter(node)
        ) {
          const initial: Option<ts.Expression> = Option.fromUndefined(node.initializer)
          if (initial.isSome() && initial.value === child) {
            const annotation: Option<ts.TypeNode> = Option.fromUndefined(node.type)
            visit(
              child,
              annotation.isSome() &&
                analysis.nested(analysis.checker.getTypeFromTypeNode(annotation.value)),
            )
            return
          }
        }
        visit(
          child,
          nested || continues || (covered && ts.isArrowFunction(node) && node.body === child),
        )
      })
    }
    visit(source, false)
  }

  private static introduces(node: ts.Node): boolean {
    return (
      ts.isTypeReferenceNode(node) ||
      ts.isIndexedAccessTypeNode(node) ||
      ts.isImportTypeNode(node) ||
      ts.isTypeQueryNode(node) ||
      ts.isBindingElement(node) ||
      (ts.isParameter(node) && Option.fromUndefined(node.type).isNone()) ||
      ts.isCallExpression(node) ||
      ts.isAwaitExpression(node) ||
      ts.isNewExpression(node) ||
      ts.isTaggedTemplateExpression(node) ||
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)
    )
  }

  private nested(type: ts.Type): boolean {
    const cached: Option<boolean> = Expression.lookup(this.results, type)
    if (cached.isSome()) return cached.value
    const result: boolean = this.parts(type).some((outer: ts.Type): boolean => {
      if (!isTypeReference(outer) || this.options.variant(outer) === OptionState.Unknown)
        return false
      // Some<T> and None<T> both carry T, even though only Some has a value property.
      const payload: Option<ts.Type> = Expression.item(this.checker.getTypeArguments(outer), 0)
      return (
        payload.isSome() &&
        this.parts(payload.value).some(
          (inner: ts.Type): boolean => this.options.variant(inner) !== OptionState.Unknown,
        )
      )
    })
    this.results.set(type, result)
    return result
  }

  private parts(type: ts.Type): readonly ts.Type[] {
    const parts: ts.Type[] = []
    for (const part of unionConstituents(type)) {
      const bound: Option<ts.Type> = Option.fromUndefined(
        this.checker.getBaseConstraintOfType(part),
      )
      parts.push(...unionConstituents(bound.isSome() ? bound.value : part))
    }
    return parts
  }
}
