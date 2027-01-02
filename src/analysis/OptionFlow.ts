import ts from 'typescript'
import { unionConstituents } from 'ts-api-utils'
import { Option } from '../runtime/Boxed.js'
import { Expression } from './Expression.js'
import { TypeInformation } from './TypeInformation.js'

export enum OptionState {
  Unknown,
  Some,
  None,
}

interface Member {
  readonly receiver: ts.Expression
  readonly name: string
}

export class OptionFlow {
  private readonly checker: ts.TypeChecker
  private readonly states: Map<ts.Expression, OptionState> = new Map()

  public constructor(checker: ts.TypeChecker) {
    this.checker = checker
  }

  // The discriminant also works for constrained type parameters and intersections.
  public variant(type: ts.Type): OptionState {
    const tag: Option<ts.Symbol> = Expression.property(type, 'tag')
    if (tag.isNone()) return OptionState.Unknown
    const literal: ts.Type = this.checker.getTypeOfSymbol(tag.value)
    if (!literal.isStringLiteral() || (literal.value !== 'Some' && literal.value !== 'None'))
      return OptionState.Unknown
    const declarations: Option<readonly ts.Declaration[]> = Expression.declarations(tag.value)
    if (
      declarations.isNone() ||
      !declarations.value.every(
        (declaration: ts.Declaration): boolean =>
          ts.isInterfaceDeclaration(declaration.parent) &&
          declaration.parent.name.text === literal.value &&
          Expression.isBoxedDeclaration(declaration),
      )
    )
      return OptionState.Unknown
    return literal.value === 'Some' ? OptionState.Some : OptionState.None
  }

  public state(expression: ts.Expression): OptionState {
    const value: ts.Expression = Expression.memberExpression(expression)
    const cached: Option<OptionState> = Expression.lookup(this.states, value)
    if (cached.isSome()) return cached.value
    // Read the flow type at this occurrence before following any initializer.
    // A later write or a join can give the same symbol a different type.
    let state: OptionState = this.variant(this.checker.getTypeAtLocation(value))
    if (state === OptionState.Unknown) {
      this.states.set(value, OptionState.Unknown)
      if (ts.isConditionalExpression(value)) {
        const yes: OptionState = this.state(value.whenTrue)
        if (yes === this.state(value.whenFalse)) state = yes
      } else if (ts.isIdentifier(value)) {
        const initial: ts.Expression = Expression.constant(value, this.checker)
        if (initial !== value) state = this.state(initial)
      } else if (ts.isCallExpression(value)) state = this.factory(value)
    }
    this.states.set(value, state)
    return state
  }

  // Boxed declares even Some and None as returning the full Option union.
  private factory(call: ts.CallExpression): OptionState {
    const signature: Option<NonNullable<ts.Signature['declaration']>> =
      Expression.signatureDeclaration(call, this.checker)
    if (signature.isNone() || !Expression.isBoxedDeclaration(signature.value))
      return OptionState.Unknown
    const owner: ts.Node = signature.value.parent
    if (
      (!ts.isVariableDeclaration(owner) && !ts.isPropertyDeclaration(owner)) ||
      !ts.isIdentifier(owner.name)
    )
      return OptionState.Unknown
    const name: string = owner.name.text
    if (name === 'Some') return OptionState.Some
    if (name === 'None') return OptionState.None
    if (name !== 'fromNullable' && name !== 'fromUndefined' && name !== 'fromNull')
      return OptionState.Unknown
    const argument: Option<ts.Expression> = Expression.item(call.arguments, 0)
    if (argument.isNone() || ts.isSpreadElement(argument.value)) return OptionState.Unknown
    const input: ts.Type = this.checker.getTypeAtLocation(
      Expression.memberExpression(argument.value),
    )
    // A sentinel need not be assignable to T for T to admit that sentinel.
    // Inspect each constraint separately, including T in a union and T[K].
    const parts: ts.Type[] = []
    for (const part of unionConstituents(input)) {
      const bound: Option<ts.Type> = Option.fromUndefined(
        this.checker.getBaseConstraintOfType(part),
      )
      for (const member of unionConstituents(bound.isSome() ? bound.value : part)) {
        if (
          (member.flags &
            (ts.TypeFlags.Any |
              ts.TypeFlags.Unknown |
              ts.TypeFlags.Never |
              ts.TypeFlags.Instantiable)) !==
          0
        )
          return OptionState.Unknown
        parts.push(member)
      }
    }
    const missing: ts.Type[] = []
    if (name !== 'fromUndefined') missing.push(this.checker.getNullType())
    if (name !== 'fromNull') missing.push(this.checker.getUndefinedType())
    if (
      parts.every((part: ts.Type): boolean =>
        missing.every((item: ts.Type): boolean => !this.checker.isTypeAssignableTo(item, part)),
      )
    )
      return OptionState.Some
    if (
      parts.every((part: ts.Type): boolean =>
        missing.some((item: ts.Type): boolean => this.checker.isTypeAssignableTo(part, item)),
      )
    )
      return OptionState.None
    return OptionState.Unknown
  }

