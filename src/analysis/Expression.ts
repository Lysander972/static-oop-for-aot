import { Option } from '@bloodyowl/boxed'
import ts from 'typescript'

export class Expression {
  private constructor() {}

  public static readonly equality: ReadonlySet<ts.SyntaxKind> = new Set([
    ts.SyntaxKind.EqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsToken,
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ])

  /** Numeric constant from a compile-time expression, when it can be resolved. */
  public static number(
    expression: ts.Expression,
    checker: ts.TypeChecker,
    seen: Set<ts.Node> = new Set<ts.Node>(),
  ): Option<number> {
    const node: ts.Expression = Expression.constant(expression, checker)
    if (seen.has(node)) return Option.None()
    const type: ts.Type = checker.getTypeAtLocation(node)
    if (type.isNumberLiteral()) return Option.Some(type.value)
    if (!ts.isBinaryExpression(node)) return Option.None()
    seen.add(node)
    const left: Option<number> = Expression.number(node.left, checker, seen)
    const right: Option<number> = Expression.number(node.right, checker, seen)
    seen.delete(node)
    if (left.isNone() || right.isNone()) return Option.None()
    const op: ts.SyntaxKind = node.operatorToken.kind
    if (op === ts.SyntaxKind.PlusToken) return Option.Some(left.value + right.value)
    if (op === ts.SyntaxKind.MinusToken) return Option.Some(left.value - right.value)
    if (op === ts.SyntaxKind.AsteriskToken) return Option.Some(left.value * right.value)
    if (op === ts.SyntaxKind.SlashToken) return Option.Some(left.value / right.value)
    if (op === ts.SyntaxKind.PercentToken) return Option.Some(left.value % right.value)
    if (op === ts.SyntaxKind.AsteriskAsteriskToken) return Option.Some(left.value ** right.value)
    return Option.None()
  }

  public static constraint(type: ts.Type, checker: ts.TypeChecker): ts.Type {
    if (!type.isTypeParameter()) return type
    const bound: Option<ts.Type> = Option.fromUndefined(checker.getBaseConstraintOfType(type))
    return bound.isSome() ? bound.value : type
  }

  public static constant(expression: ts.Expression, checker: ts.TypeChecker): ts.Expression {
    let value: ts.Expression = Expression.memberExpression(expression)
    const visited: Set<ts.Expression> = new Set<ts.Expression>()
    while (ts.isIdentifier(value) && !visited.has(value)) {
      visited.add(value)
      const symbol: Option<ts.Symbol> = Expression.symbol(value, checker)
      if (symbol.isNone()) break
      const resolved: ts.Symbol =
        (symbol.value.flags & ts.SymbolFlags.Alias) !== 0
          ? checker.getAliasedSymbol(symbol.value)
          : symbol.value
      const variable: Option<ts.Declaration> = Option.fromUndefined(resolved.valueDeclaration)
      if (
        variable.isNone() ||
        !ts.isVariableDeclaration(variable.value) ||
        !ts.isVariableDeclarationList(variable.value.parent) ||
        (variable.value.parent.flags & ts.NodeFlags.Const) === 0
      )
        break
      const initializer: Option<ts.Expression> = Option.fromUndefined(variable.value.initializer)
      if (initializer.isNone()) break
      value = Expression.memberExpression(initializer.value)
    }
    return value
  }

  public static item<T>(items: readonly T[], index: number): Option<T> {
    return Option.fromUndefined(items.at(index))
  }

  public static last<T>(items: readonly T[]): Option<T> {
    return Option.fromUndefined(items.at(-1))
  }

  public static lookup<K, V>(table: ReadonlyMap<K, V>, key: K): Option<V> {
    return Option.fromUndefined(table.get(key))
  }

  public static weakLookup<K extends object, V>(table: WeakMap<K, V>, key: K): Option<V> {
    return Option.fromUndefined(table.get(key))
  }

