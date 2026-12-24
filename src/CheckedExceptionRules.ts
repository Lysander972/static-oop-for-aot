import { Diagnostic } from './Diagnostic.js'
import ts from 'typescript'
import assert from 'node:assert/strict'
import { Option } from '@bloodyowl/boxed'
import path from 'node:path'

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
  readonly entries: Finding[]
  readonly caught: Map<ts.Symbol, readonly ExceptionType[]>
}

export interface ExceptionRoot {
  readonly fileName: string
  readonly className: string
}

export class CheckedExceptionRules {
  private readonly root: ts.Type

  public constructor(
    private readonly program: ts.Program,
    config: ExceptionRoot,
  ) {
    const checker: ts.TypeChecker = program.getTypeChecker()
    const file = program.getSourceFile(config.fileName)
    assert(file, 'Missing exception module: ' + config.fileName)
    const declaration = file.statements
      .filter(ts.isClassDeclaration)
      .find((item: ts.ClassDeclaration): boolean => item.name?.text === config.className)
    assert(declaration?.name, 'Missing exception class: ' + config.className)
    const rootSymbol = checker.getSymbolAtLocation(declaration.name)
    assert(rootSymbol)
    this.root = checker.getDeclaredTypeOfSymbol(rootSymbol)
  }

  public check(source: ts.SourceFile): readonly Diagnostic[] {
    const { program, root } = this
    const checker: ts.TypeChecker = program.getTypeChecker()
    const findings: Findings = { entries: [], caught: new Map() }
    const visit: (node: ts.Node) => void = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) {
        CheckedExceptionRules.validateThrowsTags(node, program, checker, root, findings)
        switch (node.kind) {
          case ts.SyntaxKind.FunctionDeclaration:
          case ts.SyntaxKind.MethodDeclaration:
          case ts.SyntaxKind.Constructor:
          case ts.SyntaxKind.GetAccessor:
          case ts.SyntaxKind.SetAccessor:
          case ts.SyntaxKind.FunctionExpression:
          case ts.SyntaxKind.ArrowFunction:
            if (node.body)
              CheckedExceptionRules.checkFunction(node, program, checker, root, findings)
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
    visit(source)
    return findings.entries.map(
      ({ position, message }) =>
        new Diagnostic(source, position, 'java-style/checked-exceptions', message),
    )
  }

  private static checkFunction(
    declaration: ts.FunctionLikeDeclaration,
    program: ts.Program,
    checker: ts.TypeChecker,
    root: ts.Type,
    findings: Findings,
  ): void {
    const body = declaration.body
    assert(body)
    const declared: readonly ExceptionType[] = CheckedExceptionRules.throwsTypes(
      declaration,
      program,
      checker,
      root,
    )
    const actual: readonly ExceptionType[] = CheckedExceptionRules.effects(
      body,
      declaration,
      program,
      checker,
      root,
      findings,
    )
    const escaping: readonly ExceptionType[] = actual.filter(
      (exception: ExceptionType): boolean => !exception.rethrowBinding,
    )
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
            '缺少覆盖 ' + checker.typeToString(exception.type) + ' 的 JSDoc @throws 契约。',
        })
      }
    }
  }

  private static validateThrowsTags(
    declaration: ts.Node,
    program: ts.Program,
    checker: ts.TypeChecker,
    root: ts.Type,
    findings: Findings,
  ): void {
    const tags: readonly ts.JSDocTag[] = CheckedExceptionRules.jsDocTags(declaration)
    for (const tag of tags) {
      if (tag.tagName.text !== 'throws') continue
      if (!ts.isJSDocThrowsTag(tag) || !tag.typeExpression) {
        findings.entries.push({
          position: tag.getStart(),
          message: '@throws 必须声明异常类型。',
        })
        continue
      }
      for (const member of CheckedExceptionRules.contractMembers(
        tag.typeExpression.type,
        program,
        checker,
      )) {
        if (CheckedExceptionRules.checkedType(member, root, checker).isNone()) {
          findings.entries.push({
            position: tag.getStart(),
            message: '@throws 类型必须继承 ' + checker.typeToString(root) + '。',
          })
        }
      }
    }
  }

  private static throwsTypes(
    declaration: ts.Node,
    program: ts.Program,
    checker: ts.TypeChecker,
    root: ts.Type,
  ): readonly ExceptionType[] {
    return CheckedExceptionRules.jsDocTags(declaration).flatMap(
      (tag: ts.JSDocTag): ExceptionType[] => {
        if (!ts.isJSDocThrowsTag(tag) || !tag.typeExpression) return []
        const members: readonly ts.Type[] = CheckedExceptionRules.contractMembers(
          tag.typeExpression.type,
          program,
          checker,
        )
        return members.flatMap((member: ts.Type): ExceptionType[] => {
          const checked: Option<ts.Type> = CheckedExceptionRules.checkedType(
            member,
            root,
            checker,
          )
          return checked.isSome()
            ? [{ type: checked.value, node: tag, rethrowBinding: false }]
            : []
        })
      },
    )
  }

  private static checkedType(
    type: ts.Type,
    root: ts.Type,
    checker: ts.TypeChecker,
  ): Option<ts.Type> {
    const alias: Option<ts.Symbol> = Option.fromUndefined(type.aliasSymbol)
    const constraint: Option<ts.Type> =
      (type.flags & ts.TypeFlags.TypeParameter) !== 0
        ? Option.fromUndefined(checker.getBaseConstraintOfType(type))
        : Option.Some(alias.isSome() ? checker.getApparentType(type) : type)
    if (
      constraint.isSome() &&
      (constraint.value.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) === 0 &&
      (CheckedExceptionRules.inherits(constraint.value, root, checker) ||
        checker.isTypeAssignableTo(constraint.value, root))
    )
      return constraint
    return Option.None()
  }

  private static contractMembers(
    node: ts.TypeNode,
    program: ts.Program,
    checker: ts.TypeChecker,
  ): readonly ts.Type[] {
    const type: ts.Type = CheckedExceptionRules.contractType(node, program, checker)
    return type.isUnion() ? type.types : [type]
  }

  private static contractType(
    node: ts.TypeNode,
    program: ts.Program,
    checker: ts.TypeChecker,
  ): ts.Type {
    const type: ts.Type = checker.getTypeFromTypeNode(node)
    if (
      (type.flags & ts.TypeFlags.Any) === 0 ||
      !ts.isImportTypeNode(node) ||
      !ts.isLiteralTypeNode(node.argument) ||
      !ts.isStringLiteral(node.argument.literal)
    )
      return type
    const importedName: Option<ts.EntityName> = Option.fromUndefined(node.qualifier)
    if (importedName.isNone()) return type
    const host: ts.ModuleResolutionHost = {
      ...ts.sys,
      directoryExists: (directoryName: string): boolean =>
        ts.sys.directoryExists(directoryName) ||
        program.getSourceFiles().some((source: ts.SourceFile): boolean => {
          const relative: string = path.relative(directoryName, source.fileName)
          return (
            !path.isAbsolute(relative) &&
            relative !== '..' &&
            !relative.split(path.sep).includes('..')
          )
        }),
      fileExists: (fileName: string): boolean =>
        program.getSourceFile(fileName) !== undefined || ts.sys.fileExists(fileName),
      readFile: (fileName: string): ReturnType<ts.ModuleResolutionHost['readFile']> =>
        Option.fromUndefined(program.getSourceFile(fileName)).match({
          Some: (source: ts.SourceFile): string => source.text,
          None: () => ts.sys.readFile(fileName),
        }),
    }
    const resolved: Option<ts.ResolvedModuleFull> = Option.fromUndefined(
      ts.resolveModuleName(
        node.argument.literal.text,
        node.getSourceFile().fileName,
        program.getCompilerOptions(),
        host,
      ).resolvedModule,
    )
    if (resolved.isNone()) return type
    const source: Option<ts.SourceFile> = Option.fromUndefined(
      program.getSourceFile(resolved.value.resolvedFileName),
    )
    if (source.isNone()) return type
    let symbol: Option<ts.Symbol> = Option.fromUndefined(
      checker.getSymbolAtLocation(source.value),
    )
    const names: string[] = []
    let qualifier: ts.EntityName = importedName.value
    while (ts.isQualifiedName(qualifier)) {
      names.unshift(qualifier.right.text)
      qualifier = qualifier.left
    }
    names.unshift(qualifier.text)
    for (const name of names) {
      if (symbol.isNone()) return type
      symbol = Option.fromUndefined(
        checker
          .getExportsOfModule(symbol.value)
          .find((item: ts.Symbol): boolean => item.name === name),
      )
      if (symbol.isSome() && (symbol.value.flags & ts.SymbolFlags.Alias) !== 0)
        symbol = Option.Some(checker.getAliasedSymbol(symbol.value))
    }
    return symbol.isNone() ? type : checker.getDeclaredTypeOfSymbol(symbol.value)
  }

  private static jsDocTags(declaration: ts.Node): readonly ts.JSDocTag[] {
    const direct: readonly ts.JSDocTag[] = ts.getJSDocTags(declaration)
    const parent: Option<ts.Node> =
      (ts.isArrowFunction(declaration) || ts.isFunctionExpression(declaration)) &&
      ts.isVariableDeclaration(declaration.parent)
        ? Option.Some(declaration.parent)
        : Option.None()
    return parent.isSome() ? [...direct, ...ts.getJSDocTags(parent.value)] : direct
  }

  private static effects(
    body: ts.Node,
    owner: ts.FunctionLikeDeclaration,
    program: ts.Program,
    checker: ts.TypeChecker,
    root: ts.Type,
    findings: Findings,
  ): readonly ExceptionType[] {
    const effects: ExceptionType[] = []
    const collect: (node: ts.Node) => void = (node: ts.Node): void => {
      if (node !== body && ts.isFunctionLike(node)) return
      if (ts.isTryStatement(node)) {
        const attempted: readonly ExceptionType[] = CheckedExceptionRules.effects(
          node.tryBlock,
          owner,
          program,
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
                owner,
                program,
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
              owner,
              program,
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
      if (ts.isCallExpression(node) || ts.isNewExpression(node))
        effects.push(...CheckedExceptionRules.callEffects(node, program, checker, root))
      ts.forEachChild(node, collect)
    }
    collect(body)
    return CheckedExceptionRules.uniqueTypes(effects, checker)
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

  private static callEffects(
    node: ts.CallLikeExpression,
    program: ts.Program,
    checker: ts.TypeChecker,
    root: ts.Type,
  ): readonly ExceptionType[] {
    const declaration = Option.fromUndefined(checker.getResolvedSignature(node)?.declaration)
    return declaration.isSome()
      ? CheckedExceptionRules.throwsTypes(declaration.value, program, checker, root)
      : []
  }

  private static catchEffects(
    clause: ts.CatchClause,
    attempted: readonly ExceptionType[],
    owner: ts.FunctionLikeDeclaration,
    program: ts.Program,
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
      return CheckedExceptionRules.effects(clause.block, owner, program, checker, root, findings)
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
          owner,
          program,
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
        ...CheckedExceptionRules.effects(branch.body, owner, program, checker, root, findings),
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
    return CheckedExceptionRules.inherits(type, root, checker) ||
      CheckedExceptionRules.inherits(root, type, checker)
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
