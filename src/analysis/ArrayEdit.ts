import { Option } from '../runtime/Boxed.js'
import { isFunctionLikeDeclaration } from 'ts-api-utils'
import ts from 'typescript'
import { Expression } from './Expression.js'
export interface RestBinding {
  readonly owner: ts.HasExpressionInitializer
  readonly offset: number
}
interface MutableSlots<T> extends Array<T> {}

/** Positions use the pre-mutation length, including negative splice offsets. */
export class ArrayEdit {
  /** Replay writes from the declaration that owns the array, including a chained copy. */
  public static storage(value: ts.Expression, checker: ts.TypeChecker): ts.Expression {
    if (ts.isIdentifier(value)) {
      const binding: Option<ts.Declaration> = Expression.declaration(value, checker)
      if (
        binding.isSome() &&
        ts.isParameter(binding.value) &&
        Option.fromUndefined(binding.value.dotDotDotToken).isSome() &&
        ts.isIdentifier(binding.value.name)
      )
        return binding.value.name
      if (
        binding.isSome() &&
        ts.isBindingElement(binding.value) &&
        Option.fromUndefined(binding.value.dotDotDotToken).isSome() &&
        ts.isArrayBindingPattern(binding.value.parent) &&
        ts.isIdentifier(binding.value.name)
      )
        return binding.value.name
    }
    if (!ts.isCallExpression(value) || !ts.isVariableDeclaration(value.parent)) return value
    const source: ts.Expression = ArrayEdit.reference(value, checker)
    if (ts.isIdentifier(source)) return ArrayEdit.storage(source, checker)
    return ts.isVariableDeclaration(source.parent) ? source : value
  }

  public static rest(value: ts.Expression): Option<RestBinding> {
    const binding: ts.Node = value.parent
    if (
      !ts.isBindingElement(binding) ||
      Option.fromUndefined(binding.dotDotDotToken).isNone() ||
      binding.name !== value ||
      !ts.isArrayBindingPattern(binding.parent)
    )
      return Option.None()
    const owner: ts.Node = binding.parent.parent
    if (ts.isVariableDeclaration(owner) || ts.isParameter(owner))
      return Option.Some({ owner, offset: binding.parent.elements.indexOf(binding) })
    return Option.None()
  }

  /** @fallback Rest bindings use the original declaration, other values use their immediate parent. */
  public static block(value: ts.Expression): Option<ts.BlockLike> {
    const owner: ts.Node = ArrayEdit.rest(value).mapOr(
      value.parent,
      (rest: RestBinding): ts.Node => rest.owner,
    )
    if (ts.isParameter(owner) && isFunctionLikeDeclaration(owner.parent)) {
      const body: Option<ts.ConciseBody> = Option.fromUndefined(owner.parent.body)
      if (body.isSome() && ts.isBlock(body.value)) return Option.Some(body.value)
    }
    if (!ts.isVariableDeclaration(owner)) return Option.None()
    const block: ts.Node = owner.parent.parent.parent
    if (ts.isBlock(block) || ts.isSourceFile(block)) return Option.Some(block)
    return Option.None()
  }

  /** Mutating methods return the receiver, whereas slice and map return a separate array. */
  public static reference(value: ts.Expression, checker: ts.TypeChecker): ts.Expression {
    let current: ts.Expression = value
    const seen: Set<ts.Expression> = new Set<ts.Expression>()
    while (
      ts.isCallExpression(current) &&
      ts.isPropertyAccessExpression(current.expression) &&
      ['reverse', 'fill', 'copyWithin', 'sort'].includes(current.expression.name.text) &&
      !seen.has(current)
    ) {
      seen.add(current)
      const receiver: ts.LeftHandSideExpression = current.expression.expression
      const type: ts.Type = checker.getTypeAtLocation(receiver)
      if (!checker.isArrayType(type) && !checker.isTupleType(type)) break
      current = Expression.constant(receiver, checker)
    }
    return current
  }

  public readonly start: number
  public readonly removed: number
  public readonly inserted: readonly ts.Expression[]
  private constructor(start: number, removed: number, inserted: readonly ts.Expression[]) {
    this.start = start
    this.removed = removed
    this.inserted = inserted
  }

