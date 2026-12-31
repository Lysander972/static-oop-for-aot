import { Expression } from '../analysis/Expression.js'
import type { ReviewRange } from '../analysis/JsDocExempt.js'
import ts from 'typescript'
import { Option } from '@bloodyowl/boxed'

interface StyleFinding {
  readonly identity: string
  readonly position: number
}

export enum StyleRule {
  Union = 'no-union',
  Catch = 'catch-dispatch',
  Unknown = 'no-internal-unknown',
  Runtime = 'no-reflection',
}

export interface BoundaryContext {
  readonly externalInputs: readonly ReviewRange[]
  readonly isRuntimeReflection: (node: ts.Node) => boolean
}

export class StaticRules {
  private constructor() {}
  private static message(rule: StyleRule): string {
    switch (rule) {
      case StyleRule.Union:
        return '禁止新增联合类型或联合投影；可空使用 Option，有限值域直接使用枚举。'
      case StyleRule.Catch:
        return 'catch 的绑定使用显式 unknown；类型分派使用 if 链并在最终 else 原样重抛。'
      case StyleRule.Unknown:
        return 'unknown 只允许用于 catch 或已说明理由的外部输入边界。'
      case StyleRule.Runtime:
        return '禁止动态基类、除 @throws 外的装饰器、原型反射、自定义 instanceof、运行时替换方法、将方法转为可写字段、计算键和属性存在性探测。使用方法签名或 readonly 字段。'
    }
  }

  public static check(
    sourceFile: ts.SourceFile,
    baseline: string,
    rule: StyleRule,
    report: (position: number, message: string) => void,
    boundaries: (file: ts.SourceFile) => BoundaryContext,
  ): void {
    if (sourceFile.text === baseline) return
    const relativePath: string = sourceFile.fileName
    const previous: Map<string, number> = new Map()
    for (const finding of StaticRules.findings(
      ts.createSourceFile(relativePath, baseline, ts.ScriptTarget.Latest, true),
      rule,
      boundaries,
    )) {
      const count: Option<number> = Option.fromUndefined(previous.get(finding.identity))
      previous.set(finding.identity, count.isSome() ? count.value + 1 : 1)
    }
    for (const finding of StaticRules.findings(sourceFile, rule, boundaries)) {
      const count: Option<number> = Option.fromUndefined(previous.get(finding.identity))
      if (count.isSome() && count.value > 0) {
        previous.set(finding.identity, count.value - 1)
      } else {
        report(finding.position, StaticRules.message(rule))
      }
    }
  }

