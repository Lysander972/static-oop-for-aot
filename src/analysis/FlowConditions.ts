import { Option } from '@bloodyowl/boxed'
import ts from 'typescript'
import { Expression } from './Expression.js'
import { ArrayEdit } from './ArrayEdit.js'
export interface Guard {
  readonly condition: ts.Expression
  readonly truth: boolean
}
export interface FlowFact {
  readonly symbol: ts.Symbol
  readonly positive: boolean
}

/** A fact is reusable only while its source has a single value. */
export class FlowConditions {
  private readonly stable: Map<ts.Symbol, boolean> = new Map<ts.Symbol, boolean>()
  private readonly known: Map<ts.Symbol, boolean> = new Map<ts.Symbol, boolean>()
  private readonly arguments: Map<ts.Symbol, FlowFact> = new Map<ts.Symbol, FlowFact>()
  private readonly numbers: Map<ts.Symbol, number> = new Map<ts.Symbol, number>()

  public constructor(private readonly checker: ts.TypeChecker) {}

  /** Conditions required to reach a read, including the other side of a terminating guard. */
  public required(use: ts.Node, block: ts.Node): Guard[] {
    const facts: Guard[] = []
    const exits = (branch: ts.Statement): boolean => {
      const last: Option<ts.Statement> = Option.fromUndefined(
        ts.isBlock(branch) ? branch.statements.at(-1) : branch,
      )
      return last.isSome() && (ts.isReturnStatement(last.value) || ts.isThrowStatement(last.value))
    }
    for (
      let child: ts.Node = use;
      child !== block && !ts.isSourceFile(child) && !ts.isFunctionLike(child.parent);
      child = child.parent
    ) {
      const parent: ts.Node = child.parent
      if (ts.isIfStatement(parent) && parent.expression !== child)
        facts.push({ condition: parent.expression, truth: parent.thenStatement === child })
      if (!ts.isBlock(parent) && !ts.isSourceFile(parent)) continue
      for (const statement of parent.statements) {
        if (statement.end > child.pos) break
        if (!ts.isIfStatement(statement)) continue
        const alternative: Option<ts.Statement> = Option.fromUndefined(statement.elseStatement)
        if (exits(statement.thenStatement))
          facts.push({ condition: statement.expression, truth: false })
        else if (alternative.isSome() && exits(alternative.value))
          facts.push({ condition: statement.expression, truth: true })
      }
    }
    return facts
  }

