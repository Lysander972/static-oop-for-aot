import { Option } from '../runtime/Boxed.js'
import { isFunctionLikeDeclaration } from 'ts-api-utils'
import ts from 'typescript'
import { Expression } from '../analysis/Expression.js'
import { ArrayEdit } from '../analysis/ArrayEdit.js'
import { FlowConditions, type FlowFact } from '../analysis/FlowConditions.js'
interface GuardRange {
  first: number
  last: number
  count: number
}
interface LengthShift {
  floor: number
  delta: number
}
interface Region {
  first: number
  last: number
  symbols: ts.Symbol[]
}

interface Lengths extends Map<ts.Expression, number> {}

/** Track the shortest reachable dense prefix. A write must be valid on every incoming path. */
export class ArrayLengths {
  private readonly active: Set<ts.Node> = new Set<ts.Node>()
  private readonly reported: Set<ts.Node> = new Set<ts.Node>()
  private readonly conditions: FlowConditions
  private readonly parameters: Map<ts.Symbol, ts.Expression> = new Map<ts.Symbol, ts.Expression>()

  private readonly checker: ts.TypeChecker
  private readonly report: (position: number, message: string) => void
  public constructor(
    checker: ts.TypeChecker,
    report: (position: number, message: string) => void,
  ) {
    this.checker = checker
    this.report = report
    this.conditions = new FlowConditions(checker)
  }

  public check(source: ts.SourceFile): void {
    const visit = (node: ts.Node): void => {
      if (isFunctionLikeDeclaration(node)) {
        const body: Option<ts.ConciseBody> = Option.fromUndefined(node.body)
        if (body.isSome()) this.walk(body.value, new Map())
      }
      ts.forEachChild(node, visit)
    }
    this.walk(source, new Map())
    visit(source)
  }

  private branch(left: ts.Node, right: Option<ts.Node>, lengths: Lengths): boolean {
    const first: Map<ts.Expression, number> = new Map(lengths)
    const second: Map<ts.Expression, number> = new Map(lengths)
    const liveFirst: boolean = this.walk(left, first)
    const liveSecond: boolean = right.isNone() || this.walk(right.value, second)
    for (const array of lengths.keys()) {
      const a: Option<number> = liveFirst
        ? Expression.lookup(first, array)
        : Expression.lookup(second, array)
      const b: Option<number> = liveSecond
        ? Expression.lookup(second, array)
        : Expression.lookup(first, array)
      if (a.isNone() || b.isNone()) lengths.delete(array)
      else lengths.set(array, Math.min(a.value, b.value))
    }
    return liveFirst || liveSecond
  }

  /** @fallback An unbound receiver uses its own storage. */
  private array(expression: ts.Expression): ts.Expression {
    const value: ts.Expression = ArrayEdit.reference(
      this.conditions.select(expression),
      this.checker,
    )
    if (!ts.isIdentifier(value)) return value
    const symbol: Option<ts.Symbol> = Expression.symbol(value, this.checker)
    if (symbol.isSome()) {
      const bound: Option<ts.Expression> = Expression.lookup(this.parameters, symbol.value)
      if (bound.isSome()) return bound.value
    }
    return ArrayEdit.storage(value, this.checker)
  }

  private selection(node: ts.SwitchStatement, lengths: Lengths): boolean {
    this.walk(node.expression, lengths)
    const clauses: ts.NodeArray<ts.CaseOrDefaultClause> = node.caseBlock.clauses
    const exits: Lengths[] = clauses.some(ts.isDefaultClause) ? [] : [new Map(lengths)]
    let flow: Option<Lengths> = Option.None()
    for (const clause of clauses) {
      if (flow.isSome()) this.join(flow.value, [new Map(flow.value), lengths])
      else flow = Option.Some(new Map(lengths))
      for (const statement of clause.statements) {
        if (ts.isBreakStatement(statement)) {
          if (flow.isSome()) exits.push(flow.value)
          flow = Option.None()
          break
        }
        if (flow.isNone() || !this.walk(statement, flow.value)) {
          flow = Option.None()
          break
        }
      }
    }
    if (flow.isSome()) exits.push(flow.value)
    if (exits.length !== 0) this.join(lengths, exits)
    return exits.length > 0
  }

