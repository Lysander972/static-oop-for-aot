import ts from 'typescript'
import { CallTargets, type Bindings, type CallTarget } from '../analysis/CallTargets.js'
import assert from 'node:assert/strict'
import { Option } from '@bloodyowl/boxed'
import { exceptionType, isThrows } from '../analysis/TypeInformation.js'

interface ExceptionType {
  readonly type: ts.Type
  readonly node: ts.Node
  readonly rethrowBinding: boolean
}

interface CatchBranch {
  readonly type: ts.Type
  readonly body: ts.Statement
}

interface CatchDispatch {
  readonly branches: readonly CatchBranch[]
  readonly passthrough: boolean
}

interface Finding {
  readonly position: number
  readonly message: string
}

interface Findings {
  readonly test?: CallTarget['test']
  readonly targets: CallTargets
  readonly bindings: Bindings
  readonly active: Set<ts.Node>
  readonly cache: WeakMap<ts.Node, readonly ExceptionType[]>
  readonly entries: Finding[]
  readonly redundant: Finding[]
  readonly caught: Map<ts.Symbol, readonly ExceptionType[]>
}

export class CheckedExceptionRules {
  private readonly root: ts.Type | undefined
  private readonly checker: ts.TypeChecker
  private readonly targets: CallTargets
  private readonly cache = new WeakMap<ts.Node, readonly ExceptionType[]>()
  private readonly results = new WeakMap<ts.SourceFile, Findings>()

  public constructor(program: ts.Program) {
    this.root = exceptionType(program)
    this.checker = program.getTypeChecker()
    this.targets = new CallTargets(program)
  }

