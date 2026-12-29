import { Option } from '@bloodyowl/boxed'
import ts from 'typescript'
import { ArrayEdit, type RestBinding } from './ArrayEdit.js'
import { Expression } from './Expression.js'
import { FlowConditions, type FlowFact, type Guard } from './FlowConditions.js'
interface Visited extends Set<ts.Expression> {}
interface Sequence extends Array<ts.Expression> {}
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
  ): ReturnType<Option<ts.Expression[]>['toUndefined']> {
    const conditions: FlowConditions = new FlowConditions(checker)
    const index: number = binding.parent.elements.indexOf(binding)
    return conditions.atUse(use, (): ReturnType<Option<ts.Expression[]>['toUndefined']> => {
      const paths: Option<ts.Expression[][]> = Option.fromUndefined(
        StoredOperations.paths(input, input, checker, new Set(), conditions),
      )
      return paths.toUndefined()?.flatMap((state: Sequence): ts.Expression[] => {
        const item: Option<ts.Expression> = Option.fromUndefined(state[index])
        const selected: ts.Expression[] = item.isSome() ? [item.value] : []
        const initial: Option<ts.Expression> = Option.fromUndefined(binding.initializer)
        if (initial.isSome() && conditions.mayBeUndefined(item.toUndefined()))
          selected.push(initial.value)
        return selected
      })
    })
  }

  public static read(
    receiver: ts.Expression,
    use: ts.Node,
    checker: ts.TypeChecker,
    selector: ts.VariableDeclaration['initializer'] = undefined,
    end: string = '',
  ): ReturnType<Option<readonly ts.Expression[]>['toUndefined']> {
    const paths: Option<ts.Expression[][]> = Option.fromUndefined(
      StoredOperations.paths(
        receiver,
        use,
        checker,
        new Set(),
        new FlowConditions(checker),
        selector,
      ),
    )
    if (paths.isNone()) return
    const type: ts.Type = checker.getTypeAtLocation(receiver)
    if (!checker.isArrayType(type) && !checker.isTupleType(type)) return paths.value.flat()
    const index: Option<number> = Option.fromUndefined(
      end === 'pop'
        ? -1
        : end === 'shift'
          ? 0
          : typeof selector !== 'undefined'
            ? Expression.number(selector, checker)
            : undefined,
    )
    if (index.isNone()) return paths.value.flat()
    return paths.value.flatMap((state: Sequence): ts.Expression[] => {
      const item: Option<ts.Expression> = Option.fromUndefined(state.at(index.value))
      return item.isSome() ? [item.value] : []
    })
  }

  private static paths(
    receiver: ts.Expression,
    use: ts.Node,
    checker: ts.TypeChecker,
    seen: Visited,
    conditions: FlowConditions,
    selector: ts.VariableDeclaration['initializer'] = undefined,
  ): ReturnType<Option<ts.Expression[][]>['toUndefined']> {
    const identity = (input: ts.Expression): ts.Expression =>
      ArrayEdit.storage(Expression.constant(input, checker), checker)
    const value: ts.Expression = identity(receiver)
    if (seen.has(value)) return
    const guard: Option<ts.Symbol> = Option.fromUndefined(
      conditions.collectionGuard(value, use, identity),
    )
    if (guard.isSome())
      return [false, true].flatMap((flag: boolean): ts.Expression[][] =>
        conditions.assuming(guard.value, flag, (): ts.Expression[][] =>
          Option.fromUndefined(
            StoredOperations.paths(receiver, use, checker, new Set(seen), conditions, selector),
          ).getOr([]),
        ),
      )
    seen.add(value)
    const read = (
      input: ts.Expression,
      site: ts.Node,
    ): ReturnType<Option<ts.Expression[][]>['toUndefined']> =>
      StoredOperations.paths(input, site, checker, new Set(seen), conditions)
    if (
      ts.isCallExpression(value) &&
      ts.isPropertyAccessExpression(value.expression) &&
      ['entries', 'values'].includes(value.expression.name.text)
    )
      return read(value.expression.expression, use)
    const symbols: Map<ts.Symbol, ts.Expression> = new Map()
    const literals: Map<ts.Type, ts.Expression> = new Map()
    const key = (input: ts.Expression): ts.Expression => {
      const item: ts.Expression = Expression.constant(input, checker)
      const type: ts.Type = checker.getTypeAtLocation(item)
      if (type.isNumberLiteral() || type.isStringLiteral()) {
        const canonical: ts.Type = type.isNumberLiteral()
          ? checker.getNumberLiteralType(type.value)
          : checker.getStringLiteralType(type.value)
        if (!literals.has(canonical)) literals.set(canonical, item)
        return Option.fromUndefined(literals.get(canonical)).getOr(item)
      }
      const symbol: Option<ts.Symbol> = Option.fromUndefined(checker.getSymbolAtLocation(item))
      if (symbol.isNone()) return item
      if (!symbols.has(symbol.value)) symbols.set(symbol.value, item)
      return Option.fromUndefined(symbols.get(symbol.value)).getOr(item)
    }
    let paths: ts.Expression[][] = [[]]
    const entries: Map<ts.Expression, ts.Expression> = new Map<
      ReturnType<typeof key>,
      ts.Expression
    >()
    const type: ts.Type = checker.getTypeAtLocation(value)
    const isArray: boolean = checker.isArrayType(type) || checker.isTupleType(type)
    const append = (item: ts.Expression, spread: boolean): boolean => {
      if (!spread) {
        for (const state of paths) state.push(item)
        return true
      }
      const suffixes: Option<ts.Expression[][]> = Option.fromUndefined(read(item, item))
      if (suffixes.isNone()) return false
      paths = paths.flatMap((state: Sequence): ts.Expression[][] =>
        suffixes.value.map((suffix: Sequence): ts.Expression[] => state.concat(suffix)),
      )
      return true
    }
    const rest: Option<RestBinding> = Option.fromUndefined(ArrayEdit.rest(value))
    const restSource: Option<ts.Expression> = rest.flatMap(
      (entry: RestBinding): Option<ts.Expression> => Option.fromUndefined(entry.owner.initializer),
    )
    if (rest.isSome() && restSource.isSome()) {
      const source: Option<ts.Expression[][]> = Option.fromUndefined(
        read(restSource.value, restSource.value),
      )
      if (source.isNone()) return
      paths = source.value.map((state: Sequence): ts.Expression[] => state.slice(rest.value.offset))
    } else if (ts.isArrayLiteralExpression(value)) {
      for (const item of value.elements)
        if (!(ts.isSpreadElement(item) ? append(item.expression, true) : append(item, false)))
          return
    } else if (
      isArray &&
      ts.isCallExpression(value) &&
      ts.isPropertyAccessExpression(value.expression)
    ) {
      const access: ts.PropertyAccessExpression = value.expression
      const method: string = access.name.text
      const from: boolean =
        method === 'from' &&
        checker.getTypeAtLocation(access.expression).getSymbol()?.name === 'ArrayConstructor'
      const input: Option<ts.Expression> = Option.fromUndefined(
        from ? value.arguments[0] : access.expression,
      )
      if (input.isNone() || (from && Option.fromUndefined(value.arguments[1]).isSome())) return
      const source: Option<ts.Expression[][]> = Option.fromUndefined(read(input.value, value))
      if (source.isNone()) return
      paths = source.value
      if (method === 'slice' || method === 'splice') {
        paths = paths.map((state: Sequence): ts.Expression[] => {
          const edit: Option<ArrayEdit> = Option.fromUndefined(
            method === 'slice'
              ? ArrayEdit.slice(value, state.length, checker)
              : ArrayEdit.read(value, state.length, checker),
          )
          return edit.isSome()
            ? state.slice(edit.value.start, edit.value.start + edit.value.removed)
            : state
        })
      } else if (method === 'concat') {
        for (const item of value.arguments) {
          const itemType: ts.Type = checker.getTypeAtLocation(item)
          if (!append(item, checker.isArrayType(itemType) || checker.isTupleType(itemType))) return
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
            return
      }
    } else if (ts.isNewExpression(value) && type.getSymbol()?.name === 'Map') {
      const first: Option<ts.Expression> = Option.fromUndefined(value.arguments?.[0])
      const initial: Option<ts.Expression> = Option.fromUndefined(
        first.isSome() ? Expression.constant(first.value, checker) : undefined,
      )
      if (initial.isSome() && ts.isArrayLiteralExpression(initial.value)) {
        for (const item of initial.value.elements) {
          if (!ts.isArrayLiteralExpression(item)) continue
          const name: Option<ts.Expression> = Option.fromUndefined(item.elements[0])
          const element: Option<ts.Expression> = Option.fromUndefined(item.elements[1])
          if (name.isSome() && element.isSome()) entries.set(key(name.value), element.value)
        }
      }
    } else return

    const same = (input: ts.Expression): boolean => identity(input) === value
    const edit = (op: ts.Expression, state: Sequence, map: Entries, spreads: Spreads): void => {
      if (ts.isBinaryExpression(op) && op.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (ts.isElementAccessExpression(op.left) && same(op.left.expression)) {
          const index: Option<number> = Option.fromUndefined(
            Expression.number(op.left.argumentExpression, checker),
          )
          if (index.isSome()) state.splice(index.value, 1, op.right)
        }
        if (
          ts.isPropertyAccessExpression(op.left) &&
          op.left.name.text === 'length' &&
          same(op.left.expression)
        ) {
          const size: Option<number> = Option.fromUndefined(Expression.number(op.right, checker))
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
        const change: Option<ArrayEdit> = Option.fromUndefined(
          ArrayEdit.read(op, state.length, checker),
        )
        if (change.isSome()) {
          const inserted: ts.Expression[] = change.value.inserted.flatMap(
            (item: ts.Expression): ts.Expression[] =>
              ts.isSpreadElement(item) ? Option.fromUndefined(spreads.get(item)).getOr([]) : [item],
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
        const name: Option<ts.Expression> = Option.fromUndefined(op.arguments[0])
        if (name.isNone()) return
        if (method === 'delete') map.delete(key(name.value))
        const entry: Option<ts.Expression> = Option.fromUndefined(op.arguments[1])
        if (method === 'set' && entry.isSome()) map.set(key(name.value), entry.value)
      }
    }
    const select = (array: Sequence, map: Entries): ts.Expression[] => {
      if (isArray) return array
      if (typeof selector === 'undefined') return [...map.values()]
      const item: Option<ts.Expression> = Option.fromUndefined(map.get(key(selector)))
      return item.isSome() ? [item.value] : []
    }
    const block: ReturnType<typeof ArrayEdit.block> = ArrayEdit.block(value)
    if (typeof block === 'undefined')
      return paths.map((state: Sequence): ts.Expression[] => select(state, entries))
    const required: Guard[] = conditions.required(use, block)
    for (const { condition, truth } of required) {
      const known: Option<boolean> = Option.fromUndefined(conditions.evaluate(condition))
      if (known.isSome() && known.value !== truth) return []
    }
    const visit = (
      statements: readonly ts.Node[],
      state: Sequence,
      map: Entries,
    ): ts.Expression[][] => {
      for (let i: number = 0; i < statements.length; i++) {
        const statement: Option<ts.Node> = Option.fromUndefined(statements[i])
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
          const yes: Option<ts.Node> = Option.fromUndefined(
            ts.isIfStatement(node)
              ? node.thenStatement
              : ts.isConditionalExpression(node)
                ? node.whenTrue
                : node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
                  ? node.right
                  : undefined,
          )
          const no: Option<ts.Node> = Option.fromUndefined(
            ts.isIfStatement(node)
              ? node.elseStatement
              : ts.isConditionalExpression(node)
                ? node.whenFalse
                : node.operatorToken.kind === ts.SyntaxKind.BarBarToken
                  ? node.right
                  : undefined,
          )
          const fact: Option<FlowFact> = Option.fromUndefined(conditions.test(condition))
          const known: Option<boolean> = Option.fromUndefined(conditions.evaluate(condition))
          const branch = (truth: boolean): ts.Expression[][] => {
            const arm: Option<ts.Node> = Option.fromUndefined(
              truth ? yes.toUndefined() : no.toUndefined(),
            )
            const tail: ts.Node[] = statements.slice(i + 1)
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
              const items: Option<ts.Expression[]> = Option.fromUndefined(
                same(child.expression)
                  ? state.slice()
                  : StoredOperations.paths(
                      child.expression,
                      child,
                      checker,
                      new Set(),
                      conditions,
                    )?.flat(),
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
    return paths.flatMap((state: Sequence): ts.Expression[][] =>
      visit(block.statements, state, entries),
    )
  }
}
