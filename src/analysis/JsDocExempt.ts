import ts from 'typescript'
import { Option } from '../runtime/Boxed.js'

export interface ReviewRange {
  readonly start: number
  readonly end: number
}

class ReviewRangeCollector {
  private readonly buffer: ReviewRange[] = []

  public add(range: ReviewRange): void {
    this.buffer.push(range)
  }

  public snapshot(): readonly ReviewRange[] {
    return this.buffer
  }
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
    const collector: ReviewRangeCollector = new ReviewRangeCollector()
    JsDocExempt.walk(sourceFile, sourceFile, tagName, collector)
    return collector.snapshot()
  }

  private static walk(
    sourceFile: ts.SourceFile,
    node: ts.Node,
    tagName: string,
    collector: ReviewRangeCollector,
  ): void {
    if (
      JsDocExempt.isDocHost(node) &&
      ts
        .getJSDocTags(node)
        .some(
          (tag: ts.JSDocTag): boolean =>
            tag.tagName.text === tagName && Option.fromUndefined(tag.comment).isSome(),
        )
    ) {
      collector.add({ start: node.getStart(sourceFile, true), end: node.end })
    }
    ts.forEachChild(node, (child: ts.Node): void => {
      JsDocExempt.walk(sourceFile, child, tagName, collector)
    })
  }
}
