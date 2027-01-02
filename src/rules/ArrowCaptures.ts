import type { Rule, Scope } from 'eslint'
import ts from 'typescript'
import { Expression } from '../analysis/Expression.js'
import { Option } from '../runtime/Boxed.js'

interface Captures extends Map<ts.Node, ts.Node> {}
interface Binding {
  readonly declaration: ts.VariableDeclaration
  readonly sites: ReadonlySet<ts.Node>
  readonly uses: Captures
}
interface Frame {
  readonly active: Set<Rule.CodePathSegment>
  readonly bindings: Binding[]
}
interface PathState {
  readonly segment: Rule.CodePathSegment
  readonly assigned: boolean
}

export class ArrowCaptures {
  private constructor() {}

  /**
   * @fallback A binding that has no captured reference starts with an empty capture map.
   */
  private static collect(
    scopes: readonly Scope.Scope[],
    syntax: (node: object) => ts.Node,
  ): ReadonlyMap<Scope.Variable, Captures> {
    const captures: Map<Scope.Variable, Captures> = new Map()
    const seen: Set<Scope.Reference> = new Set()
    for (const scope of scopes) {
      const arrow: ts.Node = syntax(scope.block)
      if (!ts.isArrowFunction(arrow)) continue
      // An inner reference passes through every enclosing arrow. Check it at
      // the first closure boundary that carries the binding out of its scope.
      for (const ref of scope.through) {
        if (seen.has(ref)) continue
        seen.add(ref)
        const variable: Option<Scope.Variable> = Option.fromNullable(ref.resolved)
        if (variable.isNone()) continue
        const name: ts.Node = syntax(ref.identifier)
        if (
          ts.isPartOfTypeNode(name) ||
          Option.fromUndefined(ts.findAncestor(name, ts.isTypeQueryNode)).isSome()
        )
          continue
        const uses: Captures = Expression.lookup(captures, variable.value).getOr(new Map())
        if (!uses.has(arrow)) uses.set(arrow, name)
        captures.set(variable.value, uses)
      }
    }

    return captures
  }