  public static boxedName(call: ts.CallExpression, checker: ts.TypeChecker): Option<string> {
    if (!ts.isPropertyAccessExpression(call.expression)) return Option.None()
    const declaration: Option<NonNullable<ts.Signature['declaration']>> =
      Expression.signatureDeclaration(call, checker)
    if (declaration.isNone()) return Option.None()
    const file: string = declaration.value.getSourceFile().fileName.replaceAll('\\', '/')
    if (!file.endsWith('/@bloodyowl/boxed/dist/src/OptionResult.d.ts')) return Option.None()
    return Option.Some(call.expression.name.text)
  }

  public static symbol(node: ts.Node, checker: ts.TypeChecker): Option<ts.Symbol> {
    return Option.fromUndefined(checker.getSymbolAtLocation(node))
  }

  public static signature(call: ts.CallLikeExpression, checker: ts.TypeChecker): Option<ts.Signature> {
    return Option.fromUndefined(checker.getResolvedSignature(call))
  }

  public static signatureDeclaration(
    call: ts.CallLikeExpression,
    checker: ts.TypeChecker,
  ): Option<NonNullable<ts.Signature['declaration']>> {
    return Expression.signature(call, checker).flatMap(
      (signature: ts.Signature): Option<NonNullable<ts.Signature['declaration']>> =>
        Option.fromUndefined(signature.declaration),
    )
  }

  public static constructedClass(
    call: ts.CallLikeExpression,
    checker: ts.TypeChecker,
  ): Option<ts.ClassLikeDeclaration> {
    const declared: Option<NonNullable<ts.Signature['declaration']>> =
      Expression.signatureDeclaration(call, checker)
    if (
      declared.isSome() &&
      ts.isConstructorDeclaration(declared.value) &&
      ts.isClassLike(declared.value.parent)
    )
      return Option.Some(declared.value.parent)
    if (!ts.isCallExpression(call) && !ts.isNewExpression(call)) return Option.None()
    return Expression.symbol(call.expression, checker)
      .map((symbol: ts.Symbol): ts.Symbol =>
        (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol,
      )
      .flatMap(Expression.valueDeclaration)
      .flatMap((declaration: ts.Declaration): Option<ts.ClassLikeDeclaration> =>
        ts.isClassLike(declaration) ? Option.Some(declaration) : Option.None(),
      )
  }

  public static constructorMember(
    owner: ts.ClassLikeDeclaration,
  ): Option<ts.ConstructorDeclaration> {
    return Option.fromUndefined(owner.members.find(ts.isConstructorDeclaration))
  }

  public static declaration(node: ts.Node, checker: ts.TypeChecker): Option<ts.Declaration> {
    return Expression.symbol(node, checker).flatMap(Expression.valueDeclaration)
  }

  public static valueDeclaration(symbol: ts.Symbol): Option<ts.Declaration> {
    return Option.fromUndefined(symbol.valueDeclaration)
  }

  public static throwsLocal(local: ts.Identifier, checker: ts.TypeChecker): Option<ts.Node> {
    return Expression.symbol(local, checker).flatMap(
      (symbol: ts.Symbol): Option<ts.Declaration> =>
        Expression.declarations(symbol).flatMap(
          (items: readonly ts.Declaration[]): Option<ts.Declaration> => Expression.item(items, 0),
        ),
    )
  }

  public static declarations(symbol: ts.Symbol): Option<readonly ts.Declaration[]> {
    return Option.fromUndefined(symbol.declarations)
  }

  public static typeSymbol(type: ts.Type): Option<ts.Symbol> {
    return Option.fromUndefined(type.getSymbol())
  }

  public static property(type: ts.Type, name: string): Option<ts.Symbol> {
    return Option.fromUndefined(type.getProperty(name))
  }

  public static memberExpression(this: void, expression: ts.Expression): ts.Expression {
    let value: ts.Expression = expression
    while (
      ts.isParenthesizedExpression(value) ||
      ts.isAsExpression(value) ||
      ts.isTypeAssertionExpression(value) ||
      ts.isNonNullExpression(value) ||
      ts.isSatisfiesExpression(value)
    )
      value = value.expression
    return value
  }
}
