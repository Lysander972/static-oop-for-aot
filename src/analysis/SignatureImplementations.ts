import { Option } from '../runtime/Boxed.js'
import ts from 'typescript'
import { Expression } from './Expression.js'

/** Index implementations by their contract declarations, never by member spelling alone. */
export class SignatureImplementations {
  private readonly program: ts.Program
  private readonly checker: ts.TypeChecker
  private readonly implementations: Map<ts.Declaration, Set<ts.Declaration>> = new Map<
    ts.Declaration,
    Set<ts.Declaration>
  >()
  private readonly writes: Map<ts.Declaration, ts.BinaryExpression[]> = new Map<
    ts.Declaration,
    ts.BinaryExpression[]
  >()
  private indexed: boolean = false

  public constructor(program: ts.Program) {
    this.program = program
    this.checker = program.getTypeChecker()
  }

  private link(contract: ts.Declaration, implementation: ts.Declaration): void {
    if (
      contract === implementation ||
      this.program.isSourceFileDefaultLibrary(contract.getSourceFile())
    )
      return
    const found: Option<Set<ts.Declaration>> = Expression.lookup(this.implementations, contract)
    let values: Set<ts.Declaration>
    if (found.isNone()) {
      values = new Set()
      this.implementations.set(contract, values)
    } else values = found.value
    values.add(implementation)
  }

  /** @fallback Synthetic properties without declarations have no signatures to link.
   * @fallback Synthetic members without declarations have no implementations to link. */
  private record(contract: ts.Type, concrete: ts.Type): void {
    if (contract === concrete) return
    for (const parent of contract.isUnionOrIntersection() ? contract.types : [contract]) {
      for (const property of parent.getProperties()) {
        const member: Option<ts.Symbol> = Option.fromUndefined(concrete.getProperty(property.name))
        if (member.isNone() || member.value === property) continue
        for (const signature of Expression.declarations(property).getOr([]))
          for (const implementation of Expression.declarations(member.value).getOr([]))
            this.link(signature, implementation)
      }
      for (const signature of parent.getCallSignatures()) {
        const contractDeclaration: Option<ts.Declaration> = Option.fromUndefined(
          signature.declaration,
        )
        if (contractDeclaration.isNone()) continue
        for (const candidate of concrete.getCallSignatures()) {
          const implementation: Option<ts.Declaration> = Option.fromUndefined(candidate.declaration)
          if (implementation.isSome()) this.link(contractDeclaration.value, implementation.value)
        }
      }
      const owner: Option<ts.Declaration> = Expression.typeSymbol(concrete).flatMap(
        (symbol: ts.Symbol): Option<ts.Declaration> => Option.fromUndefined(symbol.valueDeclaration),
      )
      if (owner.isSome() && ts.isClassLike(owner.value))
        for (const signature of parent.getConstructSignatures()) {
          const base: Option<ts.Declaration> = Option.fromUndefined(signature.declaration)
          if (base.isSome()) this.link(base.value, owner.value)
        }
    }
  }

