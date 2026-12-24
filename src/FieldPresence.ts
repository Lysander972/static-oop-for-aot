import { Diagnostic } from './Diagnostic.js'
import { Option } from '@bloodyowl/boxed'
import ts from 'typescript'

export interface OptionContract {
  readonly declarationSuffix: string
  readonly some: string
  readonly fromNullable: string
  readonly fromUndefined: string
  readonly fromNull: string
}

const boxed: OptionContract = {
  declarationSuffix: '/@bloodyowl/boxed/dist/src/OptionResult.d.ts',
  some: 'Some',
  fromNullable: 'fromNullable',
  fromUndefined: 'fromUndefined',
  fromNull: 'fromNull',
}

export class FieldPresence {
  private readonly writes: Map<ts.PropertySignature | ts.PropertyDeclaration, boolean> = new Map()

  private constructor(
    private readonly checker: ts.TypeChecker,
    private readonly contract: OptionContract,
  ) {}

  public static check(
    program: ts.Program,
    sources: readonly ts.SourceFile[],
    contract: OptionContract = boxed,
  ): readonly Diagnostic[] {
    const analysis: FieldPresence = new FieldPresence(program.getTypeChecker(), contract)
    for (const source of sources) analysis.visit(source)
    const violations: Diagnostic[] = []
    for (const [field, present] of analysis.writes) {
      if (present && sources.includes(field.getSourceFile())) {
        violations.push(
          new Diagnostic(
            field.getSourceFile(),
            field.getStart(),
            'java-style/no-redundant-option',
            `字段 ${field.name.getText()} 的所有写入均有值，移除 Option 包装。`,
          ),
        )
      }
    }
    return violations
  }

