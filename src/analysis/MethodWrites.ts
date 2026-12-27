import ts from 'typescript'
import { Expression } from './Expression.js'

/** Distinguish method declarations from writable data, including function-valued fields. */
export class MethodWrites {
  private constructor() {}

  public static violates(node: ts.Node, checker: () => ts.TypeChecker): boolean {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      return MethodWrites.target(node.left, checker)
    if (ts.isDeleteExpression(node)) return MethodWrites.target(node.expression, checker)
    if (
      (ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
      ts.isExpression(node.initializer)
    )
      return MethodWrites.target(node.initializer, checker)
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    )
      return MethodWrites.target(node.operand, checker)
    if (ts.isCallExpression(node) && node.arguments.length > 1 && !ts.isDecorator(node.parent))
      return MethodWrites.assign(node, checker())
    return false
  }

  private static target(input: ts.Expression, checker: () => ts.TypeChecker): boolean {
    const node = Expression.memberExpression(input)
    if (ts.isArrayLiteralExpression(node))
      return node.elements.some((item) => MethodWrites.target(item, checker))
    if (ts.isObjectLiteralExpression(node))
      return node.properties.some((item) =>
        ts.isPropertyAssignment(item)
          ? MethodWrites.target(item.initializer, checker)
          : ts.isSpreadAssignment(item) && MethodWrites.target(item.expression, checker),
      )
    if (ts.isSpreadElement(node)) return MethodWrites.target(node.expression, checker)
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false
    const types = checker()
    const receiver = Expression.memberExpression(node.expression)
    // The enclosing prototype reference already carries the reflection diagnostic.
    if (
      ts.isPropertyAccessExpression(receiver) &&
      receiver.name.text === 'prototype' &&
      types.getTypeAtLocation(receiver.expression).getConstructSignatures().length > 0
    )
      return false
    const owner = types.getTypeAtLocation(receiver)
    if (ts.isPropertyAccessExpression(node)) return MethodWrites.method(owner, node.name.text)
    const key = types.getTypeAtLocation(node.argumentExpression)
    return (key.isUnion() ? key.types : [key]).some((part) =>
      part.isStringLiteral() || part.isNumberLiteral()
        ? MethodWrites.method(owner, String(part.value))
        : (part.flags & ts.TypeFlags.StringLike) !== 0 &&
          owner.getProperties().some(MethodWrites.isMethod),
    )
  }

  private static isMethod(this: void, symbol: ts.Symbol): boolean {
    return (
      symbol.declarations?.some(
        (declaration) =>
          ts.isMethodSignature(declaration) ||
          (ts.isMethodDeclaration(declaration) && ts.isClassLike(declaration.parent)),
      ) === true
    )
  }

  private static method(owner: ts.Type, name: string): boolean {
    if (owner.isUnionOrIntersection())
      return owner.types.some((type) => MethodWrites.method(type, name))
    const member = owner.getProperty(name)
    return !!member && MethodWrites.isMethod(member)
  }

  private static assign(node: ts.CallExpression, checker: ts.TypeChecker): boolean {
    const declaration = checker.getResolvedSignature(node)?.declaration
    if (
      !declaration ||
      !ts.isMethodSignature(declaration) ||
      !ts.isIdentifier(declaration.name) ||
      declaration.name.text !== 'assign' ||
      !ts.isInterfaceDeclaration(declaration.parent) ||
      declaration.parent.name.text !== 'ObjectConstructor'
    )
      return false
    const [target, ...sources] = node.arguments
    if (!target) return false
    const owner = checker.getTypeAtLocation(target)
    return sources.some((source) => {
      const type = checker.getTypeAtLocation(source)
      return (type.isUnion() ? type.types : [type]).some(
        (part) =>
          part
            .getProperties()
            .some(
              (key) =>
                !key.declarations?.some(
                  (d) => ts.isMethodDeclaration(d) && ts.isClassLike(d.parent),
                ) && MethodWrites.method(owner, key.name),
            ) ||
          (!!part.getStringIndexType() && owner.getProperties().some(MethodWrites.isMethod)),
      )
    })
  }
}
