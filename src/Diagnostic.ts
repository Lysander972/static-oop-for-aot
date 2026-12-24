import type ts from 'typescript'

export class Diagnostic {
  public readonly severity = 2
  public readonly filePath: string
  public readonly line: number
  public readonly column: number

  public constructor(
    source: ts.SourceFile,
    position: number,
    public readonly ruleId: string,
    public readonly message: string,
  ) {
    this.filePath = source.fileName
    const { line, character } = source.getLineAndCharacterOfPosition(position)
    this.line = line + 1
    this.column = character + 1
  }

  public static format(item: Diagnostic): string {
    return `${item.filePath}:${item.line}:${item.column}: error  ${item.message}  ${item.ruleId}`
  }
}
