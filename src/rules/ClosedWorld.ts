import { Option } from '../runtime/Boxed.js'
import ts from 'typescript'
import { Expression } from '../analysis/Expression.js'

export class LibraryAllow {
  public readonly whole: boolean
  public readonly members: readonly string[]

  private constructor(whole: boolean, members: readonly string[]) {
    this.whole = whole
    this.members = members
  }

  public static all(): LibraryAllow {
    return new LibraryAllow(true, [])
  }

  public static listed(members: readonly string[]): LibraryAllow {
    return new LibraryAllow(false, members)
  }

  public permits(library: string, member: string): boolean {
    if (this.whole) return true
    if (member === library) return true
    return this.members.includes(member)
  }
}

export class ClosedWorld {
  private constructor() {}

  public static readonly message: string =
    '未列入封闭白名单的语法或库符号。只使用子集允许的语法种类和库成员。'

  public static check(
    source: ts.SourceFile,
    program: Option<ts.Program>,
    whitelist: ReadonlyMap<string, LibraryAllow>,
    report: (position: number, message: string) => void,
    syntaxWhitelist: ReadonlySet<ts.SyntaxKind> = new Set(),
  ): void {
    const checker: Option<ts.TypeChecker> = program.map(
      (value: ts.Program): ts.TypeChecker => value.getTypeChecker(),
    )
    const seen: Set<number> = new Set()
    const emit = (position: number): void => {
      if (seen.has(position)) return
      seen.add(position)
      report(position, ClosedWorld.message)
    }
    const visit = (node: ts.Node): void => {
      if (ClosedWorld.rejected(node, syntaxWhitelist)) emit(node.getStart(source))
      else if (
        checker.isSome() &&
        program.isSome() &&
        ClosedWorld.forbiddenLibrary(node, program.value, checker.value, whitelist)
      )
        emit(node.getStart(source))
      for (const doc of ts.getJSDocCommentsAndTags(node))
        ClosedWorld.rejectJsDocImports(doc, emit, syntaxWhitelist)
      ts.forEachChild(node, visit)
    }
    visit(source)
  }

