import ts from 'typescript'

/** Only internal base classes with no constructible value escaping can omit inherited slots. */
export class DispatchPlan {
  private readonly intermediate = new Set<ts.Node>()

  public constructor(checker: ts.TypeChecker, sources: readonly ts.SourceFile[]) {
    for (const file of sources) {
      if (!ts.isExternalModule(file)) continue
      const candidates = new Map<string, ts.ClassDeclaration>()
      for (const statement of file.statements) {
        if (
          ts.isClassDeclaration(statement) &&
          statement.name &&
          (ts.getCombinedModifierFlags(statement) &
            (ts.ModifierFlags.Export | ts.ModifierFlags.Ambient)) ===
            0
        )
          candidates.set(statement.name.text, statement)
      }
      if (!candidates.size) continue
      const bases = new Set<ts.ClassDeclaration>()
      const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node)) {
          const candidate = candidates.get(node.text)
          if (candidate && candidate.name !== node) {
            const parent = node.parent
            if (
              ts.isExpressionWithTypeArguments(parent) &&
              parent.expression === node &&
              ts.isHeritageClause(parent.parent) &&
              parent.parent.token === ts.SyntaxKind.ExtendsKeyword &&
              ts.isClassDeclaration(parent.parent.parent)
            ) {
              if (checker.getSymbolAtLocation(node)?.valueDeclaration === candidate)
                bases.add(candidate)
            } else if (
              !(
                ts.isBinaryExpression(parent) &&
                parent.right === node &&
                parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword
              ) &&
              !ts.isPartOfTypeNode(node)
            ) {
              const symbol = ts.isShorthandPropertyAssignment(parent)
                ? checker.getShorthandAssignmentValueSymbol(parent)
                : ts.isExportSpecifier(parent)
                  ? checker.getExportSpecifierLocalTargetSymbol(parent)
                  : checker.getSymbolAtLocation(node)
              if (symbol?.valueDeclaration === candidate) candidates.delete(node.text)
            }
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(file)
      for (const candidate of candidates.values())
        if (bases.has(candidate)) this.intermediate.add(candidate)
    }
  }

  public isIntermediate(node: ts.ClassDeclaration): boolean {
    return this.intermediate.has(ts.getOriginalNode(node))
  }
}