  public check(source: ts.SourceFile): Findings {
    const previous = this.results.get(source)
    if (previous) return previous
    const { checker, root } = this
    const findings: Findings = {
      entries: [], redundant: [], caught: new Map(), targets: this.targets,
      bindings: new Map(), active: new Set(), cache: this.cache,
    }
    this.results.set(source, findings)
    if (!root) return findings
    const visit: (node: ts.Node) => void = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) {
        switch (node.kind) {
          case ts.SyntaxKind.FunctionDeclaration:
          case ts.SyntaxKind.MethodDeclaration:
          case ts.SyntaxKind.Constructor:
          case ts.SyntaxKind.GetAccessor:
          case ts.SyntaxKind.SetAccessor:
          case ts.SyntaxKind.FunctionExpression:
          case ts.SyntaxKind.ArrowFunction:
            if (node.body)
              CheckedExceptionRules.checkFunction(node, checker, root, findings)
            break
          case ts.SyntaxKind.MethodSignature:
          case ts.SyntaxKind.CallSignature:
          case ts.SyntaxKind.ConstructSignature:
          case ts.SyntaxKind.IndexSignature:
          case ts.SyntaxKind.FunctionType:
          case ts.SyntaxKind.ConstructorType:
          case ts.SyntaxKind.JSDocFunctionType:
            break
        }
      }
      ts.forEachChild(node, visit)
    }
    for (const effect of CheckedExceptionRules.effects(source, checker, root, findings)) {
      if (!effect.rethrowBinding)
        findings.entries.push({
          position: effect.node.getStart(),
          message: '顶层必须捕获受检异常 ' + checker.typeToString(effect.type) + '。',
        })
    }
    visit(source)
    return findings
  }

  private static checkFunction(
    declaration: ts.FunctionLikeDeclaration,
    checker: ts.TypeChecker,
    root: ts.Type,
    findings: Findings,
  ): void {
    const actual = CheckedExceptionRules.functionEffects(declaration, checker, root, findings)
    if (!ts.isMethodDeclaration(declaration) || !ts.isClassLike(declaration.parent)) return
    const declared = CheckedExceptionRules.throwsTypes(declaration, checker, root, findings.entries)
    if (declared.length) CheckedExceptionRules.checkOverride(declaration, declared, checker, root, findings)
    const escaping: readonly ExceptionType[] = actual.filter(
      (exception: ExceptionType): boolean => !exception.rethrowBinding,
    )
    for (const [index, candidate] of declared.entries()) {
      const covered = declared.some((other, otherIndex) =>
        index !== otherIndex &&
        CheckedExceptionRules.inherits(candidate.type, other.type, checker) &&
        (otherIndex < index || !CheckedExceptionRules.inherits(other.type, candidate.type, checker)),
      )
      if (covered || !escaping.some(item => CheckedExceptionRules.inherits(item.type, candidate.type, checker)))
        findings.redundant.push({
          position: candidate.node.getStart(),
          message: '多余的 @throws 声明 ' + checker.typeToString(candidate.type) + '。',
        })
    }
    const reported: Set<ts.Symbol> = new Set()
    for (const exception of escaping) {
      const symbol = exception.type.getSymbol()
      assert(symbol)
      if (
        escaping.some(
          (other: ExceptionType): boolean =>
            other.type.getSymbol() !== symbol &&
            CheckedExceptionRules.inherits(exception.type, other.type, checker),
        )
      )
        continue
      if (
        !declared.some((candidate: ExceptionType): boolean =>
          CheckedExceptionRules.inherits(exception.type, candidate.type, checker),
        ) &&
        !reported.has(symbol)
      ) {
        reported.add(symbol)
        findings.entries.push({
          position: declaration.getStart(),
          message:
            '缺少覆盖 ' + checker.typeToString(exception.type) + ' 的 @throws 装饰器声明。',
        })
      }
    }
  }

  private static checkOverride(
    method: ts.MethodDeclaration, declared: readonly ExceptionType[],
    checker: ts.TypeChecker, root: ts.Type, findings: Findings,
  ): void {
    if (!ts.isClassLike(method.parent) || ts.isPrivateIdentifier(method.name)) return
    const base = method.parent.heritageClauses?.find(item => item.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]
    const name = checker.getSymbolAtLocation(method.name)?.name
    if (!base || !name) return
    const statics = (ts.getCombinedModifierFlags(method) & ts.ModifierFlags.Static) !== 0
    const parent = checker.getTypeAtLocation(statics ? base.expression : base)
    const implementation = parent.getProperty(name)?.declarations?.filter(ts.isMethodDeclaration).find(d => d.body)
    if (!implementation) return
    const allowed = CheckedExceptionRules.throwsTypes(implementation, checker, root)
    for (const item of declared)
      if (!allowed.some(parentType => CheckedExceptionRules.inherits(item.type, parentType.type, checker)))
        findings.entries.push({
          position: item.node.getStart(),
          message: '重写方法 ' + name + ' 不能新增基类未声明的受检异常 ' + checker.typeToString(item.type) + '。',
        })
  }

  private static throwsTypes(
    declaration: ts.Node,
    checker: ts.TypeChecker,
    root: ts.Type,
    errors?: Finding[],
  ): readonly ExceptionType[] {
    if (!ts.isMethodDeclaration(declaration)) return []
    const declared: ExceptionType[] = []
    for (const decorator of ts.getDecorators(declaration) ?? []) {
      if (!isThrows(decorator, local => checker.getSymbolAtLocation(local)?.declarations?.[0])) continue
      const args = decorator.expression.arguments
      if (args.length === 0)
        errors?.push({ position: decorator.getStart(), message: '@throws 必须声明异常类。' })
      for (const argument of args) {
        const signature = checker.getTypeAtLocation(argument).getConstructSignatures()[0]
        const type = signature?.getReturnType()
        if (!type?.isClass() || !CheckedExceptionRules.inherits(type, root, checker)) {
          errors?.push({
            position: argument.getStart(),
            message: '@throws 的异常类必须继承 CheckedException。',
          })
          continue
        }
        declared.push({ type, node: argument, rethrowBinding: false })
      }
    }
    return declared
  }

  private static effects(
    body: ts.Node,
    checker: ts.TypeChecker,
    root: ts.Type,
    findings: Findings,
    argument?:ts.Expression,
  ): readonly ExceptionType[] {
    const effects: ExceptionType[] = []
    const flow=findings.targets.conditions
    const evaluate=(condition:ts.Expression)=>findings.test?.(condition) ?? flow.evaluate(condition)
    const exits=(node:ts.Statement):boolean=>{
      const end=ts.isBlock(node)?node.statements.at(-1):node
      return !!end && (ts.isReturnStatement(end) || ts.isThrowStatement(end) ||
        ts.isBreakStatement(end) || ts.isContinueStatement(end))
    }
    const sequence=(block:ts.Block,start:number):void=>{
      for (let i=start;i<block.statements.length;i++) {
        const part=block.statements[i]
        if (!part) continue
        collect(part)
        if (exits(part)) return
        if (!ts.isIfStatement(part)) continue
        const yes=exits(part.thenStatement)
        const no=!!part.elseStatement && exits(part.elseStatement)
        const truth=evaluate(part.expression)
        if (yes && no || truth===true && yes || truth===false && no) return
        if (yes || no) {
          flow.when(part.expression,!yes,()=>sequence(block,i+1))
          return
        }
      }
    }
    const collect: (node: ts.Node) => void = (node: ts.Node): void => {
      if (ts.isClassLike(node)) {
        for (const clause of node.heritageClauses ?? [])
          if (clause.token === ts.SyntaxKind.ExtendsKeyword)
            for (const base of clause.types) collect(base.expression)
        for (const member of node.members) {
          if (member.name && ts.isComputedPropertyName(member.name)) collect(member.name.expression)
          if (ts.isClassStaticBlockDeclaration(member)) collect(member.body)
          if (ts.isPropertyDeclaration(member) && CheckedExceptionRules.isStatic(member) && member.initializer)
            collect(member.initializer)
        }
        return
      }
      if (ts.isFunctionLike(node) || ts.isTypeNode(node)) return
      if (ts.isBlock(node)) {
        sequence(node,0)
        return
      }
      if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) {
        const condition=ts.isIfStatement(node)?node.expression:node.condition
        const truth=evaluate(condition)
        collect(condition)
        const yes=ts.isIfStatement(node)?node.thenStatement:node.whenTrue
        const no=ts.isIfStatement(node)?node.elseStatement:node.whenFalse
        if (truth!==false) flow.when(condition,true,()=>collect(yes))
        if (truth!==true && no) flow.when(condition,false,()=>collect(no))
        return
      }
      if (ts.isBinaryExpression(node) &&
          (node.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken ||
            node.operatorToken.kind===ts.SyntaxKind.BarBarToken)) {
        const truth=evaluate(node.left)
        const required=node.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken
        collect(node.left)
        if (truth===undefined || truth===required) flow.when(node.left,required,()=>collect(node.right))
        return
      }
      if (ts.isTryStatement(node)) {
        const attempted: readonly ExceptionType[] = CheckedExceptionRules.effects(
          node.tryBlock,
          checker,
          root,
          findings,
        )
        const caught: Option<ts.CatchClause> = Option.fromUndefined(node.catchClause)
        effects.push(
          ...(caught.isSome()
            ? CheckedExceptionRules.catchEffects(
                caught.value,
                attempted,
                checker,
                root,
                findings,
              )
            : attempted),
        )
        const finalizer: Option<ts.Block> = Option.fromUndefined(node.finallyBlock)
        if (finalizer.isSome())
          effects.push(
            ...CheckedExceptionRules.effects(
              finalizer.value,
              checker,
              root,
              findings,
            ),
          )
        return
      }
      if (ts.isThrowStatement(node))
        effects.push(
          ...CheckedExceptionRules.throwEffects(node.expression, checker, root, findings),
        )
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) && !node.dotDotDotToken) {
        const name = node.propertyName ?? node.name
        if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) {
          const property = checker.getTypeAtLocation(node.parent).getProperty(name.text)
          for (const declaration of findings.targets.signatures.declarations(property)) {
            if (!ts.isGetAccessorDeclaration(declaration)) continue
            const target = { declaration, bindings: findings.bindings }
            for (const effect of CheckedExceptionRules.invoke(target, [], checker, root, findings))
              effects.push({ ...effect, node })
          }
        }
      }
      if (ts.isBindingElement(node) && node.initializer && !findings.targets.usesDefault(node,findings.bindings,argument)) {
        collect(node.name)
        return
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isTaggedTemplateExpression(node) ||
          ts.isJsxOpeningLikeElement(node) ||
          ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        for (const effect of CheckedExceptionRules.callEffects(node, checker, root, findings))
          effects.push({ ...effect, node })
      }
      ts.forEachChild(node, collect)
    }
    collect(body)
    return ts.isSourceFile(body) ? effects : CheckedExceptionRules.uniqueTypes(effects, checker)
  }

  private static throwEffects(
    expression: ts.Expression,
    checker: ts.TypeChecker,
    root: ts.Type,
    findings: Findings,
  ): readonly ExceptionType[] {
    const symbol: Option<ts.Symbol> = ts.isIdentifier(expression)
      ? Option.fromUndefined(checker.getSymbolAtLocation(expression))
      : Option.None()
    if (symbol.isSome()) {
      const caught: Option<readonly ExceptionType[]> = Option.fromUndefined(
        findings.caught.get(symbol.value),
      )
      if (caught.isSome())
        return CheckedExceptionRules.narrowCaught(
          caught.value,
          checker.getTypeAtLocation(expression),
          checker,
        )
    }
    const thrown: readonly ExceptionType[] = CheckedExceptionRules.expressionTypes(
      expression,
      checker,
      root,
    )
    if (
      thrown.length === 0 &&
      symbol.isSome() &&
      symbol.value.declarations?.some(
        (declaration: ts.Declaration): boolean =>
          ts.isVariableDeclaration(declaration) && ts.isCatchClause(declaration.parent),
      ) === true
    )
      return [
        { type: checker.getTypeAtLocation(expression), node: expression, rethrowBinding: true },
      ]
    return thrown
  }

  private static narrowCaught(
    caught: readonly ExceptionType[],
    narrowed: ts.Type,
    checker: ts.TypeChecker,
  ): readonly ExceptionType[] {
    const members: readonly ts.Type[] = narrowed.isUnion() ? narrowed.types : [narrowed]
    const effects: ExceptionType[] = []
    for (const exception of caught) {
      for (const member of members) {
        if (CheckedExceptionRules.inherits(exception.type, member, checker))
          effects.push(exception)
        else if (CheckedExceptionRules.inherits(member, exception.type, checker))
          effects.push({ ...exception, type: member })
      }
    }
    return effects
  }

  private static isStatic(field: ts.PropertyDeclaration): boolean {
    return (ts.getCombinedModifierFlags(field) & ts.ModifierFlags.Static) !== 0
  }

  private static functionEffects(
    declaration: ts.FunctionLikeDeclaration,
    checker: ts.TypeChecker,
    root: ts.Type,
    findings: Findings,
    args?: readonly ts.Expression[],
  ): readonly ExceptionType[] {
    const effects: ExceptionType[] = []
    for (const [index, parameter] of declaration.parameters.filter(item =>
      !ts.isIdentifier(item.name) || item.name.text !== 'this').entries()) {
      const argument = args?.[index]
      if (!ts.isIdentifier(parameter.name))
        effects.push(...CheckedExceptionRules.effects(parameter.name, checker, root, findings,argument ?? parameter.initializer))
      if (parameter.initializer && findings.targets.mayBeUndefined(argument,findings.bindings))
        effects.push(...CheckedExceptionRules.effects(parameter.initializer, checker, root, findings))
    }
    if (ts.isConstructorDeclaration(declaration))
      effects.push(...CheckedExceptionRules.initializers(declaration.parent, checker, root, findings))
    if (declaration.body)
      effects.push(...CheckedExceptionRules.effects(declaration.body, checker, root, findings))
    return effects.filter(effect => !effect.rethrowBinding)
  }

  private static invoke(
    target: CallTarget,
    args: readonly ts.Expression[],
    checker: ts.TypeChecker,
    root: ts.Type,
    findings: Findings,
    site?: ts.Node,
  ): readonly ExceptionType[] {
    const { declaration } = target
    const method = ts.isMethodDeclaration(declaration) && ts.isClassLike(declaration.parent)
    const declared = method ? CheckedExceptionRules.throwsTypes(declaration, checker, root) : []
    if (findings.active.has(declaration)) return declared
    const supplied = target.bound ? [...target.bound, ...args] : args
    const bindings = findings.targets.bind(target, supplied, findings.bindings)
    // A method publishes its declared exceptions. Callback parameters add effects at each invocation.
    if (method && bindings.size === 0) return declared
    const closure = site && (ts.isArrowFunction(declaration) || ts.isFunctionExpression(declaration) ||
      (ts.isFunctionDeclaration(declaration) && !ts.isSourceFile(declaration.parent)))
    const cacheable = !closure && !supplied.length && bindings.size === 0 && !findings.active.size &&
      !declaration.parameters.some(parameter => parameter.initializer)
    const previous = cacheable && findings.cache.get(declaration)
    if (previous) return previous
    findings.active.add(declaration)
    // Validate each body in its own file. Inference at other call sites only consumes escaping types.
    const context: Findings = { ...findings, bindings, test: target.test, entries: [], caught: new Map(findings.caught) }
    const evaluate=()=>findings.targets.conditions.withArguments(declaration,supplied,()=>
      CheckedExceptionRules.functionEffects(declaration, checker, root, context, supplied))
    const actual = closure ? findings.targets.atInvocation(declaration,site,evaluate) : evaluate()
    findings.active.delete(declaration)
    if (cacheable) findings.cache.set(declaration, actual)
    return [...declared, ...actual.filter(effect =>
      !declared.some(item => CheckedExceptionRules.inherits(effect.type, item.type, checker)))]
  }

  private static initializers(
    owner: ts.ClassLikeDeclaration,
    checker: ts.TypeChecker,
    root: ts.Type,
    findings: Findings,
  ): readonly ExceptionType[] {
    const effects: ExceptionType[] = []
    for (const member of owner.members)
      if (ts.isPropertyDeclaration(member) && !CheckedExceptionRules.isStatic(member) && member.initializer)
        effects.push(...CheckedExceptionRules.effects(member.initializer, checker, root, findings))
    return effects
  }

  private static construction(
    owner: ts.ClassLikeDeclaration,
    args: readonly ts.Expression[],
    checker: ts.TypeChecker,
    root: ts.Type,
    findings: Findings,
  ): readonly ExceptionType[] {
    if (findings.active.has(owner)) return []
    findings.active.add(owner)
    const effects: ExceptionType[] = []
    const constructor = owner.members.filter(ts.isConstructorDeclaration).find(member => member.body)
    if (constructor) {
      const target = { declaration: constructor, bindings: findings.bindings }
      effects.push(...CheckedExceptionRules.invoke(target, args, checker, root, findings))
    } else {
      effects.push(...CheckedExceptionRules.initializers(owner, checker, root, findings))
      const base = owner.heritageClauses?.find(item => item.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]
      const parent = base && checker.getTypeAtLocation(base.expression).getSymbol()?.valueDeclaration
      if (parent && ts.isClassLike(parent))
        effects.push(...CheckedExceptionRules.construction(parent, args, checker, root, findings))
    }
    findings.active.delete(owner)
    return effects
  }

  private static callEffects(
    node: ts.CallExpression | ts.NewExpression | ts.PropertyAccessExpression | ts.ElementAccessExpression |
      ts.TaggedTemplateExpression | ts.JsxOpeningLikeElement,
    checker: ts.TypeChecker,
    root: ts.Type,
    findings: Findings,
  ): readonly ExceptionType[] {
    const { targets, bindings } = findings
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const accessors = targets.signatures.members(node).filter(ts.isAccessor)
      if (!accessors.length || ts.isDeleteExpression(node.parent)) return []
      const scope = targets.receiverBindings(node.expression, bindings)
      const parent = node.parent
      const assignment = ts.isBinaryExpression(parent) && parent.left === node &&
        parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      const update = (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
        (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken)
      const effects: ExceptionType[] = []
      for (const declaration of accessors) {
        if (ts.isGetAccessorDeclaration(declaration) && !(assignment && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken))
          effects.push(...CheckedExceptionRules.invoke({declaration, bindings: scope}, [], checker, root, findings))
        if (ts.isSetAccessorDeclaration(declaration) && (assignment || update))
          effects.push(...CheckedExceptionRules.invoke({declaration, bindings: scope}, assignment ? [parent.right] : [], checker, root, findings))
      }
      return effects
    }

    const jsx = ts.isJsxOpeningLikeElement(node)
    const tag = ts.isTaggedTemplateExpression(node)
    let callee = jsx ? node.tagName : tag ? node.tag : node.expression
    if (ts.isJsxNamespacedName(callee)) return []
    let args: readonly ts.Expression[] = jsx ? [node.attributes] : tag ?
      [node.template, ...(ts.isTemplateExpression(node.template) ? node.template.templateSpans.map(span => span.expression) : [])]
      : node.arguments ?? []
    if (ts.isCallExpression(node)) {
      const iteration = targets.iteration(node, bindings)
      if (iteration) return iteration.flatMap(target =>
        CheckedExceptionRules.invoke(target, [], checker, root, findings,node))
      const member = targets.functionMember(node)
      if (member) {
        if (member.name.text === 'bind') return []
        callee = member.expression
        const list = args[1] && targets.signatures.value(args[1])
        args = member.name.text === 'apply' ? list && ts.isArrayLiteralExpression(list) ? list.elements : [] : args.slice(1)
      }
    }
    if (ts.isNewExpression(node) || callee.kind === ts.SyntaxKind.SuperKeyword || jsx) {
      const owner = checker.getTypeAtLocation(targets.signatures.value(callee)).getSymbol()?.valueDeclaration
      if (owner && ts.isClassLike(owner))
        return CheckedExceptionRules.construction(owner, args, checker, root, findings)
      const signature = checker.getResolvedSignature(node)?.declaration
      if (signature && (ts.isConstructSignatureDeclaration(signature) || ts.isConstructorTypeNode(signature))) {
        const classes = targets.signatures.resolve(signature).filter(ts.isClassLike)
        if (classes.length)
          return classes.flatMap(item => CheckedExceptionRules.construction(item, args, checker, root, findings))
      }
    }
    const resolved = targets.resolve(callee, bindings)
    if (resolved.length || targets.knownSelection(callee))
      return resolved.flatMap(target => CheckedExceptionRules.invoke(target, args, checker, root, findings,node))
    const signature = checker.getResolvedSignature(node)?.declaration
    const implementation = signature && targets.implementation(signature)
    if (implementation)
      return CheckedExceptionRules.invoke({ declaration: implementation, bindings }, args, checker, root, findings,node)

    // With only a callable parameter signature available, account for possible callback execution.
    const effects: ExceptionType[] = []
    for (const argument of args) {
      const type = checker.getContextualType(argument)
      if (!type?.getNonNullableType().getCallSignatures().length) continue
      for (const target of targets.resolve(argument, bindings))
        effects.push(...CheckedExceptionRules.invoke(target, [], checker, root, findings))
    }
    return effects
  }

  private static catchEffects(
    clause: ts.CatchClause,
    attempted: readonly ExceptionType[],
    checker: ts.TypeChecker,
    root: ts.Type,
    findings: Findings,
  ): readonly ExceptionType[] {
    const binding: Option<ts.VariableDeclaration> = Option.fromUndefined(
      clause.variableDeclaration,
    )
    const rootBranches: readonly ts.IfStatement[] = clause.block.statements
      .filter(ts.isIfStatement)
      .filter((branch: ts.IfStatement): boolean =>
        CheckedExceptionRules.branchType(branch.expression, binding, checker, root).isSome(),
      )
    if (attempted.length === 0 && rootBranches.length === 0)
      return CheckedExceptionRules.effects(clause.block, checker, root, findings)
    const parsed: Option<CatchDispatch> = CheckedExceptionRules.dispatch(
      clause,
      binding,
      checker,
      root,
    )
    if (parsed.isNone()) {
      findings.entries.push({
        position: clause.getStart(),
        message: '受检异常捕获必须使用按类型分派并以直接重抛收尾的 if 链。',
      })
      return [
        ...attempted,
        ...CheckedExceptionRules.effects(
          clause.block,
          checker,
          root,
          findings,
        ).filter((effect: ExceptionType): boolean => !effect.rethrowBinding),
      ]
    }
    const dispatch: CatchDispatch = parsed.value
    CheckedExceptionRules.checkBranchOrder(dispatch.branches, checker, findings)
    const uncovered: ExceptionType[] = dispatch.passthrough ? [...attempted] : []
    uncovered.push(
      ...CheckedExceptionRules.uncoveredExceptions(
        clause,
        dispatch.passthrough ? [] : attempted,
        dispatch.branches,
        checker,
        findings,
      ),
    )
    assert(binding.isSome())
    const symbol = checker.getSymbolAtLocation(binding.value.name)
    assert(symbol)
    const earlier: ts.Type[] = []
    for (const branch of dispatch.branches) {
      const matching: ExceptionType[] = []
      for (const exception of attempted) {
        const type: ts.Type = CheckedExceptionRules.inherits(exception.type, branch.type, checker)
          ? exception.type
          : branch.type
        if (
          CheckedExceptionRules.inherits(type, exception.type, checker) &&
          earlier.every(
            (parent: ts.Type): boolean => !CheckedExceptionRules.inherits(type, parent, checker),
          )
        )
          matching.push({ ...exception, type })
      }
      findings.caught.set(symbol, matching)
      uncovered.push(
        ...CheckedExceptionRules.effects(branch.body, checker, root, findings),
      )
      findings.caught.delete(symbol)
      earlier.push(branch.type)
    }
    return CheckedExceptionRules.uniqueTypes(uncovered, checker)
  }

  private static uncoveredExceptions(
    clause: ts.CatchClause,
    attempted: readonly ExceptionType[],
    branches: readonly CatchBranch[],
    checker: ts.TypeChecker,
    findings: Findings,
  ): ExceptionType[] {
    const uncovered: ExceptionType[] = []
    for (const exception of attempted) {
      const branch: Option<CatchBranch> = Option.fromUndefined(
        branches.find((candidate: CatchBranch): boolean =>
          CheckedExceptionRules.inherits(exception.type, candidate.type, checker),
        ),
      )
      if (branch.isNone()) {
        findings.entries.push({
          position: clause.getStart(),
          message:
            '分派链未覆盖 try 调用声明的异常类型 ' + checker.typeToString(exception.type) + '.',
        })
        uncovered.push(exception)
      }
    }
    return uncovered
  }

  private static checkBranchOrder(
    branches: readonly CatchBranch[],
    checker: ts.TypeChecker,
    findings: Findings,
  ): void {
    for (const [index, current] of branches.entries()) {
      for (const earlier of branches.slice(0, index)) {
        if (CheckedExceptionRules.inherits(current.type, earlier.type, checker))
          findings.entries.push({
            position: current.body.getStart(),
            message: '异常分支必须按具体派生类型到父类型排列。',
          })
      }
    }
  }

  private static dispatch(
    clause: ts.CatchClause,
    binding: Option<ts.VariableDeclaration>,
    checker: ts.TypeChecker,
    root: ts.Type,
  ): Option<CatchDispatch> {
    if (
      binding.isNone() ||
      !ts.isIdentifier(binding.value.name) ||
      clause.block.statements.length !== 1
    )
      return Option.None()
    const first = clause.block.statements[0]
    assert(first)
    if (
      ts.isThrowStatement(first) &&
      ts.isIdentifier(first.expression) &&
      first.expression.text === binding.value.name.text
    )
      return Option.Some({ branches: [], passthrough: true })
    if (!ts.isIfStatement(first)) return Option.None()
    const branches: CatchBranch[] = []
    let current: ts.IfStatement = first
    for (;;) {
      const type: Option<ts.Type> = CheckedExceptionRules.branchType(
        current.expression,
        binding,
        checker,
        root,
      )
      if (type.isNone()) return Option.None()
      branches.push({ type: type.value, body: current.thenStatement })
      const otherwise: Option<ts.Statement> = Option.fromUndefined(current.elseStatement)
      if (otherwise.isNone()) return Option.None()
      if (ts.isIfStatement(otherwise.value)) {
        current = otherwise.value
        continue
      }
      if (!ts.isBlock(otherwise.value) || otherwise.value.statements.length !== 1)
        return Option.None()
      const rethrow = otherwise.value.statements[0]
      assert(rethrow)
      if (
        !ts.isThrowStatement(rethrow) ||
        !ts.isIdentifier(rethrow.expression) ||
        rethrow.expression.text !== binding.value.name.text
      )
        return Option.None()
      return Option.Some({ branches, passthrough: false })
    }
  }

  private static branchType(
    expression: ts.Expression,
    binding: Option<ts.VariableDeclaration>,
    checker: ts.TypeChecker,
    root: ts.Type,
  ): Option<ts.Type> {
    if (
      binding.isNone() ||
      !ts.isIdentifier(binding.value.name) ||
      !ts.isBinaryExpression(expression) ||
      expression.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword ||
      !ts.isIdentifier(expression.left) ||
      expression.left.text !== binding.value.name.text
    )
      return Option.None()
    const signatures: readonly ts.Signature[] = checker
      .getTypeAtLocation(expression.right)
      .getConstructSignatures()
    const signature: Option<ts.Signature> = Option.fromUndefined(signatures[0])
    if (signature.isNone()) return Option.None()
    const type: ts.Type = checker.getReturnTypeOfSignature(signature.value)
    return CheckedExceptionRules.inherits(type, root, checker)
      ? Option.Some(type)
      : Option.None()
  }

  private static expressionTypes(
    expression: ts.Expression,
    checker: ts.TypeChecker,
    root: ts.Type,
  ): readonly ExceptionType[] {
    const type: ts.Type = checker.getTypeAtLocation(expression)
    const members: readonly ts.Type[] = type.isUnion() ? type.types : [type]
    return members
      .filter((member: ts.Type): boolean => CheckedExceptionRules.inherits(member, root, checker))
      .map(
        (member: ts.Type): ExceptionType => ({
          type: member,
          node: expression,
          rethrowBinding: false,
        }),
      )
  }

  private static uniqueTypes(
    exceptions: readonly ExceptionType[],
    checker: ts.TypeChecker,
  ): readonly ExceptionType[] {
    const unique: ExceptionType[] = []
    for (const exception of exceptions) {
      if (
        !unique.some(
          (candidate: ExceptionType): boolean =>
            ((!ts.isIdentifier(exception.node) && !ts.isIdentifier(candidate.node)) ||
              (ts.isIdentifier(exception.node) &&
                ts.isIdentifier(candidate.node) &&
                checker.getSymbolAtLocation(exception.node) ===
                  checker.getSymbolAtLocation(candidate.node))) &&
            CheckedExceptionRules.inherits(exception.type, candidate.type, checker) &&
            CheckedExceptionRules.inherits(candidate.type, exception.type, checker),
        )
      )
        unique.push(exception)
    }
    return unique
  }

  private static inherits(type: ts.Type, parent: ts.Type, checker: ts.TypeChecker): boolean {
    const parentSymbol: Option<ts.Symbol> = Option.fromUndefined(parent.getSymbol())
    const pending: ts.Type[] = [type]
    const visited: Set<ts.Symbol> = new Set()
    while (pending.length > 0) {
      const current = pending.pop()
      assert(current)
      const symbol: Option<ts.Symbol> = Option.fromUndefined(current.getSymbol())
      if (symbol.isNone() || visited.has(symbol.value)) continue
      if (
        parentSymbol.isSome() &&
        symbol.value === parentSymbol.value &&
        checker.isTypeAssignableTo(current, parent)
      )
        return true
      visited.add(symbol.value)
      const bases: Option<readonly ts.BaseType[]> = Option.fromUndefined(
        checker.getDeclaredTypeOfSymbol(symbol.value).getBaseTypes(),
      )
      if (bases.isSome()) pending.push(...bases.value)
    }
    return false
  }
}
