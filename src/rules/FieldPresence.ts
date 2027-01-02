import { Option } from '../runtime/Boxed.js'
import ts from 'typescript'
import { Expression } from '../analysis/Expression.js'
import { TypeInformation } from '../analysis/TypeInformation.js'

interface Finding {
  readonly position: number
  readonly message: string
}

enum Presence {
  Nullable,
  Boxed,
  Missing,
}

export class FieldPresence {
  private readonly checker: ts.TypeChecker
  private readonly nullable: Map<ts.SourceFile, Finding[]> = new Map()
  private readonly boxed: Map<ts.SourceFile, Finding[]> = new Map()
  private readonly writes: Map<ts.Declaration, Presence> = new Map()
  private readonly delayed: Set<ts.VariableDeclaration> = new Set()

  private constructor(checker: ts.TypeChecker) {
    this.checker = checker
  }

  /**
   * @fallback An unrecorded sequence starts empty so analysis does not retain stale entries.
   */
  public static check(program: ts.Program): FieldPresence {
    const analysis: FieldPresence = new FieldPresence(program.getTypeChecker())
    // A file outside the lint selection can still clear a field declared inside it.
    for (const source of program.getSourceFiles())
      if (!source.isDeclarationFile && !program.isSourceFileFromExternalLibrary(source))
        analysis.visit(source)
    for (const [declaration, presence] of analysis.writes) {
      if (presence === Presence.Missing) continue
      if (!ts.isVariableDeclaration(declaration) && !ts.isPropertySignature(declaration) &&
          !ts.isPropertyDeclaration(declaration)) continue
      if (ts.isPropertyDeclaration(declaration) && !analysis.initialized(declaration)) continue
      const source: ts.SourceFile = declaration.getSourceFile()
      const findings: Map<ts.SourceFile, Finding[]> =
        presence === Presence.Boxed ? analysis.boxed : analysis.nullable
      const group: Finding[] = Option.fromUndefined(findings.get(source)).getOr([])
      const label: string = ts.isVariableDeclaration(declaration) ? '变量 ' : '字段 '
      const action: string = presence === Presence.Boxed ? '移除 Option 包装。' : '移除可空标注。'
      group.push({
        position: declaration.getStart(source),
        message: label + declaration.name.getText() + ' 的所有写入均有值，' + action,
      })
      findings.set(source, group)
    }
    return analysis
  }

  /**
   * @fallback An unrecorded sequence starts empty so analysis does not retain stale entries.
   */
  public findings(source: ts.SourceFile, boxed: boolean): readonly Finding[] {
    return Option.fromUndefined((boxed ? this.boxed : this.nullable).get(source)).getOr([])
  }

