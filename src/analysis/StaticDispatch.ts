import { Option } from '@bloodyowl/boxed'
import ts from 'typescript'
import { TypeInformation } from './TypeInformation.js'
import { Expression } from './Expression.js'
import { MethodWrites } from './MethodWrites.js'

/** Shared by the ESLint preset and emitters that depend on stable class layouts. */

export class StaticDispatch {
  private constructor() {}

  public static readonly pluginNamespace: string = 'static-oop'
  public static readonly rule: string = StaticDispatch.pluginNamespace + '/no-reflection'
  public static readonly message: string =
    '禁止动态基类、除 @throws 外的装饰器、原型反射、自定义 instanceof、替换方法、丢失接收者和追加实例字段。使用方法签名、显式绑定或声明字段。'

  private static readonly prototypeOperations: Set<string> = new Set([
    'create',
    'getPrototypeOf',
    'setPrototypeOf',
    'defineProperty',
    'defineProperties',
  ])

  /** @fallback Anonymous types do not identify built-in constructors.
   * @fallback A shorthand binding uses its own name. */
  public static violates(node: ts.Node, checker: () => ts.TypeChecker): boolean {
    if (ts.isDecorator(node))
      return !TypeInformation.isThrows(
        node,
        (local: ts.Identifier): Option<ts.Node> => Expression.throwsLocal(local, checker()),
      )
    if (ts.isClassExpression(node)) return true
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ['bind', 'call', 'apply'].includes(node.expression.name.text) &&
      StaticDispatch.invalidReceiver(node, node.expression.expression, checker())
    )
      return true
    if (MethodWrites.violates(node, checker)) return true
    if (ts.isIdentifier(node) && (node.text === 'Reflect' || node.text === 'Proxy')) {
      if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
        return (
          ts.isIdentifier(node.parent.expression) && node.parent.expression.text === 'globalThis'
        )
      const declaration: Option<ts.Declaration> = Expression.declaration(node, checker())
      return declaration.isNone() || declaration.value.getSourceFile().isDeclarationFile
    }
    if (
      ts.isHeritageClause(node) &&
      node.token === ts.SyntaxKind.ExtendsKeyword &&
      ts.isClassLike(node.parent)
    ) {
      return node.types.some(
        (base: ts.ExpressionWithTypeArguments): boolean =>
          !StaticDispatch.fixedBase(base.expression, checker()),
      )
    }
    if (ts.isPropertyAccessExpression(node))
      return (
        StaticDispatch.member(node.name.text, node.expression, checker) ||
        StaticDispatch.detached(node, checker)
      )
    if (ts.isElementAccessExpression(node)) {
      const key: ts.Expression = Expression.memberExpression(node.argumentExpression)
      if (ts.isStringLiteralLike(key))
        return (
          StaticDispatch.member(key.text, node.expression, checker) ||
          StaticDispatch.detached(node, checker)
        )
      if (ts.isNumericLiteral(key)) return false
      const type: ts.Type = checker().getTypeAtLocation(node.expression)
      return (
        type.getConstructSignatures().length > 0 ||
        ['ObjectConstructor', 'SymbolConstructor', 'Reflect'].includes(
          Expression.typeSymbol(type).mapOr('', (symbol: ts.Symbol): string => symbol.name),
        )
      )
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const key: ts.Node = Option.fromUndefined<ts.Node>(node.propertyName).getOr(node.name)
      const binding: ts.Node = node.parent.parent
      const initial: Option<ts.Expression> = ts.isVariableDeclaration(binding)
        ? Option.fromUndefined(binding.initializer)
        : Option.None()
      if (
        initial.isSome() &&
        (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) &&
        StaticDispatch.memberNeedsReceiver(initial.value, key.text, checker())
      )
        return true
      if (ts.isComputedPropertyName(key)) return true
      if (ts.isIdentifier(key) || ts.isStringLiteralLike(key))
        return StaticDispatch.member(
          key.text,
          initial.isSome() ? initial.value : node.parent,
          checker,
        )
    }
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      const key: ts.PropertyName = node.name
      const assignment: ts.Node = node.parent.parent
      const destructured: boolean =
        ts.isBinaryExpression(assignment) && assignment.left === node.parent
      if (destructured && ts.isComputedPropertyName(key)) return true
      if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) {
        if (key.text === '__proto__') return true
        if (destructured && ts.isBinaryExpression(assignment))
          return StaticDispatch.member(key.text, assignment.right, checker)
      }
    }
    return false
  }

  private static invalidReceiver(
    call: ts.CallExpression,
    input: ts.Expression,
    checker: ts.TypeChecker,
  ): boolean {
    const member: ts.Expression = Expression.constant(input, checker)
    if (!ts.isPropertyAccessExpression(member) && !ts.isElementAccessExpression(member))
      return false
    const key: ts.Expression = ts.isPropertyAccessExpression(member)
      ? member.name
      : member.argumentExpression
    if (!ts.isIdentifier(key) && !ts.isStringLiteralLike(key)) return false
    const fn: ts.Type = checker.getTypeAtLocation(member).getNonNullableType()
    if (
      fn.getCallSignatures().length === 0 ||
      !StaticDispatch.memberNeedsReceiver(member.expression, key.text, checker)
    )
      return false
    const supplied: Option<ts.Expression> = Expression.item(call.arguments, 0)
    if (supplied.isNone()) return true
    const signature: Option<ts.Signature> = Expression.item(fn.getCallSignatures(), 0)
    const method: Option<ts.Node> = signature.flatMap(
      (item: ts.Signature): Option<ts.Node> => Option.fromUndefined(item.declaration),
    )
    const self: Option<ts.Symbol> = signature.flatMap(
      (item: ts.Signature): Option<ts.Symbol> => Option.fromUndefined(item.thisParameter),
    )
    let contract: ts.Type = checker.getTypeAtLocation(member.expression)
    if (self.isSome()) contract = checker.getTypeOfSymbolAtLocation(self.value, member)
    else if (
      method.isSome() &&
      ts.isMethodDeclaration(method.value) &&
      ts.isClassLike(method.value.parent) &&
      (ts.getCombinedModifierFlags(method.value) & ts.ModifierFlags.Static) === 0
    ) {
      const name: Option<ts.Identifier> = Option.fromUndefined(method.value.parent.name)
      if (name.isSome()) contract = checker.getTypeAtLocation(name.value)
    }
    return !checker.isTypeAssignableTo(checker.getTypeAtLocation(supplied.value), contract)
  }

  private static detached(node: ts.AccessExpression, checker: () => ts.TypeChecker): boolean {
    let use: ts.Expression = node
    while (
      ts.isParenthesizedExpression(use.parent) ||
      ts.isNonNullExpression(use.parent) ||
      ts.isSatisfiesExpression(use.parent)
    )
      use = use.parent
    const parent: ts.Node = use.parent
    if ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === use)
      return false
    const pattern: ts.Node = ts.isPropertyAssignment(parent) ? parent.parent : parent
    if (
      (ts.isArrayLiteralExpression(pattern) || ts.isObjectLiteralExpression(pattern)) &&
      ts.isBinaryExpression(pattern.parent) &&
      pattern.parent.left === pattern
    )
      return false
    if (
      (ts.isCallExpression(parent) && parent.expression === use) ||
      (ts.isTaggedTemplateExpression(parent) && parent.tag === use) ||
      ts.isPropertyAccessExpression(parent) ||
      ts.isTypeOfExpression(parent) ||
      ts.isDeleteExpression(parent) ||
      (ts.isBinaryExpression(parent) &&
        (parent.left === use || parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken))
    )
      return false
    const key: ts.Expression = ts.isPropertyAccessExpression(node)
      ? node.name
      : node.argumentExpression
    if (ts.isIdentifier(key) || ts.isStringLiteralLike(key))
      return StaticDispatch.memberNeedsReceiver(node.expression, key.text, checker())
    return false
  }

  private static memberNeedsReceiver(
    receiver: ts.Expression,
    key: string,
    checker: ts.TypeChecker,
  ): boolean {
    const original: ts.Expression = Expression.constant(receiver, checker)
    const owner: ts.Type = Expression.constraint(checker.getTypeAtLocation(original), checker)
    if (StaticDispatch.needsReceiver(owner, key)) return true
    const symbol: Option<ts.Symbol> = Expression.property(owner, key)
    if (
      symbol.isNone() ||
      !Expression.declarations(symbol.value).mapOr(
        false,
        (declarations: readonly ts.Declaration[]): boolean =>
          declarations.some(ts.isPropertySignature),
      )
    )
      return false
    const callback: ts.Type = checker
      .getTypeOfSymbolAtLocation(symbol.value, original)
      .getNonNullableType()
    return callback.getCallSignatures().some((signature: ts.Signature): boolean => {
      const self: Option<ts.Symbol> = Option.fromUndefined(signature.thisParameter)
      return (
        self.isNone() ||
        !((checker.getTypeOfSymbolAtLocation(self.value, original).flags & ts.TypeFlags.Void) !== 0)
      )
    })
  }

  /** @fallback An unresolved property has no methods to inspect. */
  private static needsReceiver(owner: ts.Type, key: string): boolean {
    const symbol: Option<ts.Symbol> = Expression.property(owner, key)
    for (const method of symbol.flatMap(Expression.declarations).getOr([])) {
      if (!ts.isMethodDeclaration(method) && !ts.isMethodSignature(method)) continue
      const receiver: Option<ts.ParameterDeclaration> = Expression.item(method.parameters, 0)
      if (
        receiver.isSome() &&
        ts.isIdentifier(receiver.value.name) &&
        receiver.value.name.text === 'this'
      )
        return !Option.fromUndefined(receiver.value.type).mapOr(
          false,
          (annotation: ts.TypeNode): boolean => annotation.kind === ts.SyntaxKind.VoidKeyword,
        )
      // Constructor interfaces describe static APIs as method signatures.
      if (ts.isMethodSignature(method)) return owner.getConstructSignatures().length === 0
      if (
        ts.isClassLike(method.parent) &&
        !((ts.getCombinedModifierFlags(method) & ts.ModifierFlags.Static) !== 0)
      )
        return true
      const body: Option<ts.ConciseBody> = Option.fromUndefined(method.body)
      if (body.isNone()) continue
      const uses = (node: ts.Node): boolean => {
        if (node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword)
          return true
        if (ts.isClassLike(node) || (ts.isFunctionLike(node) && !ts.isArrowFunction(node)))
          return false
        return Option.fromUndefined(
          ts.forEachChild(node, (child: ts.Node): boolean => uses(child)),
        ).getOr(false)
      }
      return (
        uses(body.value) ||
        method.parameters.some((parameter: ts.ParameterDeclaration): boolean => uses(parameter))
      )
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
    const owner: ts.Node = ts.isExpression(receiver)
      ? Expression.memberExpression(receiver)
      : receiver
    const type: ts.Type = checker().getTypeAtLocation(owner)
    if (name === 'prototype')
      return (
        type.getConstructSignatures().length > 0 ||
        type.getCallSignatures().length > 0 ||
        Expression.typeSymbol(type).mapOr(
          false,
          (symbol: ts.Symbol): boolean => symbol.name === 'Function',
        ) ||
        (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0
      )
    const global: string = ts.isIdentifier(owner)
      ? owner.text
      : ts.isPropertyAccessExpression(owner) &&
          ts.isIdentifier(owner.expression) &&
          owner.expression.text === 'globalThis'
        ? owner.name.text
        : ''
    const symbol: Option<string> = Expression.typeSymbol(type).map(
      (item: ts.Symbol): string => item.name,
    )
    if (name === 'hasInstance')
      return (
        global === 'Symbol' ||
        symbol.mapOr(false, (item: string): boolean => item === 'SymbolConstructor')
      )
    return (
      global === 'Object' ||
      global === 'Reflect' ||
      symbol.mapOr(false, (item: string): boolean => item === 'ObjectConstructor') ||
      symbol.mapOr(false, (item: string): boolean => item === 'Reflect')
    )
  }

  private static fixedBase(expression: ts.Expression, checker: ts.TypeChecker): boolean {
    const base: ts.Expression = Expression.memberExpression(expression)
    if (!ts.isIdentifier(base) && !ts.isPropertyAccessExpression(base)) return false
    const found: Option<ts.Symbol> = Expression.symbol(base, checker)
    if (found.isNone()) return true
    const symbol: ts.Symbol =
      (found.value.flags & ts.SymbolFlags.Alias) !== 0
        ? checker.getAliasedSymbol(found.value)
        : found.value
    const declaration: Option<ts.Declaration> = Option.fromUndefined(symbol.valueDeclaration)
    // Syntax-only linting cannot resolve imported classes.
    return (
      declaration.isNone() ||
      ts.isClassDeclaration(declaration.value) ||
      declaration.value.getSourceFile().isDeclarationFile
    )
  }
}
