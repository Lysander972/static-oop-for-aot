import { Option } from '../runtime/Boxed.js'
import ts from 'typescript'
import { OptionFlow } from './OptionFlow.js'
import { Expression } from './Expression.js'
import { ArrayEdit, type RestBinding } from './ArrayEdit.js'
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
  private readonly checker: ts.TypeChecker
  private readonly options: OptionFlow
  private readonly stable: Map<ts.Symbol, boolean> = new Map<ts.Symbol, boolean>()
  private readonly known: Map<ts.Symbol, boolean> = new Map<ts.Symbol, boolean>()
  private readonly arguments: Map<ts.Symbol, FlowFact> = new Map<ts.Symbol, FlowFact>()
  private readonly numbers: Map<ts.Symbol, number> = new Map<ts.Symbol, number>()

  public constructor(checker: ts.TypeChecker) {
    this.checker = checker
    this.options = new OptionFlow(checker)
  }

  public static selected(part: ts.Statement, truth: Option<boolean>): Option<ts.Statement> {
    return ts.isIfStatement(part) && truth.isSome()
      ? truth.value
        ? Option.Some(part.thenStatement)
        : Option.fromUndefined(part.elseStatement)
      : Option.Some(part)
  }

  /** Conditions required to reach a read, including the other side of a terminating guard. */
  public required(use: ts.Node, block: ts.Node): Guard[] {
    const facts: Guard[] = []
    const exits = (branch: ts.Statement): boolean => {
      const last: Option<ts.Statement> = ts.isBlock(branch)
        ? Expression.last(branch.statements)
        : Option.Some(branch)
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
      const symbol: Option<ts.Symbol> = Expression.symbol(node, this.checker)
      const declaration: Option<ts.Declaration> = Expression.declaration(node, this.checker)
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
        const writes = /**
         * @fallback No proven match stays false so analysis does not invent a branch.
         */ (part: ts.Node): boolean => {
          if (
            ts.isBinaryExpression(part) &&
            part.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
            part.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
            Expression.symbol(part.left, this.checker).mapOr(
              false,
              (found: ts.Symbol): boolean => found === symbol.value,
            )
          )
            return true
          return Option.fromUndefined(ts.forEachChild(part, writes)).getOr(false)
        }
        this.stable.set(symbol.value, !writes(declaration.value.parent))
      }
      if (Expression.lookup(this.stable, symbol.value).mapOr(false, (stable: boolean): boolean => stable)) {
        const actual: Option<FlowFact> = Expression.lookup(this.arguments, symbol.value)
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
    const block: Option<ts.BlockLike> = ArrayEdit.block(origin)
    if (block.isNone()) return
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
    collect(
      ArrayEdit.rest(origin)
        .flatMap((rest: RestBinding): Option<ts.Expression> => Option.fromUndefined(rest.owner.initializer))
        .getOr(origin),
    )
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
    for (const statement of block.value.statements) spreads(statement)
    const guard = /**
     * @fallback No recorded index starts at zero and preserves the first-slot convention.
     */ (condition: ts.Expression): void => {
      const fact: Option<FlowFact> = Option.fromUndefined(this.test(condition))
      if (fact.isSome() && Option.fromUndefined(this.evaluate(condition)).isNone())
        uses.set(fact.value.symbol, Expression.lookup(uses, fact.value.symbol).getOr(0) + 1)
    }
    if (ts.isConditionalExpression(origin)) guard(origin.condition)
    for (const statement of block.value.statements) {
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
      const touches = /**
       * @fallback No proven match stays false so analysis does not invent a branch.
       */ (node: ts.Node): boolean => {
        if (ts.isIdentifier(node) && sources.has(identity(node))) return true
        if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) return true
        return Option.fromUndefined(ts.forEachChild(node, touches)).getOr(false)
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
    if (ts.isParenthesizedExpression(expression)) {
      const inner: Option<boolean> = Option.fromUndefined(this.evaluate(expression.expression))
      if (inner.isNone()) return
      return inner.value
    }
    const test: Option<boolean> = this.options.test(expression)
    if (test.isSome()) return test.value
    if (expression.kind === ts.SyntaxKind.TrueKeyword) return true
    if (expression.kind === ts.SyntaxKind.FalseKeyword) return false
    if (ts.isConditionalExpression(expression)) {
      const value: Option<boolean> = Option.fromUndefined(this.evaluate(expression.condition))
      if (value.isSome()) {
        const branch: Option<boolean> = Option.fromUndefined(
          this.evaluate(value.value ? expression.whenTrue : expression.whenFalse),
        )
        if (branch.isNone()) return
        return branch.value
      }
      const yes: Option<boolean> = this.when(
        expression.condition,
        true,
        (): Option<boolean> => Option.fromUndefined(this.evaluate(expression.whenTrue)),
      )
      const no: Option<boolean> = this.when(
        expression.condition,
        false,
        (): Option<boolean> => Option.fromUndefined(this.evaluate(expression.whenFalse)),
      )
      if (yes.isSome() && no.isSome() && yes.value === no.value) return yes.value
      return
    }
    if (
      ts.isPrefixUnaryExpression(expression) &&
      expression.operator === ts.SyntaxKind.ExclamationToken
    ) {
      const value: Option<boolean> = Option.fromUndefined(this.evaluate(expression.operand))
      if (value.isNone()) return
      return !value.value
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
        if (left.mapOr(false, (value: boolean): boolean => value === stop)) return stop
        const right: Option<boolean> = this.when(
          expression.left,
          !stop,
          (): Option<boolean> => Option.fromUndefined(this.evaluate(expression.right)),
        )
        if (right.mapOr(false, (value: boolean): boolean => value === stop)) return stop
        if (left.isNone() || right.isNone()) return
        return right.value
      }
      const literal = (part: ts.Expression): Option<number> => {
        const symbol: Option<ts.Symbol> = Expression.symbol(part, this.checker)
        return symbol.isSome() && this.numbers.has(symbol.value)
          ? Expression.lookup(this.numbers, symbol.value)
          : Expression.number(part, this.checker)
      }
      const left: Option<number> = literal(expression.left)
      const right: Option<number> = literal(expression.right)
      if (left.isSome() && right.isSome()) {
        const compared: Option<boolean> = Option.fromUndefined(
          FlowConditions.compare(left.value, right.value, expression.operatorToken.kind),
        )
        if (compared.isNone()) return
        return compared.value
      }
    }
    const fact: Option<FlowFact> = Option.fromUndefined(this.test(expression))
    if (fact.isNone()) return
    const value: Option<boolean> = Expression.lookup(this.known, fact.value.symbol)
    if (value.isNone()) return
    return value.value === fact.value.positive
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
      const guard: Option<Guard> = Expression.item(required, index)
      if (guard.isNone()) return run()
      return this.when(guard.value.condition, guard.value.truth, (): T => apply(index + 1))
    }
    return apply(0)
  }

  public mayBeUndefined(argument: ts.VariableDeclaration['initializer']): boolean {
    const value: Option<ts.Expression> = Option.fromUndefined(argument)
    if (value.isNone()) return true
    const type: ts.Type = this.checker.getTypeAtLocation(this.select(value.value))
    return (type.isUnion() ? type.types : [type]).some(
      (part: ts.Type): boolean => (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0,
    )
  }

  public withArguments<T>(
    fn: ts.SignatureDeclaration,
    args: readonly ts.Expression[],
    run: () => T,
  ): T {
    const parameters: ts.ParameterDeclaration[] = fn.parameters.filter(
      (p: ts.ParameterDeclaration): boolean => !ts.isIdentifier(p.name) || p.name.text !== 'this',
    )
    const apply = (index: number): T => {
      for (let i: number = index; i < parameters.length; i += 1) {
        const parameter: Option<ts.ParameterDeclaration> = Expression.item(parameters, i)
        if (parameter.isNone() || !ts.isIdentifier(parameter.value.name)) continue
        const arg: Option<ts.Expression> =
          i < args.length
            ? Expression.item(args, i)
            : Option.fromUndefined(parameter.value.initializer)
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
        const next: number = i + 1
        if (value.isSome() && fact.isSome())
          return this.assuming(fact.value.symbol, value.value, (): T => apply(next))
        const origin: Option<FlowFact> = Option.fromUndefined(this.test(arg.value))
        if (fact.isSome() && origin.isSome() && origin.value.symbol !== fact.value.symbol) {
          this.arguments.set(fact.value.symbol, origin.value)
          try {
            return apply(next)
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
    const old: Option<boolean> = Expression.lookup(this.known, symbol)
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
    symbol: Option<ts.Symbol>,
    index: number,
    run: () => T,
  ): T {
    if (symbol.isNone()) return run()
    const old: Option<number> = Expression.lookup(this.numbers, symbol.value)
    this.numbers.set(symbol.value, index)
    try {
      return run()
    } finally {
      if (old.isNone()) this.numbers.delete(symbol.value)
      else this.numbers.set(symbol.value, old.value)
    }
  }

  public iterations(node: ts.ForStatement): ReturnType<Option<number>['toUndefined']> {
    const initializer: Option<ts.ForInitializer> = Option.fromUndefined(node.initializer)
    const condition: Option<ts.Expression> = Option.fromUndefined(node.condition)
    const incrementor: Option<ts.Expression> = Option.fromUndefined(node.incrementor)
    if (
      initializer.isNone() ||
      !ts.isVariableDeclarationList(initializer.value) ||
      condition.isNone() ||
      !ts.isBinaryExpression(condition.value) ||
      incrementor.isNone() ||
      !(
        ts.isPostfixUnaryExpression(incrementor.value) ||
        ts.isPrefixUnaryExpression(incrementor.value)
      ) ||
      incrementor.value.operator !== ts.SyntaxKind.PlusPlusToken
    )
      return
    const counter: Option<ts.VariableDeclaration> = Expression.item(initializer.value.declarations, 0)
    const start: Option<ts.Expression> = counter.flatMap(
      (item: ts.VariableDeclaration): Option<ts.Expression> =>
        Option.fromUndefined(item.initializer),
    )
    if (
      counter.isNone() ||
      start.isNone() ||
      !ts.isNumericLiteral(start.value) ||
      !ts.isNumericLiteral(condition.value.right) ||
      !Expression.declaration(condition.value.left, this.checker).mapOr(
        false,
        (found: ts.Declaration): boolean => found === counter.value,
      ) ||
      !Expression.declaration(incrementor.value.operand, this.checker).mapOr(
        false,
        (found: ts.Declaration): boolean => found === counter.value,
      )
    )
      return
    const comparison: ts.BinaryOperator = condition.value.operatorToken.kind
    if (
      comparison !== ts.SyntaxKind.LessThanToken &&
      comparison !== ts.SyntaxKind.LessThanEqualsToken
    )
      return
    return Math.max(
      0,
      Number(condition.value.right.text) -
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