  /**
   * @fallback No proven match stays false so analysis does not invent a branch.
   */
  private static rejected(node: ts.Node, syntaxWhitelist: ReadonlySet<ts.SyntaxKind>): boolean {
    if (syntaxWhitelist.has(node.kind)) return false
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode)
      return false
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      return true
    // TypeScript uses ExportAssignment for both export default and export =.
    if (ts.isExportAssignment(node) && Option.fromUndefined(node.isExportEquals).getOr(false))
      return true
    // Only default-exported function declarations belong to the syntax subset.
    if (ts.isFunctionDeclaration(node))
      return !Option.fromUndefined(ts.getModifiers(node)).mapOr(
        false,
        (modifiers: readonly ts.Modifier[]): boolean =>
          modifiers.some(
            (modifier: ts.Modifier): boolean => modifier.kind === ts.SyntaxKind.DefaultKeyword,
          ),
      )
    if (ts.isVoidExpression(node)) return !ts.isExpressionStatement(node.parent)
    if (node.kind < ts.SyntaxKind.FirstNode) return ClosedWorld.rejectedToken(node.kind)
    if (!ClosedWorld.kinds.has(node.kind) || ClosedWorld.optionalChain(node)) return true
    if (ClosedWorld.optionalMember(node) || ClosedWorld.definite(node)) return true
    if (
      ts.isBinaryExpression(node) &&
      !ClosedWorld.operators.has(node.operatorToken.kind) &&
      !syntaxWhitelist.has(node.operatorToken.kind)
    )
      return true
    if (
      ts.isPrefixUnaryExpression(node) &&
      !ClosedWorld.prefixes.has(node.operator) &&
      !syntaxWhitelist.has(node.operator)
    )
      return true
    if (
      ts.isTypeOperatorNode(node) &&
      node.operator !== ts.SyntaxKind.ReadonlyKeyword &&
      !syntaxWhitelist.has(node.operator)
    )
      return true
    return false
  }

  private static rejectJsDocImports(
    node: ts.Node,
    emit: (position: number) => void,
    syntaxWhitelist: ReadonlySet<ts.SyntaxKind>,
  ): void {
    if (
      (ts.isImportTypeNode(node) || node.kind === ts.SyntaxKind.JSDocImportTag) &&
      !syntaxWhitelist.has(node.kind)
    )
      emit(node.getStart())
    ts.forEachChild(node, (child: ts.Node): void => {
      ClosedWorld.rejectJsDocImports(child, emit, syntaxWhitelist)
    })
  }

  private static rejectedToken(kind: ts.SyntaxKind): boolean {
    if (ClosedWorld.kinds.has(kind)) return false
    if (kind >= ts.SyntaxKind.FirstLiteralToken && kind <= ts.SyntaxKind.LastLiteralToken)
      return true
    if (kind >= ts.SyntaxKind.FirstKeyword && kind <= ts.SyntaxKind.LastKeyword) return true
    if (kind === ts.SyntaxKind.PrivateIdentifier) return true
    return false
  }

  private static optionalChain(node: ts.Node): boolean {
    return (
      (ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node) ||
        ts.isCallExpression(node)) &&
      Option.fromUndefined(node.questionDotToken).isSome()
    )
  }

  private static optionalMember(node: ts.Node): boolean {
    if (
      ts.isParameter(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isPropertySignature(node) ||
      ts.isMethodSignature(node)
    )
      return Option.fromUndefined(node.questionToken).isSome()
    return false
  }

  private static definite(node: ts.Node): boolean {
    if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node))
      return Option.fromUndefined(node.exclamationToken).isSome()
    return false
  }

  private static forbiddenLibrary(
    node: ts.Node,
    program: ts.Program,
    checker: ts.TypeChecker,
    whitelist: ReadonlyMap<string, LibraryAllow>,
  ): boolean {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      Option.fromUndefined(node.moduleSpecifier).mapOr(
        false,
        (source: ts.Expression): boolean =>
          ts.isStringLiteral(source) &&
          (source.text === '@bloodyowl/boxed' ||
            source.text === '@lilysandros/checked-exceptions') &&
          !ClosedWorld.extended(source.text, source.text, whitelist),
      )
    )
      return true
    if (ts.isNewExpression(node))
      return ClosedWorld.forbiddenNew(node, program, checker, whitelist)
    if (ts.isCallExpression(node))
      return ClosedWorld.forbiddenCallee(node.expression, program, checker, whitelist)
    if (ts.isPropertyAccessExpression(node))
      return ClosedWorld.forbiddenMember(
        node,
        node.expression,
        node.name.text,
        program,
        checker,
        whitelist,
      )
    if (ts.isElementAccessExpression(node)) {
      const key: ts.Expression = Expression.memberExpression(node.argumentExpression)
      if (ts.isStringLiteralLike(key))
        return ClosedWorld.forbiddenMember(node, node.expression, key.text, program, checker, whitelist)
      return false
    }
    if (ts.isIdentifier(node) && ClosedWorld.valueIdentifier(node))
      return ClosedWorld.forbiddenSymbol(
        Expression.symbol(node, checker),
        node.text,
        program,
        checker,
        whitelist,
      )
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName))
      return ClosedWorld.forbiddenSymbol(
        Expression.symbol(node.typeName, checker),
        node.typeName.text,
        program,
        checker,
        whitelist,
      )
    return false
  }

  private static forbiddenNew(
    node: ts.NewExpression,
    program: ts.Program,
    checker: ts.TypeChecker,
    whitelist: ReadonlyMap<string, LibraryAllow>,
  ): boolean {
    if (ClosedWorld.bareConstructor(node.expression, checker, whitelist)) return true
    if (ClosedWorld.forbiddenCallee(node.expression, program, checker, whitelist)) return true
    const constructed: Option<ts.Symbol> = Expression.typeSymbol(checker.getTypeAtLocation(node))
    if (constructed.isNone()) return false
    return ClosedWorld.forbiddenSymbol(
      constructed,
      constructed.value.name,
      program,
      checker,
      whitelist,
    )
  }

  private static bareConstructor(
    expression: ts.Expression,
    checker: ts.TypeChecker,
    whitelist: ReadonlyMap<string, LibraryAllow>,
  ): boolean {
    const callee: ts.Expression = Expression.memberExpression(expression)
    if (!ts.isIdentifier(callee)) return false
    if (!ClosedWorld.bare.has(callee.text)) return false
    if (ClosedWorld.extended(callee.text, callee.text, whitelist)) return false
    const symbol: Option<ts.Symbol> = Expression.symbol(callee, checker)
    if (symbol.isNone()) return true
    const declarations: Option<readonly ts.Declaration[]> = Expression.declarations(
      (symbol.value.flags & ts.SymbolFlags.Alias) !== 0
        ? checker.getAliasedSymbol(symbol.value)
        : symbol.value,
    )
    if (declarations.isNone()) return true
    return declarations.value.every((declaration: ts.Declaration): boolean => {
      const file: ts.SourceFile = declaration.getSourceFile()
      return ClosedWorld.packageName(file.fileName).isSome() || file.fileName.includes('/typescript/lib/')
    })
  }

  private static forbiddenCallee(
    expression: ts.Expression,
    program: ts.Program,
    checker: ts.TypeChecker,
    whitelist: ReadonlyMap<string, LibraryAllow>,
  ): boolean {
    if (ClosedWorld.bareConstructor(expression, checker, whitelist)) return true
    const callee: ts.Expression = Expression.memberExpression(expression)
    if (callee.kind === ts.SyntaxKind.SuperKeyword) return false
    return ClosedWorld.forbiddenSymbol(
      Expression.symbol(callee, checker),
      ClosedWorld.calleeName(callee),
      program,
      checker,
      whitelist,
    )
  }

  private static forbiddenMember(
    node: ts.Node,
    expression: ts.Expression,
    name: string,
    program: ts.Program,
    checker: ts.TypeChecker,
    whitelist: ReadonlyMap<string, LibraryAllow>,
  ): boolean {
    const symbol: Option<ts.Symbol> = Expression.symbol(node, checker).orElse(
      Expression.property(checker.getTypeAtLocation(expression), name),
    )
    return ClosedWorld.forbiddenSymbol(symbol, name, program, checker, whitelist)
  }

  private static forbiddenSymbol(
    symbol: Option<ts.Symbol>,
    name: string,
    program: ts.Program,
    checker: ts.TypeChecker,
    whitelist: ReadonlyMap<string, LibraryAllow>,
  ): boolean {
    if (symbol.isNone()) return name.length > 0 && name !== 'undefined'
    const imported: Option<readonly [string, string]> = ClosedWorld.importedExport(symbol.value)
    if (imported.isSome() && imported.value[0] === 'static-oop-for-aot')
      return !ClosedWorld.allowedPackage(imported.value[0], imported.value[1], whitelist)
    const target: ts.Symbol =
      (symbol.value.flags & ts.SymbolFlags.Alias) !== 0
        ? checker.getAliasedSymbol(symbol.value)
        : symbol.value
    const declarations: Option<readonly ts.Declaration[]> = Expression.declarations(target)
    if (declarations.isNone() || declarations.value.length === 0)
      return name.length > 0 && name !== 'undefined'
    return declarations.value.every((declaration: ts.Declaration): boolean =>
      ClosedWorld.forbiddenDeclaration(declaration, program, whitelist, name),
    )
  }

  /**
   * @fallback When the Option has no value, use the explicitly supplied declaration.name to continue this analysis.
   */
  private static importedExport(symbol: ts.Symbol): Option<readonly [string, string]> {
    const declarations: Option<readonly ts.Declaration[]> = Expression.declarations(symbol)
    if (declarations.isNone()) return Option.None()
    for (const declaration of declarations.value) {
      if (!ts.isImportSpecifier(declaration) && !ts.isNamespaceImport(declaration)) continue
      const importDeclaration: ts.Node = ts.isImportSpecifier(declaration)
        ? declaration.parent.parent.parent
        : declaration.parent.parent
      if (
        !ts.isImportDeclaration(importDeclaration) ||
        !ts.isStringLiteral(importDeclaration.moduleSpecifier)
      )
        continue
      const source: ts.StringLiteral = importDeclaration.moduleSpecifier
      const exported: string = ts.isImportSpecifier(declaration)
        ? Option.fromUndefined(declaration.propertyName).getOr(declaration.name).text
        : declaration.name.text
      return Option.Some([source.text, exported])
    }
    return Option.None()
  }

  private static forbiddenDeclaration(
    declaration: ts.Declaration,
    program: ts.Program,
    whitelist: ReadonlyMap<string, LibraryAllow>,
    name: string,
  ): boolean {
    const file: ts.SourceFile = declaration.getSourceFile()
    if (program.isSourceFileDefaultLibrary(file))
      return !ClosedWorld.allowedDefault(declaration, name, whitelist)
    const pack: Option<string> = ClosedWorld.packageName(file.fileName)
    if (pack.isNone()) return false
    return !ClosedWorld.allowedPackage(
      pack.value,
      ClosedWorld.exportName(declaration, name),
      whitelist,
    )
  }

  private static allowedDefault(
    declaration: ts.Declaration,
    name: string,
    whitelist: ReadonlyMap<string, LibraryAllow>,
  ): boolean {
    const member: string = ClosedWorld.exportName(declaration, name)
    if (member === 'undefined' || name === 'undefined') return true
    const owner: Option<string> = ClosedWorld.defaultOwner(declaration)
    if (owner.isNone()) {
      if (member === 'Infinity' || member === 'NaN' || name === 'Infinity' || name === 'NaN')
        return true
      if (ClosedWorld.utilities.has(member) || ClosedWorld.utilities.has(name)) return true
      return ClosedWorld.extended(member, member, whitelist)
    }
    for (const library of ClosedWorld.ownerNames(owner.value))
      if (ClosedWorld.extended(library, member, whitelist)) return true
    if (ClosedWorld.hosts.has(owner.value) && (member === owner.value || member === ''))
      return true
    if (owner.value === 'Array' || owner.value === 'ReadonlyArray' || owner.value === 'ArrayConstructor')
      return ClosedWorld.arrayMembers.has(member)
    if (ClosedWorld.binaryLists.has(owner.value) || owner.value.endsWith('ArrayConstructor'))
      return member === 'length' || member === owner.value
    if (
      owner.value === 'Map' ||
      owner.value === 'ReadonlyMap' ||
      owner.value === 'WeakMap' ||
      owner.value === 'ReadonlyWeakMap' ||
      owner.value === 'MapConstructor' ||
      owner.value === 'WeakMapConstructor'
    )
      return ClosedWorld.mapMembers.has(member) || member === 'Map' || member === 'WeakMap'
    if (owner.value === 'Set' || owner.value === 'ReadonlySet' || owner.value === 'SetConstructor')
      return ClosedWorld.setMembers.has(member) || member === 'Set'
    if (owner.value === 'Object' || owner.value === 'ObjectConstructor')
      return member === 'assign' || member === 'is' || member === 'Object'
    if (
      owner.value === 'Function' ||
      owner.value === 'CallableFunction' ||
      owner.value === 'NewableFunction'
    )
      return ClosedWorld.functionMembers.has(member)
    if (owner.value === 'Symbol' || owner.value === 'SymbolConstructor')
      return ClosedWorld.protocol.has(member) || member === 'Symbol'
    if (owner.value === 'Promise' || owner.value === 'PromiseConstructor')
      return ClosedWorld.promiseMembers.has(member) || member === 'Promise'
    if (owner.value === 'Math') return true
    if (owner.value === 'Number' || owner.value === 'NumberConstructor') return true
    if (owner.value === 'JSON') return member === 'stringify' || member === 'JSON'
    if (owner.value === 'String' || owner.value === 'StringConstructor')
      return ClosedWorld.stringMembers.has(member)
    if (owner.value === 'TypeError') return member === 'TypeError'
    if (owner.value === 'WeakSet' || owner.value === 'WeakSetConstructor')
      return ClosedWorld.weakSetMembers.has(member)
    if (ClosedWorld.utilities.has(owner.value) || ClosedWorld.utilities.has(member)) return true
    if (member === 'Infinity' || member === 'NaN' || owner.value === 'Infinity' || owner.value === 'NaN')
      return true
    if (owner.value === 'IArguments') return false
    return false
  }

  private static defaultOwner(declaration: ts.Declaration): Option<string> {
    if (
      ts.isInterfaceDeclaration(declaration) ||
      ts.isClassDeclaration(declaration) ||
      ts.isTypeAliasDeclaration(declaration)
    )
      return Option.fromUndefined(declaration.name).map((item: ts.Identifier): string => item.text)
    const parent: ts.Node = declaration.parent
    if (
      ts.isInterfaceDeclaration(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent)
    )
      return Option.fromUndefined(parent.name).map((item: ts.Identifier): string => item.text)
    if (ts.isFunctionDeclaration(declaration) || ts.isVariableDeclaration(declaration))
      return Option.fromUndefined(declaration.name).flatMap(
        (item: ts.DeclarationName): Option<string> =>
          ts.isIdentifier(item) ? Option.Some(item.text) : Option.None(),
      )
    return Option.None()
  }

  private static allowedPackage(
    pack: string,
    member: string,
    whitelist: ReadonlyMap<string, LibraryAllow>,
  ): boolean {
    if (ClosedWorld.convention(pack, member)) return true
    for (const name of ClosedWorld.aliases(pack))
      if (ClosedWorld.extended(name, member, whitelist)) return true
    return false
  }

  private static convention(pack: string, member: string): boolean {
    if (pack === 'typescript') return true
    if (pack === 'static-oop-for-aot')
      return (
        member === 'CheckedException' ||
        member === 'UncheckedException' ||
        member === 'Dict' ||
        member === 'Result' ||
        ClosedWorld.optionMembers.has(member)
      )
    if (pack === '@bloodyowl/boxed')
      return member === 'Dict' || member === 'Result' || ClosedWorld.optionMembers.has(member)
    return false
  }

  private static extended(
    library: string,
    member: string,
    whitelist: ReadonlyMap<string, LibraryAllow>,
  ): boolean {
    const allowed: Option<LibraryAllow> = Option.fromUndefined(whitelist.get(library))
    if (allowed.isNone()) return false
    return allowed.value.permits(library, member)
  }

  private static ownerNames(owner: string): readonly string[] {
    const names: string[] = [owner]
    if (owner.endsWith('Constructor')) names.push(owner.slice(0, owner.length - 'Constructor'.length))
    if (owner.startsWith('Readonly')) names.push(owner.slice('Readonly'.length))
    return names
  }

  private static aliases(pack: string): readonly string[] {
    if (pack === '@types/node') return ['@types/node', 'node']
    if (pack.startsWith('@types/')) return [pack, pack.slice('@types/'.length)]
    return [pack]
  }

  private static packageName(fileName: string): Option<string> {
    const normalized: string = fileName.replaceAll('\\', '/')
    const marker: number = normalized.lastIndexOf('/node_modules/')
    if (marker < 0) return Option.None()
    const rest: string = normalized.slice(marker + '/node_modules/'.length)
    const parts: readonly string[] = rest.split('/')
    const first: Option<string> = Option.fromUndefined(parts[0])
    if (first.isNone()) return Option.None()
    if (first.value.startsWith('@')) {
      const second: Option<string> = Option.fromUndefined(parts[1])
      if (second.isNone()) return Option.None()
      return Option.Some(first.value + '/' + second.value)
    }
    return first
  }

  private static exportName(declaration: ts.Declaration, fallback: string): string {
    const named: Option<ts.DeclarationName> = Option.fromUndefined(
      ts.getNameOfDeclaration(declaration),
    )
    if (named.isSome() && (ts.isIdentifier(named.value) || ts.isStringLiteralLike(named.value)))
      return named.value.text
    return fallback
  }

  private static calleeName(expression: ts.Expression): string {
    const value: ts.Expression = Expression.memberExpression(expression)
    if (ts.isIdentifier(value)) return value.text
    if (ts.isPropertyAccessExpression(value)) return value.name.text
    if (value.kind === ts.SyntaxKind.SuperKeyword) return 'super'
    return ''
  }

  private static valueIdentifier(node: ts.Identifier): boolean {
    const parent: ts.Node = node.parent
    if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false
    if (ts.isPropertyAssignment(parent) && parent.name === node) return false
    if (
      ts.isBindingElement(parent) &&
      Option.fromUndefined(parent.propertyName).mapOr(
        false,
        (property: ts.PropertyName): boolean => property === node,
      )
    )
      return false
    if (
      ts.isImportSpecifier(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent)
    )
      return true
    if (
      ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent) ||
      ts.isEnumMember(parent) ||
      ts.isTypeParameterDeclaration(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent) ||
      ts.isBindingElement(parent)
    )
      return !Option.fromUndefined(parent.name).mapOr(
        false,
        (name: ts.DeclarationName): boolean => name === node,
      )
    return true
  }

  private static readonly bare: ReadonlySet<string> = new Set([
    'Object',
    'Function',
    'Error',
    'Promise',
  ])

  private static readonly hosts: ReadonlySet<string> = new Set([
    'Array',
    'ReadonlyArray',
    'ArrayConstructor',
    'Map',
    'ReadonlyMap',
    'MapConstructor',
    'WeakMap',
    'ReadonlyWeakMap',
    'WeakMapConstructor',
    'Set',
    'ReadonlySet',
    'SetConstructor',
    'Object',
    'ObjectConstructor',
    'Symbol',
    'SymbolConstructor',
    'Promise',
    'PromiseConstructor',
    'Function',
    'CallableFunction',
  ])

  private static readonly arrayMembers: ReadonlySet<string> = new Set([
    'Array',
    'ReadonlyArray',
    'from',
    'length',
    'push',
    'pop',
    'shift',
    'unshift',
    'splice',
    'slice',
    'map',
    'filter',
    'reduce',
    'reduceRight',
    'forEach',
    'concat',
    'reverse',
    'sort',
    'fill',
    'copyWithin',
    'at',
    'find',
    'findLast',
    'findIndex',
    'findLastIndex',
    'some',
    'every',
    'includes',
    'indexOf',
    'lastIndexOf',
    'flatMap',
    'flat',
    'join',
    'keys',
    'values',
    'entries',
    'isArray',
    'toReversed',
    'toSorted',
    'toSpliced',
    'with',
    'toString',
    'toLocaleString',
  ])

  private static readonly mapMembers: ReadonlySet<string> = new Set([
    'Map',
    'ReadonlyMap',
    'WeakMap',
    'ReadonlyWeakMap',
    'set',
    'get',
    'has',
    'delete',
    'clear',
    'forEach',
    'entries',
    'keys',
    'values',
    'size',
  ])

  private static readonly setMembers: ReadonlySet<string> = new Set([
    'Set',
    'ReadonlySet',
    'add',
    'has',
    'delete',
    'forEach',
    'keys',
    'values',
    'entries',
    'size',
  ])

  private static readonly functionMembers: ReadonlySet<string> = new Set(['bind', 'call', 'apply'])

  private static readonly optionMembers: ReadonlySet<string> = new Set([
    'Option',
    'Some',
    'None',
    'fromUndefined',
    'fromNullable',
    'fromNull',
    'fromPredicate',
    'isSome',
    'isNone',
    'match',
    'tapSome',
    'getOr',
    'get',
    'map',
    'flatMap',
    'filter',
    'orElse',
    'mapOr',
    'equals',
    'all',
  ])

  private static readonly stringMembers: ReadonlySet<string> = new Set([
    'String',
    'length',
    'slice',
    'substring',
    'includes',
    'startsWith',
    'endsWith',
    'indexOf',
    'lastIndexOf',
    'charAt',
    'charCodeAt',
    'codePointAt',
    'concat',
    'trim',
    'trimStart',
    'trimEnd',
    'toLowerCase',
    'toUpperCase',
    'padStart',
    'padEnd',
    'repeat',
    'split',
    'replace',
    'replaceAll',
    'search',
    'normalize',
    'isWellFormed',
    'toWellFormed',
    'localeCompare',
    'at',
    'toString',
    'valueOf',
  ])

  private static readonly promiseMembers: ReadonlySet<string> = new Set([
    'Promise',
    'resolve',
    'reject',
    'all',
    'allSettled',
    'race',
    'then',
    'catch',
    'finally',
  ])

  private static readonly weakSetMembers: ReadonlySet<string> = new Set([
    'WeakSet',
    'add',
    'has',
    'delete',
  ])

  private static readonly utilities: ReadonlySet<string> = new Set([
    'Pick',
    'Omit',
    'Readonly',
    'ReturnType',
    'Exclude',
    'Extract',
    'NonNullable',
    'Parameters',
    'ConstructorParameters',
    'InstanceType',
    'ThisParameterType',
    'OmitThisParameter',
    'Awaited',
    'Iterable',
    'Iterator',
    'IterableIterator',
  ])

  private static readonly protocol: ReadonlySet<string> = new Set([
    'asyncDispose',
    'asyncIterator',
    'dispose',
    'hasInstance',
    'isConcatSpreadable',
    'iterator',
    'match',
    'matchAll',
    'replace',
    'search',
    'species',
    'split',
    'toPrimitive',
    'toStringTag',
    'unscopables',
  ])

  private static readonly binaryLists: ReadonlySet<string> = new Set([
    'Int8Array',
    'Uint8Array',
    'Uint8ClampedArray',
    'Int16Array',
    'Uint16Array',
    'Int32Array',
    'Uint32Array',
    'Float16Array',
    'Float32Array',
    'Float64Array',
    'BigInt64Array',
    'BigUint64Array',
    'Int8ArrayConstructor',
    'Uint8ArrayConstructor',
    'Uint8ClampedArrayConstructor',
    'Int16ArrayConstructor',
    'Uint16ArrayConstructor',
    'Int32ArrayConstructor',
    'Uint32ArrayConstructor',
    'Float16ArrayConstructor',
    'Float32ArrayConstructor',
    'Float64ArrayConstructor',
    'BigInt64ArrayConstructor',
    'BigUint64ArrayConstructor',
  ])

  private static readonly operators: ReadonlySet<ts.SyntaxKind> = new Set([
    ts.SyntaxKind.EqualsEqualsEqualsToken,
    ts.SyntaxKind.ExclamationEqualsEqualsToken,
    ts.SyntaxKind.PlusToken,
    ts.SyntaxKind.MinusToken,
    ts.SyntaxKind.AsteriskToken,
    ts.SyntaxKind.SlashToken,
    ts.SyntaxKind.PercentToken,
    ts.SyntaxKind.AsteriskAsteriskToken,
    ts.SyntaxKind.LessThanToken,
    ts.SyntaxKind.GreaterThanToken,
    ts.SyntaxKind.LessThanEqualsToken,
    ts.SyntaxKind.GreaterThanEqualsToken,
    ts.SyntaxKind.AmpersandAmpersandToken,
    ts.SyntaxKind.BarBarToken,
    ts.SyntaxKind.AmpersandToken,
    ts.SyntaxKind.BarToken,
    ts.SyntaxKind.CaretToken,
    ts.SyntaxKind.LessThanLessThanToken,
    ts.SyntaxKind.GreaterThanGreaterThanToken,
    ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
    ts.SyntaxKind.InstanceOfKeyword,
    ts.SyntaxKind.EqualsToken,
    ts.SyntaxKind.PlusEqualsToken,
    ts.SyntaxKind.MinusEqualsToken,
    ts.SyntaxKind.AsteriskEqualsToken,
    ts.SyntaxKind.SlashEqualsToken,
    ts.SyntaxKind.PercentEqualsToken,
    ts.SyntaxKind.AsteriskAsteriskEqualsToken,
    ts.SyntaxKind.AmpersandAmpersandEqualsToken,
    ts.SyntaxKind.BarBarEqualsToken,
    ts.SyntaxKind.AmpersandEqualsToken,
    ts.SyntaxKind.BarEqualsToken,
    ts.SyntaxKind.CaretEqualsToken,
    ts.SyntaxKind.LessThanLessThanEqualsToken,
    ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
    ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ])

  private static readonly prefixes: ReadonlySet<ts.SyntaxKind> = new Set([
    ts.SyntaxKind.ExclamationToken,
    ts.SyntaxKind.PlusToken,
    ts.SyntaxKind.MinusToken,
    ts.SyntaxKind.TildeToken,
  ])

  private static readonly kinds: ReadonlySet<ts.SyntaxKind> = new Set([
    ts.SyntaxKind.SourceFile,
    ts.SyntaxKind.EndOfFileToken,
    ts.SyntaxKind.Identifier,
    ts.SyntaxKind.ImportDeclaration,
    ts.SyntaxKind.ImportClause,
    ts.SyntaxKind.ImportSpecifier,
    ts.SyntaxKind.NamedImports,
    ts.SyntaxKind.NamespaceImport,
    ts.SyntaxKind.ImportKeyword,
    ts.SyntaxKind.FromKeyword,
    ts.SyntaxKind.TypeKeyword,
    ts.SyntaxKind.ExportKeyword,
    ts.SyntaxKind.DeclareKeyword,
    ts.SyntaxKind.ExportDeclaration,
    ts.SyntaxKind.NamedExports,
    ts.SyntaxKind.ExportSpecifier,
    ts.SyntaxKind.ExportAssignment,
    ts.SyntaxKind.ClassDeclaration,
    ts.SyntaxKind.ClassKeyword,
    ts.SyntaxKind.InterfaceDeclaration,
    ts.SyntaxKind.InterfaceKeyword,
    ts.SyntaxKind.EnumDeclaration,
    ts.SyntaxKind.EnumKeyword,
    ts.SyntaxKind.EnumMember,
    ts.SyntaxKind.HeritageClause,
    ts.SyntaxKind.ExpressionWithTypeArguments,
    ts.SyntaxKind.MethodDeclaration,
    ts.SyntaxKind.Constructor,
    ts.SyntaxKind.ConstructorKeyword,
    ts.SyntaxKind.GetAccessor,
    ts.SyntaxKind.SetAccessor,
    ts.SyntaxKind.GetKeyword,
    ts.SyntaxKind.SetKeyword,
    ts.SyntaxKind.PropertyDeclaration,
    ts.SyntaxKind.Parameter,
    ts.SyntaxKind.Block,
    ts.SyntaxKind.IfStatement,
    ts.SyntaxKind.IfKeyword,
    ts.SyntaxKind.ElseKeyword,
    ts.SyntaxKind.SwitchStatement,
    ts.SyntaxKind.SwitchKeyword,
    ts.SyntaxKind.CaseBlock,
    ts.SyntaxKind.CaseClause,
    ts.SyntaxKind.CaseKeyword,
    ts.SyntaxKind.DefaultClause,
    ts.SyntaxKind.ForStatement,
    ts.SyntaxKind.ForKeyword,
    ts.SyntaxKind.ForOfStatement,
    ts.SyntaxKind.WhileStatement,
    ts.SyntaxKind.WhileKeyword,
    ts.SyntaxKind.DoStatement,
    ts.SyntaxKind.DoKeyword,
    ts.SyntaxKind.ReturnStatement,
    ts.SyntaxKind.ReturnKeyword,
    ts.SyntaxKind.ThrowStatement,
    ts.SyntaxKind.ThrowKeyword,
    ts.SyntaxKind.TryStatement,
    ts.SyntaxKind.TryKeyword,
    ts.SyntaxKind.CatchClause,
    ts.SyntaxKind.CatchKeyword,
    ts.SyntaxKind.BreakStatement,
    ts.SyntaxKind.BreakKeyword,
    ts.SyntaxKind.ContinueStatement,
    ts.SyntaxKind.ContinueKeyword,
    ts.SyntaxKind.ExpressionStatement,
    ts.SyntaxKind.VariableStatement,
    ts.SyntaxKind.VariableDeclaration,
    ts.SyntaxKind.VariableDeclarationList,
    ts.SyntaxKind.FunctionKeyword,
    ts.SyntaxKind.LetKeyword,
    ts.SyntaxKind.StringLiteral,
    ts.SyntaxKind.NumericLiteral,
    ts.SyntaxKind.BigIntLiteral,
    ts.SyntaxKind.TrueKeyword,
    ts.SyntaxKind.FalseKeyword,
    ts.SyntaxKind.NullKeyword,
    ts.SyntaxKind.NoSubstitutionTemplateLiteral,
    ts.SyntaxKind.TemplateExpression,
    ts.SyntaxKind.TemplateHead,
    ts.SyntaxKind.TemplateMiddle,
    ts.SyntaxKind.TemplateTail,
    ts.SyntaxKind.TemplateSpan,
    ts.SyntaxKind.PropertyAccessExpression,
    ts.SyntaxKind.ElementAccessExpression,
    ts.SyntaxKind.CallExpression,
    ts.SyntaxKind.NewExpression,
    ts.SyntaxKind.NewKeyword,
    ts.SyntaxKind.BinaryExpression,
    ts.SyntaxKind.PrefixUnaryExpression,
    ts.SyntaxKind.ConditionalExpression,
    ts.SyntaxKind.ObjectLiteralExpression,
    ts.SyntaxKind.ArrayLiteralExpression,
    ts.SyntaxKind.PropertyAssignment,
    ts.SyntaxKind.ShorthandPropertyAssignment,
    ts.SyntaxKind.SpreadAssignment,
    ts.SyntaxKind.SpreadElement,
    ts.SyntaxKind.ObjectBindingPattern,
    ts.SyntaxKind.ArrayBindingPattern,
    ts.SyntaxKind.BindingElement,
    ts.SyntaxKind.ParenthesizedExpression,
    ts.SyntaxKind.ThisKeyword,
    ts.SyntaxKind.SuperKeyword,
    ts.SyntaxKind.TypeOfExpression,
    ts.SyntaxKind.TypeOfKeyword,
    ts.SyntaxKind.VoidExpression,
    ts.SyntaxKind.SatisfiesExpression,
    ts.SyntaxKind.SatisfiesKeyword,
    ts.SyntaxKind.AwaitExpression,
    ts.SyntaxKind.AwaitKeyword,
    ts.SyntaxKind.InstanceOfKeyword,
    ts.SyntaxKind.TypeReference,
    ts.SyntaxKind.ArrayType,
    ts.SyntaxKind.TupleType,
    ts.SyntaxKind.NamedTupleMember,
    ts.SyntaxKind.FunctionType,
    ts.SyntaxKind.ConstructorType,
    ts.SyntaxKind.TypeLiteral,
    ts.SyntaxKind.PropertySignature,
    ts.SyntaxKind.MethodSignature,
    ts.SyntaxKind.CallSignature,
    ts.SyntaxKind.ConstructSignature,
    ts.SyntaxKind.LiteralType,
    ts.SyntaxKind.IndexedAccessType,
    ts.SyntaxKind.ParenthesizedType,
    ts.SyntaxKind.ThisType,
    ts.SyntaxKind.TypeOperator,
    ts.SyntaxKind.TypeParameter,
    ts.SyntaxKind.QualifiedName,
    ts.SyntaxKind.ComputedPropertyName,
    ts.SyntaxKind.ArrowFunction,
    ts.SyntaxKind.FunctionExpression,
    ts.SyntaxKind.JsxElement,
    ts.SyntaxKind.JsxSelfClosingElement,
    ts.SyntaxKind.JsxOpeningElement,
    ts.SyntaxKind.JsxClosingElement,
    ts.SyntaxKind.JsxFragment,
    ts.SyntaxKind.JsxOpeningFragment,
    ts.SyntaxKind.JsxClosingFragment,
    ts.SyntaxKind.JsxAttribute,
    ts.SyntaxKind.JsxAttributes,
    ts.SyntaxKind.JsxExpression,
    ts.SyntaxKind.JsxText,
    ts.SyntaxKind.JsxNamespacedName,
    ts.SyntaxKind.JsxSpreadAttribute,
    ts.SyntaxKind.PublicKeyword,
    ts.SyntaxKind.PrivateKeyword,
    ts.SyntaxKind.ProtectedKeyword,
    ts.SyntaxKind.ReadonlyKeyword,
    ts.SyntaxKind.StaticKeyword,
    ts.SyntaxKind.AbstractKeyword,
    ts.SyntaxKind.OverrideKeyword,
    ts.SyntaxKind.AsyncKeyword,
    ts.SyntaxKind.AccessorKeyword,
    ts.SyntaxKind.DefaultKeyword,
    ts.SyntaxKind.ConstKeyword,
    ts.SyntaxKind.InKeyword,
    ts.SyntaxKind.OfKeyword,
    ts.SyntaxKind.ExtendsKeyword,
    ts.SyntaxKind.ImplementsKeyword,
    ts.SyntaxKind.UnknownKeyword,
    ts.SyntaxKind.NeverKeyword,
    ts.SyntaxKind.VoidKeyword,
    ts.SyntaxKind.StringKeyword,
    ts.SyntaxKind.NumberKeyword,
    ts.SyntaxKind.BooleanKeyword,
    ts.SyntaxKind.BigIntKeyword,
    ts.SyntaxKind.SymbolKeyword,
    ts.SyntaxKind.ObjectKeyword,
    ts.SyntaxKind.OmittedExpression,
  ])
}