  private join(lengths: Lengths, paths: readonly Lengths[]): void {
    for (const array of lengths.keys()) {
      let min: number = Infinity
      for (const path of paths) {
        const size: Option<number> = Expression.lookup(path, array)
        if (size.isNone()) {
          lengths.delete(array)
          break
        }
        min = Math.min(min, size.value)
      }
      if (lengths.has(array)) lengths.set(array, min)
    }
  }

  /** @fallback Stop a dynamic traversal when its length becomes unknown.
   * @fallback An unknown length cannot establish growth. */
  private visitElements(
    list: ts.Expression,
    body: ts.ConciseBody,
    method: string,
    index: Option<ts.Symbol>,
    lengths: Lengths,
  ): void {
    const initial: Option<number> = Expression.lookup(lengths, list)
    if (initial.isNone()) return
    const reverse: boolean = method === 'findLast' || method === 'findLastIndex'
    const short: boolean = [
      'some',
      'every',
      'find',
      'findLast',
      'findIndex',
      'findLastIndex',
    ].includes(method)
    const stopStates: Lengths[] = []
    const dynamic: boolean = method === 'forOf'
    const last: Option<ts.Node> = ts.isBlock(body)
      ? Expression.last(body.statements)
      : Option.Some(body)
    const predicate: Option<ts.Node> =
      last.isSome() && ts.isReturnStatement(last.value)
        ? Option.fromUndefined(last.value.expression)
        : last
    for (
      let cursor: number = 0;
      cursor < (dynamic ? Expression.lookup(lengths, list).getOr(0) : initial.value);
      cursor += 1
    ) {
      const position: number = reverse ? initial.value - 1 - cursor : cursor
      const size: Option<number> = Expression.lookup(lengths, list)
      if (size.isNone() || position >= size.value) continue
      const stop: boolean = this.conditions.atIndex(index, position, (): boolean => {
        if (ts.isBlock(body)) {
          for (const child of body.statements) {
            if (ts.isBreakStatement(child)) return true
            if (ts.isContinueStatement(child) || !this.walk(child, lengths)) break
          }
        } else this.walk(body, lengths)
        if (!short || predicate.isNone() || !ts.isExpression(predicate.value)) return false
        const result: Option<boolean> = Option.fromUndefined(
          this.conditions.evaluate(predicate.value),
        )
        if (result.isNone()) stopStates.push(new Map(lengths))
        return result.mapOr(false, (value: boolean): boolean => value === (method !== 'every'))
      })
      if (stop) break
      if (
        dynamic &&
        cursor >= initial.value &&
        Expression.lookup(lengths, list).getOr(0) > size.value
      ) {
        lengths.delete(list)
        break
      }
    }
    if (stopStates.length !== 0) this.join(lengths, [...stopStates, new Map(lengths)])
  }

