import { Option } from '../runtime/Boxed.js'
import ts from 'typescript'
import { ArrayEdit, type RestBinding } from './ArrayEdit.js'
import { Expression } from './Expression.js'
import { FlowConditions, type FlowFact, type Guard } from './FlowConditions.js'
interface Visited extends Set<ts.Expression> {}
interface Sequence extends Array<ts.Expression> {}
interface Paths extends Array<Sequence> {}
interface Entries extends Map<ts.Expression, ts.Expression> {}
interface Spreads extends Map<ts.SpreadElement, ts.Expression[]> {}

/** Resolve a local container at the point where a stored operation is read. */
export class StoredOperations {
  private constructor() {}

  public static destructure(
    input: ts.Expression,
    binding: ts.BindingElement,
    use: ts.Node,
    checker: ts.TypeChecker,
  ): Option<ts.Expression[]> {
    const conditions: FlowConditions = new FlowConditions(checker)
    const index: number = binding.parent.elements.indexOf(binding)
    return conditions.atUse(use, (): Option<ts.Expression[]> => {
      const paths: Option<ts.Expression[][]> = StoredOperations.paths(
        input,
        input,
        checker,
        new Set(),
        conditions,
      )
      if (paths.isNone()) return Option.None()
      return Option.Some(paths.value.flatMap((state: Sequence): ts.Expression[] => {
        const item: Option<ts.Expression> = Expression.item(state, index)
        const selected: ts.Expression[] = item.isSome() ? [item.value] : []
        const initial: Option<ts.Expression> = Option.fromUndefined(binding.initializer)
        if (initial.isSome() && (item.isNone() || conditions.mayBeUndefined(item.value)))
          selected.push(initial.value)
        return selected
      }))
    })
  }

  public static read(
    receiver: ts.Expression,
    use: ts.Node,
    checker: ts.TypeChecker,
    selector: Option<ts.Expression> = Option.None(),
    end: string = '',
  ): Option<readonly ts.Expression[]> {
    const paths: Option<ts.Expression[][]> = StoredOperations.paths(
      receiver,
      use,
      checker,
      new Set(),
      new FlowConditions(checker),
      selector,
    )
    if (paths.isNone()) return Option.None()
    const type: ts.Type = checker.getTypeAtLocation(receiver)
    if (!checker.isArrayType(type) && !checker.isTupleType(type))
      return Option.Some(paths.value.flat())
    const index: Option<number> =
      end === 'pop'
        ? Option.Some(-1)
        : end === 'shift'
          ? Option.Some(0)
          : selector.flatMap(
              (value: ts.Expression): Option<number> => Expression.number(value, checker),
            )
    if (index.isNone()) return Option.Some(paths.value.flat())
    return Option.Some(
      paths.value.flatMap((state: Sequence): ts.Expression[] => {
        const item: Option<ts.Expression> = Expression.item(state, index.value)
        return item.isSome() ? [item.value] : []
      }),
    )
  }

