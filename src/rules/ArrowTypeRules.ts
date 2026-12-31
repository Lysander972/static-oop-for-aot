import { Option } from '../runtime/Boxed.js'
import ts from 'typescript'

export class ArrowTypeRules {
  private constructor() {}

  private static readonly message: string =
    '箭头已写全参数与返回类型，禁止在声明处重复抄写类型。'

  public static check(
    sourceFile: ts.SourceFile,
    report: (position: number, message: string) => void,
  ): void {
    ArrowTypeRules.walk(sourceFile, sourceFile, report)
  }

  private static walk(
    sourceFile: ts.SourceFile,
    node: ts.Node,
    report: (position: number, message: string) => void,
  ): void {
    if (
      ts.isVariableDeclaration(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isParameter(node)
    ) {
      const annotation: Option<ts.TypeNode> = Option.fromUndefined(node.type)
      if (annotation.isSome()) {
        const arrow: Option<ts.ArrowFunction> = ArrowTypeRules.arrowInitializer(
          Option.fromUndefined(node.initializer),
        )
        if (arrow.isSome() && ArrowTypeRules.isComplete(arrow.value)) {
          report(annotation.value.getStart(sourceFile), ArrowTypeRules.message)
        }
      }
    }
    ts.forEachChild(node, (child: ts.Node): void => {
      ArrowTypeRules.walk(sourceFile, child, report)
    })
  }

  private static arrowInitializer(expression: Option<ts.Expression>): Option<ts.ArrowFunction> {
    let current: Option<ts.Expression> = expression
    while (current.isSome() && ts.isParenthesizedExpression(current.value)) {
      current = Option.Some(current.value.expression)
    }
    if (current.isSome() && ts.isArrowFunction(current.value)) {
      return Option.Some(current.value)
    }
    return Option.None()
  }

  private static isComplete(arrow: ts.ArrowFunction): boolean {
    if (Option.fromUndefined(arrow.type).isNone()) return false
    for (const parameter of arrow.parameters) {
      if (Option.fromUndefined(parameter.dotDotDotToken).isSome()) {
        if (Option.fromUndefined(parameter.type).isNone()) return false
        continue
      }
      if (Option.fromUndefined(parameter.type).isNone()) return false
    }
    return true
  }
}