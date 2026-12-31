import ts from 'typescript'
import { CallTargets, type Bindings, type CallTarget } from '../analysis/CallTargets.js'
import type { FlowConditions } from '../analysis/FlowConditions.js'
import assert from 'node:assert/strict'
import { Option } from '../runtime/Boxed.js'
import { TypeInformation } from '../analysis/TypeInformation.js'
import { Expression } from '../analysis/Expression.js'

interface ExceptionType {
  readonly type: ts.Type
  readonly node: ts.Node
  readonly rethrowBinding: boolean
}

interface ExceptionRoots {
  readonly checked: Option<ts.Type>
  readonly unchecked: Option<ts.Type>
}

interface OptionTap {
  readonly payload: ts.Expression
  readonly callback: ts.Expression
}
interface CatchBranch {
  readonly type: ts.Type
  readonly body: ts.Statement
}

interface CatchDispatch {
  readonly branches: readonly CatchBranch[]
  readonly passthrough: boolean
}

interface FindingList extends Array<Finding> {}
interface Finding {
  readonly position: number
  readonly message: string
}

interface NameSet extends Set<string> {}
interface Findings {
  readonly test: Option<NonNullable<CallTarget['test']>>
  readonly targets: CallTargets
  readonly bindings: Bindings
  readonly active: Set<ts.Node>
  readonly cache: WeakMap<ts.Node, readonly ExceptionType[]>
  readonly entries: Finding[]
  readonly redundant: Finding[]
  readonly caught: Map<ts.Symbol, readonly ExceptionType[]>
  readonly roots: ExceptionRoots
}

export class CheckedExceptionRules {
  private readonly roots: ExceptionRoots
  private readonly checker: ts.TypeChecker
  private readonly targets: CallTargets
  private readonly cache: WeakMap<ts.Node, readonly ExceptionType[]> = new WeakMap<
    ts.Node,
    readonly ExceptionType[]
  >()
  private readonly results: WeakMap<ts.SourceFile, Findings> = new WeakMap<
    ts.SourceFile,
    Findings
  >()

  public constructor(program: ts.Program) {
    this.roots = {
      checked: TypeInformation.exceptionType(program),
      unchecked: TypeInformation.uncheckedExceptionType(program),
    }
    this.checker = program.getTypeChecker()
    this.targets = new CallTargets(program)
  }

