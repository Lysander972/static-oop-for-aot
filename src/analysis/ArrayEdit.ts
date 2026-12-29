import { Option } from '@bloodyowl/boxed'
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
      const binding: Option<ts.Declaration> = Option.fromUndefined(
        checker.getSymbolAtLocation(value)?.valueDeclaration,
      )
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

  public static rest(value: ts.Expression): ReturnType<Option<RestBinding>['toUndefined']> {
    const binding: ts.Node = value.parent
    if (
      !ts.isBindingElement(binding) ||
      Option.fromUndefined(binding.dotDotDotToken).isNone() ||
      binding.name !== value ||
      !ts.isArrayBindingPattern(binding.parent)
    )
      return
    const owner: ts.Node = binding.parent.parent
    if (ts.isVariableDeclaration(owner) || ts.isParameter(owner))
      return { owner, offset: binding.parent.elements.indexOf(binding) }
  }

  /** @fallback Rest bindings use the original declaration, other values use their immediate parent. */
  public static block(value: ts.Expression): ReturnType<Option<ts.BlockLike>['toUndefined']> {
    const owner: ts.Node = ArrayEdit.rest(value)?.owner ?? value.parent
    if (ts.isParameter(owner) && isFunctionLikeDeclaration(owner.parent)) {
      const body: Option<ts.ConciseBody> = Option.fromUndefined(owner.parent.body)
      if (body.isSome() && ts.isBlock(body.value)) return body.value
    }
    if (!ts.isVariableDeclaration(owner)) return
    const block: ts.Node = owner.parent.parent.parent
    if (ts.isBlock(block) || ts.isSourceFile(block)) return block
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

  private constructor(
    public readonly start: number,
    public readonly removed: number,
    public readonly inserted: readonly ts.Expression[],
  ) {}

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
      const bounds: ReturnType<typeof Expression.number>[] = args
        .slice(1)
        .map(
          (arg: ts.Expression): ReturnType<Option<number>['toUndefined']> =>
            Expression.number(arg, checker),
        )
      if (
        bounds.some((n: ReturnType<Option<number>['toUndefined']>): boolean =>
          Option.fromUndefined(n).isNone(),
        )
      )
        return false
      state.fill(read(fill.value), bounds[0], bounds[1])
    } else if (method === 'copyWithin') {
      const offsets: ReturnType<typeof Expression.number>[] = args.map(
        (arg: ts.Expression): ReturnType<Option<number>['toUndefined']> =>
          Expression.number(arg, checker),
      )
      const start: Option<number> = Option.fromUndefined(offsets[1])
      const target: Option<number> = Option.fromUndefined(offsets[0])
      if (
        target.isNone() ||
        start.isNone() ||
        offsets.some((n: ReturnType<Option<number>['toUndefined']>): boolean =>
          Option.fromUndefined(n).isNone(),
        )
      )
        return false
      state.copyWithin(target.value, start.value, offsets[2])
    } else return false
    return true
  }

  public static slice(
    call: ts.CallExpression,
    size: number,
    checker: ts.TypeChecker,
  ): ReturnType<Option<ArrayEdit>['toUndefined']> {
    const bound = (
      arg: ts.VariableDeclaration['initializer'],
      omitted: number,
    ): ReturnType<Option<number>['toUndefined']> => {
      if (typeof arg === 'undefined') return omitted
      const n: Option<number> = Option.fromUndefined(Expression.number(arg, checker))
      if (n.isNone()) return
      const offset: number = Math.trunc(n.value)
      return offset < 0 ? Math.max(0, size + offset) : Math.min(size, offset)
    }
    const start: Option<number> = Option.fromUndefined(bound(call.arguments[0], 0))
    const end: Option<number> = Option.fromUndefined(bound(call.arguments[1], size))
    if (start.isNone() || end.isNone()) return
    return new ArrayEdit(start.value, Math.max(0, end.value - start.value), [])
  }

  public static read(
    call: ts.CallExpression,
    size: number,
    checker: ts.TypeChecker,
  ): ReturnType<Option<ArrayEdit>['toUndefined']> {
    if (!ts.isPropertyAccessExpression(call.expression)) return
    const args: ts.NodeArray<ts.Expression> = call.arguments
    if (call.expression.name.text === 'splice' && args.slice(0, 2).some(ts.isSpreadElement)) return
    switch (call.expression.name.text) {
      case 'push':
        return new ArrayEdit(size, 0, args)
      case 'unshift':
        return new ArrayEdit(0, 0, args)
      case 'pop':
        return new ArrayEdit(Math.max(0, size - 1), Math.min(1, size), [])
      case 'shift':
        return new ArrayEdit(0, Math.min(1, size), [])
      case 'splice': {
        const position: Option<ts.Expression> = Option.fromUndefined(args[0])
        if (position.isNone()) return new ArrayEdit(0, 0, [])
        const offset: Option<number> = Option.fromUndefined(
          Expression.number(position.value, checker),
        )
        if (offset.isNone()) return
        const index: number = Math.trunc(offset.value)
        const start: number = index < 0 ? Math.max(size + index, 0) : Math.min(index, size)
        const amount: Option<ts.Expression> = Option.fromUndefined(args[1])
        if (amount.isNone()) return new ArrayEdit(start, size - start, [])
        const count: Option<number> = Option.fromUndefined(Expression.number(amount.value, checker))
        if (count.isNone()) return
        return new ArrayEdit(
          start,
          Math.max(0, Math.min(size - start, Math.trunc(count.value))),
          args.slice(2),
        )
      }
    }
  }
}
