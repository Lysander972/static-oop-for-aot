import { Diagnostic } from './Diagnostic.js'
import ts from 'typescript'
import { Option } from '@bloodyowl/boxed'

interface StyleFinding {
  readonly identity: string
  readonly position: number
}

export enum StyleRule {
  Union = 'java-style/no-union',
  Catch = 'java-style/catch-dispatch',
  Unknown = 'java-style/no-internal-unknown',
  Runtime = 'java-style/no-reflection',
}

const messages: Record<StyleRule, string> = {
  [StyleRule.Union]: '禁止新增联合类型或联合投影；可空使用 Option，有限值域直接使用枚举。',
  [StyleRule.Catch]: 'catch 的绑定使用显式 unknown；类型分派使用 if 链并在最终 else 原样重抛。',
  [StyleRule.Unknown]: 'unknown 只允许用于 catch 或已说明理由的外部输入边界。',
  [StyleRule.Runtime]:
    '禁止以计算键、属性存在性或反射绕过静态结构；使用具名成员、显式判别或具名集合。',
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
    boundaries?: (file: ts.SourceFile) => BoundaryContext,
  ): Diagnostic[] {
    if (sourceFile.text === baseline) return []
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
    const violations: Diagnostic[] = []
    for (const finding of StaticRules.findings(sourceFile, rule, boundaries)) {
      const count: Option<number> = Option.fromUndefined(previous.get(finding.identity))
      if (count.isSome() && count.value > 0) {
        previous.set(finding.identity, count.value - 1)
      } else {
        violations.push(new Diagnostic(sourceFile, finding.position, rule, messages[rule]))
      }
    }
    return violations
  }

  private static findings(
    sourceFile: ts.SourceFile,
    rule: StyleRule,
    boundaries: ((file: ts.SourceFile) => BoundaryContext) | undefined,
  ): readonly StyleFinding[] {
    const findings: StyleFinding[] = []
    const printer: ts.Printer = ts.createPrinter({ removeComments: true })
    const scope: string[] = []
    const context = boundaries?.(sourceFile)
    if (rule === StyleRule.Runtime && !context)
      throw new TypeError('Runtime requires a boundary context')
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
          identity: JSON.stringify([scope, node.parent.kind, members]),
          position: node.getStart(sourceFile),
        })
      }
      if (
        rule === StyleRule.Union
          ? StaticRules.isUnionProjection(node)
          : rule === StyleRule.Runtime
            ? context?.isRuntimeReflection(node)
            : rule === StyleRule.Catch
              ? ts.isCatchClause(node) && StaticRules.violatesCatch(node)
              : node.kind === ts.SyntaxKind.UnknownKeyword &&
                !StaticRules.isRejectionBinding(node) &&
                !context?.externalInputs.some(
                  (range): boolean => node.pos >= range.start && node.end <= range.end,
                )
      ) {
        findings.push({
          identity: JSON.stringify([
            scope,
            node.parent.kind,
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
    const value: ts.Expression = StaticRules.memberExpression(expression)
    if (!ts.isBinaryExpression(value)) return false
    const subject: ts.Expression = StaticRules.memberExpression(value.left)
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

  public static memberExpression(this: void, expression: ts.Expression): ts.Expression {
    let value: ts.Expression = expression
    while (
      ts.isParenthesizedExpression(value) ||
      ts.isAsExpression(value) ||
      ts.isTypeAssertionExpression(value) ||
      ts.isNonNullExpression(value) ||
      ts.isSatisfiesExpression(value)
    )
      value = value.expression
    return value
  }
}