  private repeat(
    statement: ts.Statement,
    lengths: Lengths,
    count: Option<number>,
    counter: Option<ts.Symbol>,
    start: number = 0,
  ): void {
    if (count.mapOr(false, (value: number): boolean => value === 0)) return
    const before: Map<ts.Expression, number> = new Map(lengths)
    const next: Map<ts.Expression, number> = new Map(lengths)
    const body: readonly ts.Statement[] = ts.isBlock(statement) ? statement.statements : [statement]
    // One pass composes to max(floor, size + delta). The floor captures empty pops.
    const shifts: Map<ts.Expression, LengthShift> = new Map<
      ts.Expression,
      { floor: number; delta: number }
    >()
    const additive: boolean = body.every(/**
     * @fallback When the Option has no value, use the explicitly supplied { floor: 0, delta: 0, } to continue this analysis.
     */ (child: ts.Statement): boolean => {
      if (!ts.isExpressionStatement(child) || !ts.isCallExpression(child.expression)) return false
      const method: ts.LeftHandSideExpression = child.expression.expression
      if (
        !ts.isPropertyAccessExpression(method) ||
        !['push', 'pop', 'shift', 'unshift'].includes(method.name.text) ||
        !child.expression.arguments.every(
          (arg: ts.Expression): boolean => ts.isLiteralExpression(arg) || ts.isIdentifier(arg),
        )
      )
        return false
      const array: ts.Expression = this.array(method.expression)
      if (!lengths.has(array)) return false
      const change: LengthShift = Expression.lookup(shifts, array).getOr({
        floor: 0,
        delta: 0,
      })
      const delta: number = ['pop', 'shift'].includes(method.name.text)
        ? -1
        : child.expression.arguments.length
      change.floor = Math.max(0, change.floor + delta)
      change.delta += delta
      shifts.set(array, change)
      return true
    })
    if (count.isSome() && additive) {
      for (const [array, { floor, delta }] of shifts) {
        const size: Option<number> = Expression.lookup(lengths, array)
        if (size.isSome())
          lengths.set(
            array,
            Math.max(
              floor + Math.max(0, delta) * (count.value - 1),
              size.value + delta * count.value,
            ),
          )
      }
      return
    }
    if (count.isSome()) {
      for (let index: number = 0; index < count.value; index += 1) {
        const stop: boolean = this.conditions.atIndex(counter, start + index, (): boolean => {
          for (const part of body) {
            const truth: Option<boolean> = ts.isIfStatement(part)
              ? Option.fromUndefined(this.conditions.evaluate(part.expression))
              : Option.None()
            const chosen: Option<ts.Statement> = FlowConditions.selected(part, truth)
            if (chosen.isNone()) continue
            if (ts.isBreakStatement(chosen.value)) return true
            if (ts.isContinueStatement(chosen.value)) return false
            if (!this.walk(chosen.value, lengths)) return true
          }
          return false
        })
        if (stop) break
      }
      return
    }
    let stop: boolean = false
    for (const child of body) {
      if (ts.isBreakStatement(child)) {
        stop = true
        break
      }
      if (ts.isContinueStatement(child)) break
      if (!this.walk(child, next)) return
    }
    // Only fixed-size insertions and removals have a constant per-iteration delta.
    if (!additive && !stop) {
      const again: Map<ts.Expression, number> = new Map(next)
      for (const child of body) if (!this.walk(child, again)) break
      for (const [array, size] of next) {
        const repeated: Option<number> = Expression.lookup(again, array)
        if (repeated.isNone()) next.delete(array)
        else if (repeated.value === size) continue
        else next.delete(array)
      }
      this.join(lengths, [before, next])
      return
    }
    for (const [array, initial] of before) {
      const after: Option<number> = Expression.lookup(next, array)
      if (after.isNone()) lengths.delete(array)
      else if (stop) lengths.set(array, Math.min(initial, after.value))
      else lengths.set(array, after.value < initial ? 0 : initial)
    }
  }

