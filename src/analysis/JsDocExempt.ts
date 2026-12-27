import ts from 'typescript'
import { Option } from '@bloodyowl/boxed'

interface ReviewRange {
  readonly start: number
  readonly end: number
}

export class JsDocExempt {
  private constructor() {}

  private static isDocHost(node: ts.Node): boolean {
    return (
      ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isEnumDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isMethodSignature(node) ||
      ts.isConstructorDeclaration(node) ||
      ((ts.isMethodDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node)) &&
        !ts.isObjectLiteralExpression(node.parent)) ||
      (ts.isFunctionDeclaration(node) && ts.isSourceFile(node.parent))
    )
  }

  public static ranges(sourceFile: ts.SourceFile, tagName: string): readonly ReviewRange[] {
    const ranges: ReviewRange[] = []
    const visit: (node: ts.Node) => void = (node: ts.Node): void => {
      if (
        JsDocExempt.isDocHost(node) &&
        ts
          .getJSDocTags(node)
          .some(
            (tag: ts.JSDocTag): boolean =>
              tag.tagName.text === tagName &&
              Option.fromUndefined(tag.comment).isSome(),
          )
      ) {
        ranges.push({ start: node.getStart(sourceFile, true), end: node.end })
      }
      ts.forEachChild(node, visit)
    }
    visit(sourceFile)
    return ranges
  }
}