  public check(source: ts.SourceFile): Findings {
    const previous: Option<Findings> = Expression.weakLookup(this.results, source)
    if (previous.isSome()) return previous.value
    const checker: ts.TypeChecker = this.checker
    const findings: Findings = {
      test: Option.None(),
      entries: [],
      redundant: [],
      caught: new Map(),
      targets: this.targets,
      bindings: new Map(),
      active: new Set(),
      cache: this.cache,
      roots: this.roots,
    }
    this.results.set(source, findings)
    if (this.roots.checked.isNone() && this.roots.unchecked.isNone()) return findings
    const roots: ExceptionRoots = this.roots
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) {
        switch (node.kind) {
          case ts.SyntaxKind.FunctionDeclaration:
          case ts.SyntaxKind.MethodDeclaration:
          case ts.SyntaxKind.Constructor:
          case ts.SyntaxKind.GetAccessor:
          case ts.SyntaxKind.SetAccessor:
          case ts.SyntaxKind.FunctionExpression:
          case ts.SyntaxKind.ArrowFunction:
            if (Option.fromUndefined(node.body).isSome())
              CheckedExceptionRules.checkFunction(node, checker, roots, findings)
            else
              CheckedExceptionRules.throwsTypes(node, checker, roots, findings.entries)
            break
          case ts.SyntaxKind.MethodSignature:
            CheckedExceptionRules.throwsTypes(node, checker, roots, findings.entries)
            break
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
    for (const effect of CheckedExceptionRules.effects(source, checker, roots, findings)) {
      if (!effect.rethrowBinding && CheckedExceptionRules.isChecked(effect.type, checker, roots))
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
    roots: ExceptionRoots,
    findings: Findings,
  ): void {
    const actual: readonly ExceptionType[] = CheckedExceptionRules.functionEffects(
      declaration,
      checker,
      roots,
      findings,
    )
    if (ts.isMethodDeclaration(declaration) && ts.isObjectLiteralExpression(declaration.parent)) {
      CheckedExceptionRules.checkInterfaceContract(declaration, actual, checker, roots, findings)
      return
    }
    if (
      !ts.isMethodDeclaration(declaration) &&
      !ts.isConstructorDeclaration(declaration) &&
      !ts.isGetAccessorDeclaration(declaration) &&
      !ts.isSetAccessorDeclaration(declaration)
    )
      return
    if (!ts.isClassLike(declaration.parent)) return
    const declared: readonly ExceptionType[] = CheckedExceptionRules.throwsTypes(
      declaration,
      checker,
      roots,
      findings.entries,
    )
    if (declared.length === 0 && !ts.isMethodDeclaration(declaration)) return
    if (declared.length !== 0 && ts.isMethodDeclaration(declaration))
      CheckedExceptionRules.checkOverride(declaration, declared, checker, roots, findings)
    const escaping: readonly ExceptionType[] = actual.filter(
      (exception: ExceptionType): boolean => !exception.rethrowBinding,
    )
    for (const [index, candidate] of declared.entries()) {
      const covered: boolean = declared.some(
        (other: ExceptionType, otherIndex: number): boolean =>
          index !== otherIndex &&
          CheckedExceptionRules.inherits(candidate.type, other.type, checker) &&
          (otherIndex < index ||
            !CheckedExceptionRules.inherits(other.type, candidate.type, checker)),
      )
      if (
        covered ||
        !escaping.some((item: ExceptionType): boolean =>
          CheckedExceptionRules.inherits(item.type, candidate.type, checker),
        )
      )
        findings.redundant.push({
          position: candidate.node.getStart(),
          message: '多余的 @throws 声明 ' + checker.typeToString(candidate.type) + '。',
        })
    }
    const reported: Set<ts.Symbol> = new Set()
    for (const exception of escaping) {
      if (!CheckedExceptionRules.isChecked(exception.type, checker, roots)) continue
      const symbol: Option<ts.Symbol> = Expression.typeSymbol(exception.type)
      assert(symbol.isSome())
      if (
        escaping.some(
          (other: ExceptionType): boolean =>
            Expression.typeSymbol(other.type).mapOr(
              true,
              (otherSymbol: ts.Symbol): boolean => otherSymbol !== symbol.value,
            ) && CheckedExceptionRules.inherits(exception.type, other.type, checker),
        )
      )
        continue
      if (
        !declared.some((candidate: ExceptionType): boolean =>
          CheckedExceptionRules.inherits(exception.type, candidate.type, checker),
        ) &&
        !reported.has(symbol.value)
      ) {
        reported.add(symbol.value)
        findings.entries.push({
          position: declaration.getStart(),
          message: '缺少覆盖 ' + checker.typeToString(exception.type) + ' 的 @throws 声明。',
        })
      }
    }
  }

  private static checkOverride(
    method: ts.MethodDeclaration,
    declared: readonly ExceptionType[],
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
    findings: Findings,
  ): void {
    if (!ts.isClassLike(method.parent) || ts.isPrivateIdentifier(method.name)) return
    const name: Option<string> = Expression.symbol(method.name, checker).map(
      (symbol: ts.Symbol): string => symbol.name,
    )
    if (name.isNone() || name.value === '') return
    const statics: boolean = (ts.getCombinedModifierFlags(method) & ts.ModifierFlags.Static) !== 0
    for (const heritage of CheckedExceptionRules.heritageTypes(method.parent, statics, checker)) {
      const allowed: Option<readonly ExceptionType[]> = CheckedExceptionRules.memberContract(
        heritage,
        name.value,
        checker,
        roots,
      )
      if (allowed.isNone()) continue
      CheckedExceptionRules.reportWidening(
        declared,
        allowed.value,
        name.value,
        checker,
        findings,
      )
    }
  }

  private static checkInterfaceContract(
    method: ts.MethodDeclaration,
    actual: readonly ExceptionType[],
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
    findings: Findings,
  ): void {
    const name: Option<string> = Expression.symbol(method.name, checker).map(
      (symbol: ts.Symbol): string => symbol.name,
    )
    if (name.isNone() || name.value === '') return
    if (!ts.isObjectLiteralExpression(method.parent)) return
    const context: Option<ts.Type> = Option.fromUndefined(
      checker.getContextualType(method.parent),
    )
    if (context.isNone()) return
    const allowed: Option<readonly ExceptionType[]> = CheckedExceptionRules.memberContract(
      context.value,
      name.value,
      checker,
      roots,
    )
    if (allowed.isNone()) return
    const escaping: ExceptionType[] = []
    for (const exception of actual) {
      if (exception.rethrowBinding) continue
      if (!CheckedExceptionRules.isChecked(exception.type, checker, roots)) continue
      escaping.push({ ...exception, node: method.name })
    }
    CheckedExceptionRules.reportWidening(escaping, allowed.value, name.value, checker, findings)
  }

  private static heritageTypes(
    owner: ts.ClassLikeDeclaration,
    statics: boolean,
    checker: ts.TypeChecker,
  ): readonly ts.Type[] {
    const types: ts.Type[] = []
    for (const clause of Option.fromUndefined<readonly ts.HeritageClause[]>(
      owner.heritageClauses,
    ).getOr([])) {
      if (statics && clause.token !== ts.SyntaxKind.ExtendsKeyword) continue
      for (const heritage of clause.types)
        types.push(
          checker.getTypeAtLocation(
            statics && clause.token === ts.SyntaxKind.ExtendsKeyword
              ? heritage.expression
              : heritage,
          ),
        )
    }
    return types
  }

  private static memberContract(
    owner: ts.Type,
    name: string,
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
  ): Option<readonly ExceptionType[]> {
    const published: Option<readonly ExceptionType[]> = CheckedExceptionRules.signatureContract(
      owner,
      name,
      checker,
      roots,
    )
    if (published.isSome()) return published
    for (const declaration of CheckedExceptionRules.memberDeclarations(owner, name))
      if (ts.isMethodDeclaration(declaration))
        return Option.Some(
          CheckedExceptionRules.checkedOnly(
            CheckedExceptionRules.throwsTypes(declaration, checker, roots),
            checker,
            roots,
          ),
        )
    return Option.None()
  }

  private static memberDeclarations(owner: ts.Type, name: string): readonly ts.Declaration[] {
    return Expression.property(owner, name).flatMap(Expression.declarations).getOr([])
  }

  private static reportWidening(
    declared: readonly ExceptionType[],
    allowed: readonly ExceptionType[],
    name: string,
    checker: ts.TypeChecker,
    findings: Findings,
  ): void {
    for (const item of declared)
      if (
        CheckedExceptionRules.isChecked(item.type, checker, findings.roots) &&
        !allowed.some((parentType: ExceptionType): boolean =>
          CheckedExceptionRules.inherits(item.type, parentType.type, checker),
        )
      )
        findings.entries.push({
          position: item.node.getStart(),
          message:
            '重写方法 ' +
            name +
            ' 不能新增基类或接口未声明的受检异常 ' +
            checker.typeToString(item.type) +
            '。',
        })
  }

  public static usedNames(source: ts.SourceFile): ReadonlySet<string> {
    const names: NameSet = new Set()
    const visit = (node: ts.Node): void => {
      for (const tag of ts.getJSDocTags(node)) {
        if (!ts.isJSDocThrowsTag(tag)) continue
        const expression: Option<ts.JSDocTypeExpression> = Option.fromUndefined(tag.typeExpression)
        if (expression.isNone()) continue
        CheckedExceptionRules.collectNames(expression.value.type, names)
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    return names
  }

  public static unused(diagnostic: ts.Diagnostic): boolean {
    if (
      diagnostic.code !== 6133 &&
      diagnostic.code !== 6192 &&
      diagnostic.code !== 6196 &&
      diagnostic.code !== 6198
    )
      return false
    const file: Option<ts.SourceFile> = Option.fromUndefined(diagnostic.file)
    const start: Option<number> = Option.fromUndefined(diagnostic.start)
    if (file.isNone() || start.isNone()) return false
    const names: ReadonlySet<string> = CheckedExceptionRules.usedNames(file.value)
    if (names.size === 0) return false
    if (diagnostic.code === 6192) {
      const declaration: Option<ts.ImportDeclaration> = CheckedExceptionRules.importAt(
        file.value,
        start.value,
      )
      return (
        declaration.isSome() &&
        CheckedExceptionRules.importNames(declaration.value).every((name: string): boolean =>
          names.has(name),
        )
      )
    }
    const text: string = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')
    if (!text.startsWith("'")) return false
    const end: number = text.indexOf("'", 1)
    return end > 1 && names.has(text.slice(1, end))
  }

  private static collectNames(node: ts.Node, names: NameSet): void {
    if (ts.isIdentifier(node)) names.add(node.text)
    ts.forEachChild(node, (child: ts.Node): void => {
      CheckedExceptionRules.collectNames(child, names)
    })
  }

  private static importAt(file: ts.SourceFile, start: number): Option<ts.ImportDeclaration> {
    let found: Option<ts.ImportDeclaration> = Option.None()
    const visit = (node: ts.Node): void => {
      if (found.isSome()) return
      if (ts.isImportDeclaration(node) && node.getStart(file) === start) found = Option.Some(node)
      else ts.forEachChild(node, visit)
    }
    visit(file)
    return found
  }

  private static hasImportType(node: ts.Node): boolean {
    if (ts.isImportTypeNode(node)) return true
    let found: boolean = false
    ts.forEachChild(node, (child: ts.Node): void => {
      if (!found) found = CheckedExceptionRules.hasImportType(child)
    })
    return found
  }

  private static importNames(declaration: ts.ImportDeclaration): readonly string[] {
    const clause: Option<ts.ImportClause> = Option.fromUndefined(declaration.importClause)
    if (clause.isNone()) return []
    const names: string[] = []
    const local: Option<ts.Identifier> = Option.fromUndefined(clause.value.name)
    if (local.isSome()) names.push(local.value.text)
    const bindings: Option<ts.NamedImportBindings> = Option.fromUndefined(clause.value.namedBindings)
    if (bindings.isNone()) return names
    if (ts.isNamespaceImport(bindings.value)) names.push(bindings.value.name.text)
    else for (const specifier of bindings.value.elements) names.push(specifier.name.text)
    return names
  }

  /** @fallback A method without JSDoc @throws declares no exceptions. */
  private static throwsTypes(
    declaration: ts.Node,
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
    errors: FindingList = [],
  ): readonly ExceptionType[] {
    if (
      !ts.isMethodDeclaration(declaration) &&
      !ts.isMethodSignature(declaration) &&
      !ts.isConstructorDeclaration(declaration) &&
      !ts.isGetAccessorDeclaration(declaration) &&
      !ts.isSetAccessorDeclaration(declaration)
    )
      return []
    const declared: ExceptionType[] = []
    for (const tag of ts.getJSDocTags(declaration)) {
      if (tag.tagName.text !== 'throws') continue
      const expression: Option<ts.JSDocTypeExpression> = ts.isJSDocThrowsTag(tag)
        ? Option.fromUndefined(tag.typeExpression)
        : Option.None()
      if (expression.isNone()) {
        errors.push({ position: tag.getStart(), message: '@throws 必须声明异常类。' })
        continue
      }
      const typeNode: ts.TypeNode = expression.value.type
      if (CheckedExceptionRules.hasImportType(typeNode)) {
        errors.push({
          position: typeNode.getStart(),
          message: 'JSDoc @throws 必须引用当前文件已导入或声明的异常类。',
        })
        continue
      }
      const type: ts.Type = checker.getTypeFromTypeNode(typeNode)
      if (
        !type.isClass() ||
        (!CheckedExceptionRules.isChecked(type, checker, roots) &&
          !CheckedExceptionRules.isUnchecked(type, checker, roots))
      ) {
        errors.push({
          position: typeNode.getStart(),
          message: '@throws 的异常类必须继承 CheckedException 或 UncheckedException。',
        })
        continue
      }
      declared.push({ type, node: typeNode, rethrowBinding: false })
    }
    return declared
  }

  private static effects(
    body: ts.Node,
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
    findings: Findings,
    argument: Option<ts.Expression> = Option.None(),
  ): readonly ExceptionType[] {
    const effects: ExceptionType[] = []
    const flow: FlowConditions = findings.targets.conditions
    const evaluate = (condition: ts.Expression): Option<boolean> => {
      const choice: Option<boolean> = findings.test.flatMap(
        (test: NonNullable<CallTarget['test']>): Option<boolean> => test(condition),
      )
      return choice.isSome() ? choice : Option.fromUndefined(flow.evaluate(condition))
    }
    const exits = (node: ts.Statement): boolean => {
      const end: Option<ts.Statement> = ts.isBlock(node)
        ? Expression.last(node.statements)
        : Option.Some(node)
      return (
        end.isSome() &&
        (ts.isReturnStatement(end.value) ||
          ts.isThrowStatement(end.value) ||
          ts.isBreakStatement(end.value) ||
          ts.isContinueStatement(end.value))
      )
    }
    const sequence = (block: ts.Block, start: number): void => {
      for (let i: number = start; i < block.statements.length; i += 1) {
        const part: Option<ts.Statement> = Expression.item(block.statements, i)
        if (part.isNone()) continue
        collect(part.value)
        if (exits(part.value)) return
        if (!ts.isIfStatement(part.value)) continue
        const yes: boolean = exits(part.value.thenStatement)
        const alternative: Option<ts.Statement> = Option.fromUndefined(part.value.elseStatement)
        const no: boolean = alternative.isSome() && exits(alternative.value)
        const truth: Option<boolean> = evaluate(part.value.expression)
        if (
          (yes && no) ||
          (truth.mapOr(false, (flag: boolean): boolean => flag) && yes) ||
          (truth.mapOr(false, (flag: boolean): boolean => !flag) && no)
        )
          return
        if (yes || no) {
          flow.when(part.value.expression, !yes, (): void => sequence(block, i + 1))
          return
        }
      }
    }
    const collect = (node: ts.Node): void => {
      if (ts.isClassLike(node)) {
        for (const clause of Option.fromUndefined<readonly ts.HeritageClause[]>(
          node.heritageClauses,
        ).getOr([]))
          if (clause.token === ts.SyntaxKind.ExtendsKeyword)
            for (const base of clause.types) collect(base.expression)
        for (const member of node.members) {
          const name: Option<ts.PropertyName> = Option.fromUndefined(member.name)
          if (name.isSome() && ts.isComputedPropertyName(name.value)) collect(name.value.expression)
          if (ts.isClassStaticBlockDeclaration(member)) collect(member.body)
          if (ts.isPropertyDeclaration(member) && CheckedExceptionRules.isStatic(member)) {
            const initial: Option<ts.Expression> = Option.fromUndefined(member.initializer)
            if (initial.isSome()) collect(initial.value)
          }
        }
        return
      }
      if (ts.isFunctionLike(node) || ts.isTypeNode(node)) return
      if (ts.isBlock(node)) {
        sequence(node, 0)
        return
      }
      if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) {
        const condition: ts.Expression = ts.isIfStatement(node) ? node.expression : node.condition
        const truth: Option<boolean> = evaluate(condition)
        collect(condition)
        const yes: ts.Node = ts.isIfStatement(node) ? node.thenStatement : node.whenTrue
        const no: Option<ts.Node> = ts.isIfStatement(node)
          ? Option.fromUndefined(node.elseStatement)
          : Option.Some(node.whenFalse)
        if (!truth.mapOr(false, (flag: boolean): boolean => !flag))
          flow.when(condition, true, (): void => collect(yes))
        if (!truth.mapOr(false, (flag: boolean): boolean => flag) && no.isSome())
          flow.when(condition, false, (): void => collect(no.value))
        return
      }
      if (
        ts.isBinaryExpression(node) &&
        (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
          node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
      ) {
        const truth: Option<boolean> = evaluate(node.left)
        const required: boolean = node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
        collect(node.left)
        if (truth.isNone() || truth.value === required)
          flow.when(node.left, required, (): void => collect(node.right))
        return
      }
      if (ts.isTryStatement(node)) {
        const attempted: readonly ExceptionType[] = CheckedExceptionRules.effects(
          node.tryBlock,
          checker,
          roots,
          findings,
        )
        const caught: Option<ts.CatchClause> = Option.fromUndefined(node.catchClause)
        effects.push(
          ...(caught.isSome()
            ? CheckedExceptionRules.catchEffects(caught.value, attempted, checker, roots, findings)
            : attempted),
        )
        const finalizer: Option<ts.Block> = Option.fromUndefined(node.finallyBlock)
        if (finalizer.isSome())
          effects.push(...CheckedExceptionRules.effects(finalizer.value, checker, roots, findings))
        return
      }
      if (ts.isThrowStatement(node))
        effects.push(
          ...CheckedExceptionRules.throwEffects(node.expression, checker, roots, findings),
        )
      if (
        ts.isBindingElement(node) &&
        ts.isObjectBindingPattern(node.parent) &&
        Option.fromUndefined(node.dotDotDotToken).isNone()
      ) {
        const name: ts.Node = Option.fromUndefined<ts.Node>(node.propertyName).getOr(node.name)
        if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) {
          const property: Option<ts.Symbol> = Expression.property(
            checker.getTypeAtLocation(node.parent),
            name.text,
          )
          for (const declaration of findings.targets.signatures.declarations(property)) {
            if (!ts.isGetAccessorDeclaration(declaration)) continue
            const target: CallTarget = { declaration, bindings: findings.bindings }
            for (const effect of CheckedExceptionRules.invoke(target, [], checker, roots, findings))
              effects.push({ ...effect, node })
          }
        }
      }
      if (
        ts.isBindingElement(node) &&
        Option.fromUndefined(node.initializer).isSome() &&
        !findings.targets.usesDefault(node, findings.bindings, argument)
      ) {
        collect(node.name)
        return
      }
      if (
        ts.isCallExpression(node) ||
        ts.isNewExpression(node) ||
        ts.isTaggedTemplateExpression(node) ||
        ts.isJsxOpeningLikeElement(node) ||
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)
      ) {
        for (const effect of CheckedExceptionRules.callEffects(node, checker, roots, findings))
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
    roots: ExceptionRoots,
    findings: Findings,
  ): readonly ExceptionType[] {
    const symbol: Option<ts.Symbol> = ts.isIdentifier(expression)
      ? Expression.symbol(expression, checker)
      : Option.None()
    if (symbol.isSome()) {
      const caught: Option<readonly ExceptionType[]> = Expression.lookup(
        findings.caught,
        symbol.value,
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
      roots,
    )
    if (
      thrown.length === 0 &&
      symbol.isSome() &&
      Expression.declarations(symbol.value).mapOr(
        false,
        (declarations: readonly ts.Declaration[]): boolean =>
          declarations.some(
            (declaration: ts.Declaration): boolean =>
              ts.isVariableDeclaration(declaration) && ts.isCatchClause(declaration.parent),
          ),
      )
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
        if (CheckedExceptionRules.inherits(exception.type, member, checker)) effects.push(exception)
        else if (CheckedExceptionRules.inherits(member, exception.type, checker))
          effects.push({ ...exception, type: member })
      }
    }
    return effects
  }

  private static isStatic(field: ts.PropertyDeclaration): boolean {
    return (ts.getCombinedModifierFlags(field) & ts.ModifierFlags.Static) !== 0
  }

  /** @fallback An omitted argument evaluates its default. */
  private static functionEffects(
    declaration: ts.FunctionLikeDeclaration,
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
    findings: Findings,
    args: Option<readonly ts.Expression[]> = Option.None(),
  ): readonly ExceptionType[] {
    const effects: ExceptionType[] = []
    for (const [index, parameter] of declaration.parameters
      .filter(
        (item: ts.ParameterDeclaration): boolean =>
          !ts.isIdentifier(item.name) || item.name.text !== 'this',
      )
      .entries()) {
      const argument: Option<ts.Expression> = args.flatMap(
        (items: readonly ts.Expression[]): Option<ts.Expression> => Expression.item(items, index),
      )
      if (!ts.isIdentifier(parameter.name))
        effects.push(
          ...CheckedExceptionRules.effects(
            parameter.name,
            checker,
            roots,
            findings,
            argument.isSome() ? argument : Option.fromUndefined(parameter.initializer),
          ),
        )
      const initial: Option<ts.Expression> = Option.fromUndefined(parameter.initializer)
      if (initial.isSome() && findings.targets.mayBeUndefined(argument, findings.bindings))
        effects.push(...CheckedExceptionRules.effects(initial.value, checker, roots, findings))
    }
    if (ts.isConstructorDeclaration(declaration))
      effects.push(
        ...CheckedExceptionRules.initializers(declaration.parent, checker, roots, findings),
      )
    const body: Option<ts.ConciseBody> = Option.fromUndefined(declaration.body)
    if (body.isSome())
      effects.push(...CheckedExceptionRules.effects(body.value, checker, roots, findings))
    return effects.filter((effect: ExceptionType): boolean => !effect.rethrowBinding)
  }

  private static invoke(
    target: CallTarget,
    args: readonly ts.Expression[],
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
    findings: Findings,
    site: Option<ts.Node> = Option.None(),
  ): readonly ExceptionType[] {
    const { declaration }: CallTarget = target
    const published: boolean =
      (ts.isMethodDeclaration(declaration) ||
        ts.isConstructorDeclaration(declaration) ||
        ts.isGetAccessorDeclaration(declaration) ||
        ts.isSetAccessorDeclaration(declaration)) &&
      ts.isClassLike(declaration.parent)
    const declared: readonly ExceptionType[] = published
      ? CheckedExceptionRules.checkedOnly(
          CheckedExceptionRules.throwsTypes(declaration, checker, roots),
          checker,
          roots,
        )
      : []
    if (findings.active.has(declaration)) return declared
    const bound: Option<readonly ts.Expression[]> = Option.fromUndefined(target.bound)
    const supplied: readonly ts.Expression[] = bound.isSome() ? [...bound.value, ...args] : args
    const bindings: Bindings = findings.targets.bind(target, supplied, findings.bindings)
    // A method publishes its declared exceptions. Callback parameters add effects at each invocation.
    if (
      published &&
      bindings.size === 0 &&
      (declared.length !== 0 || ts.isMethodDeclaration(declaration))
    )
      return declared
    const invocationSite: Option<ts.Node> = site
    const closure: boolean =
      invocationSite.isSome() &&
      (ts.isArrowFunction(declaration) ||
        ts.isFunctionExpression(declaration) ||
        (ts.isFunctionDeclaration(declaration) && !ts.isSourceFile(declaration.parent)))
    const cacheable: boolean =
      !closure &&
      supplied.length === 0 &&
      bindings.size === 0 &&
      findings.active.size === 0 &&
      !declaration.parameters.some((parameter: ts.ParameterDeclaration): boolean =>
        Option.fromUndefined(parameter.initializer).isSome(),
      )
    const previous: Option<readonly ExceptionType[]> = cacheable
      ? Expression.weakLookup(findings.cache, declaration)
      : Option.None()
    if (previous.isSome()) return previous.value

    findings.active.add(declaration)
    // Validate each body in its own file. Inference at other call sites only consumes escaping types.
    const { test }: CallTarget = target
    const context: Findings = {
      ...findings,
      bindings,
      test: Option.fromUndefined(test),
      entries: [],
      caught: new Map(findings.caught),
    }
    const evaluate = (): readonly ExceptionType[] =>
      findings.targets.conditions.withArguments(
        declaration,
        supplied,
        (): readonly ExceptionType[] =>
          CheckedExceptionRules.functionEffects(
            declaration,
            checker,
            roots,
            context,
            Option.Some(supplied),
          ),
      )
    const actual: readonly ExceptionType[] =
      closure && invocationSite.isSome()
        ? findings.targets.atInvocation(declaration, invocationSite.value, evaluate)
        : evaluate()
    findings.active.delete(declaration)
    if (cacheable) findings.cache.set(declaration, actual)
    return [
      ...declared,
      ...actual.filter(
        (effect: ExceptionType): boolean =>
          !declared.some((item: ExceptionType): boolean =>
            CheckedExceptionRules.inherits(effect.type, item.type, checker),
          ),
      ),
    ]
  }

  private static initializers(
    owner: ts.ClassLikeDeclaration,
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
    findings: Findings,
  ): readonly ExceptionType[] {
    const effects: ExceptionType[] = []
    for (const member of owner.members)
      if (ts.isPropertyDeclaration(member) && !CheckedExceptionRules.isStatic(member)) {
        const initial: Option<ts.Expression> = Option.fromUndefined(member.initializer)
        if (initial.isSome())
          effects.push(...CheckedExceptionRules.effects(initial.value, checker, roots, findings))
      }
    return effects
  }

  private static construction(
    owner: ts.ClassLikeDeclaration,
    args: readonly ts.Expression[],
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
    findings: Findings,
  ): readonly ExceptionType[] {
    if (findings.active.has(owner)) return []
    findings.active.add(owner)
    const effects: ExceptionType[] = []
    const constructor: Option<ts.ConstructorDeclaration> = Option.fromUndefined(
      owner.members
        .filter(ts.isConstructorDeclaration)
        .find((member: ts.ConstructorDeclaration): boolean =>
          Option.fromUndefined(member.body).isSome(),
        ),
    )
    if (constructor.isSome()) {
      const target: CallTarget = { declaration: constructor.value, bindings: findings.bindings }
      effects.push(...CheckedExceptionRules.invoke(target, args, checker, roots, findings))
    } else {
      effects.push(...CheckedExceptionRules.initializers(owner, checker, roots, findings))
      const base: Option<ts.ExpressionWithTypeArguments> =
        CheckedExceptionRules.extendsType(owner)
      const parent: Option<ts.Declaration> = base.flatMap(
        (heritage: ts.ExpressionWithTypeArguments): Option<ts.Declaration> =>
          Expression.typeSymbol(checker.getTypeAtLocation(heritage.expression)).flatMap(
            (symbol: ts.Symbol): Option<ts.Declaration> =>
              Option.fromUndefined(symbol.valueDeclaration),
          ),
      )
      if (parent.isSome() && ts.isClassLike(parent.value))
        effects.push(
          ...CheckedExceptionRules.construction(parent.value, args, checker, roots, findings),
        )
    }
    findings.active.delete(owner)
    return effects
  }

  /** @fallback A constructor without parentheses receives no arguments. */
  private static callEffects(
    node: ts.Node,
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
    findings: Findings,
  ): readonly ExceptionType[] {
    const { targets, bindings }: Findings = findings
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const accessors: ts.AccessorDeclaration[] = targets.signatures
        .members(node)
        .filter(ts.isAccessor)
      if (accessors.length === 0 || ts.isDeleteExpression(node.parent)) return []
      const scope: Bindings = targets.receiverBindings(node.expression, bindings)
      const parent: ts.Node = node.parent
      const assignment: boolean =
        ts.isBinaryExpression(parent) &&
        parent.left === node &&
        parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
      const update: boolean =
        (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
        (parent.operator === ts.SyntaxKind.PlusPlusToken ||
          parent.operator === ts.SyntaxKind.MinusMinusToken)
      const effects: ExceptionType[] = []
      for (const declaration of accessors) {
        if (
          ts.isGetAccessorDeclaration(declaration) &&
          !(
            ts.isBinaryExpression(parent) &&
            assignment &&
            parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
          )
        )
          effects.push(
            ...CheckedExceptionRules.invoke(
              { declaration, bindings: scope },
              [],
              checker,
              roots,
              findings,
            ),
          )
        if (ts.isSetAccessorDeclaration(declaration) && (assignment || update))
          effects.push(
            ...CheckedExceptionRules.invoke(
              { declaration, bindings: scope },
              ts.isBinaryExpression(parent) && assignment ? [parent.right] : [],
              checker,
              roots,
              findings,
            ),
          )
      }
      return effects
    }

    if (
      !ts.isCallExpression(node) &&
      !ts.isNewExpression(node) &&
      !ts.isJsxOpeningLikeElement(node) &&
      !ts.isTaggedTemplateExpression(node)
    )
      return []
    const jsx: boolean = ts.isJsxOpeningLikeElement(node)
    let callee: ts.Expression
    let args: readonly ts.Expression[]
    if (ts.isJsxOpeningLikeElement(node)) {
      if (ts.isJsxNamespacedName(node.tagName)) return []
      callee = node.tagName
      args = [node.attributes]
    } else if (ts.isTaggedTemplateExpression(node)) {
      callee = node.tag
      args = [
        node.template,
        ...(ts.isTemplateExpression(node.template)
          ? node.template.templateSpans.map(
              (span: ts.TemplateSpan): ts.Expression => span.expression,
            )
          : []),
      ]
    } else {
      callee = node.expression
      if (ts.isCallExpression(node)) args = node.arguments
      else {
        const listed: Option<ts.NodeArray<ts.Expression>> = Option.fromUndefined(node.arguments)
        args = listed.mapOr([], (items: ts.NodeArray<ts.Expression>): readonly ts.Expression[] => items)
      }
    }
    if (ts.isCallExpression(node)) {
      const signature: Option<readonly ExceptionType[]> = CheckedExceptionRules.signatureCall(
        node,
        checker,
        roots,
      )
      if (signature.isSome()) return signature.value
      const iteration: Option<readonly CallTarget[]> = targets.iteration(node, bindings)
      if (iteration.isSome())
        return iteration.value.flatMap((target: CallTarget): readonly ExceptionType[] =>
          CheckedExceptionRules.invoke(target, [], checker, roots, findings, Option.Some(node)),
        )
      if (targets.boxedFactory(node)) return []
      const tap: Option<OptionTap> = targets.optionTap(node, bindings)
      if (tap.isSome()) {
        const payload: readonly CallTarget[] = targets.resolve(tap.value.payload, bindings)
        const effects: ExceptionType[] = []
        for (const callback of targets.resolve(tap.value.callback, bindings)) {
          const parameter: Option<ts.ParameterDeclaration> = Expression.item(
            callback.declaration.parameters,
            0,
          )
          const bound: Map<ts.Declaration, readonly CallTarget[]> = new Map(callback.bindings)
          if (parameter.isSome()) bound.set(parameter.value, payload)
          effects.push(
            ...CheckedExceptionRules.invoke(
              { ...callback, bindings: bound },
              [],
              checker,
              roots,
              findings,
              Option.Some(node),
            ),
          )
        }
        return effects
      }
      const member: Option<ts.PropertyAccessExpression> = Option.fromUndefined(
        targets.functionMember(node),
      )
      if (member.isSome()) {
        if (member.value.name.text === 'bind') return []
        callee = member.value.expression
        const list: Option<ts.Expression> = Expression.item(args, 1).map(
          (arg: ts.Expression): ts.Expression => targets.signatures.value(arg),
        )
        args =
          member.value.name.text === 'apply'
            ? list.isSome() && ts.isArrayLiteralExpression(list.value)
              ? list.value.elements
              : []
            : args.slice(1)
      }
    }
    if (ts.isNewExpression(node) || callee.kind === ts.SyntaxKind.SuperKeyword || jsx) {
      const owner: Option<ts.Declaration> = Expression.typeSymbol(
        checker.getTypeAtLocation(targets.signatures.value(callee)),
      ).flatMap(
        (symbol: ts.Symbol): Option<ts.Declaration> => Option.fromUndefined(symbol.valueDeclaration),
      )
      if (owner.isSome() && ts.isClassLike(owner.value))
        return CheckedExceptionRules.construction(owner.value, args, checker, roots, findings)
      const constructed: Option<ts.ClassLikeDeclaration> = Expression.constructedClass(node, checker)
      if (constructed.isSome())
        return CheckedExceptionRules.construction(constructed.value, args, checker, roots, findings)
      const signature: Option<NonNullable<ts.Signature['declaration']>> =
        Expression.signatureDeclaration(node, checker)
      if (
        signature.isSome() &&
        (ts.isConstructSignatureDeclaration(signature.value) ||
          ts.isConstructorTypeNode(signature.value))
      ) {
        const classes: ts.ClassLikeDeclaration[] = targets.signatures
          .resolve(signature.value)
          .filter(ts.isClassLike)
        if (classes.length !== 0)
          return classes.flatMap((item: ts.ClassLikeDeclaration): readonly ExceptionType[] =>
            CheckedExceptionRules.construction(item, args, checker, roots, findings),
          )
      }
    }
    const resolved: readonly CallTarget[] = targets.resolve(callee, bindings)
    if (resolved.length !== 0 || targets.knownSelection(callee))
      return resolved.flatMap((target: CallTarget): readonly ExceptionType[] =>
        CheckedExceptionRules.invoke(target, args, checker, roots, findings, Option.Some(node)),
      )
    const implementation: Option<ts.FunctionLikeDeclaration> = Expression.signatureDeclaration(
      node,
      checker,
    ).flatMap((signature: NonNullable<ts.Signature['declaration']>): Option<ts.FunctionLikeDeclaration> =>
      targets.implementation(signature),
    )
    if (implementation.isSome())
      return CheckedExceptionRules.invoke(
        { declaration: implementation.value, bindings },
        args,
        checker,
        roots,
        findings,
        Option.Some(node),
      )

    // With only a callable parameter signature available, account for possible callback execution.
    const effects: ExceptionType[] = []
    for (const argument of args) {
      const type: Option<ts.Type> = Option.fromUndefined(checker.getContextualType(argument))
      if (type.isNone() || type.value.getNonNullableType().getCallSignatures().length === 0)
        continue
      for (const target of targets.resolve(argument, bindings))
        effects.push(...CheckedExceptionRules.invoke(target, [], checker, roots, findings))
    }
    return effects
  }

  private static catchEffects(
    clause: ts.CatchClause,
    attempted: readonly ExceptionType[],
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
    findings: Findings,
  ): readonly ExceptionType[] {
    const binding: Option<ts.VariableDeclaration> = Option.fromUndefined(clause.variableDeclaration)
    const typedBranches: readonly ts.IfStatement[] = clause.block.statements
      .filter(ts.isIfStatement)
      .filter((branch: ts.IfStatement): boolean =>
        CheckedExceptionRules.branchType(branch.expression, binding, checker, roots).isSome(),
      )
    const checkedAttempted: boolean = attempted.some((exception: ExceptionType): boolean =>
      CheckedExceptionRules.isChecked(exception.type, checker, roots),
    )
    if (!checkedAttempted && typedBranches.length === 0)
      return CheckedExceptionRules.effects(clause.block, checker, roots, findings)
    const parsed: Option<CatchDispatch> = CheckedExceptionRules.dispatch(
      clause,
      binding,
      checker,
      roots,
    )
    if (parsed.isNone()) {
      findings.entries.push({
        position: clause.getStart(),
        message: '受检异常捕获必须使用按类型分派并以直接重抛收尾的 if 链。',
      })
      return [
        ...attempted,
        ...CheckedExceptionRules.effects(clause.block, checker, roots, findings).filter(
          (effect: ExceptionType): boolean => !effect.rethrowBinding,
        ),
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
    const symbol: Option<ts.Symbol> = Expression.symbol(binding.value.name, checker)
    assert(symbol.isSome())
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
      findings.caught.set(symbol.value, matching)
      uncovered.push(...CheckedExceptionRules.effects(branch.body, checker, roots, findings))
      findings.caught.delete(symbol.value)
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
      if (!CheckedExceptionRules.isChecked(exception.type, checker, findings.roots)) continue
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
    roots: ExceptionRoots,
  ): Option<CatchDispatch> {
    if (
      binding.isNone() ||
      !ts.isIdentifier(binding.value.name) ||
      clause.block.statements.length !== 1
    )
      return Option.None()
    const first: Option<ts.Statement> = Expression.item(clause.block.statements, 0)
    assert(first.isSome())
    if (
      ts.isThrowStatement(first.value) &&
      ts.isIdentifier(first.value.expression) &&
      first.value.expression.text === binding.value.name.text
    )
      return Option.Some({ branches: [], passthrough: true })
    if (!ts.isIfStatement(first.value)) return Option.None()
    const branches: CatchBranch[] = []
    let current: ts.IfStatement = first.value
    for (;;) {
      const type: Option<ts.Type> = CheckedExceptionRules.branchType(
        current.expression,
        binding,
        checker,
        roots,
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
      const rethrow: Option<ts.Statement> = Expression.item(otherwise.value.statements, 0)
      assert(rethrow.isSome())
      if (
        !ts.isThrowStatement(rethrow.value) ||
        !ts.isIdentifier(rethrow.value.expression) ||
        rethrow.value.expression.text !== binding.value.name.text
      )
        return Option.None()
      return Option.Some({ branches, passthrough: false })
    }
  }

  private static branchType(
    expression: ts.Expression,
    binding: Option<ts.VariableDeclaration>,
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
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
    const signature: Option<ts.Signature> = Expression.item(signatures, 0)
    if (signature.isNone()) return Option.None()
    const type: ts.Type = checker.getReturnTypeOfSignature(signature.value)
    return CheckedExceptionRules.isCatchType(type, checker, roots)
      ? Option.Some(type)
      : Option.None()
  }

  private static expressionTypes(
    expression: ts.Expression,
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
  ): readonly ExceptionType[] {
    const type: ts.Type = checker.getTypeAtLocation(expression)
    const members: readonly ts.Type[] = type.isUnion() ? type.types : [type]
    return members
      .filter(
        (member: ts.Type): boolean =>
          CheckedExceptionRules.isChecked(member, checker, roots) ||
          CheckedExceptionRules.isUnchecked(member, checker, roots),
      )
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
        !unique.some((candidate: ExceptionType): boolean => {
          const sameBinding: boolean =
            (!ts.isIdentifier(exception.node) && !ts.isIdentifier(candidate.node)) ||
            (ts.isIdentifier(exception.node) &&
              ts.isIdentifier(candidate.node) &&
              CheckedExceptionRules.sameSymbol(exception.node, candidate.node, checker))
          return (
            sameBinding &&
            CheckedExceptionRules.inherits(exception.type, candidate.type, checker) &&
            CheckedExceptionRules.inherits(candidate.type, exception.type, checker)
          )
        })
      )
        unique.push(exception)
    }
    return unique
  }

  private static sameSymbol(
    left: ts.Identifier,
    right: ts.Identifier,
    checker: ts.TypeChecker,
  ): boolean {
    const first: Option<ts.Symbol> = Expression.symbol(left, checker)
    const second: Option<ts.Symbol> = Expression.symbol(right, checker)
    return (
      (first.isNone() && second.isNone()) ||
      first.mapOr(
        false,
        (symbol: ts.Symbol): boolean =>
          second.mapOr(false, (other: ts.Symbol): boolean => symbol === other),
      )
    )
  }

  private static checkedOnly(
    declared: readonly ExceptionType[],
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
  ): readonly ExceptionType[] {
    return declared.filter((item: ExceptionType): boolean =>
      CheckedExceptionRules.isChecked(item.type, checker, roots),
    )
  }

  private static isChecked(type: ts.Type, checker: ts.TypeChecker, roots: ExceptionRoots): boolean {
    return roots.checked.mapOr(false, (root: ts.Type): boolean =>
      CheckedExceptionRules.inherits(type, root, checker),
    )
  }

  private static isUnchecked(
    type: ts.Type,
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
  ): boolean {
    return roots.unchecked.mapOr(false, (root: ts.Type): boolean =>
      CheckedExceptionRules.inherits(type, root, checker),
    )
  }

  private static isCatchType(type: ts.Type, checker: ts.TypeChecker, roots: ExceptionRoots): boolean {
    return (
      CheckedExceptionRules.isChecked(type, checker, roots) ||
      CheckedExceptionRules.isUnchecked(type, checker, roots) ||
      CheckedExceptionRules.isTypeError(type)
    )
  }

  private static isTypeError(type: ts.Type): boolean {
    const symbol: Option<ts.Symbol> = Expression.typeSymbol(type)
    if (symbol.isNone() || symbol.value.name !== 'TypeError') return false
    return Expression.declarations(symbol.value).mapOr(
      false,
      (declarations: readonly ts.Declaration[]): boolean =>
        declarations.some(
          (declaration: ts.Declaration): boolean => declaration.getSourceFile().isDeclarationFile,
        ),
    )
  }

  private static inherits(type: ts.Type, parent: ts.Type, checker: ts.TypeChecker): boolean {
    const parentSymbol: Option<ts.Symbol> = Expression.typeSymbol(parent)
    const pending: ts.Type[] = [type]
    const visited: Set<ts.Symbol> = new Set()
    while (pending.length > 0) {
      const current: Option<ts.Type> = Option.fromUndefined(pending.pop())
      assert(current.isSome())
      const symbol: Option<ts.Symbol> = Expression.typeSymbol(current.value)
      if (symbol.isNone() || visited.has(symbol.value)) continue
      if (
        parentSymbol.isSome() &&
        symbol.value === parentSymbol.value &&
        checker.isTypeAssignableTo(current.value, parent)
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

  private static signatureCall(
    node: ts.CallExpression,
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
  ): Option<readonly ExceptionType[]> {
    const callee: ts.Expression = Expression.memberExpression(node.expression)
    if (!ts.isPropertyAccessExpression(callee) && !ts.isElementAccessExpression(callee))
      return Option.None()
    const name: Option<string> = ts.isPropertyAccessExpression(callee)
      ? Option.Some(callee.name.text)
      : ts.isStringLiteralLike(callee.argumentExpression)
        ? Option.Some(callee.argumentExpression.text)
        : Option.None()
    if (name.isNone()) return Option.None()
    return CheckedExceptionRules.signatureContract(
      checker.getTypeAtLocation(callee.expression),
      name.value,
      checker,
      roots,
    )
  }

  private static signatureContract(
    owner: ts.Type,
    name: string,
    checker: ts.TypeChecker,
    roots: ExceptionRoots,
  ): Option<readonly ExceptionType[]> {
    for (const declaration of CheckedExceptionRules.memberDeclarations(owner, name)) {
      if (ts.isMethodSignature(declaration) && !declaration.getSourceFile().isDeclarationFile)
        return Option.Some(
          CheckedExceptionRules.checkedOnly(
            CheckedExceptionRules.throwsTypes(declaration, checker, roots),
            checker,
            roots,
          ),
        )
      if (
        ts.isMethodDeclaration(declaration) &&
        Option.fromUndefined(declaration.body).isNone() &&
        (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Abstract) !== 0
      )
        return Option.Some(
          CheckedExceptionRules.checkedOnly(
            CheckedExceptionRules.throwsTypes(declaration, checker, roots),
            checker,
            roots,
          ),
        )
    }
    return Option.None()
  }

  private static extendsType(
    owner: ts.ClassLikeDeclaration,
  ): Option<ts.ExpressionWithTypeArguments> {
    return Option.fromUndefined(owner.heritageClauses)
      .flatMap((clauses: readonly ts.HeritageClause[]): Option<ts.HeritageClause> =>
        Option.fromUndefined(
          clauses.find(
            (item: ts.HeritageClause): boolean => item.token === ts.SyntaxKind.ExtendsKeyword,
          ),
        ),
      )
      .flatMap((clause: ts.HeritageClause): Option<ts.ExpressionWithTypeArguments> =>
        Expression.item(clause.types, 0),
      )
  }
}