  private statements(block: ts.BlockLike, lengths: Lengths): boolean {
    // Split only between correlated reads of a condition. Unrelated regions merge immediately.
    const ranges: Map<ts.Symbol, GuardRange> = new Map<
      ts.Symbol,
      { first: number; last: number; count: number }
    >()
    const guarded: Map<ts.Expression, Set<ts.Symbol>> = new Map<ts.Expression, Set<ts.Symbol>>()
    const sources = (node: ts.Node, visit: (array: ts.Expression) => void): void => {
      if (ts.isFunctionLike(node)) return
      if (ts.isIdentifier(node)) {
        const source: ts.Expression = this.array(node)
        if (ts.isArrayLiteralExpression(source) || ts.isCallExpression(source)) visit(source)
      }
      ts.forEachChild(node, (child: ts.Node): void => sources(child, visit))
    }
    const statements: ts.NodeArray<ts.Statement> = block.statements
    const inspect = /**
     * @fallback When the Option has no value, use the explicitly supplied { first: position, last: position, count: 0, } to continue this analysis.
     */ (child: ts.Node, position: number): void => {
      if (ts.isFunctionLike(child) || ts.isClassLike(child)) return
      // A longer input can yield a shorter slice. Combining arrays also requires
      // lengths from the same branch, before taking the minimum at the join.
      if (
        (ts.isCallExpression(child) &&
          ts.isPropertyAccessExpression(child.expression) &&
          ['slice', 'concat', 'splice', 'from', 'map'].includes(child.expression.name.text)) ||
        (ts.isArrayLiteralExpression(child) && child.elements.some(ts.isSpreadElement))
      ) {
        const symbols: Set<ts.Symbol> = new Set<ts.Symbol>()
        sources(child, /**
         * @fallback An untracked collection starts empty so no stale members are inferred.
         */ (array: ts.Expression): void => {
          for (const symbol of Expression.lookup(guarded, array).getOr(new Set<ts.Symbol>()))
            symbols.add(symbol)
        })
        if (symbols.size !== 0) guarded.set(child, symbols)
        for (const symbol of symbols) {
          const range: Option<GuardRange> = Expression.lookup(ranges, symbol)
          if (range.isSome()) {
            range.value.last = Math.max(range.value.last, position)
            range.value.count += 1
          }
        }
      }
      if (
        ts.isIfStatement(child) ||
        ts.isConditionalExpression(child) ||
        (ts.isBinaryExpression(child) &&
          (child.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
            child.operatorToken.kind === ts.SyntaxKind.BarBarToken))
      ) {
        const expression: ts.Expression = ts.isIfStatement(child)
          ? child.expression
          : ts.isConditionalExpression(child)
            ? child.condition
            : child.left
        const fact: Option<FlowFact> = Option.fromUndefined(this.conditions.test(expression))
        if (fact.isSome() && Option.fromUndefined(this.conditions.evaluate(expression)).isNone()) {
          const range: GuardRange = Expression.lookup(ranges, fact.value.symbol).getOr({
            first: position,
            last: position,
            count: 0,
          })
          const array: boolean =
            ts.isConditionalExpression(child) &&
            (this.checker.isArrayType(this.checker.getTypeAtLocation(child.whenTrue)) ||
              this.checker.isArrayType(this.checker.getTypeAtLocation(child.whenFalse)))
          range.count += array ? 2 : 1
          range.last = array ? statements.length - 1 : Math.max(range.last, position)
          ranges.set(fact.value.symbol, range)
          sources(child, /**
           * @fallback An untracked collection starts empty so no stale members are inferred.
           */ (source: ts.Expression): void => {
            const symbols: Set<ts.Symbol> = Expression.lookup(guarded, source).getOr(
              new Set<ts.Symbol>(),
            )
            symbols.add(fact.value.symbol)
            guarded.set(source, symbols)
          })
        }
      }
      ts.forEachChild(child, (node: ts.Node): void => inspect(node, position))
    }
    statements.forEach(inspect)
    const regions: Region[] = []
    for (const [symbol, range] of ranges) {
      if (range.count < 2) continue
      const previous: Option<Region> = Expression.last(regions)
      if (previous.isNone() || range.first > previous.value.last)
        regions.push({ first: range.first, last: range.last, symbols: [symbol] })
      else {
        previous.value.last = Math.max(previous.value.last, range.last)
        previous.value.symbols.push(symbol)
      }
    }
    const walkRange = (start: number, end: number, state: Lengths): boolean => {
      for (let i: number = start; i < end; i += 1) {
        const statement: Option<ts.Statement> = Expression.item(statements, i)
        if (statement.isSome() && !this.walk(statement.value, state)) return false
      }
      return true
    }
    let next: number = 0
    for (const region of regions) {
      if (!walkRange(next, region.first, lengths)) return false
      const run = (index: number, path: Lengths): boolean => {
        const symbol: Option<ts.Symbol> = Expression.item(region.symbols, index)
        if (symbol.isNone()) return walkRange(region.first, region.last + 1, path)
        const paths: Lengths[] = []
        for (const value of [true, false]) {
          const branch: Map<ts.Expression, number> = new Map(path)
          if (this.conditions.assuming(symbol.value, value, (): boolean => run(index + 1, branch)))
            paths.push(branch)
        }
        if (paths.length === 0) return false
        const first: Option<Lengths> = Expression.item(paths, 0)
        if (first.isSome()) for (const [array, size] of first.value) path.set(array, size)
        this.join(path, paths)
        return true
      }
      if (!run(0, lengths)) return false
      next = region.last + 1
    }
    return walkRange(next, statements.length, lengths)
  }