  // A union of method names can resolve to one call signature even though
  // the runtime key still selects between predicates with opposite results.
  private member(expression: ts.Expression): Option<Member> {
    const access: ts.Expression = Expression.memberExpression(expression)
    if (ts.isPropertyAccessExpression(access))
      return Option.Some({ receiver: access.expression, name: access.name.text })
    if (ts.isElementAccessExpression(access)) {
      const key: ts.Type = this.checker.getTypeAtLocation(access.argumentExpression)
      if (key.isStringLiteral())
        return Option.Some({ receiver: access.expression, name: key.value })
    }
    return Option.None()
  }

  public test(node: ts.Node): Option<boolean> {
    if (ts.isBinaryExpression(node) && Expression.equality.has(node.operatorToken.kind)) {
      const equal: boolean =
        node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken
      return this.compare(node.left, node.right).map(
        (matches: boolean): boolean => matches === equal,
      )
    }
    if (ts.isCaseClause(node)) return this.compare(node.parent.parent.expression, node.expression)
    if (!ts.isCallExpression(node)) return Option.None()
    const method: Option<Member> = this.member(node.expression)
    if (method.isNone()) return Option.None()
    const name: string = method.value.name
    if (name !== 'isSome' && name !== 'isNone' && name !== 'is') return Option.None()
    const signature: Option<NonNullable<ts.Signature['declaration']>> =
      Expression.signatureDeclaration(node, this.checker)
    if (name === 'is') {
      if (!TypeInformation.isObjectMethod(signature, 'is')) return Option.None()
      const left: Option<ts.Expression> = Expression.item(node.arguments, 0)
      const right: Option<ts.Expression> = Expression.item(node.arguments, 1)
      return left.isSome() && right.isSome() ? this.compare(left.value, right.value) : Option.None()
    }
    if (signature.isNone() || !Expression.isBoxedDeclaration(signature.value)) return Option.None()
    const state: OptionState = this.state(method.value.receiver)
    if (state === OptionState.Unknown) return Option.None()
    return Option.Some((state === OptionState.Some) === (name === 'isSome'))
  }

  private compare(left: ts.Expression, right: ts.Expression): Option<boolean> {
    for (const operand of [left, right]) {
      const member: Option<Member> = this.member(operand)
      if (member.isNone() || member.value.name !== 'tag') continue
      const literal: ts.Type = this.checker.getTypeAtLocation(operand === left ? right : left)
      if (!literal.isStringLiteral() || (literal.value !== 'Some' && literal.value !== 'None'))
        continue
      const state: OptionState = this.state(member.value.receiver)
      if (state !== OptionState.Unknown)
        return Option.Some((state === OptionState.Some) === (literal.value === 'Some'))
    }
    return Option.None()
  }
}
