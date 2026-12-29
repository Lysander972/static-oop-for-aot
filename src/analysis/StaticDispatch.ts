import ts from 'typescript'
import { isThrows } from './TypeInformation.js'
import { Expression } from './Expression.js'
import { MethodWrites } from './MethodWrites.js'

/** Shared by the ESLint preset and emitters that depend on stable class layouts. */
export const pluginNamespace = 'static-oop'

export class StaticDispatch {
  private constructor() {}

  public static readonly rule = pluginNamespace + '/no-reflection'
  public static readonly message =
    '禁止动态基类、除 @throws 外的装饰器、原型反射、自定义 instanceof、替换方法、丢失接收者和追加实例字段。使用方法签名、显式绑定或声明字段。'

  private static readonly prototypeOperations = new Set([
    'create',
    'getPrototypeOf',
    'setPrototypeOf',
    'defineProperty',
    'defineProperties',
  ])

  public static violates(node: ts.Node, checker: () => ts.TypeChecker): boolean {
    if (ts.isDecorator(node))
      return !isThrows(node, local => checker().getSymbolAtLocation(local)?.declarations?.[0])
    if (ts.isClassExpression(node)) return true
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        ['bind','call','apply'].includes(node.expression.name.text) &&
        StaticDispatch.invalidReceiver(node, node.expression.expression, checker())) return true
    if (MethodWrites.violates(node, checker)) return true
    if (ts.isIdentifier(node) && (node.text === 'Reflect' || node.text === 'Proxy')) {
      if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
        return (
          ts.isIdentifier(node.parent.expression) && node.parent.expression.text === 'globalThis'
        )
      const declaration = checker().getSymbolAtLocation(node)?.valueDeclaration
      return !declaration || declaration.getSourceFile().isDeclarationFile
    }
    if (
      ts.isHeritageClause(node) &&
      node.token === ts.SyntaxKind.ExtendsKeyword &&
      ts.isClassLike(node.parent)
    ) {
      return node.types.some((base) => !StaticDispatch.fixedBase(base.expression, checker()))
    }
    if (ts.isPropertyAccessExpression(node))
      return StaticDispatch.member(node.name.text, node.expression, checker) ||
        StaticDispatch.detached(node, checker)
    if (ts.isElementAccessExpression(node)) {
      const key = Expression.memberExpression(node.argumentExpression)
      if (ts.isStringLiteralLike(key))
        return StaticDispatch.member(key.text, node.expression, checker) ||
          StaticDispatch.detached(node, checker)
      if (ts.isNumericLiteral(key)) return false
      const type = checker().getTypeAtLocation(node.expression)
      return (
        type.getConstructSignatures().length > 0 ||
        ['ObjectConstructor', 'SymbolConstructor', 'Reflect'].includes(type.getSymbol()?.name ?? '')
      )
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const key = node.propertyName ?? node.name
      const binding = node.parent.parent
      if (ts.isVariableDeclaration(binding) && binding.initializer &&
          (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) &&
          StaticDispatch.memberNeedsReceiver(binding.initializer, key.text, checker())) return true
      if (ts.isComputedPropertyName(key)) return true
      if (ts.isIdentifier(key) || ts.isStringLiteralLike(key))
        return StaticDispatch.member(
          key.text,
          ts.isVariableDeclaration(binding) && binding.initializer
            ? binding.initializer
            : node.parent,
          checker,
        )
    }
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      const key = node.name
      const assignment = node.parent.parent
      const destructured = ts.isBinaryExpression(assignment) && assignment.left === node.parent
      if (destructured && ts.isComputedPropertyName(key)) return true
      if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) {
        if (key.text === '__proto__') return true
        if (destructured) return StaticDispatch.member(key.text, assignment.right, checker)
      }
    }
    return false
  }

  private static invalidReceiver(call: ts.CallExpression, input: ts.Expression, checker: ts.TypeChecker): boolean {
    const member = Expression.constant(input, checker)
    if (!ts.isPropertyAccessExpression(member) && !ts.isElementAccessExpression(member)) return false
    const key = ts.isPropertyAccessExpression(member) ? member.name : member.argumentExpression
    if (!ts.isIdentifier(key) && !ts.isStringLiteralLike(key)) return false
    const fn = checker.getTypeAtLocation(member).getNonNullableType()
    if (!fn.getCallSignatures().length ||
        !StaticDispatch.memberNeedsReceiver(member.expression, key.text, checker)) return false
    const supplied = call.arguments[0]
    if (!supplied) return true
    const signature = fn.getCallSignatures()[0]
    const method = signature?.declaration
    const contract = signature?.thisParameter ? checker.getTypeOfSymbolAtLocation(signature.thisParameter, member) :
      method && ts.isMethodDeclaration(method) && ts.isClassLike(method.parent) &&
      !(ts.getCombinedModifierFlags(method) & ts.ModifierFlags.Static) && method.parent.name
        ? checker.getTypeAtLocation(method.parent.name) : checker.getTypeAtLocation(member.expression)
    return !checker.isTypeAssignableTo(checker.getTypeAtLocation(supplied), contract)
  }

  private static detached(node: ts.PropertyAccessExpression | ts.ElementAccessExpression, checker: () => ts.TypeChecker): boolean {
    let use: ts.Expression = node
    while (ts.isParenthesizedExpression(use.parent) || ts.isNonNullExpression(use.parent) ||
        ts.isSatisfiesExpression(use.parent)) use = use.parent
    const parent = use.parent
    if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === use)
      return false
    const pattern = ts.isPropertyAssignment(parent) ? parent.parent : parent
    if ((ts.isArrayLiteralExpression(pattern) || ts.isObjectLiteralExpression(pattern)) &&
        ts.isBinaryExpression(pattern.parent) && pattern.parent.left === pattern) return false
    if ((ts.isCallExpression(parent) && parent.expression === use) ||
        (ts.isTaggedTemplateExpression(parent) && parent.tag === use) ||
        ts.isPropertyAccessExpression(parent) || ts.isTypeOfExpression(parent) ||
        ts.isDeleteExpression(parent) ||
        (ts.isBinaryExpression(parent) && (parent.left === use ||
          parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken))) return false
    const key = ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression
    if (ts.isIdentifier(key) || ts.isStringLiteralLike(key))
      return StaticDispatch.memberNeedsReceiver(node.expression, key.text, checker())
    return false
  }

  private static memberNeedsReceiver(receiver: ts.Expression, key: string, checker: ts.TypeChecker): boolean {
    const original = Expression.constant(receiver, checker)
    const owner = Expression.constraint(checker.getTypeAtLocation(original), checker)
    if (StaticDispatch.needsReceiver(owner, key)) return true
    const symbol = owner.getProperty(key)
    if (!symbol || !symbol.declarations?.some(ts.isPropertySignature)) return false
    const callback = checker.getTypeOfSymbolAtLocation(symbol, original).getNonNullableType()
    return callback.getCallSignatures().some(signature => {
      const self = signature.thisParameter
      return !self || !(checker.getTypeOfSymbolAtLocation(self, original).flags & ts.TypeFlags.Void)
    })
  }

  private static needsReceiver(owner: ts.Type, key: string): boolean {
    const symbol = owner.getProperty(key)
    for (const method of symbol?.declarations ?? []) {
      if (!ts.isMethodDeclaration(method) && !ts.isMethodSignature(method)) continue
      const receiver = method.parameters[0]
      if (receiver && ts.isIdentifier(receiver.name) && receiver.name.text === 'this')
        return receiver.type?.kind !== ts.SyntaxKind.VoidKeyword
      // Constructor interfaces describe static APIs as method signatures.
      if (ts.isMethodSignature(method)) return owner.getConstructSignatures().length === 0
      if (ts.isClassLike(method.parent) &&
          !(ts.getCombinedModifierFlags(method) & ts.ModifierFlags.Static)) return true
      if (!method.body) continue
      const uses = (node: ts.Node): true | undefined => {
        if (node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword) return true
        if (ts.isClassLike(node) || (ts.isFunctionLike(node) && !ts.isArrowFunction(node))) return
        return ts.forEachChild(node, uses)
      }
      return uses(method.body) === true || method.parameters.some(parameter => uses(parameter))
    }
    return false
  }

  private static member(name: string, receiver: ts.Node, checker: () => ts.TypeChecker): boolean {
    if (
      [
        '__proto__',
        '__defineGetter__',
        '__defineSetter__',
        '__lookupGetter__',
        '__lookupSetter__',
      ].includes(name)
    )
      return true
    if (
      name !== 'prototype' &&
      name !== 'hasInstance' &&
      !StaticDispatch.prototypeOperations.has(name)
    )
      return false
    const owner = ts.isExpression(receiver) ? Expression.memberExpression(receiver) : receiver
    const type = checker().getTypeAtLocation(owner)
    if (name === 'prototype')
      return (
        type.getConstructSignatures().length > 0 ||
        type.getCallSignatures().length > 0 ||
        type.getSymbol()?.name === 'Function' ||
        (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0
      )
    const global = ts.isIdentifier(owner)
      ? owner.text
      : ts.isPropertyAccessExpression(owner) &&
          ts.isIdentifier(owner.expression) &&
          owner.expression.text === 'globalThis'
        ? owner.name.text
        : ''
    const symbol = type.getSymbol()?.name
    if (name === 'hasInstance') return global === 'Symbol' || symbol === 'SymbolConstructor'
    return (
      global === 'Object' ||
      global === 'Reflect' ||
      symbol === 'ObjectConstructor' ||
      symbol === 'Reflect'
    )
  }

  private static fixedBase(expression: ts.Expression, checker: ts.TypeChecker): boolean {
    const base = Expression.memberExpression(expression)
    if (!ts.isIdentifier(base) && !ts.isPropertyAccessExpression(base)) return false
    let symbol = checker.getSymbolAtLocation(base)
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
    const declaration = symbol?.valueDeclaration
    // Syntax-only linting cannot resolve imported classes.
    return (
      !declaration ||
      ts.isClassDeclaration(declaration) ||
      declaration.getSourceFile().isDeclarationFile
    )
  }
}
