import { Option } from '../runtime/Boxed.js'
import ts from 'typescript'

export class TypeInformation {
  private constructor() {}
  private static readonly definitions: string = 'static-oop-for-aot'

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
    return TypeInformation.packageExport(program, 'CheckedException')
  }

  public static uncheckedExceptionType(program: ts.Program): Option<ts.Type> {
    return TypeInformation.packageExport(program, 'UncheckedException')
  }

  private static packageExport(program: ts.Program, name: string): Option<ts.Type> {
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
            .find((item: ts.Symbol): boolean => item.name === name),
        )
        if (root.isSome()) return Option.Some(checker.getDeclaredTypeOfSymbol(root.value))
      }
    }
    return Option.None()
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
