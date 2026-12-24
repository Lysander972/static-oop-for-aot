import ts from 'typescript'
import { Diagnostic } from './Diagnostic.js'

export class FallbackRule {
  private constructor() {}
  public static check(sourceFile: ts.SourceFile): Diagnostic[] {
    const violations: Diagnostic[] = []
    const report = (node: ts.Node, message: string): void => {
      violations.push(
        new Diagnostic(
          sourceFile,
          node.getStart(sourceFile),
          'java-style/require-fallback-reason',
          message,
        ),
      )
    }
    const fallbackTag: string = 'fallback'
    const visit: (node: ts.Node, remaining: number) => number = (
      node: ts.Node,
      remaining: number,
    ): number => {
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
        if (tag.tagName.text !== fallbackTag) continue
        const reason = ts.getTextOfJSDocComment(tag.comment)
        if (ownsFallbacks && reason) {
          available += 1
        } else {
          report(tag, '@fallback 必须在所属方法声明上说明缺失条件和默认值的业务理由。')
        }
      }
      ts.forEachChild(node, (child: ts.Node): void => {
        available = visit(child, available)
      })
      return newScope ? remaining : available
    }
    visit(sourceFile, 0)
    return violations
  }
}