  private index(): void {
    const { checker }: SignatureImplementations = this
    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const left: ts.Expression = Expression.memberExpression(node.left)
        const name: ts.Expression = ts.isPropertyAccessExpression(left)
          ? left.name
          : ts.isElementAccessExpression(left)
            ? left.argumentExpression
            : left
        const declaration: Option<ts.Declaration> = Expression.declaration(name, checker)
        if (
          declaration.isSome() &&
          (ts.isPropertyDeclaration(declaration.value) ||
            ts.isVariableDeclaration(declaration.value))
        ) {
          const assignments: Option<ts.BinaryExpression[]> = Option.fromUndefined(
            this.writes.get(declaration.value),
          )
          if (assignments.isSome()) assignments.value.push(node)
          else this.writes.set(declaration.value, [node])
        }
      }
      if (ts.isClassLike(node)) {
        const type: ts.Type = checker.getTypeAtLocation(node)
        for (const clause of Option.fromUndefined<readonly ts.HeritageClause[]>(
          node.heritageClauses,
        ).getOr([]))
          for (const base of clause.types) this.record(checker.getTypeAtLocation(base), type)
      }
      if (
        ts.isObjectLiteralExpression(node) ||
        ts.isNewExpression(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        (ts.isIdentifier(node) &&
          (ts.isCallExpression(node.parent) ||
            ts.isReturnStatement(node.parent) ||
            ts.isVariableDeclaration(node.parent) ||
            ts.isBinaryExpression(node.parent)))
      ) {
        const context: Option<ts.Type> = Option.fromUndefined(checker.getContextualType(node))
        if (
          context.isSome() &&
          (context.value.flags & (ts.TypeFlags.Object | ts.TypeFlags.UnionOrIntersection)) !== 0
        )
          this.record(context.value, checker.getTypeAtLocation(node))
      }
      ts.forEachChild(node, visit)
    }
    for (const file of this.program.getSourceFiles())
      if (!file.isDeclarationFile && !this.program.isSourceFileFromExternalLibrary(file))
        visit(file)
    this.indexed = true
  }

  /** @fallback A leaf contract has no further implementations. */
  public resolve(declaration: ts.Declaration): ts.Declaration[] {
    if (this.program.isSourceFileDefaultLibrary(declaration.getSourceFile())) return []
    if (!this.indexed) this.index()
    const seen: Set<ts.Declaration> = new Set([declaration])
    for (const current of seen)
      for (const next of Expression.lookup(this.implementations, current).getOr(
        new Set<ts.Declaration>(),
      ))
        seen.add(next)
    seen.delete(declaration)
    return [...seen]
  }

  /** @fallback Without later writes only the initializer contributes values. */
  public valuesAt(declaration: ts.HasExpressionInitializer, use: ts.Expression): ts.Expression[] {
    const initial: Option<ts.Expression> = Option.fromUndefined(declaration.initializer)
    const values: ts.Expression[] = initial.isSome() ? [initial.value] : []
    if (
      ts.isVariableDeclaration(declaration) &&
      ts.isVariableDeclarationList(declaration.parent) &&
      (declaration.parent.flags & ts.NodeFlags.Const) !== 0
    )
      return values
    if (!this.indexed) this.index()
    for (const write of Expression.lookup(this.writes, declaration).getOr([])) {
      const statement: ts.Node = write.parent
      const block: ts.Node = statement.parent
      const direct: boolean =
        ts.isExpressionStatement(statement) && (ts.isBlock(block) || ts.isSourceFile(block))
      const sameBlock: boolean =
        direct &&
        use.getSourceFile() === write.getSourceFile() &&
        block.pos <= use.pos &&
        use.end <= block.end
      if (sameBlock && use.pos < write.end) continue
      if (ts.isPropertyDeclaration(declaration)) {
        const left: ts.Expression = Expression.memberExpression(write.left)
        if (!(ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left))) continue
        if (left.expression.kind !== ts.SyntaxKind.ThisKeyword) {
          if (!(ts.isPropertyAccessExpression(use) || ts.isElementAccessExpression(use))) continue
          const receiver: ts.Expression = this.value(use.expression)
          const assigned: ts.Expression = this.value(left.expression)
          if (
            receiver !== assigned &&
            !SignatureImplementations.sameSymbol(
              Expression.symbol(receiver, this.checker),
              Expression.symbol(assigned, this.checker),
            )
          )
            continue
        }
      }
      if (sameBlock || (direct && ts.isConstructorDeclaration(block.parent))) values.length = 0
      values.push(write.right)
    }
    return values
  }

  public value(expression: ts.Expression): ts.Expression {
    return Expression.constant(expression, this.checker)
  }

  public members(access: ts.AccessExpression): readonly ts.Declaration[] {
    const receiver: ts.Expression = this.value(access.expression)
    const name: ts.Expression = ts.isPropertyAccessExpression(access)
      ? access.name
      : access.argumentExpression
    const symbol: Option<ts.Symbol> = Option.fromUndefined(this.checker.getSymbolAtLocation(name))
    const actual: Option<ts.Symbol> =
      receiver !== access.expression && symbol.isSome()
        ? Expression.property(this.checker.getTypeAtLocation(receiver), symbol.value.name)
        : symbol
    return this.declarations(actual)
  }

  /** @fallback Unresolved members supply no declarations. */
  public declarations(symbol: Option<ts.Symbol>): readonly ts.Declaration[] {
    const members: readonly ts.Declaration[] = symbol
      .flatMap(Expression.declarations)
      .getOr([])
    const resolved: Set<ts.Declaration> = new Set<ts.Declaration>()
    for (const member of members) {
      resolved.add(member)
      if (
        ts.isMethodSignature(member) ||
        ts.isPropertySignature(member) ||
        ((ts.isMethodDeclaration(member) || ts.isAccessor(member)) &&
          Option.fromUndefined(member.body).isNone() &&
          (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Abstract) !== 0)
      )
        for (const candidate of this.resolve(member)) resolved.add(candidate)
    }
    return [...resolved]
  }

  private static sameSymbol(left: Option<ts.Symbol>, right: Option<ts.Symbol>): boolean {
    if (left.isNone() && right.isNone()) return true
    return left.isSome() && right.isSome() && left.value === right.value
  }
}
