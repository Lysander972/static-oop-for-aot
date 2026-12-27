import { Expression } from '../analysis/Expression.js'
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

const messages: Record<StyleRule, string> = {
  [StyleRule.Union]: '禁止新增联合类型或联合投影；可空使用 Option，有限值域直接使用枚举。',
  [StyleRule.Catch]: 'catch 的绑定使用显式 unknown；类型分派使用 if 链并在最终 else 原样重抛。',
  [StyleRule.Unknown]: 'unknown 只允许用于 catch 或已说明理由的外部输入边界。',
  [StyleRule.Runtime]:
    '禁止动态基类、除 @throws 外的装饰器、原型反射、自定义 instanceof、运行时替换方法、计算键和属性存在性探测；使用具名成员、静态继承或具名集合。',
}

export interface BoundaryContext {
  readonly externalInputs: readonly { readonly start: number; readonly end: number }[]
  readonly isRuntimeReflection: (node: ts.Node) => boolean
}

export class StaticRules {
  private constructor() {}

  public static check(
    sourceFile: ts.SourceFile,
    baseline: string,
    rule: StyleRule,
    report: (position: number, message: string) => void,
    boundaries: (file: ts.SourceFile) => BoundaryContext,
  ): void {
    if (sourceFile.text === baseline) return
    if (!baseline) {
      StaticRules.findings(sourceFile, rule, boundaries, node => {
        report(node.getStart(sourceFile), messages[rule])
      })
      return
    }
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
        report(finding.position, messages[rule])
      }
    }
  }

  private static findings(
    sourceFile: ts.SourceFile,
    rule: StyleRule,
    boundaries: (file: ts.SourceFile) => BoundaryContext,
    report?: (node: ts.Node) => void,
  ): readonly StyleFinding[] {
    const findings: StyleFinding[] = []
    const printer: ts.Printer = ts.createPrinter({ removeComments: true })
    const scope: string[] = []
    const context = boundaries(sourceFile)
    const visit: (node: ts.Node) => void = (node: ts.Node): void => {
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
      if (!report && name.isSome()) {
        scope.push(
          String(node.kind) +
            ':' +
            printer.printNode(ts.EmitHint.Unspecified, name.value, sourceFile),
        )
      }
      const union = rule === StyleRule.Union && ts.isUnionTypeNode(node)
      if (union && !report) {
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
          ? (union && !!report) || StaticRules.isUnionProjection(node)
          : rule === StyleRule.Runtime
            ? context.isRuntimeReflection(node)
            : rule === StyleRule.Catch
              ? ts.isCatchClause(node) && StaticRules.violatesCatch(node)
              : node.kind === ts.SyntaxKind.UnknownKeyword &&
                !StaticRules.isRejectionBinding(node) &&
                !context.externalInputs.some(
                  (range): boolean => node.pos >= range.start && node.end <= range.end,
                )
      ) {
        if (report) report(node)
        else findings.push({
          identity: JSON.stringify([
            scope,
            StaticRules.parentKind(node),
            printer.printNode(ts.EmitHint.Unspecified, node, sourceFile),
          ]),
          position: node.getStart(sourceFile),
        })
      }
      ts.forEachChild(node, visit)
      if (!report && name.isSome()) scope.pop()
    }
    visit(sourceFile)
    return findings
  }

  private static parentKind(node: ts.Node): ts.SyntaxKind | null {
    if (node.parent === undefined) return null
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
      callback.parameters[0] !== parameter
    )
      return false
    return (
      (call.expression.name.text === 'catch' && call.arguments[0] === callback) ||
      (call.expression.name.text === 'then' && call.arguments[1] === callback)
    )
  }

  private static violatesCatch(clause: ts.CatchClause): boolean {
    const binding: Option<ts.VariableDeclaration> = Option.fromUndefined(
      clause.variableDeclaration,
    )
    if (binding.isNone()) return false
    const { name, type }: ts.VariableDeclaration = binding.value
    if (!ts.isIdentifier(name) || type?.kind !== ts.SyntaxKind.UnknownKeyword) return true
    const branches: readonly ts.IfStatement[] = clause.block.statements.filter(ts.isIfStatement)
    if (branches.length === 0) return false
    if (branches.length !== 1 || clause.block.statements.length !== 1) return true
    let current = branches[0]
    if (!current) return false
    for (;;) {
      if (!StaticRules.matchesException(current.expression, name.text)) return true
      const otherwise: Option<ts.Statement> = Option.fromUndefined(current.elseStatement)
      if (otherwise.isNone()) return true
      if (ts.isIfStatement(otherwise.value)) {
        current = otherwise.value
      } else {
        if (!ts.isBlock(otherwise.value) || otherwise.value.statements.length !== 1) return true
        const rethrow = otherwise.value.statements[0]
        return (
          !rethrow ||
          !ts.isThrowStatement(rethrow) ||
          !ts.isIdentifier(rethrow.expression) ||
          rethrow.expression.text !== name.text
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