  /** Apply a length-preserving edit to the slots of one reachable array. */
  public static reorder<T>(
    method: string,
    args: readonly ts.Expression[],
    checker: ts.TypeChecker,
    state: MutableSlots<T>,
    read: (input: ts.Expression) => T,
  ): boolean {
    if (method === 'reverse') state.reverse()
    else if (method === 'fill') {
      const fill: Option<ts.Expression> = Option.fromUndefined(args[0])
      if (fill.isNone()) return false
      const bounds: Option<number>[] = args
        .slice(1)
        .map((arg: ts.Expression): Option<number> => Expression.number(arg, checker))
      if (bounds.some((n: Option<number>): boolean => n.isNone())) return false
      const first: Option<number> = Expression.item(bounds, 0).flatMap(
        (n: Option<number>): Option<number> => n,
      )
      const last: Option<number> = Expression.item(bounds, 1).flatMap(
        (n: Option<number>): Option<number> => n,
      )
      if (first.isNone()) state.fill(read(fill.value))
      else if (last.isNone()) state.fill(read(fill.value), first.value)
      else state.fill(read(fill.value), first.value, last.value)
    } else if (method === 'copyWithin') {
      const offsets: Option<number>[] = args.map(
        (arg: ts.Expression): Option<number> => Expression.number(arg, checker),
      )
      const start: Option<number> = Expression.item(offsets, 1).flatMap(
        (n: Option<number>): Option<number> => n,
      )
      const target: Option<number> = Expression.item(offsets, 0).flatMap(
        (n: Option<number>): Option<number> => n,
      )
      if (
        target.isNone() ||
        start.isNone() ||
        offsets.some((n: Option<number>): boolean => n.isNone())
      )
        return false
      const end: Option<number> = Expression.item(offsets, 2).flatMap(
        (n: Option<number>): Option<number> => n,
      )
      if (end.isNone()) state.copyWithin(target.value, start.value)
      else state.copyWithin(target.value, start.value, end.value)
    } else return false
    return true
  }

  public static slice(
    call: ts.CallExpression,
    size: number,
    checker: ts.TypeChecker,
  ): Option<ArrayEdit> {
    const bound = (arg: Option<ts.Expression>, omitted: number): Option<number> => {
      if (arg.isNone()) return Option.Some(omitted)
      const n: Option<number> = Expression.number(arg.value, checker)
      if (n.isNone()) return Option.None()
      const offset: number = Math.trunc(n.value)
      return Option.Some(offset < 0 ? Math.max(0, size + offset) : Math.min(size, offset))
    }
    const start: Option<number> = bound(Expression.item(call.arguments, 0), 0)
    const end: Option<number> = bound(Expression.item(call.arguments, 1), size)
    if (start.isNone() || end.isNone()) return Option.None()
    return Option.Some(new ArrayEdit(start.value, Math.max(0, end.value - start.value), []))
  }

  public static read(
    call: ts.CallExpression,
    size: number,
    checker: ts.TypeChecker,
  ): Option<ArrayEdit> {
    if (!ts.isPropertyAccessExpression(call.expression)) return Option.None()
    const args: ts.NodeArray<ts.Expression> = call.arguments
    if (call.expression.name.text === 'splice' && args.slice(0, 2).some(ts.isSpreadElement))
      return Option.None()
    switch (call.expression.name.text) {
      case 'push':
        return Option.Some(new ArrayEdit(size, 0, args))
      case 'unshift':
        return Option.Some(new ArrayEdit(0, 0, args))
      case 'pop':
        return Option.Some(new ArrayEdit(Math.max(0, size - 1), Math.min(1, size), []))
      case 'shift':
        return Option.Some(new ArrayEdit(0, Math.min(1, size), []))
      case 'splice': {
        const position: Option<ts.Expression> = Expression.item(args, 0)
        if (position.isNone()) return Option.Some(new ArrayEdit(0, 0, []))
        const offset: Option<number> = Expression.number(position.value, checker)
        if (offset.isNone()) return Option.None()
        const index: number = Math.trunc(offset.value)
        const start: number = index < 0 ? Math.max(size + index, 0) : Math.min(index, size)
        const amount: Option<ts.Expression> = Expression.item(args, 1)
        if (amount.isNone()) return Option.Some(new ArrayEdit(start, size - start, []))
        const count: Option<number> = Expression.number(amount.value, checker)
        if (count.isNone()) return Option.None()
        return Option.Some(
          new ArrayEdit(
            start,
            Math.max(0, Math.min(size - start, Math.trunc(count.value))),
            args.slice(2),
          ),
        )
      }
    }
    return Option.None()
  }
}
