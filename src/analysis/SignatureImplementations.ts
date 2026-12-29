import ts from 'typescript'
import { Expression } from './Expression.js'

/** Index implementations by their contract declarations, never by member spelling alone. */
export class SignatureImplementations {
  private readonly checker: ts.TypeChecker
  private readonly implementations = new Map<ts.Declaration, Set<ts.Declaration>>()
  private readonly writes = new Map<ts.Declaration, ts.BinaryExpression[]>()
  private indexed = false

  public constructor(private readonly program: ts.Program) {
    this.checker = program.getTypeChecker()
  }

  private link(contract: ts.Declaration, implementation: ts.Declaration): void {
    if (contract === implementation || this.program.isSourceFileDefaultLibrary(contract.getSourceFile())) return
    let values = this.implementations.get(contract)
    if (!values) {
      values = new Set()
      this.implementations.set(contract, values)
    }
    values.add(implementation)
  }

  private record(contract: ts.Type, concrete: ts.Type): void {
    if (contract === concrete) return
    for (const parent of contract.isUnionOrIntersection() ? contract.types : [contract]) {
      for (const property of parent.getProperties()) {
        const member = concrete.getProperty(property.name)
        if (!member || member === property) continue
        for (const signature of property.declarations ?? [])
          for (const implementation of member.declarations ?? [])
            this.link(signature, implementation)
      }
      for (const signature of parent.getCallSignatures()) {
        if (!signature.declaration) continue
        for (const candidate of concrete.getCallSignatures())
          if (candidate.declaration) this.link(signature.declaration, candidate.declaration)
      }
      const owner = concrete.getSymbol()?.valueDeclaration
      if (owner && ts.isClassLike(owner))
        for (const signature of parent.getConstructSignatures())
          if (signature.declaration) this.link(signature.declaration, owner)
    }
  }

  private index(): void {
    const { checker } = this
    const visit = (node: ts.Node): void => {
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        const left = Expression.memberExpression(node.left)
        const name = ts.isPropertyAccessExpression(left) ? left.name :
          ts.isElementAccessExpression(left) ? left.argumentExpression : left
        const declaration = checker.getSymbolAtLocation(name)?.valueDeclaration
        if (declaration && (ts.isPropertyDeclaration(declaration) || ts.isVariableDeclaration(declaration))) {
          const assignments = this.writes.get(declaration)
          if (assignments) assignments.push(node)
          else this.writes.set(declaration, [node])
        }
      }
      if (ts.isClassLike(node) && node.name) {
        const type = checker.getTypeAtLocation(node.name)
        for (const clause of node.heritageClauses ?? [])
          for (const base of clause.types) this.record(checker.getTypeAtLocation(base), type)
      }
      if (ts.isObjectLiteralExpression(node) || ts.isNewExpression(node) ||
          ts.isFunctionExpression(node) || ts.isArrowFunction(node) ||
          (ts.isIdentifier(node) && (ts.isCallExpression(node.parent) ||
            ts.isReturnStatement(node.parent) || ts.isVariableDeclaration(node.parent) ||
            ts.isBinaryExpression(node.parent)))) {
        const context = checker.getContextualType(node)
        if (context && (context.flags & (ts.TypeFlags.Object | ts.TypeFlags.UnionOrIntersection)))
          this.record(context, checker.getTypeAtLocation(node))
      }
      ts.forEachChild(node, visit)
    }
    for (const file of this.program.getSourceFiles())
      if (!file.isDeclarationFile && !this.program.isSourceFileFromExternalLibrary(file)) visit(file)
    this.indexed = true
  }

  public resolve(declaration: ts.Declaration): ts.Declaration[] {
    if (this.program.isSourceFileDefaultLibrary(declaration.getSourceFile())) return []
    if (!this.indexed) this.index()
    const seen = new Set([declaration])
    for (const current of seen)
      for (const next of this.implementations.get(current) ?? []) seen.add(next)
    seen.delete(declaration)
    return [...seen]
  }

  public valuesAt(
    declaration: ts.VariableDeclaration | ts.PropertyDeclaration,
    use: ts.Expression,
  ): ts.Expression[] {
    const values = declaration.initializer ? [declaration.initializer] : []
    if (ts.isVariableDeclaration(declaration) && ts.isVariableDeclarationList(declaration.parent) &&
        declaration.parent.flags & ts.NodeFlags.Const) return values
    if (!this.indexed) this.index()
    for (const write of this.writes.get(declaration) ?? []) {
      const statement = write.parent
      const block = statement.parent
      const direct = ts.isExpressionStatement(statement) && (ts.isBlock(block) || ts.isSourceFile(block))
      const sameBlock = direct && use.getSourceFile() === write.getSourceFile() &&
        block.pos <= use.pos && use.end <= block.end
      if (sameBlock && use.pos < write.end) continue
      if (ts.isPropertyDeclaration(declaration)) {
        const left = Expression.memberExpression(write.left)
        if (!(ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left))) continue
        if (left.expression.kind !== ts.SyntaxKind.ThisKeyword) {
          if (!(ts.isPropertyAccessExpression(use) || ts.isElementAccessExpression(use))) continue
          const receiver = this.value(use.expression)
          const assigned = this.value(left.expression)
          if (receiver !== assigned && this.checker.getSymbolAtLocation(receiver) !==
              this.checker.getSymbolAtLocation(assigned)) continue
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

  public members(access: ts.PropertyAccessExpression | ts.ElementAccessExpression): readonly ts.Declaration[] {
    const receiver = this.value(access.expression)
    const name = ts.isPropertyAccessExpression(access) ? access.name : access.argumentExpression
    const symbol = this.checker.getSymbolAtLocation(name)
    const actual = receiver !== access.expression && symbol
      ? this.checker.getTypeAtLocation(receiver).getProperty(symbol.name) : symbol
    return this.declarations(actual)
  }

  public declarations(symbol: ts.Symbol | undefined): readonly ts.Declaration[] {
    const members = symbol?.declarations ?? []
    const resolved = new Set<ts.Declaration>()
    for (const member of members) {
      resolved.add(member)
      if (ts.isMethodSignature(member) || ts.isPropertySignature(member) ||
          ((ts.isMethodDeclaration(member) || ts.isAccessor(member)) && !member.body &&
            (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Abstract)))
        for (const candidate of this.resolve(member)) resolved.add(candidate)
    }
    return [...resolved]
  }
}