  private static initializations(
    variable: Scope.Variable,
    writes: readonly Scope.Reference[],
    syntax: (node: object) => ts.Node,
  ): Option<ReadonlySet<ts.Node>> {
    // A destructuring default and its source generate two references for one target.
    const targets: Map<ts.Node, ts.Node> = new Map()
    for (const ref of writes) {
      if (!ref.isWriteOnly() || ref.from.variableScope !== variable.scope.variableScope)
        return Option.None()
      const source: Option<ts.Node> = Option.fromNullable(ref.writeExpr).map(syntax)
      if (source.isNone()) return Option.None()
      const assignment: Option<ts.BinaryExpression> = Option.fromUndefined(
        ts.findAncestor(source.value.parent, ts.isBinaryExpression),
      )
      if (assignment.isNone() || assignment.value.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
        return Option.None()
      targets.set(syntax(ref.identifier), assignment.value)
    }
    const sites: Set<ts.Node> = new Set(targets.values())
    return sites.size === targets.size ? Option.Some(sites) : Option.None()
  }

  public static create(
    context: Rule.RuleContext,
    syntax: (node: object) => ts.Node,
  ): Rule.RuleListener {
    const delayed: Map<ts.Node, Binding> = new Map()
    const report = (name: ts.Node): void => {
      context.report({
        loc: context.sourceCode.getLocFromIndex(name.getStart()),
        message: '箭头函数捕获的外层变量 ' + name.getText() + ' 须在捕获前确定赋值且禁止重新赋值。',
      })
    }
    for (const [variable, uses] of ArrowCaptures.collect(context.sourceCode.scopeManager.scopes, syntax)) {
      const definition: Option<Scope.Definition> = Expression.item(variable.defs, 0)
      if (definition.isNone()) continue
      const declaration: ts.Node = syntax(definition.value.node)
      const assignments: Scope.Reference[] = variable.references.filter(
        /** @fallback A reference without initializer metadata is a subsequent assignment. */
        (ref: Scope.Reference): boolean =>
          ref.isWrite() && !Option.fromUndefined(ref.init).getOr(false),
      )
      if (
        ts.isVariableDeclaration(declaration) &&
        Option.fromUndefined(declaration.initializer).isNone() &&
        !variable.references.some(
          /** @fallback No initializer marker means this local needs definite-assignment analysis. */
          (ref: Scope.Reference): boolean => Option.fromUndefined(ref.init).getOr(false),
        )
      ) {
        const sites: Option<ReadonlySet<ts.Node>> =
          ArrowCaptures.initializations(variable, assignments, syntax)
        if (sites.isSome() && sites.value.size > 0) {
          delayed.set(declaration, { declaration, sites: sites.value, uses })
          continue
        }
      } else if (assignments.length === 0) {
        if (ts.isVariableDeclaration(declaration) && (declaration.parent.flags & ts.NodeFlags.Let) !== 0)
          for (const [arrow, name] of uses) if (arrow.pos < declaration.pos) report(name)
        continue
      }
      for (const name of uses.values()) report(name)
    }
    if (delayed.size === 0) return {}

    const stack: Frame[] = []
    const events: Map<Rule.CodePathSegment, ts.Node[]> = new Map()
    const record = /** @fallback A segment with no recorded events starts with an empty event list. */ (
      item: Rule.Node,
    ): void => {
      const frame: Option<Frame> = Expression.last(stack)
      if (frame.isNone()) return
      const node: ts.Node = syntax(item)
      const binding: Option<Binding> = Expression.lookup(delayed, node)
      if (binding.isSome()) frame.value.bindings.push(binding.value)
      for (const segment of frame.value.active) {
        const items: ts.Node[] = Expression.lookup(events, segment).getOr([])
        items.push(node)
        events.set(segment, items)
      }
    }
    return {
      onCodePathStart(_path: Rule.CodePath, node: Rule.Node): void {
        record(node)
        stack.push({ active: new Set(), bindings: [] })
      },
      onCodePathSegmentStart(segment: Rule.CodePathSegment): void {
        const frame: Option<Frame> = Expression.last(stack)
        if (frame.isSome()) frame.value.active.add(segment)
      },
      onCodePathSegmentEnd(segment: Rule.CodePathSegment): void {
        const frame: Option<Frame> = Expression.last(stack)
        if (frame.isSome()) frame.value.active.delete(segment)
      },
      'VariableDeclarator:exit': record,
      'AssignmentExpression:exit': record,
      onCodePathEnd(path: Rule.CodePath): void {
        const frame: Option<Frame> = Option.fromUndefined(stack.pop())
        if (frame.isNone()) return
        for (const binding of frame.value.bindings)
          for (const name of ArrowCaptures.invalid(path.initialSegment, events, binding)) report(name)
      },
    }
  }

  /**
   * @fallback A segment with no recorded events has no assigned value or capture use.
   */
  private static invalid(
    entry: Rule.CodePathSegment,
    events: ReadonlyMap<Rule.CodePathSegment, readonly ts.Node[]>,
    binding: Binding,
  ): Iterable<ts.Node> {
    const missing: Set<ts.Node> = new Set()
    const pending: PathState[] = [{ segment: entry, assigned: false }]
    const initialized: Set<Rule.CodePathSegment> = new Set()
    const uninitialized: Set<Rule.CodePathSegment> = new Set()
    for (const state of pending) {
      const visited: Set<Rule.CodePathSegment> = state.assigned ? initialized : uninitialized
      if (visited.has(state.segment)) continue
      visited.add(state.segment)
      let assigned: boolean = state.assigned
      for (const node of Expression.lookup(events, state.segment).getOr([])) {
        if (node === binding.declaration) assigned = false
        if (binding.sites.has(node)) {
          if (assigned) return binding.uses.values()
          assigned = true
        }
        const use: Option<ts.Node> = Expression.lookup(binding.uses, node)
        if (use.isSome() && !assigned) missing.add(use.value)
      }
      for (const segment of state.segment.nextSegments) pending.push({ segment, assigned })
    }
    return missing
  }
}
