import { Option } from '@bloodyowl/boxed'
import ts from 'typescript'
import {
  isFunctionLikeDeclaration,
  isPropertyReadonlyInType,
  isTypeReference,
  unionConstituents,
} from 'ts-api-utils'
import { Expression } from './Expression.js'
import { FlowConditions, type FlowFact, type Guard } from './FlowConditions.js'
import { StoredOperations } from './StoredOperations.js'
interface TypePairs extends Map<ts.Type, Set<ts.Type>> {}
interface VisitedNodes extends Set<ts.Node> {}
interface WriteSource {
  readonly site: ts.Expression
  readonly type: ts.Type
}
interface Invocation {
  readonly callee: ts.Expression
  readonly args: readonly ts.Expression[]
  readonly spread: ts.VariableDeclaration['initializer']
}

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
    if (
      ts.isCallExpression(node) &&
      (node.arguments.length > 0 ||
        ts.isCallExpression(node.expression) ||
        ts.isIdentifier(node.expression)) &&
      !ts.isDecorator(node.parent) &&
      MethodWrites.assign(node, checker())
    )
      return true
    return (
      ts.isExpression(node) &&
      MethodWrites.isValue(node) &&
      MethodWrites.writableView(node, checker())
    )
  }

  private static isValue(node: ts.Expression): boolean {
    const parent: ts.Node = node.parent
    if (
      ts.isVariableDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isPropertyAssignment(parent)
    )
      return parent.initializer === node
    if (ts.isBinaryExpression(parent))
      return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right === node
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent))
      return parent.expression !== node && !ts.isDecorator(parent.parent)
    return (
      ts.isReturnStatement(parent) ||
      ts.isShorthandPropertyAssignment(parent) ||
      ts.isArrayLiteralExpression(parent) ||
      (ts.isArrowFunction(parent) && parent.body === node)
    )
  }

  // Check where a method loses its identity. Later writes see only the field type.
  private static writableView(node: ts.Expression, checker: ts.TypeChecker): boolean {
    const context: Option<ts.Type> = Option.fromUndefined(checker.getContextualType(node))
    if (context.isNone()) return false
    const target: ts.Type = Expression.constraint(context.value, checker)
    if (!((target.flags & (ts.TypeFlags.Object | ts.TypeFlags.UnionOrIntersection)) !== 0))
      return false
    const source: ts.Type = checker.getTypeAtLocation(node)
    const value: ts.Expression = Expression.constant(node, checker)
    const seen: Map<ts.Type, Set<ts.Type>> = new Map<ts.Type, Set<ts.Type>>()
    return (
      MethodWrites.exposes(source, target, checker, node, seen) ||
      (value !== node &&
        MethodWrites.exposes(checker.getTypeAtLocation(value), target, checker, node, seen))
    )
  }

  private static protectedMember(
    owner: ts.Type,
    field: ts.Symbol,
    checker: ts.TypeChecker,
    site: ts.Node,
  ): boolean {
    return (
      MethodWrites.isMethod(field) ||
      (field.declarations?.some(
        (d: ts.Declaration): boolean =>
          ts.isPropertySignature(d) ||
          ts.isPropertyDeclaration(d) ||
          ts.isParameter(d) ||
          ts.isGetAccessorDeclaration(d),
      ) === true &&
        checker.getTypeOfSymbolAtLocation(field, site).getNonNullableType().getCallSignatures()
          .length > 0 &&
        isPropertyReadonlyInType(owner, field.escapedName, checker))
    )
  }

  /** @fallback Start a visited set for the first comparison of this type. */
  private static exposes(
    source: ts.Type,
    target: ts.Type,
    checker: ts.TypeChecker,
    site: ts.Expression,
    visited: TypePairs,
  ): boolean {
    for (const value of unionConstituents(Expression.constraint(source, checker))) {
      for (const type of unionConstituents(Expression.constraint(target, checker))) {
        if (
          value === type ||
          !((type.flags & ts.TypeFlags.Object) !== 0) ||
          !((value.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0) ||
          !checker.isTypeAssignableTo(value, type)
        )
          continue
        const seen: Set<ts.Type> = visited.get(value) ?? new Set<ts.Type>()
        if (seen.has(type)) continue
        seen.add(type)
        visited.set(value, seen)
        const exposes = (from: ts.Type, to: ts.Type): boolean =>
          MethodWrites.exposes(from, to, checker, site, visited)
        for (const kind of [ts.IndexKind.Number, ts.IndexKind.String]) {
          const from: Option<ts.Type> = Option.fromUndefined(
            checker.getIndexTypeOfType(value, kind),
          )
          const to: Option<ts.Type> = Option.fromUndefined(checker.getIndexTypeOfType(type, kind))
          if (from.isSome() && to.isSome() && exposes(from.value, to.value)) return true
        }
        for (const kind of [ts.SignatureKind.Call, ts.SignatureKind.Construct]) {
          for (const from of checker.getSignaturesOfType(value, kind))
            for (const to of checker.getSignaturesOfType(type, kind)) {
              if (exposes(from.getReturnType(), to.getReturnType())) return true
              // A caller supplies arguments in the opposite direction to the return value.
              for (const [index, param] of from.parameters.entries()) {
                const input: Option<ts.Symbol> = Option.fromUndefined(to.parameters[index])
                if (
                  input.isSome() &&
                  exposes(
                    checker.getTypeOfSymbolAtLocation(input.value, site),
                    checker.getTypeOfSymbolAtLocation(param, site),
                  )
                )
                  return true
              }
            }
        }
        if (
          isTypeReference(value) &&
          isTypeReference(type) &&
          MethodWrites.libraryContainer(value) &&
          MethodWrites.libraryContainer(type)
        ) {
          const left: readonly ts.Type[] = checker.getTypeArguments(value)
          const right: readonly ts.Type[] = checker.getTypeArguments(type)
          if (
            left.some((arg: ts.Type, i: number): boolean => {
              const destination: Option<ts.Type> = Option.fromUndefined(right[i])
              return destination.isSome() && exposes(arg, destination.value)
            })
          )
            return true
        }
        for (const field of type.getProperties()) {
          if (
            field.declarations?.some(
              (d: ts.Declaration): boolean =>
                ts.isPropertyDeclaration(d) ||
                ts.isPropertySignature(d) ||
                ts.isGetAccessorDeclaration(d) ||
                ts.isMethodSignature(d) ||
                ts.isMethodDeclaration(d),
            ) !== true
          )
            continue
          const original: Option<ts.Symbol> = Option.fromUndefined(value.getProperty(field.name))
          if (original.isNone()) continue
          if (
            field.declarations.some(
              (d: ts.Declaration): boolean =>
                ts.isPropertyDeclaration(d) || ts.isPropertySignature(d),
            ) &&
            MethodWrites.protectedMember(value, original.value, checker, site) &&
            !isPropertyReadonlyInType(type, field.escapedName, checker)
          )
            return true
          if (
            original.value !== field &&
            !ts.isObjectLiteralExpression(site) &&
            !field.declarations.some(
              (d: ts.Declaration): boolean =>
                d.getSourceFile().isDeclarationFile &&
                (ts.isMethodDeclaration(d) || ts.isMethodSignature(d)),
            ) &&
            exposes(
              checker.getTypeOfSymbolAtLocation(original.value, site),
              checker.getTypeOfSymbolAtLocation(field, site),
            )
          )
            return true
        }
      }
    }
    return false
  }

  // Declaration-only collections publish their element types through type arguments.
  // Following all their methods recursively instantiates fresh iterator and callback types.
  private static libraryContainer(type: ts.TypeReference): boolean {
    return (
      type.target
        .getSymbol()
        ?.declarations?.some(
          (d: ts.Declaration): boolean => d.getSourceFile().isDeclarationFile,
        ) === true
    )
  }

  private static target(input: ts.Expression, checker: () => ts.TypeChecker): boolean {
    const node: ts.Expression = Expression.memberExpression(input)
    if (ts.isArrayLiteralExpression(node))
      return node.elements.some((item: ts.Expression): boolean =>
        MethodWrites.target(item, checker),
      )
    if (ts.isObjectLiteralExpression(node))
      return node.properties.some((item: ts.ObjectLiteralElementLike): boolean =>
        ts.isPropertyAssignment(item)
          ? MethodWrites.target(item.initializer, checker)
          : ts.isSpreadAssignment(item) && MethodWrites.target(item.expression, checker),
      )
    if (ts.isSpreadElement(node)) return MethodWrites.target(node.expression, checker)
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false
    const types: ts.TypeChecker = checker()
    const receiver: ts.Expression = Expression.memberExpression(node.expression)
    // The enclosing prototype reference already carries the reflection diagnostic.
    if (
      ts.isPropertyAccessExpression(receiver) &&
      receiver.name.text === 'prototype' &&
      types.getTypeAtLocation(receiver.expression).getConstructSignatures().length > 0
    )
      return false
    const owner: ts.Type = types.getTypeAtLocation(receiver)
    if (ts.isPropertyAccessExpression(node)) return MethodWrites.method(owner, node.name.text)
    const key: ts.Type = types.getTypeAtLocation(node.argumentExpression)
    return (key.isUnion() ? key.types : [key]).some((part: ts.Type): boolean =>
      part.isStringLiteral() || part.isNumberLiteral()
        ? MethodWrites.method(owner, String(part.value))
        : (part.flags & ts.TypeFlags.StringLike) !== 0 &&
          owner.getProperties().some(MethodWrites.isMethod),
    )
  }

  private static isMethod(this: void, symbol: ts.Symbol): boolean {
    return (
      symbol.declarations?.some(
        (declaration: ts.Declaration): boolean =>
          ts.isMethodSignature(declaration) ||
          (ts.isMethodDeclaration(declaration) && ts.isClassLike(declaration.parent)),
      ) === true
    )
  }

  private static method(owner: ts.Type, name: string): boolean {
    if (owner.isUnionOrIntersection())
      return owner.types.some((type: ts.Type): boolean => MethodWrites.method(type, name))
    const member: Option<ts.Symbol> = Option.fromUndefined(owner.getProperty(name))
    return member.isSome() && MethodWrites.isMethod(member.value)
  }

  private static assign(node: ts.CallExpression, checker: ts.TypeChecker): boolean {
    const call: Invocation = MethodWrites.invocation(node, checker)
    const direct: boolean = MethodWrites.isAssign(call.callee, checker, new Set())
    const invalid: boolean = direct
      ? MethodWrites.patch(call.args, call.spread, checker)
      : MethodWrites.forwarded(node, node.arguments, checker, new Set()) ||
        MethodWrites.iteratedWrite(node, checker)
    if (!invalid) return false
    const closure: ts.Signature['declaration'] = ts.findAncestor(node, ts.isFunctionLike)
    if (
      typeof closure === 'undefined' ||
      !(ts.isArrowFunction(closure) || ts.isFunctionExpression(closure)) ||
      !ts.isVariableDeclaration(closure.parent)
    )
      return true
    const variable: ts.VariableDeclaration = closure.parent
    const owner: ts.Signature['declaration'] = ts.findAncestor(variable, ts.isFunctionLike)
    if (typeof owner === 'undefined' || !isFunctionLikeDeclaration(owner)) return true
    const body: Option<ts.ConciseBody> = Option.fromUndefined(owner.body)
    if (body.isNone()) return true
    const aliases: Set<ts.Declaration> = new Set<ts.Declaration>([variable])
    const used = (part: ts.Node): ReturnType<typeof ts.forEachChild<true>> => {
      if (part === variable) return
      if (ts.isIdentifier(part)) {
        const local: Option<ts.Declaration> = Option.fromUndefined(
          checker.getSymbolAtLocation(part)?.valueDeclaration,
        )
        if (local.isSome() && aliases.has(local.value)) {
          if (ts.isVariableDeclaration(part.parent) && part.parent.initializer === part) {
            aliases.add(part.parent)
            return
          }
          if (!ts.isVoidExpression(part.parent) && !ts.isTypeOfExpression(part.parent)) return true
        }
      }
      return ts.forEachChild(part, used)
    }
    return used(body.value) === true
  }

  private static iteratedWrite(node: ts.CallExpression, checker: ts.TypeChecker): boolean {
    const access: ts.LeftHandSideExpression = node.expression
    const callback: Option<ts.Expression> = Option.fromUndefined(node.arguments[0])
    if (
      callback.isNone() ||
      !ts.isPropertyAccessExpression(access) ||
      !['forEach', 'map', 'some', 'every', 'filter', 'find'].includes(access.name.text)
    )
      return false
    const fn: ts.Expression = Expression.constant(callback.value, checker)
    if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return false
    const parameter: Option<ts.ParameterDeclaration> = Option.fromUndefined(fn.parameters[0])
    if (parameter.isNone()) return false
    const visit = (part: ts.Node): ReturnType<typeof ts.forEachChild<true>> => {
      if (ts.isFunctionLike(part)) return
      if (
        ts.isCallExpression(part) &&
        checker.getSymbolAtLocation(part.expression)?.valueDeclaration === parameter.value
      ) {
        for (const element of Option.fromUndefined(
          StoredOperations.read(access.expression, node, checker),
        ).getOr([])) {
          const source: ts.Expression = Expression.constant(element, checker)
          if (
            ts.isCallExpression(source) &&
            MethodWrites.forwarded(source, source.arguments, checker, new Set(), 1)
          )
            return true
          if (
            MethodWrites.isAssign(element, checker, new Set()) &&
            MethodWrites.patch(part.arguments, undefined, checker)
          )
            return true
        }
      }
      return ts.forEachChild(part, visit)
    }
    return visit(fn.body) === true
  }

  private static invocation(node: ts.CallExpression, checker: ts.TypeChecker): Invocation {
    let args: readonly ts.Expression[] = node.arguments
    let spread: ts.VariableDeclaration['initializer']
    let callee: ts.Expression = Expression.constant(node.expression, checker)
    if (
      ts.isPropertyAccessExpression(callee) &&
      ['call', 'apply', 'bind'].includes(callee.name.text) &&
      checker.getTypeAtLocation(callee.expression).getNonNullableType().getCallSignatures()
        .length !== 0
    ) {
      const list: Option<ts.Expression> = Option.fromUndefined(args[1])
      if (callee.name.text === 'apply') {
        spread = list.toUndefined()
        args = []
      } else args = args.slice(1)
      callee = Expression.constant(callee.expression, checker)
    }
    const visited: Set<ts.Node> = new Set<ts.Node>()
    while (
      ts.isCallExpression(callee) &&
      !visited.has(callee) &&
      ts.isPropertyAccessExpression(callee.expression) &&
      callee.expression.name.text === 'bind'
    ) {
      visited.add(callee)
      args = [...callee.arguments.slice(1), ...args]
      callee = Expression.constant(callee.expression.expression, checker)
    }
    return { callee, args, spread }
  }

  // A forwarded operation is checked at the call that supplies the actual write function.

  private static forwarded(
    call: ts.CallExpression,
    args: readonly ts.Expression[],
    checker: ts.TypeChecker,
    active: VisitedNodes,
    depth: number = 0,
    outer: ReadonlyMap<ts.Node, ts.Expression> = new Map(),
  ): boolean {
    const callee: ts.Expression = Expression.constant(call.expression, checker)
    if (ts.isCallExpression(callee) && !active.has(callee)) {
      active.add(callee)
      const invalid: boolean = MethodWrites.forwarded(
        callee,
        callee.arguments,
        checker,
        active,
        depth + 1,
        outer,
      )
      active.delete(callee)
      return invalid
    }
    const declaration: ts.Signature['declaration'] =
      ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)
        ? callee
        : checker.getResolvedSignature(call)?.declaration
    if (
      typeof declaration === 'undefined' ||
      !isFunctionLikeDeclaration(declaration) ||
      active.has(declaration)
    )
      return false
    const body: Option<ts.ConciseBody> = Option.fromUndefined(declaration.body)
    if (body.isNone()) return false
    const params: ts.ParameterDeclaration[] = declaration.parameters.filter(
      (p: ts.ParameterDeclaration): boolean => !ts.isIdentifier(p.name) || p.name.text !== 'this',
    )
    const supplied: Map<ts.Node, ts.Expression> = new Map(outer)
    const property = (
      object: ts.Expression,
      key: string,
    ): ts.VariableDeclaration['initializer'] => {
      const owner: ts.Expression = Expression.constant(object, checker)
      const field: Option<ts.Declaration> = Option.fromUndefined(
        checker.getTypeAtLocation(owner).getProperty(key)?.valueDeclaration,
      )
      if (
        field.isSome() &&
        (ts.isPropertyAssignment(field.value) || ts.isPropertyDeclaration(field.value))
      )
        return field.value.initializer
      if (field.isSome() && ts.isShorthandPropertyAssignment(field.value)) {
        const source: Option<ts.Declaration> = Option.fromUndefined(
          checker.getShorthandAssignmentValueSymbol(field.value)?.valueDeclaration,
        )
        if (source.isSome() && ts.isVariableDeclaration(source.value))
          return source.value.initializer
      }
    }
    const unpack = (pattern: ts.ObjectBindingPattern, object: ts.Expression): void => {
      for (const element of pattern.elements) {
        const name: ts.Node = Option.fromUndefined<ts.Node>(element.propertyName).getOr(
          element.name,
        )
        if (!ts.isIdentifier(name)) continue
        const value: Option<ts.Expression> = Option.fromUndefined(property(object, name.text))
        if (value.isSome()) supplied.set(element, value.value)
      }
    }
    let carriesWrite: boolean = false
    for (const [i, parameter] of params.entries()) {
      const value: Option<ts.Expression> = Option.fromUndefined(args[i])
      if (value.isNone()) continue
      supplied.set(parameter, value.value)
      if (ts.isObjectBindingPattern(parameter.name)) unpack(parameter.name, value.value)
      const origin: ts.Expression = Expression.constant(value.value, checker)
      if (ts.isObjectLiteralExpression(origin)) {
        carriesWrite ||= origin.properties.some((field: ts.ObjectLiteralElementLike): boolean => {
          const name: Option<ts.PropertyName> = Option.fromUndefined(field.name)
          if (name.isNone() || !ts.isIdentifier(name.value)) return false
          const item: Option<ts.Expression> = Option.fromUndefined(
            property(origin, name.value.text),
          )
          return item.isSome() && MethodWrites.isAssign(item.value, checker, new Set())
        })
      } else if (checker.getTypeAtLocation(value.value).getCallSignatures().length !== 0)
        carriesWrite ||= MethodWrites.isAssign(value.value, checker, new Set())
    }
    if (!carriesWrite && outer.size === 0) return false
    const argument = (input: ts.Expression): ts.Expression => {
      const value: ts.Expression = Expression.constant(input, checker)
      if (ts.isPropertyAccessExpression(value)) {
        const owner: ts.Expression = argument(value.expression)
        return Option.fromUndefined(property(owner, value.name.text)).getOr(value)
      }
      const local: Option<ts.Declaration> = Option.fromUndefined(
        checker.getSymbolAtLocation(value)?.valueDeclaration,
      )
      if (local.isSome() && supplied.has(local.value))
        return Option.fromUndefined(supplied.get(local.value)).getOr(value)
      if (
        local.isSome() &&
        ts.isBindingElement(local.value) &&
        ts.isObjectBindingPattern(local.value.parent)
      ) {
        const source: ts.Node = local.value.parent.parent
        if (ts.isVariableDeclaration(source)) {
          const initial: Option<ts.Expression> = Option.fromUndefined(source.initializer)
          if (initial.isSome()) unpack(local.value.parent, argument(initial.value))
        }
        return Option.fromUndefined(supplied.get(local.value)).getOr(value)
      }
      return value
    }
    const flow: FlowConditions = new FlowConditions(checker)
    const truth = (input: ts.Expression): ReturnType<Option<boolean>['toUndefined']> => {
      const value: ts.Expression = argument(input)
      const result: Option<boolean> = Option.fromUndefined(flow.evaluate(value))
      if (result.isSome()) return result.value
      if (ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.ExclamationToken) {
        const result: Option<boolean> = Option.fromUndefined(truth(value.operand))
        return result.isNone() ? undefined : !result.value
      }
    }
    const visit = (node: ts.Node, remaining: number): boolean => {
      if (ts.isFunctionLike(node)) return false
      if (ts.isBlock(node)) {
        for (const statement of node.statements) {
          if (visit(statement, remaining)) return true
          if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) break
          if (ts.isIfStatement(statement)) {
            const result: Option<boolean> = Option.fromUndefined(truth(statement.expression))
            const chosen: Option<ts.Statement> = Option.fromUndefined(
              result.toUndefined() === true
                ? statement.thenStatement
                : result.toUndefined() === false
                  ? statement.elseStatement
                  : undefined,
            )
            const last: Option<ts.Statement> = Option.fromUndefined(
              chosen.isSome() && ts.isBlock(chosen.value)
                ? chosen.value.statements.at(-1)
                : chosen.toUndefined(),
            )
            if (
              last.isSome() &&
              (ts.isReturnStatement(last.value) || ts.isThrowStatement(last.value))
            )
              break
          }
        }
        return false
      }
      if (ts.isIfStatement(node)) {
        const result: Option<boolean> = Option.fromUndefined(truth(node.expression))
        if (result.toUndefined() === true) return visit(node.thenStatement, remaining)
        const alternative: Option<ts.Statement> = Option.fromUndefined(node.elseStatement)
        if (result.toUndefined() === false)
          return alternative.isSome() && visit(alternative.value, remaining)
      }
      if (ts.isConditionalExpression(node)) {
        const result: Option<boolean> = Option.fromUndefined(truth(node.condition))
        if (result.isSome()) return visit(result.value ? node.whenTrue : node.whenFalse, remaining)
      }
      if (
        ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
          node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
      ) {
        if (visit(node.left, remaining)) return true
        const result: Option<boolean> = Option.fromUndefined(truth(node.left))
        if (
          result.isNone() ||
          result.value === (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
        )
          return visit(node.right, remaining)
        return false
      }
      if (ts.isReturnStatement(node) && remaining > 0) {
        const returned: Option<ts.Expression> = Option.fromUndefined(node.expression)
        if (returned.isNone()) return false
        const result: ts.Expression = argument(returned.value)
        if (ts.isArrowFunction(result) || ts.isFunctionExpression(result))
          return visit(result.body, remaining - 1)
        if (ts.isCallExpression(result))
          return MethodWrites.forwarded(
            result,
            result.arguments.map(argument),
            checker,
            active,
            remaining,
            supplied,
          )
      }
      if (ts.isCallExpression(node)) {
        const invocation: Invocation = MethodWrites.invocation(node, checker)
        const fn: ts.Expression = argument(invocation.callee)
        const values: ts.Expression[] = invocation.args.map(argument)
        const spread: Option<ts.Expression> = Option.fromUndefined(invocation.spread).map(
          (input: ts.Expression): ts.Expression => Expression.constant(argument(input), checker),
        )
        if (spread.isSome() && ts.isArrayLiteralExpression(spread.value))
          values.push(...spread.value.elements.map(argument))
        if (
          fn !== invocation.callee &&
          MethodWrites.isAssign(fn, checker, new Set()) &&
          MethodWrites.patch(
            values,
            spread.isSome() && !ts.isArrayLiteralExpression(spread.value)
              ? spread.value
              : undefined,
            checker,
          )
        )
          return true
        if (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) {
          if (active.has(fn)) return false
          const previous: Map<ts.Node, ts.Expression> = new Map(supplied)
          for (const [i, parameter] of fn.parameters.entries()) {
            const value: Option<ts.Expression> = Option.fromUndefined(values[i])
            if (value.isSome()) supplied.set(parameter, value.value)
          }
          active.add(fn)
          const invalid: boolean = visit(fn.body, 0)
          active.delete(fn)
          supplied.clear()
          for (const [key, value] of previous) supplied.set(key, value)
          if (invalid) return true
        } else if (
          values.some((value: ts.Expression, i: number): boolean => value !== invocation.args[i]) &&
          MethodWrites.forwarded(node, values, checker, active)
        )
          return true
      }
      return (
        ts.forEachChild(
          node,
          (child: ts.Node): ReturnType<Option<boolean>['toUndefined']> =>
            visit(child, remaining) ? true : undefined,
        ) === true
      )
    }
    active.add(declaration)

    const invalid: boolean = flow.atUse(call, (): boolean =>
      flow.withArguments(declaration, args, (): boolean => visit(body.value, depth)),
    )
    active.delete(declaration)
    return invalid
  }

  /** @fallback Shorthand bindings use their local name. */
  private static isAssign(
    expression: ts.Expression,
    checker: ts.TypeChecker,
    seen: VisitedNodes,
  ): boolean {
    const callee: ts.Expression = Expression.constant(expression, checker)
    if (seen.has(callee)) return false
    seen.add(callee)
    let type: ts.Type = checker.getTypeAtLocation(callee)
    const binding: Option<ts.Declaration> = Option.fromUndefined(
      ts.isIdentifier(callee) ? checker.getSymbolAtLocation(callee)?.valueDeclaration : undefined,
    )
    if (ts.isConditionalExpression(callee))
      return (
        MethodWrites.isAssign(callee.whenTrue, checker, seen) ||
        MethodWrites.isAssign(callee.whenFalse, checker, seen)
      )
    if (ts.isPropertyAccessExpression(callee)) {
      const owner: ts.Expression = Expression.constant(callee.expression, checker)
      const field: Option<ts.Declaration> = Option.fromUndefined(
        checker.getTypeAtLocation(owner).getProperty(callee.name.text)?.valueDeclaration,
      )
      if (
        field.isSome() &&
        (ts.isPropertyAssignment(field.value) || ts.isPropertyDeclaration(field.value))
      ) {
        const initial: Option<ts.Expression> = Option.fromUndefined(field.value.initializer)
        if (initial.isSome()) return MethodWrites.isAssign(initial.value, checker, seen)
      }
      if (field.isSome() && ts.isShorthandPropertyAssignment(field.value)) {
        const variable: Option<ts.Declaration> = Option.fromUndefined(
          checker.getShorthandAssignmentValueSymbol(field.value)?.valueDeclaration,
        )
        if (variable.isSome() && ts.isVariableDeclaration(variable.value)) {
          const initial: Option<ts.Expression> = Option.fromUndefined(variable.value.initializer)
          if (initial.isSome()) return MethodWrites.isAssign(initial.value, checker, seen)
        }
      }
    }
    if (
      binding.isSome() &&
      ts.isVariableDeclaration(binding.value) &&
      ts.isVariableDeclarationList(binding.value.parent) &&
      !((binding.value.parent.flags & ts.NodeFlags.Const) !== 0) &&
      ts.isVariableStatement(binding.value.parent.parent)
    ) {
      const scope: ts.Node = binding.value.parent.parent.parent
      if (ts.isBlock(scope) || ts.isSourceFile(scope)) {
        const possible: ts.Expression[] = Option.fromUndefined(binding.value.initializer)
          .map((value: ts.Expression): ts.Expression[] => [value])
          .getOr([])
        const flow: FlowConditions = new FlowConditions(checker)
        const required: Guard[] = flow.required(callee, scope)
        const facts: Map<ts.Symbol, boolean> = new Map<ts.Symbol, boolean>()
        for (const { condition, truth } of required) {
          const test: Option<FlowFact> = Option.fromUndefined(flow.test(condition))
          if (test.isSome()) facts.set(test.value.symbol, test.value.positive === truth)
        }
        const visit = (node: ts.Node): void => {
          if (node.end <= binding.value.end || node.pos >= callee.pos || ts.isFunctionLike(node))
            return
          if (
            ts.isBinaryExpression(node) &&
            node.end <= callee.pos &&
            node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            checker.getSymbolAtLocation(node.left)?.valueDeclaration === binding.value
          ) {
            const guards: Guard[] = flow.required(node, scope)
            let certain: boolean = true
            for (const { condition, truth } of guards) {
              const test: Option<FlowFact> = Option.fromUndefined(flow.test(condition))
              if (test.isNone() || !facts.has(test.value.symbol)) certain = false
              else if (facts.get(test.value.symbol) !== (test.value.positive === truth)) return
            }
            if (
              ts.isExpressionStatement(node.parent) &&
              (node.parent.parent === scope || (guards.length !== 0 && certain))
            )
              possible.length = 0
            possible.push(node.right)
          }
          ts.forEachChild(node, visit)
        }
        visit(scope)
        if (possible.length !== 0)
          return possible.some((value: ts.Expression): boolean =>
            MethodWrites.isAssign(value, checker, seen),
          )
      }
    }
    if (
      binding.isSome() &&
      ts.isVariableDeclaration(binding.value) &&
      ts.isVariableDeclarationList(binding.value.parent) &&
      ts.isForOfStatement(binding.value.parent.parent)
    ) {
      const loop: ts.ForOfStatement = binding.value.parent.parent
      const entries: Option<readonly ts.Expression[]> = Option.fromUndefined(
        StoredOperations.read(loop.expression, loop, checker),
      )
      if (entries.isSome())
        return entries.value.some((item: ts.Expression): boolean =>
          MethodWrites.isAssign(item, checker, seen),
        )
    }
    if (
      binding.isSome() &&
      ts.isBindingElement(binding.value) &&
      ts.isArrayBindingPattern(binding.value.parent)
    ) {
      const owner: ts.Node = binding.value.parent.parent
      if (ts.isVariableDeclaration(owner)) {
        const input: Option<ts.Expression> = Option.fromUndefined(owner.initializer)
        if (input.isSome()) {
          const entries: Option<ts.Expression[]> = Option.fromUndefined(
            StoredOperations.destructure(input.value, binding.value, callee, checker),
          )
          if (entries.isSome())
            return entries.value.some((item: ts.Expression): boolean =>
              MethodWrites.isAssign(item, checker, seen),
            )
        }
      }
      if (
        binding.value.parent.elements[1] === binding.value &&
        ts.isVariableDeclaration(owner) &&
        ts.isVariableDeclarationList(owner.parent) &&
        ts.isForOfStatement(owner.parent.parent)
      ) {
        const loop: ts.ForOfStatement = owner.parent.parent
        const entries: Option<readonly ts.Expression[]> = Option.fromUndefined(
          StoredOperations.read(loop.expression, loop, checker),
        )
        if (entries.isSome())
          return entries.value.some((item: ts.Expression): boolean =>
            MethodWrites.isAssign(item, checker, seen),
          )
      }
    }
    if (ts.isElementAccessExpression(callee)) {
      const entries: Option<readonly ts.Expression[]> = Option.fromUndefined(
        StoredOperations.read(callee.expression, callee, checker, callee.argumentExpression),
      )
      if (entries.isSome())
        return entries.value.some((item: ts.Expression): boolean =>
          MethodWrites.isAssign(item, checker, seen),
        )
    }
    if (ts.isCallExpression(callee)) {
      const access: ts.LeftHandSideExpression = callee.expression
      if (
        ts.isPropertyAccessExpression(access) &&
        ['get', 'at', 'pop', 'shift'].includes(access.name.text)
      ) {
        const selected: Option<readonly ts.Expression[]> = Option.fromUndefined(
          StoredOperations.read(
            access.expression,
            callee,
            checker,
            callee.arguments[0],
            access.name.text === 'pop' || access.name.text === 'shift'
              ? access.name.text
              : undefined,
          ),
        )
        if (selected.isSome())
          return selected.value.some((item: ts.Expression): boolean =>
            MethodWrites.isAssign(item, checker, seen),
          )
      }
      const decl: ts.Signature['declaration'] = checker.getResolvedSignature(callee)?.declaration
      if (typeof decl !== 'undefined' && isFunctionLikeDeclaration(decl)) {
        const returnedBody: Option<ts.ConciseBody> = Option.fromUndefined(decl.body)
        if (returnedBody.isNone()) return false
        const body: ts.ConciseBody = returnedBody.value
        const returned: Option<ts.Node> = Option.fromUndefined(
          ts.isBlock(body) && body.statements.length === 1 ? body.statements[0] : body,
        )
        const result: Option<ts.Node> = Option.fromUndefined(
          returned.isSome() && ts.isReturnStatement(returned.value)
            ? returned.value.expression
            : returned.toUndefined(),
        )
        if (result.isSome() && ts.isExpression(result.value)) {
          const origin: Option<ts.Declaration> = Option.fromUndefined(
            checker.getSymbolAtLocation(result.value)?.valueDeclaration,
          )
          if (origin.isSome() && ts.isParameter(origin.value) && origin.value.parent === decl) {
            const arg: Option<ts.Expression> = Option.fromUndefined(
              callee.arguments[decl.parameters.indexOf(origin.value)],
            )
            if (arg.isSome()) return MethodWrites.isAssign(arg.value, checker, seen)
          }
          return MethodWrites.isAssign(result.value, checker, seen)
        }
      }
    }
    if (
      binding.isSome() &&
      ts.isBindingElement(binding.value) &&
      ts.isObjectBindingPattern(binding.value.parent)
    ) {
      const owner: ts.Node = binding.value.parent.parent
      const name: ts.Node = binding.value.propertyName ?? binding.value.name
      if (ts.isVariableDeclaration(owner) && ts.isIdentifier(name)) {
        const initial: Option<ts.Expression> = Option.fromUndefined(owner.initializer)
        if (initial.isNone()) return false
        const source: ts.Type = checker.getTypeAtLocation(
          Expression.constant(initial.value, checker),
        )
        const property: Option<ts.Symbol> = Option.fromUndefined(source.getProperty(name.text))
        if (property.isSome()) type = checker.getTypeOfSymbolAtLocation(property.value, owner)
      }
    }
    const declaration: ts.Signature['declaration'] = type.getCallSignatures()[0]?.declaration
    return (
      typeof declaration !== 'undefined' &&
      ts.isMethodSignature(declaration) &&
      ts.isIdentifier(declaration.name) &&
      declaration.name.text === 'assign' &&
      ts.isInterfaceDeclaration(declaration.parent) &&
      declaration.parent.name.text === 'ObjectConstructor' &&
      declaration.getSourceFile().isDeclarationFile
    )
  }

  private static patch(
    args: readonly ts.Expression[],
    spread: ts.VariableDeclaration['initializer'],
    checker: ts.TypeChecker,
  ): boolean {
    const values: WriteSource[] = []
    const expand = (arg: ts.Expression): void => {
      if (!ts.isSpreadElement(arg) && arg !== spread) {
        values.push({
          site: arg,
          type: Expression.constraint(
            checker.getTypeAtLocation(Expression.constant(arg, checker)),
            checker,
          ),
        })
        return
      }
      const tuple: ts.Expression = Expression.constant(
        ts.isSpreadElement(arg) ? arg.expression : arg,
        checker,
      )
      if (ts.isArrayLiteralExpression(tuple)) tuple.elements.forEach(expand)
      else {
        const type: ts.Type = Expression.constraint(checker.getTypeAtLocation(tuple), checker)
        if (isTypeReference(type) && checker.isTupleType(type))
          for (const part of checker.getTypeArguments(type)) values.push({ site: arg, type: part })
        else {
          const element: Option<ts.Type> = Option.fromUndefined(type.getNumberIndexType())
          if (element.isSome()) values.push({ site: arg, type: element.value })
        }
      }
    }
    args.forEach(expand)
    if (typeof spread !== 'undefined') expand(spread)
    const [first, ...sources]: WriteSource[] = values
    if (typeof first === 'undefined') return false
    const target: ts.Expression = first.site
    const owner: ts.Type = first.type
    const view: ts.Type =
      ts.isSpreadElement(target) || target === spread
        ? owner
        : Expression.constraint(checker.getTypeAtLocation(target), checker)
    const protectedKey = (key: string): boolean => {
      for (const type of [view, owner]) {
        const member: Option<ts.Symbol> = Option.fromUndefined(type.getProperty(key))
        if (member.isSome() && MethodWrites.protectedMember(type, member.value, checker, target))
          return true
      }
      return false
    }
    const instance: boolean = owner.isClassOrInterface()
    // An erased destination exposes no writable member contract.
    if (sources.length !== 0 && (owner.flags & ts.TypeFlags.NonPrimitive) !== 0) return true
    return sources.some(({ type }: WriteSource): boolean => {
      if (instance && (type.flags & ts.TypeFlags.NonPrimitive) !== 0) return true
      return (type.isUnion() ? type.types : [type]).some(
        (part: ts.Type): boolean =>
          part
            .getProperties()
            .some(
              (key: ts.Symbol): boolean =>
                key.declarations?.some(
                  (d: ts.Declaration): boolean =>
                    ts.isMethodDeclaration(d) && ts.isClassLike(d.parent),
                ) !== true &&
                (protectedKey(key.name) ||
                  (instance && Option.fromUndefined(owner.getProperty(key.name)).isNone())),
            ) ||
          (Option.fromUndefined(part.getStringIndexType()).isSome() &&
            (instance ||
              view.getProperties().some((key: ts.Symbol): boolean => protectedKey(key.name)))),
      )
    })
  }
}
