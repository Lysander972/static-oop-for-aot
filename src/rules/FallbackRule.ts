import { Option } from '../runtime/Boxed.js'
import ts from 'typescript'

export class FallbackRule {
  private constructor() {}

  public static check(
    sourceFile: ts.SourceFile,
    emit: (position: number, message: string) => void,
  ): void {
    FallbackRule.visit(sourceFile, 0, (reportNode: ts.Node, message: string): void => {
      emit(reportNode.getStart(sourceFile), message)
    })
  }

  private static visit(
    node: ts.Node,
    remaining: number,
    report: (node: ts.Node, message: string) => void,
  ): number {
    if (
      node.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.kind === ts.SyntaxKind.QuestionQuestionEqualsToken
    ) {
      if (remaining > 0) return remaining - 1
      report(node, '空值兜底须在所属方法声明逐处登记 @fallback 并说明理由。')
      return 0
    }
    const newScope: boolean = ts.isFunctionLike(node)
    let available: number = newScope ? 0 : remaining
    const ownsFallbacks: boolean =
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)
    for (const tag of ts.getJSDocTags(node)) {
      if (tag.tagName.text !== 'fallback') continue
      const reason: Option<string> = Option.fromUndefined(
        ts.getTextOfJSDocComment(Option.fromUndefined(tag.comment).getOr('')),
      )
      if (ownsFallbacks && reason.isSome() && reason.value.length > 0) {
        available += 1
      } else {
        report(tag, '@fallback 必须在所属方法声明上说明缺失条件和默认值的业务理由。')
      }
    }
    ts.forEachChild(node, (child: ts.Node): void => {
      available = FallbackRule.visit(child, available, report)
    })
    return newScope ? remaining : available
  }
}
