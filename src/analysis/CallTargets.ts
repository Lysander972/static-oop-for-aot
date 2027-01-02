import { Option } from '../runtime/Boxed.js'
import ts from 'typescript'
import { Expression } from './Expression.js'
import { ArrayEdit, type RestBinding } from './ArrayEdit.js'
import { FlowConditions } from './FlowConditions.js'
import { SignatureImplementations } from './SignatureImplementations.js'

/** An array the analysis edits in place. */
interface MutableList<T> extends Array<T> {}
interface IterationResult<T> {
  readonly state: MutableList<T>
  readonly stop: boolean
}
interface Visited extends Set<ts.Expression> {}
/** One reachable array state: the candidate targets held by each slot. */
interface Sequence extends MutableList<CallTarget[]> {}
interface RemovedElements extends Map<ts.CallExpression, Sequence> {}
interface OptionTap {
  readonly payload: ts.Expression
  readonly callback: ts.Expression
}
export interface Bindings extends ReadonlyMap<ts.Declaration, readonly CallTarget[]> {}

export interface TargetDetails {
  readonly bound: readonly ts.Expression[]
  readonly bindingSite: ts.CallExpression
  readonly creation: ts.CallExpression
  readonly entryKey: Exclude<ts.LiteralType['value'], ts.PseudoBigInt>
  readonly elementIndex: number
  readonly test: (this: void, expression: ts.Expression) => Option<boolean>
}
export interface CallTarget extends Partial<TargetDetails> {
  readonly declaration: ts.SignatureDeclaration
  readonly bindings: Bindings
}

interface SlotEditor {
  (state: Sequence, op: ts.Expression): void
}

interface Invocation {
  readonly body: ts.Node
  readonly site: ts.Node
}

interface Fact {
  readonly symbol: ts.Symbol
  readonly positive: boolean
}

interface Guard {
  readonly condition: ts.Expression
  readonly truth: boolean
}

interface TraversalStep {
  readonly target: CallTarget
  readonly element: CallTarget
  readonly result: Option<boolean>
}

/** Interned, so identical keys are the same object. */
interface Identity {
  readonly literal: Option<NonNullable<CallTarget['entryKey']>>
}

interface IdentityCache<K> extends Map<K, Identity> {}

interface KeyedEntry {
  readonly key: Identity
  readonly value: ts.Expression
}

interface TransformEntry {
  readonly item: Option<CallTarget>
  readonly position: number
}

enum Flow {
  Next,
  Skip,
  Stop,
}

export class CallTargets {
  private readonly program: ts.Program
  public readonly signatures: SignatureImplementations
  private readonly checker: ts.TypeChecker
  public readonly conditions: FlowConditions
  private readonly argumentsAtCall: Map<ts.Symbol, ts.Expression> = new Map()
  private readonly liveArrays: Map<ts.Expression, Sequence> = new Map()
  private readonly returnedElements: Map<ts.CallExpression, Sequence> = new Map()
  private readonly boundSequences: WeakMap<readonly CallTarget[], MutableList<Sequence>> =
    new WeakMap()
  private readonly optionalSlots: WeakSet<readonly CallTarget[]> = new WeakSet()
  private readonly literalIdentities: Map<NonNullable<CallTarget['entryKey']>, Identity> = new Map()
  private readonly symbolIdentities: Map<ts.Symbol, Identity> = new Map()
  private readonly expressionIdentities: Map<ts.Expression, Identity> = new Map()
  private readonly calls: Invocation[] = []

  public atInvocation<T>(body: ts.Node, site: ts.Node, read: () => T): T {
    this.calls.push({ body, site })
    try {
      return read()
    } finally {
      this.calls.pop()
    }
  }

  private readSite(start: ts.Expression, use: ts.Node): ts.Node {
    let point: ts.Node = use
    for (const { body, site } of this.calls.slice().reverse()) {
      if (
        point.getSourceFile() === body.getSourceFile() &&
        body.pos <= point.pos &&
        point.end <= body.end &&
        start.getSourceFile() === site.getSourceFile() &&
        (start.pos < body.pos || start.end > body.end)
      )
        point = site
    }
    return point
  }

  public constructor(program: ts.Program) {
    this.program = program
    this.checker = program.getTypeChecker()
    this.conditions = new FlowConditions(this.checker)
    this.signatures = new SignatureImplementations(program)
  }

  private numberOf(expression: ts.Expression): Option<number> {
    return Expression.number(expression, this.checker)
  }

  private declarationOf(node: ts.Node): Option<ts.Declaration> {
    return Expression.declaration(node, this.checker)
  }

  private truthOf(expression: ts.Expression): Option<boolean> {
    return Option.fromUndefined(this.conditions.evaluate(expression))
  }

  private factOf(expression: ts.Expression): Option<Fact> {
    return Option.fromUndefined(this.conditions.test(expression))
  }

  private isCallable(type: ts.Type): boolean {
    return type.getNonNullableType().getCallSignatures().length > 0
  }

  /**
   * @fallback No proven match stays false so analysis does not invent a branch.
   */
  private holdsCallables(type: ts.Type): boolean {
    return Option.fromUndefined(type.getNumberIndexType())
      .map((element: ts.Type): boolean => this.isCallable(element))
      .getOr(false)
  }

  private isLibraryDeclaration(declaration: ts.Declaration): boolean {
    return this.program.isSourceFileDefaultLibrary(declaration.getSourceFile())
  }