  private static paths(
    receiver: ts.Expression,
    use: ts.Node,
    checker: ts.TypeChecker,
    seen: Visited,
    conditions: FlowConditions,
    selector: Option<ts.Expression> = Option.None(),
  ): Option<ts.Expression[][]> {
    const identity = (input: ts.Expression): ts.Expression =>
      ArrayEdit.storage(Expression.constant(input, checker), checker)
    const value: ts.Expression = identity(receiver)
    if (seen.has(value)) return Option.None()
    const guard: Option<ts.Symbol> = Option.fromUndefined(
      conditions.collectionGuard(value, use, identity),
    )
    if (guard.isSome())
      return Option.Some(
        [false, true].flatMap((flag: boolean): ts.Expression[][] =>
          conditions.assuming(guard.value, flag, /**
           * @fallback An unrecorded sequence starts empty so analysis does not retain stale entries.
           */ (): ts.Expression[][] =>
            StoredOperations.paths(
              receiver,
              use,
              checker,
              new Set(seen),
              conditions,
              selector,
            ).getOr([]),
          ),
        ),
      )
    seen.add(value)
    const read = (input: ts.Expression, site: ts.Node): Option<ts.Expression[][]> =>
      StoredOperations.paths(input, site, checker, new Set(seen), conditions)
    if (
      ts.isCallExpression(value) &&
      ts.isPropertyAccessExpression(value.expression) &&
      ['entries', 'values'].includes(value.expression.name.text)
    )
      return read(value.expression.expression, use)
    const symbols: Map<ts.Symbol, ts.Expression> = new Map()
    const literals: Map<ts.Type, ts.Expression> = new Map()
    const key = /**
     * @fallback When the Option has no value, use the explicitly supplied item to continue this analysis.
     * @fallback When the Option has no value, use the explicitly supplied item to continue this analysis.
     */ (input: ts.Expression): ts.Expression => {
      const item: ts.Expression = Expression.constant(input, checker)
      const type: ts.Type = checker.getTypeAtLocation(item)
      if (type.isNumberLiteral() || type.isStringLiteral()) {
        const canonical: ts.Type = type.isNumberLiteral()
          ? checker.getNumberLiteralType(type.value)
          : checker.getStringLiteralType(type.value)
        if (!literals.has(canonical)) literals.set(canonical, item)
        return Expression.lookup(literals, canonical).getOr(item)
      }
      const symbol: Option<ts.Symbol> = Expression.symbol(item, checker)
      if (symbol.isNone()) return item
      if (!symbols.has(symbol.value)) symbols.set(symbol.value, item)
      return Expression.lookup(symbols, symbol.value).getOr(item)
    }
    let paths: ts.Expression[][] = [[]]
    const entries: Map<ts.Expression, ts.Expression> = new Map<ts.Expression, ts.Expression>()
    const type: ts.Type = checker.getTypeAtLocation(value)
    const isArray: boolean = checker.isArrayType(type) || checker.isTupleType(type)
    const append = (
      input: Paths,
      item: ts.Expression,
      spread: boolean,
    ): Option<ts.Expression[][]> => {
      if (!spread) {
        for (const state of input) state.push(item)
        return Option.Some(input)
      }
      return read(item, item).map((suffixes: readonly Sequence[]): ts.Expression[][] =>
        input.flatMap((state: Sequence): ts.Expression[][] =>
          suffixes.map((suffix: Sequence): ts.Expression[] => state.concat(suffix)),
        ),
      )
    }
    const rest: Option<RestBinding> = ArrayEdit.rest(value)
    const restSource: Option<ts.Expression> = rest.flatMap(
      (entry: RestBinding): Option<ts.Expression> => Option.fromUndefined(entry.owner.initializer),
    )
    if (rest.isSome() && restSource.isSome()) {
      const source: Option<ts.Expression[][]> = read(restSource.value, restSource.value)
      if (source.isNone()) return Option.None()
      paths = source.value.map((state: Sequence): ts.Expression[] => state.slice(rest.value.offset))
    } else if (ts.isArrayLiteralExpression(value)) {
      for (const item of value.elements) {
        const next: Option<ts.Expression[][]> = ts.isSpreadElement(item)
          ? append(paths, item.expression, true)
          : append(paths, item, false)
        if (next.isNone()) return Option.None()
        paths = next.value
      }
    } else if (
      isArray &&
      ts.isCallExpression(value) &&
      ts.isPropertyAccessExpression(value.expression)
    ) {
      const access: ts.PropertyAccessExpression = value.expression
      const method: string = access.name.text
      const from: boolean =
        method === 'from' &&
        Expression.typeSymbol(checker.getTypeAtLocation(access.expression)).mapOr(
          false,
          (symbol: ts.Symbol): boolean => symbol.name === 'ArrayConstructor',
        )
      const input: Option<ts.Expression> = from
        ? Expression.item(value.arguments, 0)
        : Option.Some(access.expression)
      if (input.isNone() || (from && Expression.item(value.arguments, 1).isSome()))
        return Option.None()
      const source: Option<ts.Expression[][]> = read(input.value, value)
      if (source.isNone()) return Option.None()
      paths = source.value
      if (method === 'slice' || method === 'splice') {
        paths = paths.map((state: Sequence): ts.Expression[] => {
          const edit: Option<ArrayEdit> =
            method === 'slice'
              ? ArrayEdit.slice(value, state.length, checker)
              : ArrayEdit.read(value, state.length, checker)
          return edit.isSome()
            ? state.slice(edit.value.start, edit.value.start + edit.value.removed)
            : state
        })
      } else if (method === 'concat') {
        for (const item of value.arguments) {
          const itemType: ts.Type = checker.getTypeAtLocation(item)
          const next: Option<ts.Expression[][]> = append(
            paths, item, checker.isArrayType(itemType) || checker.isTupleType(itemType),
          )
          if (next.isNone()) return Option.None()
          paths = next.value
        }
      } else if (method === 'toReversed') {
        for (const state of paths) state.reverse()
      } else if (!from) {
        for (const state of paths)
          if (
            !ArrayEdit.reorder(
              method,
              value.arguments,
              checker,
              state,
              (arg: ts.Expression): ts.Expression => arg,
            )
          )
            return Option.None()
      }
    } else if (
      ts.isNewExpression(value) &&
      Expression.typeSymbol(type).mapOr(false, (symbol: ts.Symbol): boolean => symbol.name === 'Map')
    ) {
      const first: Option<ts.Expression> = Option.fromUndefined(value.arguments).flatMap(
        (args: readonly ts.Expression[]): Option<ts.Expression> => Expression.item(args, 0),
      )
      const initial: Option<ts.Expression> = first.map(
        (item: ts.Expression): ts.Expression => Expression.constant(item, checker),
      )
      if (initial.isSome() && ts.isArrayLiteralExpression(initial.value)) {
        for (const item of initial.value.elements) {
          if (!ts.isArrayLiteralExpression(item)) continue
          const name: Option<ts.Expression> = Expression.item(item.elements, 0)
          const element: Option<ts.Expression> = Expression.item(item.elements, 1)
          if (name.isSome() && element.isSome()) entries.set(key(name.value), element.value)
        }
      }
    } else return Option.None()

    const same = (input: ts.Expression): boolean => identity(input) === value
    const edit = (op: ts.Expression, state: Sequence, map: Entries, spreads: Spreads): void => {
      if (ts.isBinaryExpression(op) && op.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (ts.isElementAccessExpression(op.left) && same(op.left.expression)) {
          const index: Option<number> = Expression.number(op.left.argumentExpression, checker)
          if (index.isSome()) state.splice(index.value, 1, op.right)
        }
        if (
          ts.isPropertyAccessExpression(op.left) &&
          op.left.name.text === 'length' &&
          same(op.left.expression)
        ) {
          const size: Option<number> = Expression.number(op.right, checker)
          if (size.isSome()) state.splice(size.value)
        }
      }
      if (
        !ts.isCallExpression(op) ||
        !ts.isPropertyAccessExpression(op.expression) ||
        !same(op.expression.expression)
      )
        return
      const method: string = op.expression.name.text
      if (isArray) {
        const change: Option<ArrayEdit> = ArrayEdit.read(op, state.length, checker)
        if (change.isSome()) {
          const inserted: ts.Expression[] = change.value.inserted.flatMap(
            /**
             * @fallback An unrecorded sequence starts empty so analysis does not retain stale entries.
             */ (item: ts.Expression): ts.Expression[] =>
              ts.isSpreadElement(item) ? Expression.lookup(spreads, item).getOr([]) : [item],
          )
          const removed: ts.Expression[] = state.splice(
            change.value.start,
            change.value.removed,
            ...inserted,
          )
          if (ts.isSpreadElement(op.parent)) spreads.set(op.parent, removed)
        } else
          ArrayEdit.reorder(
            method,
            op.arguments,
            checker,
            state,
            (arg: ts.Expression): ts.Expression => arg,
          )
      } else {
        if (method === 'clear') map.clear()
        const name: Option<ts.Expression> = Expression.item(op.arguments, 0)
        if (name.isNone()) return
        if (method === 'delete') map.delete(key(name.value))
        const entry: Option<ts.Expression> = Expression.item(op.arguments, 1)
        if (method === 'set' && entry.isSome()) map.set(key(name.value), entry.value)
      }
    }
    const select = (array: Sequence, map: Entries): ts.Expression[] => {
      if (isArray) return array
      const chosen: Option<ts.Expression> = selector
      if (chosen.isNone()) return [...map.values()]
      const item: Option<ts.Expression> = Expression.lookup(map, key(chosen.value))
      return item.isSome() ? [item.value] : []
    }
    const block: Option<ts.BlockLike> = ArrayEdit.block(value)
    if (block.isNone())
      return Option.Some(paths.map((state: Sequence): ts.Expression[] => select(state, entries)))
    const required: Guard[] = conditions.required(use, block.value)
    for (const { condition, truth } of required) {
      const known: Option<boolean> = Option.fromUndefined(conditions.evaluate(condition))
      if (known.isSome() && known.value !== truth) return Option.Some([])
    }
    const visit = (
      statements: readonly ts.Node[],
      state: Sequence,
      map: Entries,
    ): ts.Expression[][] => {
      for (let i: number = 0; i < statements.length; i += 1) {
        const statement: Option<ts.Node> = Expression.item(statements, i)
        if (statement.isNone() || statement.value.pos >= use.pos) break
        if (statement.value.end <= value.end) continue
        if (ts.isBlock(statement.value))
          return visit([...statement.value.statements, ...statements.slice(i + 1)], state, map)
        if (ts.isReturnStatement(statement.value) || ts.isThrowStatement(statement.value)) {
          if (statement.value.end <= use.pos) return []
          break
        }
        const node: ts.Node = ts.isExpressionStatement(statement.value)
          ? Expression.memberExpression(statement.value.expression)
          : statement.value
        if (
          ts.isIfStatement(node) ||
          ts.isConditionalExpression(node) ||
          (ts.isBinaryExpression(node) &&
            (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
              node.operatorToken.kind === ts.SyntaxKind.BarBarToken))
        ) {
          const condition: ts.Expression = ts.isIfStatement(node)
            ? node.expression
            : ts.isConditionalExpression(node)
              ? node.condition
              : node.left
          const yes: Option<ts.Node> = ts.isIfStatement(node)
            ? Option.Some(node.thenStatement)
            : ts.isConditionalExpression(node)
              ? Option.Some(node.whenTrue)
              : node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
                ? Option.Some(node.right)
                : Option.None()
          const no: Option<ts.Node> = ts.isIfStatement(node)
            ? Option.fromUndefined(node.elseStatement)
            : ts.isConditionalExpression(node)
              ? Option.Some(node.whenFalse)
              : node.operatorToken.kind === ts.SyntaxKind.BarBarToken
                ? Option.Some(node.right)
                : Option.None()
          const fact: Option<FlowFact> = Option.fromUndefined(conditions.test(condition))
          const known: Option<boolean> = Option.fromUndefined(conditions.evaluate(condition))
          const tail: ts.Node[] = statements.slice(i + 1)
          const branch = (truth: boolean): ts.Expression[][] => {
            const arm: Option<ts.Node> = truth ? yes : no
            return visit(arm.isSome() ? [arm.value, ...tail] : tail, state.slice(), new Map(map))
          }
          if (statement.value.end > use.pos) {
            if (yes.isSome() && yes.value.pos <= use.pos && use.end <= yes.value.end)
              return branch(true)
            if (no.isSome() && no.value.pos <= use.pos && use.end <= no.value.end)
              return branch(false)
            break
          }
          if (known.isSome()) return branch(known.value)
          if (fact.isSome()) {
            for (const guard of required) {
              const atUse: Option<FlowFact> = Option.fromUndefined(conditions.test(guard.condition))
              if (atUse.isSome() && atUse.value.symbol === fact.value.symbol)
                return branch((atUse.value.positive === guard.truth) === fact.value.positive)
            }
            return [false, true].flatMap((yes: boolean): ts.Expression[][] =>
              conditions.assuming(
                fact.value.symbol,
                yes === fact.value.positive,
                (): ts.Expression[][] => branch(yes),
              ),
            )
          }
          return [...branch(false), ...branch(true)]
        }
        if (ts.isExpression(node) || ts.isVariableStatement(node)) {
          const spreads: Map<ts.SpreadElement, ts.Expression[]> = new Map<
            ts.SpreadElement,
            ts.Expression[]
          >()
          const apply = (child: ts.Node): void => {
            if (ts.isFunctionLike(child) || child.pos >= use.pos) return
            ts.forEachChild(child, apply)
            if (child.end > use.pos) return
            if (
              ts.isSpreadElement(child) &&
              !spreads.has(child) &&
              ts.isCallExpression(child.parent) &&
              ts.isPropertyAccessExpression(child.parent.expression) &&
              same(child.parent.expression.expression)
            ) {
              const items: Option<ts.Expression[]> = same(child.expression)
                ? Option.Some(state.slice())
                : StoredOperations.paths(
                    child.expression,
                    child,
                    checker,
                    new Set(),
                    conditions,
                  ).map((found: readonly (readonly ts.Expression[])[]): ts.Expression[] =>
                    found.flat(),
                  )
              if (items.isSome()) spreads.set(child, items.value)
            }
            if (ts.isCallExpression(child) || ts.isBinaryExpression(child))
              edit(child, state, map, spreads)
          }
          apply(node)
        }
      }
      return [select(state, map)]
    }
    return Option.Some(
      paths.flatMap((state: Sequence): ts.Expression[][] =>
        visit(block.value.statements, state, entries),
      ),
    )
  }
}