  public test(expression: ts.Expression): ReturnType<Option<FlowFact>['toUndefined']> {
    let node: ts.Expression = Expression.memberExpression(expression)
    let positive: boolean = true
    const seen: Set<ts.Node> = new Set<ts.Node>()
    while (!seen.has(node)) {
      seen.add(node)
      if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
        positive = !positive
        node = Expression.memberExpression(node.operand)
        continue
      }
      if (!ts.isIdentifier(node)) return
      const symbol: Option<ts.Symbol> = Option.fromUndefined(this.checker.getSymbolAtLocation(node))
      const declaration: Option<ts.Declaration> = Option.fromUndefined(
        symbol.toUndefined()?.valueDeclaration,
      )
      if (symbol.isNone() || declaration.isNone()) return
      if (
        ts.isVariableDeclaration(declaration.value) &&
        ts.isVariableDeclarationList(declaration.value.parent) &&
        (declaration.value.parent.flags & ts.NodeFlags.Const) !== 0
      ) {
        const initial: Option<ts.Expression> = Option.fromUndefined(declaration.value.initializer)
        if (initial.isNone()) return
        const source: ts.Expression = Expression.memberExpression(initial.value)
        if (ts.isIdentifier(source) || ts.isPrefixUnaryExpression(source)) {
          node = source
          continue
        }
        return { symbol: symbol.value, positive }
      }
      if (!ts.isParameter(declaration.value)) return
      if (!this.stable.has(symbol.value)) {
        const writes = (part: ts.Node): ReturnType<typeof ts.forEachChild<true>> => {
          if (
            ts.isBinaryExpression(part) &&
            part.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            part.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
            this.checker.getSymbolAtLocation(part.left) === symbol.value
          )
            return true
          return ts.forEachChild(part, writes)
        }
        this.stable.set(symbol.value, !writes(declaration.value.parent))
      }
      if (this.stable.get(symbol.value) === true) {
        const actual: Option<FlowFact> = Option.fromUndefined(this.arguments.get(symbol.value))
        return actual.isSome()
          ? { symbol: actual.value.symbol, positive: actual.value.positive === positive }
          : { symbol: symbol.value, positive }
      }
      return
    }
  }

  /** Reuse a stable decision across a copy, an edit and a subsequent read. */
  /** @fallback A non-rest value is its own collection origin.
   * @fallback The first guard starts a new use count. */
  public collectionGuard(
    origin: ts.Expression,
    use: ts.Node,
    identity: (input: ts.Expression) => ts.Expression,
  ): ReturnType<ts.TypeChecker['getSymbolAtLocation']> {
    const block: ReturnType<typeof ArrayEdit.block> = ArrayEdit.block(origin)
    if (typeof block === 'undefined') return
    const uses: Map<ts.Symbol, number> = new Map<ts.Symbol, number>()
    const sources: Set<ts.Expression> = new Set<ts.Expression>([origin])
    const collect = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) return
      if (ts.isIdentifier(node)) {
        const source: ts.Expression = identity(node)
        if (
          !sources.has(source) &&
          (ts.isCallExpression(source) || ts.isArrayLiteralExpression(source))
        ) {
          sources.add(source)
          collect(source)
        }
      }
      ts.forEachChild(node, collect)
    }
    collect(ArrayEdit.rest(origin)?.owner.initializer ?? origin)
    // A spread reads another sequence at the mutation site. Both sequences
    // must use the same branch even when the guard occurs just once.
    const combined: Set<ts.CallExpression> = new Set()
    const spreads = (node: ts.Node): void => {
      if (ts.isFunctionLike(node) || node.pos >= use.pos) return
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        sources.has(identity(node.expression.expression)) &&
        node.arguments.some(ts.isSpreadElement)
      ) {
        combined.add(node)
        for (const arg of node.arguments) if (ts.isSpreadElement(arg)) collect(arg.expression)
      }
      ts.forEachChild(node, spreads)
    }
    for (const statement of block.statements) spreads(statement)
    const guard = (condition: ts.Expression): void => {
      const fact: Option<FlowFact> = Option.fromUndefined(this.test(condition))
      if (fact.isSome() && Option.fromUndefined(this.evaluate(condition)).isNone())
        uses.set(fact.value.symbol, Option.fromUndefined(uses.get(fact.value.symbol)).getOr(0) + 1)
    }
    if (ts.isConditionalExpression(origin)) guard(origin.condition)
    for (const statement of block.statements) {
      if (statement.pos >= use.pos) break
      if (ts.isVariableStatement(statement)) {
        for (const variable of statement.declarationList.declarations) {
          const init: Option<ts.Expression> = Option.fromUndefined(variable.initializer)
          if (
            init.isSome() &&
            ts.isConditionalExpression(init.value) &&
            (identity(init.value.whenTrue) === origin || identity(init.value.whenFalse) === origin)
          ) {
            const choice: Option<FlowFact> = Option.fromUndefined(this.test(init.value.condition))
            if (
              choice.isSome() &&
              Option.fromUndefined(this.evaluate(init.value.condition)).isNone()
            )
              uses.set(choice.value.symbol, 2)
          }
        }
      }
      const touches = (node: ts.Node): ReturnType<typeof ts.forEachChild<true>> => {
        if (ts.isIdentifier(node) && sources.has(identity(node))) return true
        if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return true
        return ts.forEachChild(node, touches)
      }
      if (!touches(statement)) continue
      if (ts.isIfStatement(statement)) guard(statement.expression)
      if (ts.isExpressionStatement(statement)) {
        const value: ts.Expression = Expression.memberExpression(statement.expression)
        if (ts.isConditionalExpression(value)) guard(value.condition)
        if (
          ts.isBinaryExpression(value) &&
          (value.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
            value.operatorToken.kind === ts.SyntaxKind.BarBarToken)
        )
          guard(value.left)
      }
    }
    for (const [symbol, count] of uses) if (combined.size > 0 || count >= 2) return symbol
  }

  public evaluate(expression: ts.Expression): ReturnType<Option<boolean>['toUndefined']> {
    if (ts.isParenthesizedExpression(expression)) return this.evaluate(expression.expression)
    if (expression.kind === ts.SyntaxKind.TrueKeyword) return true
    if (expression.kind === ts.SyntaxKind.FalseKeyword) return false
    if (ts.isConditionalExpression(expression)) {
      const value: Option<boolean> = Option.fromUndefined(this.evaluate(expression.condition))
      if (value.isSome())
        return this.evaluate(value.value ? expression.whenTrue : expression.whenFalse)
      const yes: Option<boolean> = Option.fromUndefined(
        this.when(
          expression.condition,
          true,
          (): ReturnType<Option<boolean>['toUndefined']> => this.evaluate(expression.whenTrue),
        ),
      )
      const no: Option<boolean> = Option.fromUndefined(
        this.when(
          expression.condition,
          false,
          (): ReturnType<Option<boolean>['toUndefined']> => this.evaluate(expression.whenFalse),
        ),
      )
      return yes.toUndefined() === no.toUndefined() ? yes.toUndefined() : undefined
    }
    if (
      ts.isPrefixUnaryExpression(expression) &&
      expression.operator === ts.SyntaxKind.ExclamationToken
    ) {
      const value: Option<boolean> = Option.fromUndefined(this.evaluate(expression.operand))
      return value.isNone() ? undefined : !value.value
    }
    if (ts.isBinaryExpression(expression)) {
      const op: ts.BinaryOperator = expression.operatorToken.kind
      if (
        (op === ts.SyntaxKind.EqualsEqualsEqualsToken ||
          op === ts.SyntaxKind.ExclamationEqualsEqualsToken) &&
        (this.checker.getTypeAtLocation(expression.left).flags & ts.TypeFlags.BooleanLike) !== 0 &&
        (this.checker.getTypeAtLocation(expression.right).flags & ts.TypeFlags.BooleanLike) !== 0
      ) {
        const left: Option<boolean> = Option.fromUndefined(this.evaluate(expression.left))
        const right: Option<boolean> = Option.fromUndefined(this.evaluate(expression.right))
        if (left.isSome() && right.isSome())
          return (left.value === right.value) === (op === ts.SyntaxKind.EqualsEqualsEqualsToken)
        const a: Option<FlowFact> = Option.fromUndefined(this.test(expression.left))
        const b: Option<FlowFact> = Option.fromUndefined(this.test(expression.right))
        if (a.isSome() && b.isSome() && a.value.symbol === b.value.symbol)
          return (
            (a.value.positive === b.value.positive) ===
            (op === ts.SyntaxKind.EqualsEqualsEqualsToken)
          )
      }
      if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
        const stop: boolean = op === ts.SyntaxKind.BarBarToken
        const left: Option<boolean> = Option.fromUndefined(this.evaluate(expression.left))
        if (left.toUndefined() === stop) return stop
        const right: Option<boolean> = Option.fromUndefined(
          this.when(
            expression.left,
            !stop,
            (): ReturnType<Option<boolean>['toUndefined']> => this.evaluate(expression.right),
          ),
        )
        if (right.toUndefined() === stop) return stop
        return left.isNone() ? undefined : right.toUndefined()
      }
      const literal = (part: ts.Expression): ReturnType<Option<number>['toUndefined']> => {
        const symbol: Option<ts.Symbol> = Option.fromUndefined(
          this.checker.getSymbolAtLocation(part),
        )
        return symbol.isSome() && this.numbers.has(symbol.value)
          ? this.numbers.get(symbol.value)
          : Expression.number(part, this.checker)
      }
      const left: Option<number> = Option.fromUndefined(literal(expression.left))
      const right: Option<number> = Option.fromUndefined(literal(expression.right))
      if (left.isSome() && right.isSome())
        return FlowConditions.compare(left.value, right.value, expression.operatorToken.kind)
    }
    const fact: Option<FlowFact> = Option.fromUndefined(this.test(expression))
    if (fact.isNone()) return
    const value: Option<boolean> = Option.fromUndefined(this.known.get(fact.value.symbol))
    return value.isNone() ? undefined : value.value === fact.value.positive
  }

  public when<T>(condition: ts.Expression, truth: boolean, run: () => T): T {
    const fact: Option<FlowFact> = Option.fromUndefined(this.test(condition))
    if (fact.isSome()) return this.assuming(fact.value.symbol, fact.value.positive === truth, run)
    const expression: ts.Expression = Expression.memberExpression(condition)
    if (
      ts.isBinaryExpression(expression) &&
      expression.operatorToken.kind ===
        (truth ? ts.SyntaxKind.AmpersandAmpersandToken : ts.SyntaxKind.BarBarToken)
    )
      return this.when(expression.left, truth, (): T => this.when(expression.right, truth, run))
    return run()
  }

  public atUse<T>(use: ts.Node, run: () => T): T {
    const required: Guard[] = this.required(use, use.getSourceFile())
    const apply = (index: number): T => {
      const guard: Option<Guard> = Option.fromUndefined(required[index])
      if (guard.isNone()) return run()
      return this.when(guard.value.condition, guard.value.truth, (): T => apply(index + 1))
    }
    return apply(0)
  }

  public mayBeUndefined(argument: ts.VariableDeclaration['initializer']): boolean {
    if (typeof argument === 'undefined') return true
    const type: ts.Type = this.checker.getTypeAtLocation(this.select(argument))
    return (type.isUnion() ? type.types : [type]).some(
      (part: ts.Type): boolean => (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0,
    )
  }

  public withArguments<T>(
    fn: ts.FunctionLikeDeclaration,
    args: readonly ts.Expression[],
    run: () => T,
  ): T {
    const parameters: ts.ParameterDeclaration[] = fn.parameters.filter(
      (p: ts.ParameterDeclaration): boolean => !ts.isIdentifier(p.name) || p.name.text !== 'this',
    )
    const apply = (index: number): T => {
      for (let i: number = index; i < parameters.length; i++) {
        const parameter: Option<ts.ParameterDeclaration> = Option.fromUndefined(parameters[i])
        if (parameter.isNone() || !ts.isIdentifier(parameter.value.name)) continue
        const arg: Option<ts.Expression> = Option.fromUndefined(
          i < args.length ? args[i] : parameter.value.initializer,
        )
        if (
          arg.isNone() ||
          !(
            (this.checker.getTypeAtLocation(parameter.value.name).flags &
              ts.TypeFlags.BooleanLike) !==
            0
          )
        )
          continue
        const value: Option<boolean> = Option.fromUndefined(this.evaluate(arg.value))
        const fact: Option<FlowFact> = Option.fromUndefined(this.test(parameter.value.name))
        if (value.isSome() && fact.isSome())
          return this.assuming(fact.value.symbol, value.value, (): T => apply(i + 1))
        const origin: Option<FlowFact> = Option.fromUndefined(this.test(arg.value))
        if (fact.isSome() && origin.isSome() && origin.value.symbol !== fact.value.symbol) {
          this.arguments.set(fact.value.symbol, origin.value)
          try {
            return apply(i + 1)
          } finally {
            this.arguments.delete(fact.value.symbol)
          }
        }
      }
      return run()
    }
    return apply(0)
  }

  public assuming<T>(symbol: ts.Symbol, value: boolean, run: () => T): T {
    const old: Option<boolean> = Option.fromUndefined(this.known.get(symbol))
    this.known.set(symbol, value)
    try {
      return run()
    } finally {
      if (old.isNone()) this.known.delete(symbol)
      else this.known.set(symbol, old.value)
    }
  }

  public static compare(
    a: number,
    b: number,
    op: ts.SyntaxKind,
  ): ReturnType<Option<boolean>['toUndefined']> {
    if (op === ts.SyntaxKind.EqualsEqualsEqualsToken) return a === b
    if (op === ts.SyntaxKind.ExclamationEqualsEqualsToken) return a !== b
    if (op === ts.SyntaxKind.LessThanToken) return a < b
    if (op === ts.SyntaxKind.LessThanEqualsToken) return a <= b
    if (op === ts.SyntaxKind.GreaterThanToken) return a > b
    if (op === ts.SyntaxKind.GreaterThanEqualsToken) return a >= b
  }

  public atIndex<T>(
    symbol: ReturnType<ts.TypeChecker['getSymbolAtLocation']>,
    index: number,
    run: () => T,
  ): T {
    if (typeof symbol === 'undefined') return run()
    const old: Option<number> = Option.fromUndefined(this.numbers.get(symbol))
    this.numbers.set(symbol, index)
    try {
      return run()
    } finally {
      if (old.isNone()) this.numbers.delete(symbol)
      else this.numbers.set(symbol, old.value)
    }
  }

  public iterations(node: ts.ForStatement): ReturnType<Option<number>['toUndefined']> {
    const { initializer, condition, incrementor }: ts.ForStatement = node
    if (
      typeof initializer === 'undefined' ||
      !ts.isVariableDeclarationList(initializer) ||
      typeof condition === 'undefined' ||
      !ts.isBinaryExpression(condition) ||
      typeof incrementor === 'undefined' ||
      !(ts.isPostfixUnaryExpression(incrementor) || ts.isPrefixUnaryExpression(incrementor)) ||
      incrementor.operator !== ts.SyntaxKind.PlusPlusToken
    )
      return
    const counter: Option<ts.VariableDeclaration> = Option.fromUndefined(
      initializer.declarations[0],
    )
    const start: Option<ts.Expression> = counter.flatMap(
      (item: ts.VariableDeclaration): Option<ts.Expression> =>
        Option.fromUndefined(item.initializer),
    )
    if (
      counter.isNone() ||
      start.isNone() ||
      !ts.isNumericLiteral(start.value) ||
      !ts.isNumericLiteral(condition.right) ||
      this.checker.getSymbolAtLocation(condition.left)?.valueDeclaration !== counter.value ||
      this.checker.getSymbolAtLocation(incrementor.operand)?.valueDeclaration !== counter.value
    )
      return
    const comparison: ts.BinaryOperator = condition.operatorToken.kind
    if (
      comparison !== ts.SyntaxKind.LessThanToken &&
      comparison !== ts.SyntaxKind.LessThanEqualsToken
    )
      return
    return Math.max(
      0,
      Number(condition.right.text) -
        Number(start.value.text) +
        (comparison === ts.SyntaxKind.LessThanEqualsToken ? 1 : 0),
    )
  }

  public select(expression: ts.Expression): ts.Expression {
    let value: ts.Expression = Expression.constant(expression, this.checker)
    while (ts.isConditionalExpression(value)) {
      const test: Option<boolean> = Option.fromUndefined(this.evaluate(value.condition))
      if (test.isNone()) break
      value = Expression.constant(test.value ? value.whenTrue : value.whenFalse, this.checker)
    }
    return value
  }
}