  public declaredBody(node: ts.Node): Option<ts.ConciseBody> {
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return Option.Some(node.body)
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)
    )
      return Option.fromUndefined(node.body)
    return Option.None()
  }

  private valueParameters(
    declaration: ts.SignatureDeclaration,
  ): readonly ts.ParameterDeclaration[] {
    return declaration.parameters.filter(
      (parameter: ts.ParameterDeclaration): boolean =>
        !ts.isIdentifier(parameter.name) || parameter.name.text !== 'this',
    )
  }

  private bodyStatements(statement: ts.Statement): readonly ts.Statement[] {
    return ts.isBlock(statement) ? statement.statements : [statement]
  }

  private incremented(expression: ts.Expression): Option<ts.Expression> {
    return (ts.isPostfixUnaryExpression(expression) || ts.isPrefixUnaryExpression(expression)) &&
      expression.operator === ts.SyntaxKind.PlusPlusToken
      ? Option.Some(expression.operand)
      : Option.None()
  }

  public functionMember(
    call: ts.CallExpression,
  ): ReturnType<Option<ts.PropertyAccessExpression>['toUndefined']> {
    const access: ts.LeftHandSideExpression = call.expression
    if (
      !ts.isPropertyAccessExpression(access) ||
      !['call', 'apply', 'bind'].includes(access.name.text)
    )
      return
    const declaration: Option<ts.Node> = Expression.signature(call, this.checker).flatMap(
      (signature: ts.Signature): Option<ts.Node> => Option.fromUndefined(signature.declaration),
    )
    if (
      declaration.isSome() &&
      this.program.isSourceFileDefaultLibrary(declaration.value.getSourceFile()) &&
      this.isCallable(this.checker.getTypeAtLocation(access.expression))
    )
      return access
  }

  /** @fallback A named declaration without symbol declarations has no overload implementation. */
  public implementation(node: ts.Node): Option<ts.FunctionLikeDeclaration> {
    if (ts.isMethodDeclaration(node) || ts.isFunctionDeclaration(node)) {
      if (this.declaredBody(node).isSome()) return Option.Some(node)
      const name: Option<ts.Node> = Option.fromUndefined(node.name)
      if (name.isSome()) {
        for (const item of Expression.symbol(name.value, this.checker)
          .flatMap(Expression.declarations)
          .getOr([]))
          if (
            (ts.isMethodDeclaration(item) || ts.isFunctionDeclaration(item)) &&
            this.declaredBody(item).isSome()
          )
            return Option.Some(item)
      }
    }
    if (ts.isConstructorDeclaration(node))
      return Option.fromUndefined(
        node.parent.members
          .filter(ts.isConstructorDeclaration)
          .find((item: ts.ConstructorDeclaration): boolean => this.declaredBody(item).isSome()),
      )
    if (
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)
    )
      return Option.Some(node)
    return Option.None()
  }

  // A method reference keeps the signature of its static receiver, even when
  // passed as a callback. Library callbacks are analyzed by their operations.
  public methodSignature(node: ts.Node): boolean {
    return (
      (ts.isMethodSignature(node) ||
        (ts.isMethodDeclaration(node) &&
          ts.isClassLike(node.parent) &&
          Option.fromUndefined(node.body).isNone())) &&
      !this.isLibraryDeclaration(node)
    )
  }

  private methodReferences(type: ts.Type, bindings: Bindings): CallTarget[] {
    const targets: CallTarget[] = []
    for (const signature of type.getNonNullableType().getCallSignatures()) {
      const declared: Option<ts.Node> = Option.fromUndefined(signature.declaration)
      if (declared.isSome() && ts.isFunctionLike(declared.value) && this.methodSignature(declared.value))
        targets.push({ declaration: declared.value, bindings })
    }
    return targets
  }

  private implementationOf(node: ts.Node): Option<ts.FunctionLikeDeclaration> {
    return this.implementation(node)
  }

  private propertyInput(property: ts.Node): Option<ts.Expression> {
    if (ts.isJsxAttribute(property)) {
      const initializer: Option<ts.Node> = Option.fromUndefined(property.initializer)
      if (initializer.isSome() && ts.isJsxExpression(initializer.value))
        return Option.fromUndefined(initializer.value.expression)
    }
    return ts.isPropertyAssignment(property) ? Option.Some(property.initializer) : Option.None()
  }

  /** @fallback A destructuring element without a property name reads the field named like its binding.
   * @fallback No proven match stays false so analysis does not invent a branch.
   */
  public bind(
    target: CallTarget,
    args: readonly ts.Expression[],
    caller: Bindings,
    seen: Visited = new Set<ts.Expression>(),
  ): Bindings {
    const bindings: Map<ts.Declaration, readonly CallTarget[]> = new Map(target.bindings)
    for (const [index, parameter] of this.valueParameters(target.declaration).entries()) {
      const supplied: Option<ts.Expression> = Option.fromUndefined(args[index])
      const initializer: Option<ts.Expression> = Option.fromUndefined(parameter.initializer)
      const defaults: boolean =
        initializer.isSome() &&
        this.mayBeUndefined(Expression.item(args, index), caller, seen)
      const argument: Option<ts.Expression> = supplied.isSome() ? supplied : initializer
      const argumentType: Option<ts.Type> = argument.map(
        (value: ts.Expression): ts.Type => this.checker.getTypeAtLocation(value),
      )
      const rest: boolean = Option.fromUndefined(parameter.dotDotDotToken).isSome()
      if (
        rest ||
        ts.isArrayBindingPattern(parameter.name) ||
        argumentType.map((type: ts.Type): boolean => this.holdsCallables(type)).getOr(false)
      ) {
        const paths: MutableList<Sequence> = rest
          ? this.sequenceItems(args.slice(index), caller, seen)
          : argument.isSome()
            ? this.sequences(argument.value, supplied.isSome() ? caller : bindings, new Set(seen))
            : [[]]
        bindings.set(parameter, this.sequenceBinding(paths))
        if (ts.isArrayBindingPattern(parameter.name))
          for (const [position, element] of parameter.name.elements.entries())
            if (ts.isBindingElement(element))
              bindings.set(element, this.destructure(paths, element, position, bindings, seen))
        continue
      }
      if (argument.isNone()) continue
      const scope: Bindings = supplied.isSome() ? caller : bindings
      const value: ts.Expression = this.signatures.value(argument.value)
      if (ts.isObjectLiteralExpression(value) || ts.isJsxAttributes(value)) {
        const type: ts.Type = this.checker.getTypeAtLocation(parameter)
        for (const property of value.properties) {
          const label: Option<ts.Node> = Option.fromUndefined(property.name)
          if (label.isNone() || !ts.isIdentifier(label.value)) continue
          const name: string = label.value.text
          const field: Option<ts.Declaration> = Expression.property(type, name).flatMap(
            (symbol: ts.Symbol): Option<ts.Declaration> =>
              Option.fromUndefined(symbol.valueDeclaration),
          )
          if (field.isNone()) continue
          const input: Option<ts.Expression> = this.propertyInput(property)
          let targets: readonly CallTarget[] = []
          if (ts.isMethodDeclaration(property))
            targets = [{ declaration: property, bindings: scope }]
          else if (ts.isShorthandPropertyAssignment(property))
            targets = this.shorthand(property, scope, seen)
          else if (input.isSome() && this.isCallable(this.checker.getTypeAtLocation(input.value)))
            targets = this.resolve(input.value, scope, new Set(seen))
          if (targets.length === 0) continue
          bindings.set(field.value, targets)
          if (ts.isObjectBindingPattern(parameter.name))
            for (const element of parameter.name.elements)
              if (
                Option.fromUndefined(element.propertyName)
                  .mapOr(element.name, (property: ts.PropertyName): ts.Node => property)
                  .getText() === name
              ) {
                const initial: Option<ts.Expression> = Option.fromUndefined(element.initializer)
                const fallback: readonly CallTarget[] =
                  initial.isSome() && this.usesDefault(element, bindings, Option.Some(value))
                    ? this.resolve(initial.value, bindings, new Set(seen))
                    : []
                bindings.set(element, [...targets, ...fallback])
              }
        }
      }
      if (
        !this.isCallable(this.checker.getTypeAtLocation(parameter)) &&
        !argumentType.map((type: ts.Type): boolean => this.isCallable(type)).getOr(false)
      )
        continue
      const values: CallTarget[] = [...this.resolve(argument.value, scope, new Set(seen))]
      if (supplied.isSome() && defaults && initializer.isSome())
        values.push(...this.resolve(initializer.value, bindings, new Set(seen)))
      if (values.length > 0) bindings.set(parameter, values)
    }
    return bindings
  }

  private sequenceBinding(paths: MutableList<Sequence>): CallTarget[] {
    const elements: CallTarget[] = paths.flatMap((state: Sequence): CallTarget[] =>
      this.indexed(state),
    )
    this.boundSequences.set(elements, paths)
    return elements
  }

  private slot(item: ts.Expression, bindings: Bindings, seen: Visited): CallTarget[] {
    const group: CallTarget[] = [...this.resolve(item, bindings, new Set(seen))]
    if (this.mayBeUndefined(Option.Some(item), bindings, seen)) this.optionalSlots.add(group)
    return group
  }

  /** A hole, or an element that may itself be undefined. */
  private absent(state: readonly CallTarget[][], index: number): boolean {
    const slot: Option<CallTarget[]> = Option.fromUndefined(state[index])
    return slot.isNone() || this.optionalSlots.has(slot.value)
  }

  private removedPaths(
    call: ts.CallExpression,
    access: ts.PropertyAccessExpression,
    bindings: Bindings,
    seen: Visited,
  ): MutableList<Sequence> {
    const stored: Option<Sequence> = Option.fromUndefined(this.returnedElements.get(call))
    return stored.isSome()
      ? [stored.value]
      : this.arrayResult(call, access, bindings, new Set(seen))
  }

  public mayBeUndefined(
    argument: Option<ts.Expression>,
    bindings: Bindings,
    seen: Visited = new Set<ts.Expression>(),
  ): boolean {
    if (argument.isNone()) return true
    if (!this.conditions.mayBeUndefined(argument.value)) return false
    const input: ts.Expression = this.conditions.select(argument.value)
    if (ts.isElementAccessExpression(input)) {
      const index: Option<number> = this.numberOf(input.argumentExpression)
      if (index.isSome())
        return this.sequences(input.expression, bindings, new Set(seen)).some(
          (state: Sequence): boolean => this.absent(state, index.value),
        )
    }
    if (
      ts.isCallExpression(input) &&
      ts.isPropertyAccessExpression(input.expression) &&
      ['pop', 'shift', 'at'].includes(input.expression.name.text) &&
      this.arrayMethod(input)
    ) {
      const position: Option<ts.Expression> = Option.fromUndefined(input.arguments[0])
      if (
        input.expression.name.text === 'at' &&
        position.isSome() &&
        this.numberOf(position.value).isNone()
      )
        return true
      return this.removedPaths(input, input.expression, bindings, seen).some(
        (state: Sequence): boolean => this.absent(state, 0),
      )
    }
    return true
  }

  private destructure(
    paths: MutableList<Sequence>,
    element: ts.BindingElement,
    position: number,
    bindings: Bindings,
    seen: Visited,
  ): readonly CallTarget[] {
    if (Option.fromUndefined(element.dotDotDotToken).isSome())
      return this.sequenceBinding(paths.map((state: Sequence): Sequence => state.slice(position)))
    return paths.flatMap(/**
     * @fallback An unrecorded sequence starts empty so analysis does not retain stale entries.
     */ (state: Sequence): readonly CallTarget[] => {
      const slot: Option<CallTarget[]> = Option.fromUndefined(state[position])
      const targets: readonly CallTarget[] = slot.getOr([])
      const initializer: Option<ts.Expression> = Option.fromUndefined(element.initializer)
      if (initializer.isSome() && this.absent(state, position))
        return [...targets, ...this.resolve(initializer.value, bindings, new Set(seen))]
      return targets
    })
  }

  /** @fallback A shorthand binding element reads the property named like its binding. */
  public usesDefault(
    element: ts.BindingElement,
    bindings: Bindings,
    argument: Option<ts.Expression> = Option.None(),
  ): boolean {
    const pattern: ts.BindingPattern = element.parent
    const owner: ts.Node = pattern.parent
    const source: Option<ts.Expression> = ts.isVariableDeclaration(owner)
      ? Option.fromUndefined(owner.initializer)
      : argument
    if (ts.isObjectBindingPattern(pattern)) {
      const key: ts.Node = Option.fromUndefined(element.propertyName).mapOr(
        element.name,
        (property: ts.PropertyName): ts.Node => property,
      )
      if (source.isNone() || !(ts.isIdentifier(key) || ts.isStringLiteralLike(key))) return true
      const receiver: ts.Expression = this.conditions.select(source.value)
      const field: Option<ts.Symbol> = Option.fromUndefined(
        this.checker.getTypeAtLocation(receiver).getProperty(key.text),
      )
      if (field.isNone()) return true
      const property: Option<ts.Declaration> = Option.fromUndefined(field.value.valueDeclaration)
      if (property.isSome() && ts.isPropertyAssignment(property.value))
        return this.conditions.mayBeUndefined(property.value.initializer)
      const type: ts.Type = this.checker.getTypeOfSymbolAtLocation(field.value, receiver)
      return (type.isUnion() ? type.types : [type]).some(
        (part: ts.Type): boolean => (part.flags & ts.TypeFlags.Undefined) !== 0,
      )
    }
    const index: number = pattern.elements.indexOf(element)
    const missing = (state: Sequence): boolean => this.absent(state, index)
    if (ts.isParameter(owner)) {
      const paths: Option<MutableList<Sequence>> = Option.fromUndefined(
        bindings.get(owner),
      ).flatMap(
        (bound: readonly CallTarget[]): Option<MutableList<Sequence>> =>
          Option.fromUndefined(this.boundSequences.get(bound)),
      )
      return paths.isNone() || paths.value.some(missing)
    }
    return source.isNone() || this.sequences(source.value, bindings, new Set()).some(missing)
  }

  private elements(
    expression: ts.Expression,
    bindings: Bindings,
    seen: Visited,
  ): readonly CallTarget[] {
    return this.sequences(expression, bindings, seen).flatMap((state: Sequence): CallTarget[] =>
      this.indexed(state),
    )
  }

  private indexed(state: Sequence): CallTarget[] {
    return state.flatMap((group: readonly CallTarget[], elementIndex: number): CallTarget[] =>
      group.map((target: CallTarget): CallTarget => ({ ...target, elementIndex })),
    )
  }

  /** Explore a stable decision both ways. */
  private bothWays<T>(symbol: ts.Symbol, read: () => readonly T[]): MutableList<T> {
    return [false, true].flatMap((flag: boolean): readonly T[] =>
      this.conditions.assuming(symbol, flag, read),
    )
  }

  /** @fallback Without a live snapshot, a removing call may still have recorded its removed elements. */
  private sequences(
    expression: ts.Expression,
    bindings: Bindings,
    seen: Visited,
  ): MutableList<Sequence> {
    const current: ts.Expression = this.arrayIdentity(expression)
    const live: Option<Sequence> = Expression.lookup(this.liveArrays, current)
    const active: Option<Sequence> = live.isSome()
      ? live
      : ts.isCallExpression(current)
        ? Expression.lookup(this.returnedElements, current)
        : Option.None()
    if (active.isSome()) return [active.value]
    // Apply the guard at the read before selecting a conditional initializer.
    for (
      let child: ts.Node = expression;
      !ts.isSourceFile(child) && !ts.isFunctionLike(child.parent);
      child = child.parent
    ) {
      const parent: ts.Node = child.parent
      if (!ts.isIfStatement(parent) || parent.expression === child) continue
      const fact: Option<Fact> = this.factOf(parent.expression)
      if (fact.isNone()) continue
      const branch: boolean = parent.thenStatement === child
      const known: Option<boolean> = this.truthOf(parent.expression)
      if (known.isNone())
        return this.conditions.assuming(
          fact.value.symbol,
          fact.value.positive === branch,
          (): MutableList<Sequence> => this.sequences(expression, bindings, seen),
        )
      if (known.value !== branch) return []
    }
    const initializer: ts.Expression = this.signatures.value(expression)
    if (ts.isConditionalExpression(initializer) && this.truthOf(initializer.condition).isNone()) {
      const choice: Option<Fact> = this.factOf(initializer.condition)
      if (choice.isSome())
        return this.bothWays(
          choice.value.symbol,
          (): MutableList<Sequence> => this.sequences(expression, bindings, new Set(seen)),
        )
    }
    const list: ts.Expression = this.arrayIdentity(expression)
    const guard: Option<ts.Symbol> = Option.fromUndefined(
      this.conditions.collectionGuard(
        list,
        expression,
        (input: ts.Expression): ts.Expression => this.arrayIdentity(input),
      ),
    )
    if (guard.isSome())
      return this.bothWays(
        guard.value,
        (): MutableList<Sequence> => this.sequences(expression, bindings, new Set(seen)),
      )
    if (seen.has(list)) return []
    if (ts.isNewExpression(list))
      return [this.slots(this.keyed(list, expression, bindings, seen, Option.None()).getOr([]))]
    const items: MutableList<Sequence> = this.collectionSource(list, bindings, seen)
    const owner: ts.Expression =
      ts.isConditionalExpression(initializer) &&
      initializer !== list &&
      !ts.isVariableDeclaration(list.parent)
        ? initializer
        : list
    const block: Option<ts.BlockLike> = ArrayEdit.block(owner)
    if (block.isNone()) return items
    const update: SlotEditor = this.editor(list, bindings, seen)
    const removed: WeakMap<Sequence, RemovedElements> = new WeakMap()
    // Reverse and tail edits depend on the length of each incoming path.
    return this.replay(
      block.value,
      owner,
      this.readSite(owner, expression),
      items,
      (paths: MutableList<Sequence>, op: ts.Expression): void => {
        const changed: Sequence[] = paths.map(/**
         * @fallback An untracked lookup starts empty so stale keys are not carried forward.
         */ (path: Sequence): Sequence => {
          const state: Sequence = path.slice()
          const results: RemovedElements = new Map(
            Expression.weakLookup(removed, path).getOr(new Map()),
          )
          if (
            ts.isCallExpression(op) &&
            ts.isPropertyAccessExpression(op.expression) &&
            this.arrayIdentity(op.expression.expression) === list
          ) {
            const callback: Option<ts.Expression> = Option.fromUndefined(op.arguments[0])
            if (
              callback.isSome() &&
              [
                'forEach',
                'map',
                'some',
                'every',
                'filter',
                'find',
                'findIndex',
                'findLast',
                'findLastIndex',
              ].includes(op.expression.name.text)
            ) {
              this.traverse(
                op.expression.name.text,
                callback.value,
                bindings,
                this.indexed(state),
                op.expression.expression,
                Option.Some(state),
              )
            } else {
              const edit: Option<ArrayEdit> = ArrayEdit.read(op, state.length, this.checker)
              if (edit.isSome()) results.set(op, this.cut(state, edit.value))
              const old: Option<Sequence> = Option.fromUndefined(this.liveArrays.get(list))
              this.liveArrays.set(list, state)
              for (const [call, cut] of results) this.returnedElements.set(call, cut)
              try {
                update(state, op)
              } finally {
                for (const call of results.keys()) this.returnedElements.delete(call)
                if (old.isSome()) this.liveArrays.set(list, old.value)
                else this.liveArrays.delete(list)
              }
            }
          } else update(state, op)
          if (results.size > 0) removed.set(state, results)
          return state
        })
        paths.splice(0, paths.length, ...changed)
      },
      (left: readonly Sequence[], right: readonly Sequence[]): MutableList<Sequence> => {
        // Equal lengths do not imply the same visit order or filter result.
        const paths: Sequence[] = left.slice()
        for (const state of right)
          if (
            !paths.some(
              (other: Sequence): boolean =>
                other.length === state.length &&
                state.every(
                  (slot: readonly CallTarget[], i: number): boolean =>
                    Expression.item(other, i).mapOr(
                      false,
                      (item: readonly CallTarget[]): boolean => item === slot,
                    ),
                ),
            )
          )
            paths.push(state)
        return paths
      },
      Option.Some((paths: MutableList<Sequence>, loop: ts.ForOfStatement): boolean => {
        if (this.arrayIdentity(loop.expression) !== list) return false
        const changed: Sequence[] = paths.map((path: Sequence): Sequence => {
          const state: Sequence = path.slice()
          this.visitLoop(loop, list, state, update, Option.None(), new Map())
          return state
        })
        paths.splice(0, paths.length, ...changed)
        return true
      }),
      Option.Some((paths: MutableList<Sequence>, loop: ts.ForStatement, count: number): boolean =>
        this.transferLoop(paths, list, loop, count, bindings),
      ),
    )
  }

  private cut(state: readonly CallTarget[][], edit: ArrayEdit): Sequence {
    return state.slice(edit.start, edit.start + edit.removed)
  }

  private transferLoop(
    paths: readonly Sequence[],
    list: ts.Expression,
    loop: ts.ForStatement,
    count: number,
    bindings: Bindings,
  ): boolean {
    const arrays: Map<ts.Expression, ts.Expression> = new Map()
    const calls: ts.CallExpression[] = []
    const inspect = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) return
      ts.forEachChild(node, inspect)
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return
      const receiver: ts.Expression = node.expression.expression
      const origin: ts.Expression = this.arrayIdentity(receiver)
      if (origin.pos >= loop.pos || !this.arrayMethod(node)) return
      // The first read precedes all mutations of this receiver in the loop body.
      if (!arrays.has(origin)) arrays.set(origin, receiver)
      calls.push(node)
    }
    if (!this.bodyStatements(loop.statement).every(ts.isExpressionStatement)) return false
    inspect(loop.statement)
    if (!arrays.has(list) || arrays.size < 2) return false
    const initial: Map<ts.Expression, Sequence> = new Map()
    for (const [array, receiver] of arrays) {
      if (array === list) continue
      initial.set(array, this.slots(this.elements(receiver, bindings, new Set())))
    }
    for (const path of paths) {
      for (const [array, state] of initial) this.liveArrays.set(array, state.slice())
      this.liveArrays.set(list, path)
      try {
        for (let i: number = 0; i < count; i += 1) {
          for (const call of calls) {
            if (!ts.isPropertyAccessExpression(call.expression)) continue
            const array: ts.Expression = this.arrayIdentity(call.expression.expression)
            const state: Option<Sequence> = Option.fromUndefined(this.liveArrays.get(array))
            if (state.isNone()) continue
            const change: Option<ArrayEdit> = ArrayEdit.read(call, state.value.length, this.checker)
            if (change.isSome())
              this.returnedElements.set(call, this.cut(state.value, change.value))
            this.editor(array, bindings, new Set())(state.value, call)
          }
        }
      } finally {
        for (const array of arrays.keys()) this.liveArrays.delete(array)
        for (const call of calls) this.returnedElements.delete(call)
      }
    }
    return true
  }

  /** @fallback A hole that receives appended targets starts from no targets. */
  private append(state: Sequence, targets: readonly CallTarget[]): void {
    for (let i: number = 0; i < state.length; i += 1)
      state.splice(i, 1, [...Expression.item(state, i).getOr([]), ...targets])
  }

  private editor(list: ts.Expression, bindings: Bindings, seen: Visited): SlotEditor {
    const read = (item: ts.Expression): CallTarget[] => this.slot(this.source(item), bindings, seen)
    return (state: Sequence, op: ts.Expression): void => {
      if (ts.isBinaryExpression(op) && op.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (
          ts.isPropertyAccessExpression(op.left) &&
          op.left.name.text === 'length' &&
          this.arrayIdentity(op.left.expression) === list
        ) {
          const size: ts.Type = this.checker.getTypeAtLocation(op.right)
          if (size.isNumberLiteral() && size.value >= 0) state.splice(size.value)
          return
        }
        if (
          ts.isElementAccessExpression(op.left) &&
          this.arrayIdentity(op.left.expression) === list
        ) {
          const index: ts.Type = this.checker.getTypeAtLocation(op.left.argumentExpression)
          const incoming: CallTarget[] = read(op.right)
          if (index.isNumberLiteral()) state.splice(index.value, 1, incoming)
          else if (
            ts.isPropertyAccessExpression(op.left.argumentExpression) &&
            op.left.argumentExpression.name.text === 'length' &&
            this.signatures.value(op.left.argumentExpression.expression) === list
          )
            state.push(incoming)
          else this.append(state, incoming)
        }
      }
      if (
        !ts.isCallExpression(op) ||
        !ts.isPropertyAccessExpression(op.expression) ||
        this.arrayIdentity(op.expression.expression) !== list
      )
        return
      if (ArrayEdit.reorder(op.expression.name.text, op.arguments, this.checker, state, read))
        return
      if (op.expression.name.text === 'copyWithin') state.fill([...new Set(state.flat())])
      const filled: Option<ts.Expression> = Option.fromUndefined(op.arguments[0])
      if (op.expression.name.text === 'fill' && filled.isSome())
        this.append(state, read(filled.value))
      const edit: Option<ArrayEdit> = ArrayEdit.read(op, state.length, this.checker)
      if (edit.isSome()) {
        const inserted: CallTarget[][] = edit.value.inserted.flatMap(
          (arg: ts.Expression): CallTarget[][] => {
            if (!ts.isSpreadElement(arg)) return [read(arg)]
            if (this.arrayIdentity(arg.expression) === list) return state.slice()
            return this.slots(this.elements(arg.expression, bindings, new Set(seen)))
          },
        )
        state.splice(edit.value.start, edit.value.removed, ...inserted)
      }
    }
  }

  private applyBody(
    body: ts.Node,
    state: Sequence,
    update: SlotEditor,
    test: NonNullable<CallTarget['test']>,
  ): void {
    const visit = (node: ts.Node): boolean => {
      if (ts.isBlock(node)) {
        for (const part of node.statements) if (!visit(part)) return false
      } else if (ts.isIfStatement(node)) {
        const result: Option<boolean> = test(node.expression)
        if (result.isSome()) {
          const arm: Option<ts.Statement> = result.value
            ? Option.Some(node.thenStatement)
            : Option.fromUndefined(node.elseStatement)
          if (arm.isSome()) return visit(arm.value)
        }
      } else if (ts.isExpressionStatement(node) || ts.isExpression(node)) {
        const apply = (part: ts.Node): void => {
          if (ts.isCallExpression(part) || ts.isBinaryExpression(part)) update(state, part)
          ts.forEachChild(part, apply)
        }
        apply(ts.isExpressionStatement(node) ? node.expression : node)
      }
      else if (
        ts.isReturnStatement(node) ||
        ts.isBreakStatement(node) ||
        ts.isContinueStatement(node)
      )
        return false
      return true
    }
    visit(body)
  }

  private loopElements(
    loop: ts.ForOfStatement,
    bindings: Bindings,
    seen: Visited,
    use: ts.Expression,
  ): readonly CallTarget[] {
    const paths: MutableList<Sequence> = this.sequences(loop.expression, bindings, seen)
    const list: ts.Expression = this.arrayIdentity(loop.expression)
    if (!ts.isBlock(loop.statement))
      return paths.flatMap((state: Sequence): CallTarget[] => this.indexed(state))
    const update: SlotEditor = this.editor(list, bindings, seen)
    return paths.flatMap((state: Sequence): readonly CallTarget[] =>
      this.visitLoop(loop, list, state.slice(), update, Option.Some(use), bindings),
    )
  }

  /** @fallback A hole in the iterated slots contributes no targets. */
  private visitLoop(
    loop: ts.ForOfStatement,
    list: ts.Expression,
    slots: Sequence,
    update: SlotEditor,
    use: Option<ts.Expression>,
    bindings: Bindings,
  ): readonly CallTarget[] {
    const visited: CallTarget[] = []
    const counters: Map<ts.Declaration, number> = new Map()
    const variable: Option<ts.VariableDeclaration> = ts.isVariableDeclarationList(loop.initializer)
      ? Option.fromUndefined(loop.initializer.declarations[0])
      : Option.None()
    for (const part of this.bodyStatements(loop.statement)) {
      if (!ts.isExpressionStatement(part)) continue
      const operand: Option<ts.Expression> = this.incremented(part.expression)
      if (operand.isNone()) continue
      const symbol: Option<ts.Declaration> = this.declarationOf(operand.value)
      if (symbol.isNone() || !ts.isVariableDeclaration(symbol.value)) continue
      const first: Option<number> = Option.fromUndefined(symbol.value.initializer).flatMap(
        (value: ts.Expression): Option<number> => this.numberOf(value),
      )
      if (first.isSome() && first.value === 0) counters.set(symbol.value, 0)
    }
    // An array iterator observes appended entries. Stop re-evaluating an unbounded
    // append once it can only repeat targets already visited.
    const initial: number = slots.length
    const processed: Set<ts.SignatureDeclaration> = new Set()
    for (let i: number = 0; i < slots.length; i += 1) {
      const group: CallTarget[] = Expression.item(slots, i).getOr([])
      if (
        i >= initial &&
        group.every((item: CallTarget): boolean => processed.has(item.declaration))
      )
        break
      const scope: Map<ts.Declaration, readonly CallTarget[]> = new Map(bindings)
      if (variable.isSome()) scope.set(variable.value, group)
      for (const item of group) processed.add(item.declaration)
      const index: number = i
      const test = (expression: ts.Expression): Option<boolean> => {
        if (!ts.isBinaryExpression(expression)) return this.truthOf(expression)
        const left: ts.Expression = expression.left
        const local: Option<ts.Declaration> = this.declarationOf(left)
        let value: Option<number> = Option.None()
        if (local.isSome() && counters.has(local.value))
          value = Option.fromUndefined(counters.get(local.value))
        else if (
          ts.isPropertyAccessExpression(left) &&
          left.name.text === 'length' &&
          this.arrayIdentity(left.expression) === list
        )
          value = Option.Some(slots.length)
        const bound: Option<number> = this.numberOf(expression.right)
        if (value.isNone() || bound.isNone())
          return this.matches(
            expression,
            scope,
            new Set(),
            Option.None(),
            index,
            Option.None(),
            Option.None(),
          )
        return Option.fromUndefined(
          FlowConditions.compare(value.value, bound.value, expression.operatorToken.kind),
        )
      }
      const reached: ts.Statement[] = []
      const execute = (part: ts.Statement): Flow => {
        if (ts.isBlock(part)) {
          for (const child of part.statements) {
            const result: Flow = execute(child)
            if (result !== Flow.Next) return result
          }
          return Flow.Next
        }
        if (ts.isIfStatement(part)) {
          const result: Option<boolean> = test(part.expression)
          if (result.isSome()) {
            const branch: Option<ts.Statement> = result.value
              ? Option.Some(part.thenStatement)
              : Option.fromUndefined(part.elseStatement)
            return branch.isSome() ? execute(branch.value) : Flow.Next
          }
        }
        if (use.isSome() && part.pos <= use.value.pos && use.value.end <= part.end)
          reached.push(part)
        if (ts.isContinueStatement(part)) return Flow.Skip
        if (ts.isBreakStatement(part) || ts.isReturnStatement(part) || ts.isThrowStatement(part))
          return Flow.Stop
        if (ts.isExpressionStatement(part)) {
          const expr: ts.Expression = part.expression
          const local: Option<ts.Declaration> = this.incremented(expr).flatMap(
            (operand: ts.Expression): Option<ts.Declaration> => this.declarationOf(operand),
          )
          if (local.isSome()) {
            const count: Option<number> = Option.fromUndefined(counters.get(local.value))
            if (count.isSome()) counters.set(local.value, count.value + 1)
          }
          update(slots, expr)
        }
        return Flow.Next
      }
      const result: Flow = execute(loop.statement)
      if (reached.length > 0) visited.push(...group)
      if (result === Flow.Stop) break
    }
    return visited
  }

  /**
   * @fallback Targets without an element index keep their position in the list.
   * @fallback The first target of a slot starts an empty group.
   */
  private slots(items: readonly CallTarget[]): Sequence {
    const slots: Sequence = []
    for (const [i, item] of items.entries()) {
      const index: number = Option.fromUndefined(item.elementIndex).getOr(i)
      const group: CallTarget[] = Expression.item(slots, index).getOr([])
      group.push(item)
      slots[index] = group
    }
    return slots
  }

  private replay<T>(
    block: ts.BlockLike,
    start: ts.Expression,
    use: ts.Node,
    initial: MutableList<T>,
    update: (state: MutableList<T>, op: ts.Expression) => void,
    merge: (left: readonly T[], right: readonly T[]) => MutableList<T>,
    iterate: Option<(state: MutableList<T>, loop: ts.ForOfStatement) => boolean>,
    transfer: Option<(state: MutableList<T>, loop: ts.ForStatement, count: number) => boolean>,
  ): MutableList<T> {
    const active: Set<ts.Node> = new Set()
    const flow: FlowConditions = this.conditions
    const visit = /**
     * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
     * @fallback No recorded index starts at zero and preserves the first-slot convention.
     * @fallback When the Option has no value, use the explicitly supplied input to continue this analysis.
     */ (
      statement: ts.Statement,
      input: MutableList<T>,
      inside: boolean,
    ): Option<MutableList<T>> => {
      if (!inside && (statement.end <= start.end || statement.pos >= use.pos))
        return Option.Some(input)
      if (ts.isBlock(statement)) return sequence(statement.statements, input, inside)
      if (ts.isIfStatement(statement)) {
        const yes: ts.Statement = statement.thenStatement
        const no: Option<ts.Statement> = Option.fromUndefined(statement.elseStatement)
        const known: Option<boolean> = this.truthOf(statement.expression)
        if (known.isSome()) {
          if (known.value) return visit(yes, input, inside)
          return no.isSome() ? visit(no.value, input, inside) : Option.Some(input)
        }
        if (!inside && yes.pos <= use.pos && use.end <= yes.end) return visit(yes, input, inside)
        if (!inside && no.isSome() && no.value.pos <= use.pos && use.end <= no.value.end)
          return visit(no.value, input, inside)
        const a: Option<MutableList<T>> = visit(yes, input.slice(), inside)
        const b: Option<MutableList<T>> = no.isSome()
          ? visit(no.value, input.slice(), inside)
          : Option.Some(input)
        if (a.isSome() && b.isSome()) return Option.Some(merge(a.value, b.value))
        return a.isSome() ? a : b
      }
      if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement))
        return !inside && statement.end > use.pos ? Option.Some(input) : Option.None()
      if (!inside && statement.end > use.pos) {
        // The receiver is evaluated before the arguments, including edits in a call chain.
        const prior = (part: ts.Node): void => {
          if (ts.isFunctionLike(part) || part.pos >= use.pos) return
          ts.forEachChild(part, prior)
          if (ts.isCallExpression(part) && part.end <= use.pos) update(input, part)
        }
        prior(statement)
        return Option.Some(input)
      }
      if (
        ts.isForStatement(statement) ||
        ts.isForOfStatement(statement) ||
        ts.isWhileStatement(statement) ||
        ts.isDoStatement(statement)
      ) {
        let count: Option<number> = Option.None()
        if (ts.isForStatement(statement)) count = Option.fromUndefined(flow.iterations(statement))
        else if (ts.isForOfStatement(statement)) {
          if (iterate.isSome() && iterate.value(input, statement)) return Option.Some(input)
          const iterable: ts.Expression = flow.select(statement.expression)
          if (ts.isArrayLiteralExpression(iterable) && !iterable.elements.some(ts.isSpreadElement))
            count = Option.Some(iterable.elements.length)
        } else if (!this.truthOf(statement.expression).getOr(true))
          count = Option.Some(ts.isDoStatement(statement) ? 1 : 0)
        if (count.isSome() && count.value === 0) return Option.Some(input)
        if (
          count.isSome() &&
          ts.isForStatement(statement) &&
          !inside &&
          transfer.isSome() &&
          transfer.value(input, statement, count.value)
        )
          return Option.Some(input)
        // Skip unrelated loops before expanding iterations for a particular collection.
        const touches = /**
         * @fallback No proven match stays false so analysis does not invent a branch.
         */ (part: ts.Node): boolean => {
          if (ts.isIdentifier(part) && this.source(part) === start) return true
          if (ts.isCallExpression(part) && ts.isIdentifier(part.expression)) {
            const callable: ts.Expression = this.source(part.expression)
            if (
              ts.isArrowFunction(callable) ||
              ts.isFunctionExpression(callable) ||
              Expression.declaration(callable, this.checker).mapOr(
                false,
                (declaration: ts.Declaration): boolean =>
                  declaration.kind === ts.SyntaxKind.FunctionDeclaration,
              )
            )
              return true
          }
          return Option.fromUndefined(ts.forEachChild(part, touches)).getOr(false)
        }
        if (!touches(statement.statement)) return Option.Some(input)
        if (ts.isForStatement(statement) && count.isSome()) {
          const declarations: Option<ts.Node> = Option.fromUndefined(statement.initializer)
          if (declarations.isSome() && ts.isVariableDeclarationList(declarations.value)) {
            const counter: Option<ts.VariableDeclaration> = Expression.item(
              declarations.value.declarations,
              0,
            )
            const symbol: Option<ts.Symbol> = counter.flatMap(
              (item: ts.VariableDeclaration): Option<ts.Symbol> =>
                Option.fromUndefined(this.checker.getSymbolAtLocation(item.name)),
            )
            const offset: Option<number> = counter
              .flatMap(
                (item: ts.VariableDeclaration): Option<ts.Expression> =>
                  Option.fromUndefined(item.initializer),
              )
              .flatMap((value: ts.Expression): Option<number> => this.numberOf(value))
            const parts: readonly ts.Statement[] = this.bodyStatements(statement.statement)
            let current: MutableList<T> = input
            for (let i: number = 0; i < count.value; i += 1) {
              const before: MutableList<T> = current
              const iteration: IterationResult<T> = flow.atIndex(
                symbol,
                offset.getOr(0) + i,
                (): IterationResult<T> => {
                  let state: MutableList<T> = before
                  for (const part of parts) {
                    const truth: Option<boolean> = ts.isIfStatement(part)
                      ? this.truthOf(part.expression)
                      : Option.None()
                    const child: Option<ts.Statement> = FlowConditions.selected(part, truth)
                    if (child.isNone()) continue
                    if (ts.isBreakStatement(child.value)) return { state, stop: true }
                    if (ts.isContinueStatement(child.value)) break
                    const next: Option<MutableList<T>> = visit(child.value, state, true)
                    if (next.isNone()) return { state, stop: true }
                    state = next.value
                  }
                  return { state, stop: false }
                },
              )
              current = iteration.state
              if (iteration.stop) break
            }
            return Option.Some(current)
          }
        }
        const state: Option<MutableList<T>> = visit(statement.statement, input.slice(), true)
        if (state.isNone()) return count.isNone() ? Option.Some(input) : Option.None()
        if (count.isNone()) return Option.Some(merge(input, state.value))
        let current: Option<MutableList<T>> = state
        for (let i: number = 1; i < count.value && current.isSome(); i += 1)
          current = visit(statement.statement, current.value, true)
        return current
      }
      const nested = (part: ts.Node, state: MutableList<T>): MutableList<T> => {
        if (ts.isFunctionLike(part)) return state
        if (
          ts.isConditionalExpression(part) ||
          (ts.isBinaryExpression(part) &&
            (part.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
              part.operatorToken.kind === ts.SyntaxKind.BarBarToken))
        ) {
          const condition: ts.Expression = ts.isConditionalExpression(part)
            ? part.condition
            : part.left
          let yes: Option<ts.Expression> = Option.None()
          let no: Option<ts.Expression> = Option.None()
          if (ts.isConditionalExpression(part)) {
            yes = Option.Some(part.whenTrue)
            no = Option.Some(part.whenFalse)
          } else if (part.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
            yes = Option.Some(part.right)
          else no = Option.Some(part.right)
          const after: MutableList<T> = nested(condition, state)
          const known: Option<boolean> = this.truthOf(condition)
          const branch = (arm: Option<ts.Expression>, truth: boolean): MutableList<T> =>
            arm.isSome()
              ? flow.when(condition, truth, (): MutableList<T> => nested(arm.value, after.slice()))
              : after
          if (known.isSome()) return branch(known.value ? yes : no, known.value)
          return merge(branch(yes, true), branch(no, false))
        }
        const children: ts.Node[] = []
        ts.forEachChild(part, (child: ts.Node): void => {
          children.push(child)
        })
        let result: MutableList<T> = state
        for (const child of children) result = nested(child, result)
        if (ts.isCallExpression(part) || ts.isBinaryExpression(part)) update(result, part)
        return result
      }
      if (ts.isVariableStatement(statement)) {
        let state: MutableList<T> = input
        for (const variable of statement.declarationList.declarations) {
          const value: Option<ts.Expression> = Option.fromUndefined(variable.initializer)
          if (value.isSome() && value.value !== start) state = nested(value.value, state)
        }
        return Option.Some(state)
      }
      if (!ts.isExpressionStatement(statement)) return Option.Some(input)
      const op: ts.Expression = statement.expression
      const evaluated: MutableList<T> = nested(op, input)
      if (evaluated !== input) return Option.Some(evaluated)
      if (!ts.isCallExpression(op)) return Option.Some(input)
      const target: ts.Expression = this.signatures.value(op.expression)
      const fn: Option<ts.Node> =
        ts.isArrowFunction(target) || ts.isFunctionExpression(target)
          ? Option.Some(target)
          : Expression.signature(op, this.checker).flatMap(
              (signature: ts.Signature): Option<ts.Node> =>
                Option.fromUndefined(signature.declaration),
            )
      if (fn.isNone() || !ts.isFunctionLike(fn.value)) return Option.Some(input)
      const callee: ts.SignatureDeclaration = fn.value
      const body: Option<ts.ConciseBody> = this.declaredBody(callee)
      if (body.isNone() || active.has(callee) || callee.getSourceFile().isDeclarationFile)
        return Option.Some(input)
      const captured: boolean =
        callee.pos > start.end &&
        callee.end <= block.end &&
        callee.getSourceFile() === start.getSourceFile()
      const entries: [ts.Symbol, ts.Expression][] = []
      for (const [i, arg] of op.arguments.entries()) {
        const parameter: Option<ts.ParameterDeclaration> = Expression.item(callee.parameters, i)
        if (parameter.isNone()) continue
        const value: ts.Expression = this.source(arg)
        const symbol: Option<ts.Symbol> = Option.fromUndefined(
          this.checker.getSymbolAtLocation(parameter.value.name),
        )
        if (symbol.isSome()) entries.push([symbol.value, value])
      }
      let supplies: boolean = captured
      if (!supplies)
        for (const entry of entries) if (entry[1] === start) supplies = true
      if (!supplies) return Option.Some(input)
      active.add(callee)
      for (const [symbol, value] of entries) this.argumentsAtCall.set(symbol, value)
      let result: MutableList<T> = input
      if (ts.isBlock(body.value)) result = sequence(body.value.statements, input, true).getOr(input)
      else update(input, body.value)
      for (const [symbol] of entries) this.argumentsAtCall.delete(symbol)
      active.delete(callee)
      return Option.Some(result)
    }
    const sequence = (
      statements: readonly ts.Statement[],
      input: MutableList<T>,
      inside: boolean,
    ): Option<MutableList<T>> => {
      let state: Option<MutableList<T>> = Option.Some(input)
      for (const statement of statements) {
        if (state.isNone()) break
        state = visit(statement, state.value, inside)
      }
      return state
    }
    const required: readonly Guard[] = flow.required(use, block)
    const read = /**
     * @fallback An unrecorded sequence starts empty so analysis does not retain stale entries.
     */ (index: number): MutableList<T> => {
      for (let i: number = index; i < required.length; i += 1) {
        const constraint: Option<Guard> = Option.fromUndefined(required[i])
        if (constraint.isNone()) continue
        const fact: Option<Fact> = this.factOf(constraint.value.condition)
        if (fact.isNone()) continue
        const known: Option<boolean> = this.truthOf(constraint.value.condition)
        if (known.isSome() && known.value !== constraint.value.truth) return []
        const next: number = i + 1
        return flow.assuming(
          fact.value.symbol,
          fact.value.positive === constraint.value.truth,
          (): MutableList<T> => read(next),
        )
      }
      return sequence(block.statements, initial, false).getOr([])
    }
    return read(0)
  }

  private arrayIdentity(expression: ts.Expression): ts.Expression {
    return ArrayEdit.storage(this.source(expression), this.checker)
  }

  /**
   * @fallback When the Option has no value, use the explicitly supplied value to continue this analysis.
   */
  private source(expression: ts.Expression): ts.Expression {
    const value: ts.Expression = this.conditions.select(expression)
    if (!ts.isIdentifier(value)) return value
    return Option.fromUndefined(this.checker.getSymbolAtLocation(value))
      .flatMap(
        (symbol: ts.Symbol): Option<ts.Expression> =>
          Option.fromUndefined(this.argumentsAtCall.get(symbol)),
      )
      .getOr(value)
  }

  private collectionSource(
    list: ts.Expression,
    bindings: Bindings,
    seen: Visited,
  ): MutableList<Sequence> {
    const nested: Visited = new Set(seen).add(list)
    if (ts.isConditionalExpression(list))
      return [list.whenTrue, list.whenFalse].flatMap((item: ts.Expression): Sequence[] =>
        this.sequences(item, bindings, new Set(nested)),
      )
    if (!ts.isCallExpression(list)) return this.initialElements(list, bindings, seen)
    const access: ts.LeftHandSideExpression = list.expression
    const declaration: Option<ts.Node> = Expression.signature(list, this.checker).flatMap(
      (signature: ts.Signature): Option<ts.Node> => Option.fromUndefined(signature.declaration),
    )
    if (
      ts.isPropertyAccessExpression(access) &&
      declaration.isSome() &&
      this.program.isSourceFileDefaultLibrary(declaration.value.getSourceFile())
    ) {
      const first: Option<ts.Expression> = Option.fromUndefined(list.arguments[0])
      if (
        access.name.text === 'from' &&
        first.isSome() &&
        Expression.typeSymbol(this.checker.getTypeAtLocation(access.expression)).mapOr(
          false,
          (symbol: ts.Symbol): boolean => symbol.name === 'ArrayConstructor',
        )
      ) {
        const source: MutableList<Sequence> = this.sequences(first.value, bindings, nested)
        const transform: Option<ts.Expression> = Option.fromUndefined(list.arguments[1])
        return transform.isSome()
          ? source.map(
              (state: Sequence): Sequence =>
                this.slots(
                  this.transform(
                    first.value,
                    this.indexed(state),
                    transform.value,
                    false,
                    bindings,
                    seen,
                  ),
                ),
            )
          : source
      }
      if (access.name.text === 'values') return this.sequences(access.expression, bindings, nested)
      if (this.arrayMethod(list)) return this.arrayResult(list, access, bindings, nested)
      return []
    }
    const results: Sequence[] = []
    for (const target of this.resolve(access, bindings, nested)) {
      const body: Option<ts.ConciseBody> = this.declaredBody(target.declaration)
      if (body.isNone()) continue
      const scope: Bindings = this.bind(target, list.arguments, bindings, nested)
      this.atInvocation(body.value, list, (): void =>
        this.conditions.withArguments(target.declaration, list.arguments, (): void =>
          this.returns(body.value, (input: ts.Expression): void => {
            results.push(...this.sequences(input, scope, new Set(nested)))
          }),
        ),
      )
    }
    return results
  }

  private arrayResult(
    call: ts.CallExpression,
    access: ts.PropertyAccessExpression,
    bindings: Bindings,
    seen: Visited,
  ): MutableList<Sequence> {
    const method: string = access.name.text
    const input: ts.Expression = access.expression
    let paths: MutableList<Sequence> = this.sequences(input, bindings, new Set(seen))
    if (method === 'concat') {
      for (const argument of call.arguments) {
        const type: ts.Type = this.checker.getTypeAtLocation(argument)
        const suffixes: readonly Sequence[] =
          this.checker.isArrayType(type) || this.checker.isTupleType(type)
            ? this.sequences(argument, bindings, new Set(seen))
            : [[[...this.resolve(argument, bindings, new Set(seen))]]]
        paths = paths.flatMap((state: Sequence): Sequence[] =>
          suffixes.map((suffix: Sequence): Sequence => state.concat(suffix)),
        )
      }
      return paths
    }
    return paths.map((state: Sequence): Sequence => {
      const callback: Option<ts.Expression> = Option.fromUndefined(call.arguments[0])
      if ((method === 'find' || method === 'findLast') && callback.isSome()) {
        const steps: readonly TraversalStep[] = this.traverse(
          method,
          callback.value,
          bindings,
          this.indexed(state),
          input,
          Option.None(),
        )
        return [
          steps
            .filter(/**
             * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
             */ (step: TraversalStep): boolean => step.result.getOr(true))
            .map((step: TraversalStep): CallTarget => step.element),
        ]
      }
      if (method === 'toReversed') return state.slice().reverse()
      if (method === 'reverse' || method === 'fill' || method === 'copyWithin') {
        const result: Sequence = state.slice()
        this.editor(this.arrayIdentity(input), bindings, seen)(result, call)
        return result
      }
      if (method === 'at') {
        const position: Option<number> = callback.flatMap(
          (value: ts.Expression): Option<number> => this.numberOf(value),
        )
        if (position.isNone()) return state
        const item: Option<CallTarget[]> = Option.fromUndefined(state.at(position.value))
        return item.isSome() ? [item.value] : []
      }
      if (['slice', 'splice', 'shift', 'pop'].includes(method)) {
        const edit: Option<ArrayEdit> =
          method === 'slice'
            ? ArrayEdit.slice(call, state.length, this.checker)
            : ArrayEdit.read(call, state.length, this.checker)
        return edit.isSome() ? this.cut(state, edit.value) : state
      }
      if (callback.isNone() || (method !== 'map' && method !== 'filter')) return []
      return this.slots(
        this.transform(
          input,
          this.indexed(state),
          callback.value,
          method === 'filter',
          bindings,
          seen,
        ),
      )
    })
  }

  /**
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   */
  private transform(
    input: ts.Expression,
    source: readonly CallTarget[],
    callback: ts.Expression,
    filter: boolean,
    bindings: Bindings,
    seen: Visited,
  ): readonly CallTarget[] {
    const result: CallTarget[] = []
    const original: ts.Expression = this.source(input)
    const data: readonly ts.Expression[] = ts.isArrayLiteralExpression(original)
      ? original.elements
      : []
    const elements: readonly TransformEntry[] =
      source.length > 0
        ? source.map(
            /**
             * @fallback When the Option has no value, use the explicitly supplied i to continue this analysis.
             */ (item: CallTarget, i: number): TransformEntry => ({
              item: Option.Some(item),
              position: Option.fromUndefined(item.elementIndex).getOr(i),
            }),
          )
        : data.map(
            (_: ts.Expression, position: number): TransformEntry => ({
              item: Option.None(),
              position,
            }),
          )
    for (const target of this.resolve(callback, bindings, new Set(seen))) {
      const body: Option<ts.ConciseBody> = this.declaredBody(target.declaration)
      if (body.isNone()) continue
      const parameters: readonly ts.ParameterDeclaration[] = this.valueParameters(
        target.declaration,
      )
      const parameter: Option<ts.ParameterDeclaration> = Option.fromUndefined(parameters[0])
      const position: Option<ts.ParameterDeclaration> = Option.fromUndefined(parameters[1])
      const returned: Option<ts.Node> =
        ts.isBlock(body.value) && body.value.statements.length === 1
          ? Option.fromUndefined(body.value.statements[0])
          : Option.Some(body.value)
      const value: Option<ts.Node> =
        returned.isSome() && ts.isReturnStatement(returned.value)
          ? Option.fromUndefined(returned.value.expression)
          : returned
      let index: number = 0
      for (const entry of elements) {
        const item: Option<CallTarget> = entry.item
        const scope: Map<ts.Declaration, readonly CallTarget[]> = new Map(target.bindings)
        if (parameter.isSome() && item.isSome()) scope.set(parameter.value, [item.value])
        const matches = (expression: ts.Expression): Option<boolean> =>
          this.matches(
            expression,
            scope,
            seen,
            position,
            entry.position,
            parameter,
            Option.fromUndefined(data[entry.position]),
          )
        if (!filter) {
          let selected: ts.ConciseBody = body.value
          if (value.isSome() && ts.isConditionalExpression(value.value)) {
            const truth: Option<boolean> = matches(value.value.condition)
            if (truth.isSome())
              selected = truth.value ? value.value.whenTrue : value.value.whenFalse
          }
          for (const mapped of this.returned(selected, scope, new Set(seen)))
            result.push({ ...mapped, elementIndex: entry.position })
        } else if (item.isSome()) {
          if (value.isSome() && ts.isExpression(value.value) && !matches(value.value).getOr(true))
            continue
          result.push({ ...item.value, elementIndex: index })
        }
        index += 1
      }
    }
    return result
  }

  /**
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   * @fallback No proven match stays false so analysis does not invent a branch.
   * @fallback No proven match stays false so analysis does not invent a branch.
   * @fallback No proven match stays false so analysis does not invent a branch.
   * @fallback No proven match stays false so analysis does not invent a branch.
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   * @fallback An unknown condition keeps the possibly reachable path for conservative analysis.
   */
  private matches(
    condition: ts.Expression,
    bindings: Bindings,
    seen: Visited,
    position: Option<ts.ParameterDeclaration>,
    index: NonNullable<CallTarget['entryKey']>,
    parameter: Option<ts.ParameterDeclaration>,
    element: Option<ts.Expression>,
  ): Option<boolean> {
    const test: ts.Expression = Expression.memberExpression(condition)
    if (ts.isPrefixUnaryExpression(test) && test.operator === ts.SyntaxKind.ExclamationToken)
      return this.matches(test.operand, bindings, seen, position, index, parameter, element).map(
        (value: boolean): boolean => !value,
      )
    if (!ts.isBinaryExpression(test)) return this.truthOf(test)
    const op: ts.SyntaxKind = test.operatorToken.kind
    if (op === ts.SyntaxKind.AmpersandAmpersandToken || op === ts.SyntaxKind.BarBarToken) {
      const left: Option<boolean> = this.matches(
        test.left,
        bindings,
        seen,
        position,
        index,
        parameter,
        element,
      )
      const right: Option<boolean> = this.matches(
        test.right,
        bindings,
        seen,
        position,
        index,
        parameter,
        element,
      )
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) {
        if (!left.getOr(true) || !right.getOr(true)) return Option.Some(false)
        return left.getOr(false) && right.getOr(false) ? Option.Some(true) : Option.None()
      }
      if (left.getOr(false) || right.getOr(false)) return Option.Some(true)
      return !left.getOr(true) && !right.getOr(true) ? Option.Some(false) : Option.None()
    }
    const literal = (arg: ts.Expression): Option<NonNullable<CallTarget['entryKey']>> => {
      const symbol: Option<ts.Declaration> = this.declarationOf(arg)
      if (position.isSome() && symbol.isSome() && symbol.value === position.value)
        return Option.Some(index)
      const input: ts.Expression =
        parameter.isSome() &&
        element.isSome() &&
        symbol.isSome() &&
        symbol.value === parameter.value
          ? element.value
          : arg
      const type: ts.Type = this.checker.getTypeAtLocation(input)
      return type.isStringLiteral() ? Option.Some(type.value) : this.numberOf(input)
    }
    const a: Option<NonNullable<CallTarget['entryKey']>> = literal(test.left)
    const b: Option<NonNullable<CallTarget['entryKey']>> = literal(test.right)
    if (a.isSome() && b.isSome() && typeof a.value === 'number' && typeof b.value === 'number')
      return Option.fromUndefined(FlowConditions.compare(a.value, b.value, op))
    if (
      op !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
      op !== ts.SyntaxKind.ExclamationEqualsEqualsToken
    )
      return Option.None()
    const equality: boolean = op === ts.SyntaxKind.EqualsEqualsEqualsToken
    if (a.isSome() && b.isSome()) return Option.Some((a.value === b.value) === equality)
    const left: readonly CallTarget[] = this.resolve(test.left, bindings, new Set(seen))
    const right: readonly CallTarget[] = this.resolve(test.right, bindings, new Set(seen))
    const leftHead: Option<CallTarget> = Expression.item(left, 0)
    const rightHead: Option<CallTarget> = Expression.item(right, 0)
    if (left.length !== 1 || right.length !== 1 || leftHead.isNone() || rightHead.isNone())
      return Option.None()
    const same: boolean =
      leftHead.value.declaration === rightHead.value.declaration &&
      CallTargets.sameSite(leftHead.value, rightHead.value)
    return Option.Some(same === equality)
  }

  /** @fallback A bound value without recorded paths forms a single path from its targets. */
  private initialElements(
    expression: ts.Expression,
    bindings: Bindings,
    seen: Visited,
  ): MutableList<Sequence> {
    const list: ts.Expression = this.signatures.value(expression)
    if (seen.has(list)) return []
    if (ts.isIdentifier(list)) {
      const bound: Option<readonly CallTarget[]> = this.declarationOf(list).flatMap(
        (declaration: ts.Declaration): Option<readonly CallTarget[]> =>
          Option.fromUndefined(bindings.get(declaration)),
      )
      if (bound.isSome())
        return Expression.weakLookup(this.boundSequences, bound.value).getOr([
          this.slots(bound.value),
        ])
      const rest: Option<RestBinding> = ArrayEdit.rest(list)
      if (rest.isSome()) {
        const initializer: Option<ts.Expression> = Option.fromUndefined(
          rest.value.owner.initializer,
        )
        if (initializer.isSome())
          return this.sequences(initializer.value, bindings, new Set(seen).add(list)).map(
            (state: Sequence): Sequence => state.slice(rest.value.offset),
          )
      }
      return [[]]
    }
    if (!ts.isArrayLiteralExpression(list)) return [[]]
    seen.add(list)
    return this.sequenceItems(list.elements, bindings, seen)
  }

  private sequenceItems(
    items: readonly ts.Expression[],
    bindings: Bindings,
    seen: Visited,
  ): MutableList<Sequence> {
    let paths: MutableList<Sequence> = [[]]
    for (const item of items) {
      if (ts.isSpreadElement(item)) {
        const parts: MutableList<Sequence> = this.sequences(
          item.expression,
          bindings,
          new Set(seen),
        )
        paths = paths.flatMap((state: Sequence): Sequence[] =>
          parts.map((part: Sequence): Sequence => state.concat(part)),
        )
      } else {
        const group: CallTarget[] = this.slot(item, bindings, seen)
        for (const state of paths) state.push(group)
      }
    }
    return paths
  }

  private arrayMethod(call: ts.CallExpression): boolean {
    const access: ts.LeftHandSideExpression = call.expression
    if (!ts.isPropertyAccessExpression(access)) return false
    const signature: Option<ts.Node> = Expression.signature(call, this.checker).flatMap(
      (resolved: ts.Signature): Option<ts.Node> => Option.fromUndefined(resolved.declaration),
    )
    const type: ts.Type = this.checker.getTypeAtLocation(access.expression)
    return (
      signature.isSome() &&
      this.program.isSourceFileDefaultLibrary(signature.value.getSourceFile()) &&
      (this.checker.isArrayType(type) || this.checker.isTupleType(type))
    )
  }

  private identify(value: ts.Expression): Identity {
    const type: ts.Type = this.checker.getTypeAtLocation(value)
    if (type.isStringLiteral() || type.isNumberLiteral())
      return this.intern(this.literalIdentities, type.value, Option.Some(type.value))
    const symbol: Option<ts.Symbol> = Option.fromUndefined(this.checker.getSymbolAtLocation(value))
    return symbol.isSome()
      ? this.intern(this.symbolIdentities, symbol.value, Option.None())
      : this.intern(this.expressionIdentities, value, Option.None())
  }

  /** @fallback The first occurrence of a key creates its identity. */
  private intern<K>(cache: IdentityCache<K>, key: K, literal: Identity['literal']): Identity {
    const identity: Identity = Expression.lookup(cache, key).getOr({ literal })
    cache.set(key, identity)
    return identity
  }

  private keyed(
    receiver: ts.Expression,
    use: ts.Expression,
    bindings: Bindings,
    seen: Visited,
    key: Option<ts.Expression>,
  ): Option<readonly CallTarget[]> {
    const collection: ts.Expression = this.source(receiver)
    if (!ts.isNewExpression(collection) || !ts.isVariableDeclaration(collection.parent))
      return Option.None()
    const type: Option<ts.Symbol> = Option.fromUndefined(
      this.checker.getTypeAtLocation(collection).getSymbol(),
    )
    if (
      type.isNone() ||
      !['Map', 'Set'].includes(type.value.name) ||
      !Expression.declarations(type.value).mapOr(
        false,
        (declarations: readonly ts.Declaration[]): boolean =>
          declarations.some((item: ts.Declaration): boolean => this.isLibraryDeclaration(item)),
      )
    )
      return Option.None()
    const block: ts.Node = collection.parent.parent.parent.parent
    if (!ts.isBlock(block) && !ts.isSourceFile(block)) return Option.None()
    const identity = (input: ts.Expression): Identity => this.identify(this.signatures.value(input))
    const lookup: Option<Identity> = key.map(identity)
    const different: Set<Identity> = new Set()
    const equal: Set<Identity> = new Set()
    if (lookup.isSome()) {
      equal.add(lookup.value)
      for (const guard of this.conditions.required(use, block)) {
        const condition: ts.Expression = Expression.memberExpression(guard.condition)
        if (!ts.isBinaryExpression(condition)) continue
        const op: ts.SyntaxKind = condition.operatorToken.kind
        if (
          op !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
          op !== ts.SyntaxKind.ExclamationEqualsEqualsToken
        )
          continue
        const a: Identity = identity(condition.left)
        const b: Identity = identity(condition.right)
        if (a !== lookup.value && b !== lookup.value) continue
        const matches: boolean = (op === ts.SyntaxKind.EqualsEqualsEqualsToken) === guard.truth
        const other: Identity = a === lookup.value ? b : a
        if (matches) equal.add(other)
        else different.add(other)
      }
    }
    const possible = (candidate: Identity): boolean =>
      lookup.isNone() ||
      equal.has(candidate) ||
      (!different.has(candidate) && (lookup.value.literal.isNone() || candidate.literal.isNone()))
    const initial: MutableList<KeyedEntry> = this.keyedEntries(
      collection,
      this.readSite(collection, use),
      identity,
      new Set(),
      equal,
    )
    return Option.Some(
      initial
        .filter((entry: KeyedEntry): boolean => possible(entry.key))
        .flatMap((entry: KeyedEntry): CallTarget[] =>
          this.resolve(entry.value, bindings, new Set(seen).add(collection)).map(
            (target: CallTarget): CallTarget => {
              const literal: Identity['literal'] = entry.key.literal
              return literal.isSome() ? { ...target, entryKey: literal.value } : target
            },
          ),
        ),
    )
  }

  private keyedEntries(
    collection: ts.NewExpression,
    use: ts.Node,
    identity: (input: ts.Expression) => Identity,
    visited: Visited,
    equal: ReadonlySet<Identity>,
  ): MutableList<KeyedEntry> {
    if (visited.has(collection) || !ts.isVariableDeclaration(collection.parent)) return []
    visited.add(collection)
    const block: ts.Node = collection.parent.parent.parent.parent
    if (!ts.isBlock(block) && !ts.isSourceFile(block)) return []
    const type: Option<ts.Symbol> = Option.fromUndefined(
      this.checker.getTypeAtLocation(collection).getSymbol(),
    )
    const initial: KeyedEntry[] = []
    const first: Option<ts.Expression> = Option.fromUndefined(collection.arguments).flatMap(
      (args: readonly ts.Expression[]): Option<ts.Expression> => Expression.item(args, 0),
    )
    const seed: Option<ts.Expression> = first.map(
      (value: ts.Expression): ts.Expression => this.signatures.value(value),
    )
    if (first.isSome() && seed.isSome() && ts.isNewExpression(seed.value))
      initial.push(...this.keyedEntries(seed.value, first.value, identity, visited, equal))
    if (seed.isSome() && ts.isArrayLiteralExpression(seed.value)) {
      for (const value of seed.value.elements) {
        if (type.isSome() && type.value.name === 'Set')
          initial.push({ key: identity(value), value })
        else if (ts.isArrayLiteralExpression(value)) {
          const key: Option<ts.Expression> = Option.fromUndefined(value.elements[0])
          const item: Option<ts.Expression> = Option.fromUndefined(value.elements[1])
          if (key.isSome() && item.isSome())
            initial.push({ key: identity(key.value), value: item.value })
        }
      }
    }
    return this.replay(
      block,
      collection,
      use,
      initial,
      /**
       * @fallback No proven match stays false so analysis does not invent a branch.
       */ (state: MutableList<KeyedEntry>, op: ts.Expression): void => {
        if (
          !ts.isCallExpression(op) ||
          !ts.isPropertyAccessExpression(op.expression) ||
          this.source(op.expression.expression) !== collection
        )
          return
        const name: string = op.expression.name.text
        if (name === 'clear') state.splice(0)
        const item: Option<ts.Expression> = Option.fromUndefined(op.arguments[0])
        if (item.isNone() || !['add', 'set', 'delete'].includes(name)) return
        const current: Identity = identity(this.source(item.value))
        const previous: number = state.findIndex(
          (entry: KeyedEntry): boolean => entry.key === current,
        )
        // A definite write or deletion of the queried key supersedes all earlier candidates.
        if (equal.has(current)) state.splice(0)
        else
          for (let i: number = state.length - 1; i >= 0; i -= 1)
            if (
              Expression.item(state, i)
                .map((entry: KeyedEntry): boolean => entry.key === current)
                .getOr(false)
            )
              state.splice(i, 1)
        const position: number = previous < 0 ? state.length : previous
        const assigned: Option<ts.Expression> = Option.fromUndefined(op.arguments[1])
        if (name === 'set' && assigned.isSome())
          state.splice(position, 0, { key: current, value: this.source(assigned.value) })
        if (name === 'add')
          state.splice(position, 0, { key: current, value: this.source(item.value) })
      },
      (left: readonly KeyedEntry[], right: readonly KeyedEntry[]): MutableList<KeyedEntry> => [
        ...new Set([...left, ...right]),
      ],
      Option.None(),
      Option.None(),
    )
  }

  private entryValues(
    binding: ts.BindingElement,
    loop: ts.ForOfStatement,
    read: ts.Expression,
    bindings: Bindings,
    seen: Visited,
  ): readonly CallTarget[] {
    const pattern: ts.BindingPattern = binding.parent
    if (
      !ts.isArrayBindingPattern(pattern) ||
      !Expression.item(pattern.elements, 1).mapOr(
        false,
        (element: ts.ArrayBindingElement): boolean => element === binding,
      )
    )
      return []
    const iterable: ts.Expression = this.source(loop.expression)
    const receiver: ts.Expression =
      ts.isCallExpression(iterable) &&
      ts.isPropertyAccessExpression(iterable.expression) &&
      iterable.expression.name.text === 'entries'
        ? iterable.expression.expression
        : iterable
    const map: ts.Expression = this.source(receiver)
    if (
      !ts.isNewExpression(map) ||
      !Expression.typeSymbol(this.checker.getTypeAtLocation(map)).mapOr(
        false,
        (symbol: ts.Symbol): boolean => symbol.name === 'Map',
      )
    )
      return []
    const key: Option<ts.ArrayBindingElement> = Option.fromUndefined(pattern.elements[0])
    const identity = (value: ts.Expression): Identity => this.identify(value)
    const guards: readonly Guard[] = this.conditions.required(read, loop)
    const controls: readonly ts.Statement[] = this.bodyStatements(loop.statement)
    const entries: MutableList<KeyedEntry> = this.keyedEntries(
      map,
      loop,
      identity,
      new Set(),
      new Set(),
    )
    const reachable: CallTarget[] = []
    for (const entry of entries) {
      const test = (condition: ts.Expression): Option<boolean> => {
        if (key.isNone() || !ts.isBindingElement(key.value) || !ts.isBinaryExpression(condition))
          return Option.None()
        const op: ts.SyntaxKind = condition.operatorToken.kind
        if (
          op !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
          op !== ts.SyntaxKind.ExclamationEqualsEqualsToken
        )
          return Option.None()
        const a: boolean = Expression.declaration(condition.left, this.checker).mapOr(
          false,
          (declaration: ts.Declaration): boolean => declaration === key.value,
        )
        const b: boolean = Expression.declaration(condition.right, this.checker).mapOr(
          false,
          (declaration: ts.Declaration): boolean => declaration === key.value,
        )
        if (!a && !b) return Option.None()
        const other: Identity = identity(a ? condition.right : condition.left)
        if (other.literal.isNone() || entry.key.literal.isNone()) return Option.None()
        return Option.Some((entry.key === other) === (op === ts.SyntaxKind.EqualsEqualsEqualsToken))
      }
      let skip: boolean = false
      let stop: boolean = false
      for (const part of controls) {
        if (!ts.isIfStatement(part)) continue
        const value: Option<boolean> = test(part.expression)
        if (value.isNone()) continue
        const selected: Option<ts.Statement> = value.value
          ? Option.Some(part.thenStatement)
          : Option.fromUndefined(part.elseStatement)
        const action: Option<ts.Statement> =
          selected.isSome() && ts.isBlock(selected.value)
            ? Expression.last(selected.value.statements)
            : selected
        if (action.isNone()) continue
        stop =
          ts.isBreakStatement(action.value) ||
          ts.isReturnStatement(action.value) ||
          ts.isThrowStatement(action.value)
        if (stop || ts.isContinueStatement(action.value)) {
          skip = action.value.end <= read.pos
          break
        }
      }
      if (
        !skip &&
        guards.every(
          /**
           * @fallback When the Option has no value, use the explicitly supplied guard.truth to continue this analysis.
           */ (guard: Guard): boolean => test(guard.condition).getOr(guard.truth) === guard.truth,
        )
      )
        reachable.push(...this.resolve(entry.value, bindings, new Set(seen)))
      if (stop) break
    }
    return reachable
  }

  private mapValue(
    call: ts.CallExpression,
    bindings: Bindings,
    seen: Visited,
  ): Option<readonly CallTarget[]> {
    const access: ts.LeftHandSideExpression = call.expression
    const key: Option<ts.Expression> = Option.fromUndefined(call.arguments[0])
    if (ts.isPropertyAccessExpression(access) && access.name.text === 'get' && key.isSome())
      return this.keyed(access.expression, call, bindings, seen, key)
    return Option.None()
  }

  public knownSelection(expression: ts.Expression): boolean {
    const value: ts.Expression = Expression.memberExpression(expression)
    let receiver: ts.Expression
    if (ts.isElementAccessExpression(value)) receiver = value.expression
    else if (
      ts.isCallExpression(value) &&
      ts.isPropertyAccessExpression(value.expression) &&
      ['at', 'pop', 'shift', 'find', 'findLast'].includes(value.expression.name.text) &&
      this.arrayMethod(value)
    )
      receiver = value.expression.expression
    else {
      if (!ts.isIdentifier(value)) return false
      const found: Option<ts.Declaration> = this.declarationOf(value)
      if (found.isNone()) return false
      const local: ts.Declaration = found.value
      if (
        !ts.isVariableDeclaration(local) ||
        !ts.isVariableDeclarationList(local.parent) ||
        !ts.isForOfStatement(local.parent.parent)
      )
        return false
      receiver = local.parent.parent.expression
    }
    return this.knownCollection(receiver)
  }

  /** @fallback A type without a symbol is not a known keyed collection. */
  private knownCollection(receiver: ts.Expression): boolean {
    const source: ts.Expression = this.source(receiver)
    if (ts.isArrayLiteralExpression(source)) return true
    if (ts.isNewExpression(source))
      return ['Map', 'Set'].includes(
        Expression.typeSymbol(this.checker.getTypeAtLocation(source)).mapOr(
          '',
          (symbol: ts.Symbol): string => symbol.name,
        ),
      )
    if (!ts.isCallExpression(source) || !ts.isPropertyAccessExpression(source.expression))
      return false
    const declaration: Option<ts.Node> = Expression.signature(source, this.checker).flatMap(
      (signature: ts.Signature): Option<ts.Node> => Option.fromUndefined(signature.declaration),
    )
    return (
      declaration.isSome() &&
      this.program.isSourceFileDefaultLibrary(declaration.value.getSourceFile()) &&
      [
        'slice',
        'splice',
        'map',
        'filter',
        'concat',
        'values',
        'from',
        'reverse',
        'toReversed',
        'fill',
        'copyWithin',
      ].includes(source.expression.name.text)
    )
  }

  public iteration(
    call: ts.CallExpression,
    bindings: Bindings,
  ): Option<readonly CallTarget[]> {
    const access: ts.LeftHandSideExpression = call.expression
    if (!ts.isPropertyAccessExpression(access)) return Option.None()
    const signature: Option<ts.Node> = Expression.signature(call, this.checker).flatMap(
      (resolved: ts.Signature): Option<ts.Node> => Option.fromUndefined(resolved.declaration),
    )
    if (
      signature.isNone() ||
      !this.program.isSourceFileDefaultLibrary(signature.value.getSourceFile())
    )
      return Option.None()
    const type: ts.Type = this.checker.getTypeAtLocation(access.expression)
    const method: string = access.name.text
    const owner: Option<string> = Expression.typeSymbol(type).map(
      (symbol: ts.Symbol): string => symbol.name,
    )
    const keyed: boolean =
      owner.isSome() && ['Map', 'Set', 'WeakMap', 'WeakSet'].includes(owner.value)
    if (keyed && ['set', 'add', 'has', 'get', 'delete'].includes(method)) return Option.Some([])
    if (keyed ? method !== 'forEach' : !this.arrayMethod(call)) return Option.None()
    if (
      [
        'push',
        'unshift',
        'splice',
        'fill',
        'includes',
        'indexOf',
        'lastIndexOf',
        'concat',
        'with',
      ].includes(method)
    )
      return Option.Some([])
    if (
      ![
        'forEach',
        'map',
        'flatMap',
        'filter',
        'every',
        'some',
        'find',
        'findIndex',
        'findLast',
        'findLastIndex',
      ].includes(method)
    )
      return Option.None()
    const callback: Option<ts.Expression> = Option.fromUndefined(call.arguments[0])
    if (callback.isNone()) return Option.None()
    if (!keyed && !this.holdsCallables(type)) return Option.None()
    const paths: MutableList<Sequence> = this.sequences(access.expression, bindings, new Set())
    if (
      !paths.some((state: Sequence): boolean =>
        state.some((group: readonly CallTarget[]): boolean => group.length > 0),
      ) &&
      !this.knownCollection(access.expression)
    )
      return Option.None()
    return Option.Some(paths.flatMap((state: Sequence): CallTarget[] =>
      this.traverse(
        method,
        callback.value,
        bindings,
        this.indexed(state),
        access.expression,
        Option.None(),
      ).map((step: TraversalStep): CallTarget => step.target),
    ))
  }

  /**
   * One entry per reachable callback invocation, in the actual traversal direction.
   * @fallback Elements without a map key are identified by their position.
   */
  private traverse(
    method: string,
    callback: ts.Expression,
    bindings: Bindings,
    elements: readonly CallTarget[],
    receiver: ts.Expression,
    output: Option<Sequence>,
  ): readonly TraversalStep[] {
    const reverse: boolean = method === 'findLast' || method === 'findLastIndex'
    const list: ts.Expression = this.arrayIdentity(receiver)
    const shortCircuit: boolean = [
      'some',
      'every',
      'find',
      'findIndex',
      'findLast',
      'findLastIndex',
    ].includes(method)
    const steps: TraversalStep[] = []
    for (const target of this.resolve(callback, bindings)) {
      const parameters: readonly ts.ParameterDeclaration[] = this.valueParameters(
        target.declaration,
      )
      const parameter: Option<ts.ParameterDeclaration> = Option.fromUndefined(parameters[0])
      const index: Option<ts.ParameterDeclaration> = Option.fromUndefined(parameters[1])
      const body: Option<ts.ConciseBody> = this.declaredBody(target.declaration)
      const last: Option<ts.Node> =
        body.isSome() && ts.isBlock(body.value)
          ? Expression.last(body.value.statements)
          : body
      const predicate: Option<ts.Node> =
        last.isSome() && ts.isReturnStatement(last.value)
          ? Option.fromUndefined(last.value.expression)
          : last
      if (
        shortCircuit &&
        predicate.isSome() &&
        ts.isExpression(predicate.value) &&
        this.truthOf(predicate.value).isNone()
      ) {
        const fact: Option<Fact> = this.factOf(predicate.value)
        if (fact.isSome()) {
          for (const value of [true, false])
            steps.push(
              ...this.conditions.assuming(fact.value.symbol, value, (): readonly TraversalStep[] =>
                this.traverse(method, callback, bindings, elements, receiver, Option.None()),
              ),
            )
          return steps
        }
      }
      const slots: Sequence = this.slots(elements)
      const limit: number = slots.length
      const update: SlotEditor = this.editor(list, bindings, new Set([list]))
      for (let cursor: number = 0; cursor < limit; cursor += 1) {
        const position: number = reverse ? limit - 1 - cursor : cursor
        const group: Option<CallTarget[]> = Option.fromUndefined(slots[position])
        if (group.isNone() || group.value.length === 0) continue
        let stop: boolean = shortCircuit
        for (const element of group.value) {
          const scope: Map<ts.Declaration, readonly CallTarget[]> = new Map(target.bindings)
          if (parameter.isSome()) scope.set(parameter.value, [element])
          const key: NonNullable<CallTarget['entryKey']> = Option.fromUndefined(
            element.entryKey,
          ).getOr(position)
          const test = (expression: ts.Expression): ReturnType<NonNullable<CallTarget['test']>> =>
            this.matches(expression, scope, new Set(), index, key, parameter, Option.None())
          const result: Option<boolean> =
            predicate.isSome() && ts.isExpression(predicate.value)
              ? test(predicate.value)
              : Option.None()
          steps.push({ target: { ...target, bindings: scope, test }, element, result })
          if (body.isSome() && group.value.length === 1)
            this.applyBody(body.value, slots, update, test)
          if (result.isNone() || result.value !== (method !== 'every')) stop = false
        }
        if (stop) break
      }
      if (output.isSome()) output.value.splice(0, output.value.length, ...slots)
    }
    return steps
  }

  /** @fallback A shorthand local without a binding has no known targets. */
  private shorthand(
    property: ts.ShorthandPropertyAssignment,
    bindings: Bindings,
    seen: Visited,
  ): readonly CallTarget[] {
    const found: Option<ts.Declaration> = Option.fromUndefined(
      this.checker.getShorthandAssignmentValueSymbol(property),
    ).flatMap(
      (symbol: ts.Symbol): Option<ts.Declaration> => Option.fromUndefined(symbol.valueDeclaration),
    )
    if (found.isNone()) return []
    const local: ts.Declaration = found.value
    if (ts.isVariableDeclaration(local)) {
      const initializer: Option<ts.Expression> = Option.fromUndefined(local.initializer)
      if (initializer.isSome()) return this.resolve(initializer.value, bindings, new Set(seen))
    }
    if (ts.isFunctionDeclaration(local)) return [{ declaration: local, bindings }]
    return Expression.lookup(bindings, local).getOr([])
  }

  /** @fallback A construction without an argument list passes no arguments. */
  public receiverBindings(receiver: ts.Expression, caller: Bindings): Bindings {
    const value: ts.Expression = this.signatures.value(receiver)
    if (value.kind === ts.SyntaxKind.ThisKeyword || value.kind === ts.SyntaxKind.SuperKeyword)
      return caller
    const bindings: Bindings = new Map()
    if (!ts.isNewExpression(value)) return bindings
    const owner: Option<ts.ClassLikeDeclaration> = Expression.constructedClass(value, this.checker)
    if (owner.isNone()) return bindings
    const signature: Option<ts.ConstructorDeclaration> = Expression.constructorMember(owner.value)
    if (signature.isNone()) return bindings
    const declaration: Option<ts.FunctionLikeDeclaration> = this.implementationOf(signature.value)
    if (declaration.isNone()) return bindings
    return this.bind(
      { declaration: declaration.value, bindings },
      Option.fromUndefined(value.arguments).mapOr(
        [],
        (args: ts.NodeArray<ts.Expression>): readonly ts.Expression[] => args,
      ),
      caller,
      new Set([value]),
    )
  }

  /** @fallback A destructuring element without a property name reads the field named like its binding. */
  public resolve(
    expression: ts.Expression,
    bindings: Bindings,
    seen: Visited = new Set<ts.Expression>(),
  ): readonly CallTarget[] {
    const value: ts.Expression = Expression.memberExpression(expression)
    if (seen.has(value)) return []
    seen.add(value)
    if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.CommaToken)
      return this.resolve(value.right, bindings, seen)
    if (ts.isConditionalExpression(value)) {
      const truth: Option<boolean> = this.truthOf(value.condition)
      if (truth.isSome())
        return this.resolve(truth.value ? value.whenTrue : value.whenFalse, bindings, seen)
      return [
        ...this.resolve(value.whenTrue, bindings, seen),
        ...this.resolve(value.whenFalse, bindings, seen),
      ]
    }
    if (
      ts.isBinaryExpression(value) &&
      value.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
    ) {
      const input: ts.Expression = Expression.memberExpression(value.left)
      const fallback = (): readonly CallTarget[] =>
        this.resolve(value.right, bindings, new Set(seen))
      if (ts.isElementAccessExpression(input)) {
        const index: Option<number> = this.numberOf(input.argumentExpression)
        if (index.isSome())
          return this.sequences(input.expression, bindings, new Set(seen)).flatMap(
            (state: Sequence): readonly CallTarget[] => {
              const group: Option<CallTarget[]> = Option.fromUndefined(state[index.value])
              return group.isSome() && group.value.length > 0 ? group.value : fallback()
            },
          )
      }
      if (
        ts.isCallExpression(input) &&
        ts.isPropertyAccessExpression(input.expression) &&
        ['pop', 'shift', 'at', 'find', 'findLast'].includes(input.expression.name.text) &&
        this.arrayMethod(input)
      ) {
        return this.removedPaths(input, input.expression, bindings, seen).flatMap(
          (state: Sequence): readonly CallTarget[] => {
            const targets: CallTarget[] = state.flat()
            return targets.length > 0 ? targets : fallback()
          },
        )
      }
      const left: readonly CallTarget[] = this.resolve(value.left, bindings, seen)
      if (left.length > 0) return left
      return this.resolve(value.right, bindings, seen)
    }
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
      return [{ declaration: value, bindings }]

    if (ts.isElementAccessExpression(value)) {
      const elements: readonly CallTarget[] = this.elements(
        value.expression,
        bindings,
        new Set(seen),
      )
      if (elements.length === 0 && this.knownSelection(value)) return []
      if (elements.length > 0) {
        const index: Option<number> = this.numberOf(value.argumentExpression)
        return index.isNone()
          ? elements
          : elements.filter((item: CallTarget): boolean =>
              Option.fromUndefined(item.elementIndex).mapOr(
                false,
                (position: number): boolean => position === index.value,
              ),
            )
      }
    }
    if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
      const signatures: CallTarget[] = this.methodReferences(this.checker.getTypeAtLocation(value), bindings)
      if (signatures.length !== 0) return signatures
      const results: CallTarget[] = this.memberTargets(
        value,
        value.expression,
        this.signatures.members(value),
        bindings,
        seen,
      )
      if (results.length > 0) return results
    }
    const found: Option<ts.Declaration> = Option.fromUndefined(
      this.checker.getSymbolAtLocation(value),
    ).flatMap(
      (symbol: ts.Symbol): Option<ts.Declaration> =>
        Option.fromUndefined(
          ((symbol.flags & ts.SymbolFlags.Alias) !== 0
            ? this.checker.getAliasedSymbol(symbol)
            : symbol
          ).valueDeclaration,
        ),
    )
    if (found.isSome()) {
      const declaration: ts.Declaration = found.value
      const selected: Option<readonly CallTarget[]> = Option.fromUndefined(
        bindings.get(declaration),
      )
      if (selected.isSome()) return selected.value
      if (ts.isParameter(declaration)) return []
      if (ts.isBindingElement(declaration)) {
        const pattern: ts.BindingPattern = declaration.parent
        const owner: ts.Node = pattern.parent
        if (
          ts.isVariableDeclaration(owner) &&
          ts.isVariableDeclarationList(owner.parent) &&
          ts.isForOfStatement(owner.parent.parent)
        )
          return this.entryValues(declaration, owner.parent.parent, value, bindings, seen)
        const initializer: Option<ts.Expression> = Option.fromUndefined(declaration.initializer)
        if (ts.isVariableDeclaration(owner)) {
          const source: Option<ts.Expression> = Option.fromUndefined(owner.initializer)
          if (source.isSome()) {
            const receiver: ts.Expression = this.signatures.value(source.value)
            const name: ts.Node = Option.fromUndefined(declaration.propertyName).mapOr(
              declaration.name,
              (property: ts.PropertyName): ts.Node => property,
            )
            let key: Option<string> = Option.None()
            if (ts.isArrayBindingPattern(pattern))
              key = Option.Some(String(pattern.elements.indexOf(declaration)))
            else if (ts.isIdentifier(name) || ts.isStringLiteralLike(name))
              key = Option.Some(name.text)
            if (key.isSome()) {
              if (ts.isArrayBindingPattern(pattern))
                return this.destructure(
                  this.sequences(source.value, bindings, seen),
                  declaration,
                  Number(key.value),
                  bindings,
                  seen,
                )
              const contracts: CallTarget[] = this.methodReferences(this.checker.getTypeAtLocation(declaration), bindings)
              if (contracts.length !== 0) return contracts
              const members: readonly ts.Declaration[] = this.signatures.declarations(
                Expression.property(this.checker.getTypeAtLocation(receiver), key.value),
              )
              const targets: CallTarget[] = this.memberTargets(
                value,
                receiver,
                members,
                bindings,
                seen,
              )
              if (initializer.isSome() && this.usesDefault(declaration, bindings))
                return [...targets, ...this.resolve(initializer.value, bindings, new Set(seen))]
              if (targets.length > 0) return targets
            }
          }
        }
        return initializer.isSome() ? this.resolve(initializer.value, bindings, seen) : []
      }
      if (
        ts.isVariableDeclaration(declaration) &&
        ts.isVariableDeclarationList(declaration.parent) &&
        ts.isForOfStatement(declaration.parent.parent)
      ) {
        return this.loopElements(declaration.parent.parent, bindings, seen, value)
      }
      if (ts.isVariableDeclaration(declaration))
        return this.signatures
          .valuesAt(declaration, value)
          .flatMap((input: ts.Expression): readonly CallTarget[] =>
            this.resolve(input, bindings, seen),
          )
      if (ts.isPropertyAssignment(declaration))
        return this.resolve(declaration.initializer, bindings, seen)
      if (!ts.isAccessor(declaration)) {
        const implementation: Option<ts.FunctionLikeDeclaration> =
          this.implementationOf(declaration)
        if (implementation.isSome()) return [{ declaration: implementation.value, bindings }]
      }
    }
    if (ts.isCallExpression(value)) return this.callResult(value, bindings, seen)
    const targets: CallTarget[] = []
    for (const signature of this.checker.getTypeAtLocation(value).getCallSignatures()) {
      const declared: Option<ts.Node> = Option.fromUndefined(signature.declaration)
      if (declared.isNone()) continue
      const implementation: Option<ts.FunctionLikeDeclaration> = this.implementationOf(
        declared.value,
      )
      if (implementation.isSome() && !ts.isAccessor(implementation.value))
        targets.push({ declaration: implementation.value, bindings })
      else if (ts.isCallSignatureDeclaration(declared.value))
        for (const candidate of this.signatures.resolve(declared.value)) {
          const fn: Option<ts.FunctionLikeDeclaration> = this.implementationOf(candidate)
          if (fn.isSome()) targets.push({ declaration: fn.value, bindings })
        }
    }
    return targets
  }

  public boxedFactory(call: ts.CallExpression): boolean {
    const name: Option<string> = Expression.boxedName(call, this.checker)
    return (
      name.isSome() &&
      ['fromUndefined', 'fromNullable', 'getOr', 'get', 'isSome', 'isNone'].includes(name.value)
    )
  }

  /**
   * @fallback An absent name stays empty so it cannot accidentally match a symbol.
   */
  public optionTap(
    call: ts.CallExpression,
    bindings: Bindings,
    seen: Visited = new Set<ts.Expression>(),
  ): Option<OptionTap> {
    if (Expression.boxedName(call, this.checker).getOr('') !== 'tapSome') return Option.None()
    if (!ts.isPropertyAccessExpression(call.expression)) return Option.None()
    const payload: Option<ts.Expression> = this.optionSource(
      call.expression.expression,
      bindings,
      seen,
    )
    const callback: Option<ts.Expression> = Option.fromUndefined(call.arguments[0])
    if (payload.isNone() || callback.isNone()) return Option.None()
    return Option.Some({ payload: payload.value, callback: callback.value })
  }

  private boxedResult(
    call: ts.CallExpression,
    bindings: Bindings,
    seen: Visited,
  ): Option<readonly CallTarget[]> {
    const name: Option<string> = Expression.boxedName(call, this.checker)
    if (name.isNone()) return Option.None()
    if (name.value === 'fromUndefined' || name.value === 'fromNullable') {
      const argument: Option<ts.Expression> = Option.fromUndefined(call.arguments[0])
      return Option.Some(argument.isSome() ? this.resolve(argument.value, bindings, seen) : [])
    }
    if (!ts.isPropertyAccessExpression(call.expression)) return Option.None()
    const payload: Option<ts.Expression> = this.optionSource(
      call.expression.expression,
      bindings,
      seen,
    )
    if (payload.isNone()) return Option.None()
    if (name.value === 'get') return Option.Some(this.resolve(payload.value, bindings, seen))
    if (name.value === 'getOr') {
      const fallback: Option<ts.Expression> = Option.fromUndefined(call.arguments[0])
      return Option.Some([
        ...this.resolve(payload.value, bindings, seen),
        ...(fallback.isSome() ? this.resolve(fallback.value, bindings, seen) : []),
      ])
    }
    return Option.None()
  }

  private optionSource(
    expression: ts.Expression,
    bindings: Bindings,
    seen: Visited,
  ): Option<ts.Expression> {
    const value: ts.Expression = Expression.memberExpression(expression)
    if (seen.has(value)) return Option.None()
    if (ts.isCallExpression(value)) {
      const name: Option<string> = Expression.boxedName(value, this.checker)
      if (name.isSome() && (name.value === 'fromUndefined' || name.value === 'fromNullable'))
        return Option.fromUndefined(value.arguments[0])
    }
    if (!ts.isIdentifier(value)) return Option.None()
    const found: Option<ts.Declaration> = this.declarationOf(value)
    if (found.isNone() || !ts.isVariableDeclaration(found.value)) return Option.None()
    const initial: Option<ts.Expression> = Option.fromUndefined(found.value.initializer)
    if (initial.isNone()) return Option.None()
    const next: Visited = new Set(seen)
    next.add(value)
    return this.optionSource(initial.value, bindings, next)
  }

  /** @fallback A result without a binding site is allocated by its declaration. */
  private callResult(
    value: ts.CallExpression,
    bindings: Bindings,
    seen: Visited,
  ): readonly CallTarget[] {
    const storedResult: Option<Sequence> = Option.fromUndefined(this.returnedElements.get(value))
    if (storedResult.isSome()) return storedResult.value.flat()
    const boxed: Option<readonly CallTarget[]> = this.boxedResult(value, bindings, seen)
    if (boxed.isSome()) return boxed.value
    if (
      ts.isPropertyAccessExpression(value.expression) &&
      ['pop', 'shift', 'at', 'find', 'findLast'].includes(value.expression.name.text) &&
      this.arrayMethod(value)
    )
      return this.arrayResult(value, value.expression, bindings, seen).flat(2)
    const stored: Option<readonly CallTarget[]> = this.mapValue(value, bindings, seen)
    if (stored.isSome()) return stored.value
    const member: Option<ts.PropertyAccessExpression> = Option.fromUndefined(
      this.functionMember(value),
    )
    if (member.isSome() && member.value.name.text === 'bind')
      return this.resolve(member.value.expression, bindings, seen).map(
        /**
         * @fallback An unrecorded sequence starts empty so analysis does not retain stale entries.
         */ (target: CallTarget): CallTarget => ({
          ...target,
          bindingSite: value,
          bound: [...Option.fromUndefined(target.bound).getOr([]), ...value.arguments.slice(1)],
        }),
      )
    const results: CallTarget[] = []
    for (const target of this.resolve(value.expression, bindings, seen)) {
      const body: Option<ts.ConciseBody> = this.declaredBody(target.declaration)
      if (body.isNone()) continue
      const captured: Bindings = this.bind(target, value.arguments, bindings, seen)
      const returned: readonly CallTarget[] = this.atInvocation(
        body.value,
        value,
        (): readonly CallTarget[] =>
          this.conditions.withArguments(
            target.declaration,
            value.arguments,
            (): readonly CallTarget[] => this.returned(body.value, captured, seen),
          ),
      )
      for (const item of returned) {
        const allocation: ts.Node = Option.fromUndefined(item.bindingSite).mapOr(
          item.declaration,
          (site: ts.CallExpression): ts.Node => site,
        )
        const local: boolean =
          allocation.getSourceFile() === body.value.getSourceFile() &&
          body.value.pos <= allocation.pos &&
          allocation.end <= body.value.end
        results.push(local ? { ...item, creation: value } : item)
      }
    }
    return results
  }

  /** @fallback A member unbound on its receiver may still be bound in the caller. */
  private memberTargets(
    use: ts.Expression,
    receiver: ts.Expression,
    members: readonly ts.Declaration[],
    bindings: Bindings,
    seen: Visited,
  ): CallTarget[] {
    const results: CallTarget[] = []
    const scope: Bindings = this.receiverBindings(receiver, bindings)
    for (const member of members) {
      const bound: Option<readonly CallTarget[]> = Expression.lookup(scope, member).orElse(
        Expression.lookup(bindings, member),
      )
      if (bound.isSome()) results.push(...bound.value)
      else if (ts.isPropertyDeclaration(member)) {
        for (const input of this.signatures.valuesAt(member, use))
          results.push(...this.resolve(input, scope, seen))
      } else if (ts.isPropertyAssignment(member)) {
        results.push(...this.resolve(member.initializer, bindings, seen))
      } else if (ts.isShorthandPropertyAssignment(member)) {
        results.push(...this.shorthand(member, bindings, seen))
      } else if (ts.isGetAccessorDeclaration(member) && this.declaredBody(member).isSome()) {
        results.push(
          ...this.declaredBody(member)
            .map((body: ts.ConciseBody): CallTarget[] => this.returned(body, scope, seen))
            .getOr([]),
        )
      } else {
        const declaration: Option<ts.FunctionLikeDeclaration> = this.implementationOf(member)
        if (
          declaration.isSome() &&
          !ts.isSetAccessorDeclaration(declaration.value) &&
          !results.some((target: CallTarget): boolean => target.declaration === declaration.value)
        )
          results.push({
            declaration: declaration.value,
            bindings: ts.isClassLike(declaration.value.parent) ? scope : bindings,
          })
      }
    }
    return results
  }

  private returned(body: ts.ConciseBody, captured: Bindings, seen: Visited): CallTarget[] {
    const results: CallTarget[] = []
    this.returns(body, (input: ts.Expression): void => {
      results.push(...this.resolve(input, captured, new Set(seen)))
    })
    return results
  }

  private returns(body: ts.ConciseBody, read: (value: ts.Expression) => void): void {
    if (!ts.isBlock(body)) {
      read(body)
      return
    }
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) return
      if (!ts.isReturnStatement(node)) {
        ts.forEachChild(node, visit)
        return
      }
      const value: Option<ts.Expression> = Option.fromUndefined(node.expression)
      if (value.isNone()) return
      const guards: readonly Guard[] = this.conditions.required(node, body)
      const branch = (index: number): void => {
        const guard: Option<Guard> = Option.fromUndefined(guards[index])
        if (guard.isNone()) {
          read(value.value)
          return
        }
        const known: Option<boolean> = this.truthOf(guard.value.condition)
        if (known.isNone() || known.value === guard.value.truth)
          this.conditions.when(guard.value.condition, guard.value.truth, (): void =>
            branch(index + 1),
          )
      }
      branch(0)
    }
    visit(body)
  }

  private static sameSite(left: CallTarget, right: CallTarget): boolean {
    const leftSite: Option<ts.CallExpression> = Option.fromUndefined(left.bindingSite)
    const rightSite: Option<ts.CallExpression> = Option.fromUndefined(right.bindingSite)
    const leftCreation: Option<ts.CallExpression> = Option.fromUndefined(left.creation)
    const rightCreation: Option<ts.CallExpression> = Option.fromUndefined(right.creation)
    const sameBinding: boolean =
      (leftSite.isNone() && rightSite.isNone()) ||
      (leftSite.isSome() && rightSite.isSome() && leftSite.value === rightSite.value)
    const sameCreation: boolean =
      (leftCreation.isNone() && rightCreation.isNone()) ||
      (leftCreation.isSome() &&
        rightCreation.isSome() &&
        leftCreation.value === rightCreation.value)
    return sameBinding && sameCreation
  }
}
