import { Option } from '@bloodyowl/boxed'
import ts from 'typescript'

export class TypeInformation {
  private constructor() {}
  private static readonly definitions: string = '@lilysandros/checked-exceptions'

  public static isNonNull(type: ts.Type, checker: ts.TypeChecker): boolean {
    return (
      (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never)) === 0 &&
      checker.isTypeAssignableTo(type, type.getNonNullableType())
    )
  }

  public static isObjectMethod(method: Option<ts.Node>, name: string): boolean {
    return (
      method.isSome() &&
      ts.isMethodSignature(method.value) &&
      ts.isIdentifier(method.value.name) &&
      method.value.name.text === name &&
      ts.isInterfaceDeclaration(method.value.parent) &&
      method.value.parent.name.text === 'ObjectConstructor' &&
      method.value.getSourceFile().isDeclarationFile
    )
  }

  public static exceptionType(program: ts.Program): Option<ts.Type> {
    const checker: ts.TypeChecker = program.getTypeChecker()
    for (const file of program.getSourceFiles()) {
      if (!file.text.includes(TypeInformation.definitions)) continue
      for (const statement of file.statements) {
        if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue
        const source: Option<ts.Expression> = Option.fromUndefined(statement.moduleSpecifier)
        if (
          source.isNone() ||
          !ts.isStringLiteral(source.value) ||
          source.value.text !== TypeInformation.definitions
        )
          continue
        const module: Option<ts.Symbol> = Option.fromUndefined(
          checker.getSymbolAtLocation(source.value),
        )
        if (module.isNone()) continue
        const root: Option<ts.Symbol> = Option.fromUndefined(
          checker
            .getExportsOfModule(module.value)
            .find((item: ts.Symbol): boolean => item.name === 'CheckedException'),
        )
        if (root.isSome()) return Option.Some(checker.getDeclaredTypeOfSymbol(root.value))
      }
    }
    return Option.None()
  }

  /** @fallback An unaliased import uses its exported name. */
  public static isThrows(
    node: ts.Decorator,
    bindingOf: (identifier: ts.Identifier) => Option<ts.Node>,
  ): boolean {
    if (!ts.isMethodDeclaration(node.parent) || !ts.isCallExpression(node.expression)) return false
    const callee: ts.LeftHandSideExpression = node.expression.expression
    const named: boolean = ts.isIdentifier(callee)
    if (!named && (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'throws'))
      return false
    const local: ts.Expression = ts.isPropertyAccessExpression(callee) ? callee.expression : callee
    if (!ts.isIdentifier(local)) return false
    const binding: Option<ts.Node> = bindingOf(local)
    if (binding.isNone()) return false
    let clause: ts.ImportClause
    if (
      named &&
      ts.isImportSpecifier(binding.value) &&
      Option.fromUndefined(binding.value.propertyName).getOr(binding.value.name).text === 'throws' &&
      !binding.value.isTypeOnly
    )
      clause = binding.value.parent.parent
    else if (!named && ts.isNamespaceImport(binding.value)) clause = binding.value.parent
    else return false
    const source: ts.Expression = clause.parent.moduleSpecifier
    return (
      !clause.isTypeOnly &&
      ts.isStringLiteral(source) &&
      source.text === TypeInformation.definitions
    )
  }

  public static isolatedChecker(file: ts.SourceFile): ts.TypeChecker {
    const options: ts.CompilerOptions = { noLib: true, noResolve: true, types: [] }
    const host: ts.CompilerHost = ts.createCompilerHost(options)
    return ts
      .createProgram([file.fileName], options, {
        ...host,
        getSourceFile(name: string): ReturnType<ts.CompilerHost['getSourceFile']> {
          if (name === file.fileName) return file
          return undefined
        },
      })
      .getTypeChecker()
  }
}
