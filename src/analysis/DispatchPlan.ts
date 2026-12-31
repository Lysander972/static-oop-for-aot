import { Option } from '../runtime/Boxed.js'
import ts from 'typescript'
import { Expression } from './Expression.js'

/** Only internal base classes with no constructible value escaping can omit inherited slots. */
export class DispatchPlan {
  private readonly intermediate: Set<ts.Node> = new Set<ts.Node>()

  public constructor(checker: ts.TypeChecker, sources: readonly ts.SourceFile[]) {
    for (const file of sources) {
      if (!ts.isExternalModule(file)) continue
      const scan: ModuleScan = new ModuleScan(file, checker)
      if (scan.candidates.size === 0) continue
      scan.walk(file)
      for (const candidate of scan.candidates.values())
        if (scan.bases.has(candidate)) this.intermediate.add(candidate)
    }
  }

  public isIntermediate(node: ts.ClassDeclaration): boolean {
    return this.intermediate.has(ts.getOriginalNode(node))
  }
}

class ModuleScan {
  private readonly checker: ts.TypeChecker
  public readonly candidates: Map<string, ts.ClassDeclaration> = new Map<
    string,
    ts.ClassDeclaration
  >()
  public readonly bases: Set<ts.ClassDeclaration> = new Set<ts.ClassDeclaration>()

  public constructor(file: ts.SourceFile, checker: ts.TypeChecker) {
    this.checker = checker
    for (const statement of file.statements) {
      if (!ts.isClassDeclaration(statement)) continue
      const className: Option<ts.Identifier> = Option.fromUndefined(statement.name)
      if (
        className.isSome() &&
        (ts.getCombinedModifierFlags(statement) &
          (ts.ModifierFlags.Export | ts.ModifierFlags.Ambient)) ===
          0
      )
        this.candidates.set(className.value.text, statement)
    }
  }

  public walk(node: ts.Node): void {
    if (ts.isIdentifier(node)) {
      const candidate: Option<ts.ClassDeclaration> = Option.fromUndefined(
        this.candidates.get(node.text),
      )
      if (
        candidate.isSome() &&
        Option.fromUndefined(candidate.value.name).mapOr(
          true,
          (name: ts.Identifier): boolean => name !== node,
        )
      ) {
        const parent: ts.Node = node.parent
        if (
          ts.isExpressionWithTypeArguments(parent) &&
          parent.expression === node &&
          ts.isHeritageClause(parent.parent) &&
          parent.parent.token === ts.SyntaxKind.ExtendsKeyword &&
          ts.isClassDeclaration(parent.parent.parent)
        ) {
          const nodeSymbol: Option<ts.Symbol> = Option.fromUndefined(
            this.checker.getSymbolAtLocation(node),
          )
          if (
            nodeSymbol.isSome() &&
            Option.fromUndefined(nodeSymbol.value.valueDeclaration).mapOr(
              false,
              (declaration: ts.Declaration): boolean => declaration === candidate.value,
            )
          )
            this.bases.add(candidate.value)
        } else if (
          !(
            ts.isBinaryExpression(parent) &&
            parent.right === node &&
            parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword
          ) &&
          !ts.isPartOfTypeNode(node)
        ) {
          const symbol: Option<ts.Symbol> = ts.isShorthandPropertyAssignment(parent)
            ? Option.fromUndefined(this.checker.getShorthandAssignmentValueSymbol(parent))
            : ts.isExportSpecifier(parent)
              ? Option.fromUndefined(this.checker.getExportSpecifierLocalTargetSymbol(parent))
              : Expression.symbol(node, this.checker)
          if (
            symbol.isSome() &&
            Option.fromUndefined(symbol.value.valueDeclaration).mapOr(
              false,
              (declaration: ts.Declaration): boolean => declaration === candidate.value,
            )
          )
            this.candidates.delete(node.text)
        }
      }
    }
    ts.forEachChild(node, (child: ts.Node): void => {
      this.walk(child)
    })
  }
}
