import ts from 'typescript'
import { resolve } from 'node:path'

export interface ExceptionRoot {
  readonly file: string
  readonly name: string
}

export function exceptionType(program: ts.Program, cwd: string, root: ExceptionRoot | undefined): ts.Type {
  const checker = program.getTypeChecker()
  if (!root) {
    const error = checker.resolveName('Error', undefined, ts.SymbolFlags.Type, false)
    if (!error) throw new TypeError('The TypeScript project must include the Error declaration.')
    return checker.getDeclaredTypeOfSymbol(error)
  }
  const file = program.getSourceFile(resolve(cwd, root.file))
  const declaration = file?.statements.filter(ts.isClassDeclaration).find(cls => cls.name?.text === root.name)
  if (!declaration?.name) throw new TypeError('Missing exception class ' + root.name + ' in ' + root.file)
  return checker.getTypeAtLocation(declaration.name)
}

export function isolatedChecker(file: ts.SourceFile): ts.TypeChecker {
  const options: ts.CompilerOptions = { noLib: true, noResolve: true, types: [] }
  const host = ts.createCompilerHost(options)
  host.getSourceFile = name => name === file.fileName ? file : undefined
  return ts.createProgram([file.fileName], options, host).getTypeChecker()
}
