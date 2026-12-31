import { Option } from '@bloodyowl/boxed'
import ts from 'typescript'
import { Expression } from '../analysis/Expression.js'

export class ReadConvergence {
  private constructor() {}

  public static check(
    program: ts.Program,
    source: ts.SourceFile,
    report: (position: number, message: string) => void,
  ): void {
    const checker: ts.TypeChecker = program.getTypeChecker()
    const visit = (node: ts.Node): void => {
      if (ReadConvergence.looseRead(node, checker))
        report(
          node.getStart(source),
          '可空推断必须立即装箱为 Option、按已证明的存在收窄，或交给返回确定值的失败读取。',
        )
      ts.forEachChild(node, visit)
    }
    visit(source)
  }

  private static looseRead(node: ts.Node, checker: ts.TypeChecker): boolean {
    if (ts.isBindingElement(node) && ts.isArrayBindingPattern(node.parent)) {
      if (Option.fromUndefined(node.dotDotDotToken).isSome()) return false
      if (Option.fromUndefined(node.initializer).isSome()) return false
      return ReadConvergence.nullable(checker.getTypeAtLocation(node))
    }
    if (ts.isOmittedExpression(node) || ts.isSpreadElement(node)) return false
    if (!ts.isExpression(node) || ts.isParenthesizedExpression(node)) return false
    if (!ReadConvergence.valueRead(node)) return false
    if (ReadConvergence.literalAbsence(node)) return false
    if (!ReadConvergence.consumed(node)) return false
    if (!ReadConvergence.unconverged(node, checker)) return false
    if (ReadConvergence.passthrough(node, checker)) return false
    return !ReadConvergence.nestedLoose(node, checker)
  }

  private static unconverged(node: ts.Expression, checker: ts.TypeChecker): boolean {
    if (!ReadConvergence.nullable(checker.getTypeAtLocation(node))) return false
    return !ReadConvergence.boxed(node, checker)
  }

  private static boxed(node: ts.Expression, checker: ts.TypeChecker): boolean {
    let current: ts.Node = node
    while (ts.isParenthesizedExpression(current.parent)) current = current.parent
    const parent: ts.Node = current.parent
    if (!ts.isCallExpression(parent)) return false
    if (!parent.arguments.some((argument: ts.Expression): boolean => argument === current))
      return false
    if (!ts.isPropertyAccessExpression(parent.expression)) return false
    const name: string = parent.expression.name.text
    if (name !== 'fromUndefined' && name !== 'fromNullable') return false
    return Expression.boxedName(parent, checker).isSome()
  }

  private static passthrough(node: ts.Expression, checker: ts.TypeChecker): boolean {
    if (ts.isConditionalExpression(node))
      return (
        ReadConvergence.nullableOrigin(node.whenTrue, checker) ||
        ReadConvergence.nullableOrigin(node.whenFalse, checker)
      )
    if (!ts.isBinaryExpression(node)) return false
    const op: ts.SyntaxKind = node.operatorToken.kind
    if (
      op !== ts.SyntaxKind.QuestionQuestionToken &&
      op !== ts.SyntaxKind.BarBarToken &&
      op !== ts.SyntaxKind.AmpersandAmpersandToken
    )
      return false
    return (
      ReadConvergence.nullableOrigin(node.left, checker) ||
      ReadConvergence.nullableOrigin(node.right, checker)
    )
  }

  private static nullableOrigin(node: ts.Expression, checker: ts.TypeChecker): boolean {
    if (ReadConvergence.literalAbsence(node)) return false
    if (ts.isParenthesizedExpression(node))
      return ReadConvergence.nullableOrigin(node.expression, checker)
    return ReadConvergence.nullable(checker.getTypeAtLocation(node))
  }

  private static nestedLoose(node: ts.Expression, checker: ts.TypeChecker): boolean {
    let found: boolean = false
    const visit = (child: ts.Node): void => {
      if (found) return
      if (ts.isExpression(child) && ReadConvergence.looseRead(child, checker)) {
        found = true
        return
      }
      ts.forEachChild(child, visit)
    }
    ts.forEachChild(node, visit)
    return found
  }

  private static consumed(node: ts.Expression): boolean {
    let current: ts.Node = node
    while (ts.isParenthesizedExpression(current.parent)) current = current.parent
    const parent: ts.Node = current.parent
    if (ts.isExpressionStatement(parent)) return false
    return !(
      ts.isBinaryExpression(parent) &&
      parent.left === current &&
      parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
  }

  private static valueRead(node: ts.Expression): boolean {
    if (ts.isPartOfTypeNode(node) || ts.isPrivateIdentifier(node)) return false
    if (!ts.isIdentifier(node)) return true
    const parent: ts.Node = node.parent
    if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) return true
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false
    if (ts.isQualifiedName(parent) && parent.right === node) return false
    if (ts.isPropertyAssignment(parent) && parent.name === node) return false
    if (ts.isBindingElement(parent))
      return !(
        parent.name === node ||
        Option.fromUndefined(parent.propertyName).mapOr(
          false,
          (property: ts.PropertyName): boolean => property === node,
        )
      )
    if (
      ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isEnumMember(parent) ||
      ts.isModuleDeclaration(parent) ||
      ts.isImportEqualsDeclaration(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeParameterDeclaration(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isExportSpecifier(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isMethodSignature(parent)
    )
      return !Option.fromUndefined(parent.name).mapOr(
        false,
        (name: ts.DeclarationName): boolean => name === node,
      )
    if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent))
      return !Option.fromUndefined(parent.propertyName).mapOr(
        false,
        (property: ts.ModuleExportName): boolean => property === node,
      )
    if (ts.isLabeledStatement(parent) && parent.label === node) return false
    if (ts.isBreakStatement(parent) || ts.isContinueStatement(parent))
      return !Option.fromUndefined(parent.label).mapOr(
        false,
        (label: ts.Identifier): boolean => label === node,
      )
    return true
  }

  private static literalAbsence(node: ts.Expression): boolean {
    if (node.kind === ts.SyntaxKind.NullKeyword) return true
    if (ts.isIdentifier(node) && node.text === 'undefined') return true
    return ts.isVoidExpression(node)
  }

  private static nullable(type: ts.Type): boolean {
    return (type.isUnion() ? type.types : [type]).some(
      (part: ts.Type): boolean =>
        (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) !== 0,
    )
  }
}