  /**
   * @fallback No proven match stays false so analysis does not invent a branch.
   * @fallback No recorded index starts at zero and preserves the first-slot convention.
   */
  private walk(node: ts.Node, lengths: Lengths): boolean {
    if (ts.isFunctionLike(node) || ts.isTypeNode(node)) return true
    if (ts.isBlock(node) || ts.isSourceFile(node)) return this.statements(node, lengths)
    if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) {
      const condition: ts.Expression = ts.isIfStatement(node) ? node.expression : node.condition
      const yes: ts.Node = ts.isIfStatement(node) ? node.thenStatement : node.whenTrue
      const no: Option<ts.Node> = ts.isIfStatement(node)
        ? Option.fromUndefined(node.elseStatement)
        : Option.Some(node.whenFalse)
      this.walk(condition, lengths)
      const test: Option<boolean> = Option.fromUndefined(this.conditions.evaluate(condition))
      if (test.mapOr(false, (value: boolean): boolean => value)) return this.walk(yes, lengths)
      if (test.mapOr(false, (value: boolean): boolean => !value))
        return no.isNone() || this.walk(no.value, lengths)
      return this.branch(yes, no, lengths)
    }
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    ) {
      this.walk(node.left, lengths)
      if (node.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken) {
        const value: Option<boolean> = Option.fromUndefined(this.conditions.evaluate(node.left))
        const required: boolean = node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
        if (value.isSome()) return value.value !== required || this.walk(node.right, lengths)
      }
      return this.branch(node.right, Option.None(), lengths)
    }
    if (ts.isSwitchStatement(node)) return this.selection(node, lengths)
    if (ts.isWhileStatement(node) && ts.isBinaryExpression(node.expression)) {
      const { left, right, operatorToken }: ts.BinaryExpression = node.expression
      const body: Option<ts.Statement> =
        ts.isBlock(node.statement) && node.statement.statements.length === 1
          ? Expression.item(node.statement.statements, 0)
          : Option.Some(node.statement)
      if (
        ts.isPropertyAccessExpression(left) &&
        left.name.text === 'length' &&
        body.isSome() &&
        ts.isExpressionStatement(body.value) &&
        ts.isCallExpression(body.value.expression) &&
        ts.isPropertyAccessExpression(body.value.expression.expression) &&
        ['pop', 'shift'].includes(body.value.expression.expression.name.text)
      ) {
        const array: ts.Expression = this.array(left.expression)
        const threshold: ts.Type = this.checker.getTypeAtLocation(right)
        if (
          ts.isArrayLiteralExpression(array) &&
          this.array(body.value.expression.expression.expression) === array &&
          threshold.isNumberLiteral() &&
          (operatorToken.kind === ts.SyntaxKind.GreaterThanToken ||
            operatorToken.kind === ts.SyntaxKind.GreaterThanEqualsToken)
        ) {
          const size: Option<number> = Expression.lookup(lengths, array)
          const limit: number =
            operatorToken.kind === ts.SyntaxKind.GreaterThanToken
              ? Math.floor(threshold.value)
              : Math.ceil(threshold.value) - 1
          if (size.isSome() && limit >= 0) {
            lengths.set(array, Math.min(size.value, limit))
            return true
          }
        }
      }
    }
    if (ts.isForOfStatement(node) || ts.isForInStatement(node) || ts.isWhileStatement(node)) {
      this.walk(node.expression, lengths)
      const iterable: ts.Expression = this.array(node.expression)
      if (ts.isForOfStatement(node) && lengths.has(iterable) && ts.isBlock(node.statement)) {
        const tail: Option<ts.Statement> = Expression.last(node.statement.statements)
        const increment: Option<ts.Expression> = tail.flatMap(
          (statement: ts.Statement): Option<ts.Expression> =>
            ts.isExpressionStatement(statement)
              ? Option.Some(statement.expression)
              : Option.None(),
        )
        const counter: Option<ts.Symbol> = increment.flatMap(
          (value: ts.Expression): Option<ts.Symbol> =>
            (ts.isPostfixUnaryExpression(value) || ts.isPrefixUnaryExpression(value)) &&
            value.operator === ts.SyntaxKind.PlusPlusToken
              ? Expression.symbol(value.operand, this.checker)
              : Option.None(),
        )
        const variable: Option<ts.Declaration> = counter.flatMap(
          (symbol: ts.Symbol): Option<ts.Declaration> =>
            Option.fromUndefined(symbol.valueDeclaration),
        )
        const index: Option<ts.Symbol> =
          variable.isSome() &&
          ts.isVariableDeclaration(variable.value) &&
          Option.fromUndefined(variable.value.initializer)
            .map(
              (init: ts.Expression): boolean =>
                Expression.number(init, this.checker).mapOr(
                  false,
                  (value: number): boolean => value === 0,
                ),
            )
            .getOr(false)
            ? counter
            : Option.None()
        this.visitElements(iterable, node.statement, 'forOf', index, lengths)
        return true
      }
      if (node.expression.kind !== ts.SyntaxKind.FalseKeyword)
        this.repeat(
          node.statement,
          lengths,
          ts.isForOfStatement(node) && ts.isArrayLiteralExpression(iterable)
            ? Expression.lookup(lengths, iterable)
            : Option.None(),
          Option.None(),
        )
      return true
    }
    if (ts.isForStatement(node)) {
      const initial: Option<ts.ForInitializer> = Option.fromUndefined(node.initializer)
      if (initial.isSome()) this.walk(initial.value, lengths)
      const condition: Option<ts.Expression> = Option.fromUndefined(node.condition)
      if (condition.isSome()) this.walk(condition.value, lengths)
      const variable: Option<ts.VariableDeclaration> =
        initial.isSome() && ts.isVariableDeclarationList(initial.value)
          ? Expression.item(initial.value.declarations, 0)
          : Option.None()
      this.repeat(
        node.statement,
        lengths,
        Option.fromUndefined(this.conditions.iterations(node)),
        variable.flatMap(
          (declaration: ts.VariableDeclaration): Option<ts.Symbol> =>
            Expression.symbol(declaration.name, this.checker),
        ),
        variable
          .flatMap(
            (d: ts.VariableDeclaration): Option<ts.Expression> =>
              Option.fromUndefined(d.initializer),
          )
          .flatMap((e: ts.Expression): Option<number> => Expression.number(e, this.checker))
          .getOr(0),
      )
      return true
    }
    ts.forEachChild(node, (child: ts.Node): void => {
      this.walk(child, lengths)
    })
    if (ts.isVariableDeclaration(node) && ts.isArrayBindingPattern(node.name)) {
      const init: Option<ts.Expression> = Option.fromUndefined(node.initializer)
      if (init.isNone()) return true
      const last: Option<ts.ArrayBindingElement> = Expression.last(node.name.elements)
      if (
        last.isSome() &&
        ts.isBindingElement(last.value) &&
        Option.fromUndefined(last.value.dotDotDotToken).isSome() &&
        ts.isIdentifier(last.value.name)
      ) {
        const size: Option<number> = Expression.lookup(lengths, this.array(init.value))
        if (size.isSome())
          lengths.set(last.value.name, Math.max(0, size.value - (node.name.elements.length - 1)))
      }
    }
    if (ts.isArrayLiteralExpression(node)) {
      let size: number = 0
      for (const element of node.elements) {
        const width: Option<number> = ts.isSpreadElement(element)
          ? Expression.lookup(lengths, this.array(element.expression))
          : Option.Some(1)
        if (width.isNone()) return true
        size += width.value
      }
      lengths.set(node, size)
    }
    if (ts.isCallExpression(node)) this.call(node, lengths)
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      this.write(node, lengths)
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken) &&
      ts.isPropertyAccessExpression(node.operand) &&
      node.operand.name.text === 'length' &&
      this.checker.isArrayType(this.checker.getTypeAtLocation(node.operand.expression))
    )
      this.resize(
        node.operand.expression,
        node,
        node.operator === ts.SyntaxKind.PlusPlusToken ? 1 : -1,
        lengths,
      )
    return !ts.isReturnStatement(node) && !ts.isThrowStatement(node)
  }

  private call(node: ts.CallExpression, lengths: Lengths): void {
    const fn: ts.Expression = Expression.constant(node.expression, this.checker)
    if (ts.isPropertyAccessExpression(fn)) {
      const list: ts.Expression = this.array(fn.expression)
      const firstArgument: Option<ts.Expression> = Expression.item(node.arguments, 0)
      if (
        fn.name.text === 'from' &&
        firstArgument.isSome() &&
        Expression.typeSymbol(this.checker.getTypeAtLocation(fn.expression)).mapOr(
          false,
          (symbol: ts.Symbol): boolean => symbol.name === 'ArrayConstructor',
        )
      ) {
        const size: Option<number> = Expression.lookup(lengths, this.array(firstArgument.value))
        if (size.isSome()) lengths.set(node, size.value)
        return
      }
      if (lengths.has(list)) {
        const size: Option<number> = Expression.lookup(lengths, list)
        if (size.isSome()) {
          const name: string = fn.name.text
          if (
            firstArgument.isSome() &&
            [
              'forEach',
              'map',
              'some',
              'every',
              'filter',
              'find',
              'findLast',
              'findIndex',
              'findLastIndex',
            ].includes(name)
          ) {
            const callback: ts.Expression = Expression.constant(firstArgument.value, this.checker)
            if (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) {
              const param: Option<ts.ParameterDeclaration> = Expression.item(callback.parameters, 1)
              this.visitElements(
                list,
                callback.body,
                name,
                param.flatMap(
                  (parameter: ts.ParameterDeclaration): Option<ts.Symbol> =>
                    Expression.symbol(parameter.name, this.checker),
                ),
                lengths,
              )
            }
          }
          const edit: Option<ArrayEdit> = ArrayEdit.read(node, size.value, this.checker)
          if (edit.isSome()) {
            let width: number = 0
            for (const item of edit.value.inserted) {
              const count: Option<number> = ts.isSpreadElement(item)
                ? Expression.lookup(lengths, this.array(item.expression))
                : Option.Some(1)
              if (count.isNone()) {
                lengths.delete(list)
                return
              }
              width += count.value
            }
            lengths.set(list, size.value - edit.value.removed + width)
            if (name === 'splice') lengths.set(node, edit.value.removed)
          } else if (['map', 'toReversed', 'toSorted'].includes(name)) lengths.set(node, size.value)
          else if (name === 'slice') {
            const range: Option<ArrayEdit> = ArrayEdit.slice(node, size.value, this.checker)
            if (range.isSome()) lengths.set(node, range.value.removed)
          } else if (name === 'concat') {
            let total: number = size.value
            for (const arg of node.arguments) {
              const type: ts.Type = this.checker.getTypeAtLocation(arg)
              const width: Option<number> =
                this.checker.isArrayType(type) || this.checker.isTupleType(type)
                  ? Expression.lookup(lengths, this.array(arg))
                  : Option.Some(1)
              if (width.isNone()) return
              total += width.value
            }
            lengths.set(node, total)
            return
          } else if (name === 'splice' || name === 'push' || name === 'unshift')
            lengths.delete(list)
        }
      }
    }
    const args: ts.Expression[] = node.arguments.map(
      (arg: ts.Expression): ts.Expression => this.array(arg),
    )
    const local: Option<ts.FunctionLikeDeclaration> =
      ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)
        ? Option.Some(fn)
        : Expression.signature(node, this.checker).flatMap(
            (signature: ts.Signature): Option<ts.FunctionLikeDeclaration> => {
              const declaration: Option<ts.Declaration> = Option.fromUndefined(
                signature.declaration,
              )
              if (
                declaration.isSome() &&
                (ts.isFunctionDeclaration(declaration.value) ||
                  ts.isFunctionExpression(declaration.value) ||
                  ts.isArrowFunction(declaration.value) ||
                  ts.isMethodDeclaration(declaration.value))
              )
                return Option.Some(declaration.value)
              return Option.None()
            },
          )
    if (
      local.isSome() &&
      (ts.isFunctionDeclaration(local.value) ||
        ts.isFunctionExpression(local.value) ||
        ts.isArrowFunction(local.value) ||
        (ts.isMethodDeclaration(local.value) &&
          args.some((arg: ts.Expression): boolean => lengths.has(arg)))) &&
      local.value.getSourceFile() === node.getSourceFile() &&
      !this.active.has(local.value)
    ) {
      this.active.add(local.value)
      const bound: ts.Symbol[] = []
      for (const [index, parameter] of local.value.parameters.entries()) {
        const argument: Option<ts.Expression> = Expression.item(args, index)
        if (argument.isNone() || !lengths.has(argument.value)) continue
        const symbol: Option<ts.Symbol> = Expression.symbol(parameter.name, this.checker)
        if (symbol.isSome()) {
          bound.push(symbol.value)
          this.parameters.set(symbol.value, argument.value)
        }
      }
      const body: Option<ts.ConciseBody> = Option.fromUndefined(local.value.body)
      if (body.isSome()) this.walk(body.value, lengths)
      for (const symbol of bound) this.parameters.delete(symbol)
      this.active.delete(local.value)
      return
    }
    for (const value of args) {
      lengths.delete(value)
    }
  }

  private resize(receiver: ts.Expression, site: ts.Node, delta: number, lengths: Lengths): void {
    const list: ts.Expression = this.array(receiver)
    const size: Option<number> = Expression.lookup(lengths, list)
    if (delta > 0 || !Number.isInteger(delta) || (size.isSome() && size.value + delta < 0))
      this.invalid(site)
    else if (size.isSome()) lengths.set(list, size.value + delta)
  }

  private write(node: ts.BinaryExpression, lengths: Lengths): void {
    const target: ts.Expression = node.left
    if (!ts.isElementAccessExpression(target) && !ts.isPropertyAccessExpression(target)) return
    const receiver: ts.LeftHandSideExpression = target.expression
    if (!this.checker.isArrayType(this.checker.getTypeAtLocation(receiver))) return
    const index: boolean = ts.isElementAccessExpression(target)
    if (ts.isPropertyAccessExpression(target) && target.name.text !== 'length') return
    const argument: ts.Expression = ts.isElementAccessExpression(target)
      ? target.argumentExpression
      : node.right
    const n: Option<number> = Expression.number(argument, this.checker)
    const list: ts.Expression = this.array(receiver)
    const size: Option<number> = Expression.lookup(lengths, list)
    if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken && size.isSome()) {
      const input: ts.Expression = Expression.memberExpression(argument)
      const relative: ts.Expression = ts.isBinaryExpression(input) ? input.left : input
      if (
        ts.isPropertyAccessExpression(relative) &&
        relative.name.text === 'length' &&
        this.array(relative.expression) === list
      ) {
        if (!ts.isBinaryExpression(input)) {
          if (index) lengths.set(list, size.value + 1)
          return
        }
        const offset: ts.Type = this.checker.getTypeAtLocation(input.right)
        if (
          !index &&
          offset.isNumberLiteral() &&
          (input.operatorToken.kind === ts.SyntaxKind.AsteriskToken ||
            input.operatorToken.kind === ts.SyntaxKind.SlashToken ||
            input.operatorToken.kind === ts.SyntaxKind.PercentToken)
        ) {
          const n: number = offset.value
          const updated: number =
            input.operatorToken.kind === ts.SyntaxKind.AsteriskToken
              ? size.value * n
              : input.operatorToken.kind === ts.SyntaxKind.SlashToken
                ? size.value / n
                : size.value % n
          this.resize(receiver, argument, updated - size.value, lengths)
          return
        }
        if (
          offset.isNumberLiteral() &&
          (input.operatorToken.kind === ts.SyntaxKind.PlusToken ||
            input.operatorToken.kind === ts.SyntaxKind.MinusToken)
        ) {
          const delta: number =
            input.operatorToken.kind === ts.SyntaxKind.PlusToken ? offset.value : -offset.value
          if (!index) this.resize(receiver, argument, delta, lengths)
          else if (delta > 0 || !Number.isInteger(delta) || size.value + delta < 0)
            this.invalid(argument)
          else if (delta === 0) lengths.set(list, size.value + 1)
          return
        }
      }
    }
    if (n.isNone()) {
      lengths.delete(list)
      return
    }
    const op: ts.BinaryOperator = node.operatorToken.kind
    if (!index && (op === ts.SyntaxKind.PlusEqualsToken || op === ts.SyntaxKind.MinusEqualsToken)) {
      this.resize(
        receiver,
        argument,
        op === ts.SyntaxKind.PlusEqualsToken ? n.value : -n.value,
        lengths,
      )
      return
    }
    if (
      !index &&
      size.isSome() &&
      (op === ts.SyntaxKind.AsteriskEqualsToken ||
        op === ts.SyntaxKind.SlashEqualsToken ||
        op === ts.SyntaxKind.PercentEqualsToken)
    ) {
      const updated: number =
        op === ts.SyntaxKind.AsteriskEqualsToken
          ? size.value * n.value
          : op === ts.SyntaxKind.SlashEqualsToken
            ? size.value / n.value
            : size.value % n.value
      this.resize(receiver, argument, updated - size.value, lengths)
      return
    }
    if (!index && op !== ts.SyntaxKind.EqualsToken) {
      lengths.delete(list)
      return
    }
    if (!Number.isInteger(n.value) || n.value < 0 || (size.isSome() && n.value > size.value))
      this.invalid(argument)
    else if (size.isSome()) lengths.set(list, index ? Math.max(n.value + 1, size.value) : n.value)
  }

  private invalid(node: ts.Node): void {
    if (this.reported.has(node)) return
    this.reported.add(node)
    this.report(node.getStart(), '数组下标和长度必须是非负整数，写入不能跳过元素。')
  }
}
