import ts from 'typescript'
import { Expression } from './Expression.js'

export type Bindings = ReadonlyMap<ts.ParameterDeclaration, readonly CallTarget[]>

export interface CallTarget {
  readonly declaration: ts.FunctionLikeDeclaration
  readonly bindings: Bindings
}

export class CallTargets {
  public constructor(private readonly checker: ts.TypeChecker) {}

  public implementation(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
    if (ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) {
      if (node.body) return node
      if (node.name) {
        for (const item of this.checker.getSymbolAtLocation(node.name)?.declarations ?? [])
          if ((ts.isMethodDeclaration(item) || ts.isFunctionDeclaration(item)) && item.body)
            return item
      }
    }
    if (ts.isConstructorDeclaration(node))
      return node.parent.members.filter(ts.isConstructorDeclaration).find(item => item.body)
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) ||
        ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) return node
  }

  public bind(
    target: CallTarget,
    args: readonly ts.Expression[],
    caller: Bindings,
    seen = new Set<ts.Expression>(),
  ): Bindings {
    const bindings = new Map(target.bindings)
    for (const [index, parameter] of target.declaration.parameters.entries()) {
      const argument = args[index] ?? parameter.initializer
      if (!argument || !this.checker.getTypeAtLocation(argument).getCallSignatures().length) continue
      const values = this.resolve(argument, args[index] ? caller : bindings, new Set(seen))
      if (values.length) bindings.set(parameter, values)
    }
    return bindings
  }

  private receiverBindings(receiver: ts.Expression, caller: Bindings): Bindings {
    let value = Expression.memberExpression(receiver)
    if (value.kind === ts.SyntaxKind.ThisKeyword || value.kind === ts.SyntaxKind.SuperKeyword) return caller
    const visited = new Set<ts.Expression>()
    while (ts.isIdentifier(value) && !visited.has(value)) {
      visited.add(value)
      const variable = this.checker.getSymbolAtLocation(value)?.valueDeclaration
      if (!variable || !ts.isVariableDeclaration(variable) || !variable.initializer) break
      value = Expression.memberExpression(variable.initializer)
    }
    const bindings: Bindings = new Map()
    if (!ts.isNewExpression(value)) return bindings
    const signature = this.checker.getResolvedSignature(value)?.declaration
    if (!signature || !ts.isConstructorDeclaration(signature)) return bindings
    const declaration = this.implementation(signature)
    if (!declaration) return bindings
    return this.bind({declaration, bindings}, value.arguments ?? [], caller, new Set([value]))
  }

  public resolve(
    expression: ts.Expression,
    bindings: Bindings,
    seen = new Set<ts.Expression>(),
  ): readonly CallTarget[] {
    const value = Expression.memberExpression(expression)
    if (seen.has(value)) return []
    seen.add(value)
    if (ts.isConditionalExpression(value))
      return [...this.resolve(value.whenTrue, bindings, seen), ...this.resolve(value.whenFalse, bindings, seen)]
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
      return [{ declaration: value, bindings }]

    const symbol = this.checker.getSymbolAtLocation(ts.isPropertyAccessExpression(value) ? value.name : value)
    const declaration = symbol && (symbol.flags & ts.SymbolFlags.Alias
      ? this.checker.getAliasedSymbol(symbol) : symbol).valueDeclaration
    if (declaration) {
      if (ts.isParameter(declaration)) {
        const scope = ts.isPropertyAccessExpression(value)
          ? this.receiverBindings(value.expression, bindings) : bindings
        return scope.get(declaration) ?? []
      }
      if ((ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration) ||
          ts.isPropertyAssignment(declaration)) && declaration.initializer)
        return this.resolve(declaration.initializer, bindings, seen)
      if (!ts.isGetAccessorDeclaration(declaration)) {
        const implementation = this.implementation(declaration)
        if (implementation) {
          const scope = ts.isPropertyAccessExpression(value) && ts.isClassLike(implementation.parent)
            ? this.receiverBindings(value.expression, bindings) : bindings
          return [{ declaration: implementation, bindings: scope }]
        }
      }
    }
    if (ts.isCallExpression(value)) {
      const results: CallTarget[] = []
      for (const target of this.resolve(value.expression, bindings, seen)) {
        const body = target.declaration.body
        if (!body) continue
        const captured = this.bind(target, value.arguments, bindings, seen)
        const visit = (node: ts.Node): void => {
          if (ts.isFunctionLike(node)) return
          if (ts.isReturnStatement(node) && node.expression)
            results.push(...this.resolve(node.expression, captured, seen))
          else ts.forEachChild(node, visit)
        }
        if (ts.isBlock(body)) visit(body)
        else results.push(...this.resolve(body, captured, seen))
      }
      return results
    }
    const targets: CallTarget[] = []
    for (const signature of this.checker.getTypeAtLocation(value).getCallSignatures()) {
      const implementation = signature.declaration && this.implementation(signature.declaration)
      if (implementation) targets.push({declaration: implementation, bindings})
    }
    return targets
  }
}
