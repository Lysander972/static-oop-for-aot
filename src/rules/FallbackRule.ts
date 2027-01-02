import { Expression } from '../analysis/Expression.js'
import { Option } from '../runtime/Boxed.js'
import ts from 'typescript'

export class FallbackRule {
  private remaining: number = 0
  private constructor() {}

  public static check(
    sourceFile: ts.SourceFile,
    emit: (position: number, message: string) => void,
  ): void {
    new FallbackRule().visit(sourceFile, (reportNode: ts.Node, message: string): void => {
      emit(reportNode.getStart(sourceFile), message)
    })
  }

  private static isGetOr(node: ts.Node): boolean {
    if (!ts.isCallExpression(node)) return false
    const method: ts.Expression = Expression.memberExpression(node.expression)
    return ts.isPropertyAccessExpression(method) && method.name.text === 'getOr'
  }

  /**
   * @fallback An absent name stays empty so it cannot accidentally match a symbol.
   */
  private visit(
    node: ts.Node,
    report: (node: ts.Node, message: string) => void,
  ): void {
    if (
      node.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.kind === ts.SyntaxKind.QuestionQuestionEqualsToken
    ) {
      if (this.remaining > 0) this.remaining -= 1
      else report(node, '空值兜底须在所属方法声明逐处登记 @fallback 并说明理由。')
      return
    }
    if (FallbackRule.isGetOr(node)) {
      if (this.remaining > 0) this.remaining -= 1
      else report(node, 'getOr 默认值须在所属方法声明逐处登记 @fallback 并说明理由。')
    }
    const scope: FallbackRule = ts.isFunctionLike(node) ? new FallbackRule() : this
    const ownsFallbacks: boolean =
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node)
    const functionInitializer: boolean =
      ts.isVariableDeclaration(node) &&
      Option.fromUndefined(node.initializer).mapOr(false, (value: ts.Expression): boolean =>
        ts.isFunctionLike(value),
      )
    for (const tag of ts.getJSDocTags(node)) {
      if (tag.tagName.text !== 'fallback') continue
      if (functionInitializer) continue
      const reason: Option<string> = Option.fromUndefined(
        ts.getTextOfJSDocComment(Option.fromUndefined(tag.comment).getOr('')),
      )
      if (ownsFallbacks && reason.isSome() && reason.value.length > 0) {
        scope.remaining += 1
      } else {
        report(tag, '@fallback 必须在所属函数或方法声明上说明缺失条件和默认值的业务理由。')
      }
    }
    ts.forEachChild(node, (child: ts.Node): void => {
      scope.visit(child, report)
    })
  }
}