  private visit(node: ts.Node): void {
    if (ts.isPropertyDeclaration(node)) {
      const initial: Option<ts.Expression> = Option.fromUndefined(node.initializer)
      if (initial.isSome()) this.record(node, initial.value)
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      this.assignment(node.left, node.right)
    if (ts.isObjectLiteralExpression(node)) {
      const context: Option<ts.Type> = Option.fromUndefined(this.checker.getContextualType(node))
      if (context.isSome()) this.literal(node, context.value)
    }
    if (ts.isCallExpression(node)) this.boxedLiteral(node)
    ts.forEachChild(node, (child: ts.Node): void => {
      this.visit(child)
    })
  }

  private assignment(left: ts.Expression, value: ts.Expression): void {
    let target: ts.Expression = left
    while (ts.isParenthesizedExpression(target)) target = target.expression
    if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target))
      this.write(
        this.checker.getSymbolAtLocation(
          ts.isPropertyAccessExpression(target) ? target.name : target.argumentExpression,
        ),
        value,
      )
  }

  private boxedLiteral(call: ts.CallExpression): void {
    const argument: Option<ts.Expression> = Option.fromUndefined(call.arguments[0])
    if (argument.isNone() || !ts.isObjectLiteralExpression(argument.value)) return
    const context: Option<ts.Type> = Option.fromUndefined(this.checker.getContextualType(call))
    if (context.isNone() || !context.value.isUnion()) return
    for (const part of context.value.types) {
      if (!this.variant(part, 'Some')) continue
      const payload = part.getProperty('value')
      if (!payload) throw new TypeError('Some requires a value property')
      this.literal(argument.value, this.checker.getTypeOfSymbolAtLocation(payload, call))
    }
  }

  private literal(node: ts.ObjectLiteralExpression, context: ts.Type): void {
    for (const member of node.properties) {
      if (ts.isSpreadAssignment(member)) {
        for (const property of this.checker.getTypeAtLocation(member.expression).getProperties())
          this.write(context.getProperty(property.name), member.expression)
      } else if (ts.isPropertyAssignment(member) || ts.isShorthandPropertyAssignment(member)) {
        if (ts.isComputedPropertyName(member.name)) continue
        this.write(
          context.getProperty(member.name.text),
          ts.isPropertyAssignment(member) ? member.initializer : member.name,
        )
      }
    }
  }

  private write(
    symbol: ReturnType<ts.TypeChecker['getSymbolAtLocation']>,
    value: ts.Expression,
  ): void {
    const declarations: Option<readonly ts.Declaration[]> = Option.fromUndefined(
      symbol?.declarations,
    )
    if (declarations.isNone()) return
    for (const field of declarations.value) this.record(field, value)
  }

  private record(field: ts.Declaration, value: ts.Expression): void {
    if (!ts.isPropertyDeclaration(field) && !ts.isPropertySignature(field)) return
    if (this.writes.get(field) === false || field.getSourceFile().isDeclarationFile) return
    const annotation: Option<ts.TypeNode> = Option.fromUndefined(field.type)
    if (annotation.isSome() && ts.isIndexedAccessTypeNode(annotation.value)) {
      const index: ts.TypeNode = annotation.value.indexType
      if (ts.isLiteralTypeNode(index) && ts.isStringLiteral(index.literal)) {
        const owner: ts.Type = this.checker.getTypeFromTypeNode(annotation.value.objectType)
        this.write(owner.getProperty(index.literal.text), value)
        return
      }
    }
    const type: ts.Type = this.checker.getTypeAtLocation(field)
    if (
      !type.isUnion() ||
      !type.types.some((part: ts.Type): boolean => this.variant(part, 'None'))
    )
      return
    this.writes.set(field, this.present(value))
  }

  private variant(type: ts.Type, name: string): boolean {
    const symbol: Option<ts.Symbol> = Option.fromUndefined(type.getSymbol())
    return (
      symbol.isSome() &&
      symbol.value.name === name &&
      symbol.value.declarations?.some((node: ts.Node): boolean => this.owns(node)) === true
    )
  }

  private owns(node: ts.Node): boolean {
    return node
      .getSourceFile()
      .fileName.replaceAll('\\', '/')
      .endsWith(this.contract.declarationSuffix)
  }

  private present(expression: ts.Expression): boolean {
    let value: ts.Expression = expression
    while (ts.isParenthesizedExpression(value)) value = value.expression
    if (ts.isConditionalExpression(value))
      return this.present(value.whenTrue) && this.present(value.whenFalse)
    if (ts.isSatisfiesExpression(value) || ts.isAsExpression(value))
      return this.present(value.expression)
    const type: ts.Type = this.checker.getTypeAtLocation(value)
    if (this.variant(type, 'Some')) return true
    if (ts.isIdentifier(value)) {
      const binding: Option<ts.Declaration> = Option.fromUndefined(
        this.checker.getSymbolAtLocation(value)?.valueDeclaration,
      )
      if (binding.isNone() || !ts.isVariableDeclaration(binding.value)) return false
      const initial: Option<ts.Expression> = Option.fromUndefined(binding.value.initializer)
      return (
        (binding.value.parent.flags & ts.NodeFlags.Const) !== 0 &&
        initial.isSome() &&
        this.present(initial.value)
      )
    }
    return ts.isCallExpression(value) && this.constructsSome(value)
  }

  private constructsSome(value: ts.CallExpression): boolean {
    const signature: Option<ts.SignatureDeclaration> = Option.fromUndefined(
      this.checker.getResolvedSignature(value)?.getDeclaration(),
    )
    if (signature.isNone() || !this.owns(signature.value)) return false
    const owner: ts.Node = signature.value.parent
    if (
      (!ts.isVariableDeclaration(owner) && !ts.isPropertyDeclaration(owner)) ||
      !ts.isIdentifier(owner.name)
    )
      return false
    if (owner.name.text === this.contract.some) return true
    const argument: Option<ts.Expression> = Option.fromUndefined(value.arguments[0])
    if (argument.isNone()) return false
    const input: ts.Type = this.checker.getTypeAtLocation(argument.value)
    if (
      (input.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.TypeParameter)) !==
      0
    )
      return false
    const nullPossible: boolean = this.checker.isTypeAssignableTo(
      this.checker.getNullType(),
      input,
    )
    const undefinedPossible: boolean = this.checker.isTypeAssignableTo(
      this.checker.getUndefinedType(),
      input,
    )
    switch (owner.name.text) {
      case this.contract.fromNullable:
        return !nullPossible && !undefinedPossible
      case this.contract.fromUndefined:
        return !undefinedPossible
      case this.contract.fromNull:
        return !nullPossible
      default:
        return false
    }
  }
}