  private static findings(
    sourceFile: ts.SourceFile,
    rule: StyleRule,
    boundaries: (file: ts.SourceFile) => BoundaryContext,
  ): readonly StyleFinding[] {
    const findings: StyleFinding[] = []
    const printer: ts.Printer = ts.createPrinter({ removeComments: true })
    const scope: string[] = []
    const context: BoundaryContext = boundaries(sourceFile)
    const visit = (node: ts.Node): void => {
      const name: Option<ts.DeclarationName> =
        ts.isDeclarationStatement(node) ||
        ts.isFunctionLike(node) ||
        ts.isClassExpression(node) ||
        ts.isVariableDeclaration(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isPropertySignature(node) ||
        ts.isParameter(node) ||
        ts.isTypeParameterDeclaration(node) ||
        ts.isBindingElement(node)
          ? Option.fromUndefined(ts.getNameOfDeclaration(node))
          : Option.None()
      if (name.isSome()) {
        scope.push(
          String(node.kind) +
            ':' +
            printer.printNode(ts.EmitHint.Unspecified, name.value, sourceFile),
        )
      }
      if (rule === StyleRule.Union && ts.isUnionTypeNode(node)) {
        const members: readonly string[] = node.types
          .map((member: ts.TypeNode): string =>
            printer.printNode(ts.EmitHint.Unspecified, member, sourceFile),
          )
          .sort((left: string, right: string): number => left.localeCompare(right))
        findings.push({
          identity: JSON.stringify([scope, StaticRules.parentKind(node), members]),
          position: node.getStart(sourceFile),
        })
      }
      if (
        rule === StyleRule.Union
          ? StaticRules.isUnionProjection(node)
          : rule === StyleRule.Runtime
            ? context.isRuntimeReflection(node)
            : rule === StyleRule.Catch
              ? ts.isCatchClause(node) && StaticRules.violatesCatch(node)
              : node.kind === ts.SyntaxKind.UnknownKeyword &&
                !StaticRules.isRejectionBinding(node) &&
                !context.externalInputs.some(
                  (range: ReviewRange): boolean => node.pos >= range.start && node.end <= range.end,
                )
      ) {
        findings.push({
          identity: JSON.stringify([
            scope,
            StaticRules.parentKind(node),
            printer.printNode(ts.EmitHint.Unspecified, node, sourceFile),
          ]),
          position: node.getStart(sourceFile),
        })
      }
      ts.forEachChild(node, visit)
      if (name.isSome()) scope.pop()
    }
    visit(sourceFile)
    return findings
  }

  private static parentKind(node: ts.Node): ts.SyntaxKind {
    if (ts.isSourceFile(node)) return ts.SyntaxKind.Unknown
    return node.parent.kind
  }

  private static isRejectionBinding(node: ts.Node): boolean {
    const parameter: ts.Node = node.parent
    if (ts.isVariableDeclaration(parameter)) return ts.isCatchClause(parameter.parent)
    if (!ts.isParameter(parameter)) return false
    const callback: ts.Node = parameter.parent
    const call: ts.Node = callback.parent
    if (
      (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) ||
      !ts.isCallExpression(call) ||
      !ts.isPropertyAccessExpression(call.expression) ||
      Expression.item(callback.parameters, 0).mapOr(
        true,
        (item: ts.ParameterDeclaration): boolean => item !== parameter,
      )
    )
      return false
    return (
      (call.expression.name.text === 'catch' &&
        Expression.item(call.arguments, 0).mapOr(
          false,
          (item: ts.Expression): boolean => item === callback,
        )) ||
      (call.expression.name.text === 'then' &&
        Expression.item(call.arguments, 1).mapOr(
          false,
          (item: ts.Expression): boolean => item === callback,
        ))
    )
  }

  private static violatesCatch(clause: ts.CatchClause): boolean {
    const binding: Option<ts.VariableDeclaration> = Option.fromUndefined(clause.variableDeclaration)
    if (binding.isNone()) return false
    const { name, type }: ts.VariableDeclaration = binding.value
    if (
      !ts.isIdentifier(name) ||
      Option.fromUndefined(type).mapOr(
        true,
        (annotation: ts.TypeNode): boolean => annotation.kind !== ts.SyntaxKind.UnknownKeyword,
      )
    )
      return true
    const branches: readonly ts.IfStatement[] = clause.block.statements.filter(ts.isIfStatement)
    if (branches.length === 0) return false
    if (branches.length !== 1 || clause.block.statements.length !== 1) return true
    const first: Option<ts.IfStatement> = Expression.item(branches, 0)
    if (first.isNone()) return false
    let current: ts.IfStatement = first.value
    for (;;) {
      if (!StaticRules.matchesException(current.expression, name.text)) return true
      const otherwise: Option<ts.Statement> = Option.fromUndefined(current.elseStatement)
      if (otherwise.isNone()) return true
      if (ts.isIfStatement(otherwise.value)) {
        current = otherwise.value
      } else {
        if (!ts.isBlock(otherwise.value) || otherwise.value.statements.length !== 1) return true
        const rethrow: Option<ts.Statement> = Option.fromUndefined(otherwise.value.statements[0])
        return (
          rethrow.isNone() ||
          !ts.isThrowStatement(rethrow.value) ||
          !ts.isIdentifier(rethrow.value.expression) ||
          rethrow.value.expression.text !== name.text
        )
      }
    }
  }

  private static matchesException(expression: ts.Expression, binding: string): boolean {
    const value: ts.Expression = Expression.memberExpression(expression)
    if (!ts.isBinaryExpression(value)) return false
    const subject: ts.Expression = Expression.memberExpression(value.left)
    return (
      value.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
      ts.isIdentifier(subject) &&
      subject.text === binding
    )
  }

  private static isUnionProjection(node: ts.Node): boolean {
    if (ts.isTemplateLiteralTypeNode(node)) return true
    if (!ts.isIndexedAccessTypeNode(node)) return false
    let index: ts.TypeNode = node.indexType
    while (ts.isParenthesizedTypeNode(index)) index = index.type
    return (
      !ts.isLiteralTypeNode(index) ||
      (!ts.isStringLiteral(index.literal) && !ts.isNumericLiteral(index.literal))
    )
  }
}