  private visit(node: ts.Node): void {
    if (ts.isPropertyDeclaration(node) ||
        (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name))) {
      const initial: Option<ts.Expression> = Option.fromUndefined(node.initializer)
      if (initial.isSome()) this.record(node, initial.value)
      else if (ts.isVariableDeclaration(node) && Option.fromUndefined(node.type).isSome()) {
        if (ts.isForOfStatement(node.parent.parent)) this.writes.set(node, Presence.Missing)
        else this.delayed.add(node)
      }
    }
    if (ts.isIdentifier(node) && this.delayed.size > 0) this.readBeforeAssignment(node)
    if (ts.isBinaryExpression(node)) {
      const operator: ts.SyntaxKind = node.operatorToken.kind
      if (operator === ts.SyntaxKind.EqualsToken || operator === ts.SyntaxKind.QuestionQuestionEqualsToken ||
          operator === ts.SyntaxKind.AmpersandAmpersandEqualsToken || operator === ts.SyntaxKind.BarBarEqualsToken)
        this.assignment(node.left, node.right)
    }
    if (ts.isDeleteExpression(node)) this.invalidate(node.expression)
    if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && ts.isExpression(node.initializer))
      this.invalidate(node.initializer)
    if (ts.isObjectLiteralExpression(node)) {
      const context: Option<ts.Type> = Option.fromUndefined(this.checker.getContextualType(node))
      if (context.isSome()) this.literal(node, context.value)
    }
    if (ts.isCallExpression(node)) {
      this.boxedLiteral(node)
      this.objectAssign(node)
    }
    ts.forEachChild(node, (child: ts.Node): void => {
      this.visit(child)
    })
  }

  // A declaration without an initializer may still be read on a path that skips a write.
  private readBeforeAssignment(node: ts.Identifier): void {
    const parent: ts.Node = node.parent
    if (ts.isVariableDeclaration(parent) && parent.name === node) return
    if (ts.isBinaryExpression(parent) && parent.left === node &&
        parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) return
    const symbol: Option<ts.Symbol> = ts.isShorthandPropertyAssignment(parent)
      ? Option.fromUndefined(this.checker.getShorthandAssignmentValueSymbol(parent))
      : Expression.symbol(node, this.checker)
    if (symbol.isNone()) return
    const binding: Option<ts.Declaration> = Option.fromUndefined(symbol.value.valueDeclaration)
    if (binding.isNone() || !ts.isVariableDeclaration(binding.value) || !this.delayed.has(binding.value)) return
    if (this.checker.isTypeAssignableTo(this.checker.getUndefinedType(), this.checker.getTypeAtLocation(node)))
      this.writes.set(binding.value, Presence.Missing)
  }

  private initialized(field: ts.PropertyDeclaration): boolean {
    if (Option.fromUndefined(field.initializer).isSome()) return true
    for (const member of field.parent.members) {
      if (ts.isClassStaticBlockDeclaration(member) && this.assigns(member.body, field)) return true
      if (!ts.isConstructorDeclaration(member)) continue
      const body: Option<ts.Block> = Option.fromUndefined(member.body)
      if (body.isSome() && this.assigns(body.value, field)) return true
    }
    return false
  }

  // Work backwards so a return skips subsequent assignments, while a throw creates no instance.
  private assigns(statement: ts.Statement, field: ts.PropertyDeclaration, after: boolean = false): boolean {
    if (ts.isBlock(statement)) {
      let assigned: boolean = after
      for (const child of statement.statements.slice().reverse())
        assigned = this.assigns(child, field, assigned)
      return assigned
    }
    if (ts.isReturnStatement(statement)) return false
    if (ts.isThrowStatement(statement)) return true
    if (ts.isIfStatement(statement)) {
      const other: Option<ts.Statement> = Option.fromUndefined(statement.elseStatement)
      return this.assigns(statement.thenStatement, field, after) &&
        (other.isSome() ? this.assigns(other.value, field, after) : after)
    }
    if (after) return true
    if (!ts.isExpressionStatement(statement)) return false
    const expression: ts.Expression = Expression.memberExpression(statement.expression)
    if (!ts.isBinaryExpression(expression) || expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false
    const left: ts.Expression = Expression.memberExpression(expression.left)
    return (ts.isPropertyAccessExpression(left) || ts.isElementAccessExpression(left)) &&
      left.expression.kind === ts.SyntaxKind.ThisKeyword &&
      this.target(left)
        .flatMap((symbol: ts.Symbol): Option<ts.Declaration> =>
          Option.fromUndefined(symbol.valueDeclaration),
        )
        .mapOr(false, (declaration: ts.Declaration): boolean => declaration === field)
  }

  private target(left: ts.Expression): Option<ts.Symbol> {
    const target: ts.Expression = Expression.memberExpression(left)
    if (ts.isElementAccessExpression(target)) {
      const key: ts.Type = this.checker.getTypeAtLocation(target.argumentExpression)
      if (key.isStringLiteral() || key.isNumberLiteral())
        return Option.fromUndefined(this.checker.getTypeAtLocation(target.expression).getProperty(String(key.value)))
    }
    return Option.fromUndefined(this.checker.getSymbolAtLocation(
      ts.isPropertyAccessExpression(target) ? target.name : target,
    ))
  }

  private assignment(left: ts.Expression, value: ts.Expression): void {
    const target: ts.Expression = Expression.memberExpression(left)
    if (ts.isArrayLiteralExpression(target) || ts.isObjectLiteralExpression(target)) {
      this.invalidate(target)
      return
    }
    this.write(this.target(target), value)
  }

  private invalidate(left: ts.Expression): void {
    const target: ts.Expression = Expression.memberExpression(left)
    if (ts.isArrayLiteralExpression(target)) {
      for (const element of target.elements) this.invalidate(element)
    } else if (ts.isObjectLiteralExpression(target)) {
      for (const member of target.properties) {
        if (ts.isPropertyAssignment(member)) this.invalidate(member.initializer)
        if (ts.isShorthandPropertyAssignment(member))
          this.exclude(Option.fromUndefined(this.checker.getShorthandAssignmentValueSymbol(member)))
        if (ts.isSpreadAssignment(member)) this.invalidate(member.expression)
      }
    } else if (ts.isSpreadElement(target)) this.invalidate(target.expression)
    else if (ts.isBinaryExpression(target)) this.invalidate(target.left)
    else this.exclude(this.target(target))
  }

  private exclude(symbol: Option<ts.Symbol>): void {
    if (symbol.isNone()) return
    const declarations: Option<readonly ts.Declaration[]> = Option.fromUndefined(symbol.value.getDeclarations())
    if (declarations.isSome())
      for (const declaration of declarations.value) this.writes.set(declaration, Presence.Missing)
  }

  private boxedLiteral(call: ts.CallExpression): void {
    const argument: Option<ts.Expression> = Option.fromUndefined(call.arguments[0])
    if (argument.isNone() || !ts.isObjectLiteralExpression(argument.value)) return
    const context: Option<ts.Type> = Option.fromUndefined(this.checker.getContextualType(call))
    if (context.isNone() || !context.value.isUnion()) return
    for (const part of context.value.types) {
      if (!this.variant(part, 'Some')) continue
      const payload: Option<ts.Symbol> = Option.fromUndefined(part.getProperty('value'))
      if (payload.isSome()) this.literal(argument.value, this.checker.getTypeOfSymbolAtLocation(payload.value, call))
    }
  }

  private objectAssign(call: ts.CallExpression): void {
    const target: Option<ts.Expression> = Option.fromUndefined(call.arguments[0])
    if (target.isNone() || call.arguments.length < 2) return
    if (
      !TypeInformation.isObjectMethod(
        Expression.signatureDeclaration(call, this.checker),
        'assign',
      )
    )
      return
    const context: ts.Type = this.checker.getTypeAtLocation(target.value)
    for (const source of call.arguments.slice(1)) {
      if (ts.isObjectLiteralExpression(source)) this.literal(source, context, false)
      else this.copy(source, context)
    }
  }

  private copy(source: ts.Expression, context: ts.Type): void {
    for (const property of this.checker.getTypeAtLocation(source).getProperties())
      this.write(Expression.property(context, property.name), source,
        Option.Some(this.checker.getTypeOfSymbolAtLocation(property, source)))
  }

  private literal(node: ts.ObjectLiteralExpression, context: ts.Type, creates: boolean = true): void {
    if (creates) {
      const result: ts.Type = this.checker.getTypeAtLocation(node)
      for (const property of context.getProperties())
        if ((property.flags & ts.SymbolFlags.Optional) !== 0 && Option.fromUndefined(result.getProperty(property.name)).isNone())
          this.exclude(Option.Some(property))
    }
    for (const member of node.properties) {
      if (ts.isSpreadAssignment(member)) {
        this.copy(member.expression, context)
      } else if (ts.isPropertyAssignment(member) || ts.isShorthandPropertyAssignment(member)) {
        const name: ts.PropertyName = member.name
        let key: string
        if (ts.isComputedPropertyName(name)) {
          const type: ts.Type = this.checker.getTypeAtLocation(name.expression)
          if (!type.isStringLiteral() && !type.isNumberLiteral()) continue
          key = String(type.value)
        } else key = name.text
        this.write(
          Expression.property(context, key),
          ts.isPropertyAssignment(member) ? member.initializer : member.name,
        )
      }
    }
  }

  private write(
    symbol: Option<ts.Symbol>,
    value: ts.Expression,
    projected: Option<ts.Type> = Option.None(),
  ): void {
    const declarations: Option<readonly ts.Declaration[]> = symbol.flatMap(Expression.declarations)
    if (declarations.isNone()) return
    for (const field of declarations.value) this.record(field, value, projected)
  }

  private record(field: ts.Declaration, value: ts.Expression, projected: Option<ts.Type> = Option.None()): void {
    if (!ts.isPropertyDeclaration(field) && !ts.isPropertySignature(field) &&
        !ts.isVariableDeclaration(field)) return
    if (
      Expression.lookup(this.writes, field).mapOr(
        false,
        (presence: Presence): boolean => presence === Presence.Missing,
      ) ||
      field.getSourceFile().isDeclarationFile
    )
      return
    const annotation: Option<ts.TypeNode> = Option.fromUndefined(field.type)
    if (!ts.isVariableDeclaration(field) && annotation.isSome() && ts.isIndexedAccessTypeNode(annotation.value)) {
      const index: ts.TypeNode = annotation.value.indexType
      if (ts.isLiteralTypeNode(index) && ts.isStringLiteral(index.literal)) {
        const owner: ts.Type = this.checker.getTypeFromTypeNode(annotation.value.objectType)
        this.write(Expression.property(owner, index.literal.text), value, projected)
        return
      }
    }
    const type: ts.Type = this.checker.getTypeAtLocation(field)
    if (!type.isUnion()) return
    if (annotation.isSome() && type.types.some((part: ts.Type): boolean =>
      (part.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)) !== 0)) {
      const input: ts.Type = projected.isSome() ? projected.value : this.checker.getTypeAtLocation(Expression.memberExpression(value))
      this.writes.set(field, TypeInformation.isNonNull(input, this.checker) ? Presence.Nullable : Presence.Missing)
    } else if (type.types.some((part: ts.Type): boolean => this.variant(part, 'None'))) {
      const present: boolean = projected.isSome() ? this.variant(projected.value, 'Some') : this.present(value)
      this.writes.set(field, present ? Presence.Boxed : Presence.Missing)
    }
  }

  private variant(type: ts.Type, name: string): boolean {
    const symbol: Option<ts.Symbol> = Option.fromUndefined(type.getSymbol())
    return (
      symbol.isSome() &&
      symbol.value.name === name &&
      Expression.declarations(symbol.value).mapOr(
        false,
        (declarations: readonly ts.Declaration[]): boolean =>
          declarations.some((node: ts.Node): boolean => this.owns(node)),
      )
    )
  }

  private owns(node: ts.Node): boolean {
    return node
      .getSourceFile()
      .fileName.replaceAll('\\', '/')
      .endsWith('/@bloodyowl/boxed/dist/src/OptionResult.d.ts')
  }

  private present(expression: ts.Expression): boolean {
    const value: ts.Expression = Expression.memberExpression(expression)
    if (ts.isConditionalExpression(value))
      return this.present(value.whenTrue) && this.present(value.whenFalse)
    const type: ts.Type = this.checker.getTypeAtLocation(value)
    if (this.variant(type, 'Some')) return true
    if (ts.isIdentifier(value)) {
      const initial: ts.Expression = Expression.constant(value, this.checker)
      return !ts.isIdentifier(initial) && this.present(initial)
    }
    return ts.isCallExpression(value) && this.constructsSome(value)
  }

  private constructsSome(value: ts.CallExpression): boolean {
    const signature: Option<NonNullable<ts.Signature['declaration']>> =
      Expression.signatureDeclaration(value, this.checker)
    if (signature.isNone() || !this.owns(signature.value)) return false
    const owner: ts.Node = signature.value.parent
    if (
      (!ts.isVariableDeclaration(owner) && !ts.isPropertyDeclaration(owner)) ||
      !ts.isIdentifier(owner.name)
    )
      return false
    if (owner.name.text === 'Some') return true
    const argument: Option<ts.Expression> = Option.fromUndefined(value.arguments[0])
    if (argument.isNone()) return false
    const input: ts.Type = Expression.constraint(
      this.checker.getTypeAtLocation(Expression.memberExpression(argument.value)), this.checker,
    )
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
      case 'fromNullable':
        return !nullPossible && !undefinedPossible
      case 'fromUndefined':
        return !undefinedPossible
      case 'fromNull':
        return !nullPossible
      default:
        return false
    }
  }
}
