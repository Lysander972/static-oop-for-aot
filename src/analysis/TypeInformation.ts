import ts from 'typescript'

const definitions = '@lilysandros/checked-exceptions'

export function exceptionType(program: ts.Program): ts.Type | undefined {
  const checker = program.getTypeChecker()
  for (const file of program.getSourceFiles()) {
    if (!file.text.includes(definitions)) continue
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue
      const source = statement.moduleSpecifier
      if (!source || !ts.isStringLiteral(source) || source.text !== definitions) continue
      const module = checker.getSymbolAtLocation(source)
      if (!module) continue
      const root = checker.getExportsOfModule(module).find(item => item.name === 'CheckedException')
      if (root) return checker.getDeclaredTypeOfSymbol(root)
    }
  }
}

export function isThrows(node: ts.Decorator, checker: ts.TypeChecker): node is ts.Decorator & { expression: ts.CallExpression } {
  if (!ts.isMethodDeclaration(node.parent) || !ts.isCallExpression(node.expression)) return false
  const callee = node.expression.expression
  const named = ts.isIdentifier(callee)
  if (!named && (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'throws')) return false
  const local = named ? callee : callee.expression
  if (!ts.isIdentifier(local)) return false
  // Inspect the local binding without resolving an external module in syntax-only mode.
  const binding = checker.resolveName(local.text, local, ts.SymbolFlags.Value | ts.SymbolFlags.Alias, true)?.declarations?.[0]
  if (!binding) return false
  let clause: ts.ImportClause
  if (named && ts.isImportSpecifier(binding) && (binding.propertyName ?? binding.name).text === 'throws' && !binding.isTypeOnly)
    clause = binding.parent.parent
  else if (!named && ts.isNamespaceImport(binding)) clause = binding.parent
  else return false
  const source = clause.parent.moduleSpecifier
  return !clause.isTypeOnly && ts.isStringLiteral(source) && source.text === definitions
}

export function isolatedChecker(file: ts.SourceFile): ts.TypeChecker {
  const options: ts.CompilerOptions = {
    noLib: true,
    noResolve: true,
    resolvePackageJsonImports: false,
    types: [],
  }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = name => name === file.fileName ? file : undefined
  return ts.createProgram([file.fileName], options, host).getTypeChecker()
}
