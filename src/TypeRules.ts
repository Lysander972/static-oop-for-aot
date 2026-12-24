import { Diagnostic } from './Diagnostic.js'
import ts from 'typescript'

export class TypeRules {
  private constructor() {}

  private static readonly containerNames: ReadonlySet<string> = new Set<string>([
    'Record',
    'Map',
    'ReadonlyMap',
    'WeakMap',
    'ReadonlyWeakMap',
  ])

  public static checkNode(
    node: ts.Node,
    emit: (diagnostic: Diagnostic) => void,
    exempted: (node: ts.Node) => boolean,
  ): void {
    const report = (ruleId: string, message: string): void => {
      const source = node.getSourceFile()
      emit(new Diagnostic(source, node.getStart(source), ruleId, message))
    }
    if (ts.isTypeLiteralNode(node)) {
      let type: ts.Node = node
      while (ts.isTypeNode(type.parent)) type = type.parent
      const owner: ts.Node = type.parent
      const declarationHasType =
        (ts.isVariableDeclaration(owner) ||
          ts.isPropertyDeclaration(owner) ||
          ts.isPropertySignature(owner) ||
          ts.isParameter(owner) ||
          ts.isMethodSignature(owner) ||
          ts.isIndexSignatureDeclaration(owner) ||
          ts.isFunctionLike(owner)) &&
        owner.type === type
      if (declarationHasType) {
        report(
          'java-style/no-inline-object',
          '对象结构必须具名 interface 声明，禁止内联抄写成员。',
        )
      }
    }
    if (ts.isClassDeclaration(node)) {
      const barrier: boolean = node.members.some((member: ts.ClassElement): boolean => {
        if (!ts.isConstructorDeclaration(member) && !ts.isPropertyDeclaration(member)) {
          return false
        }
        const privateMember: boolean =
          ts
            .getModifiers(member)
            ?.some(
              (modifier: ts.Modifier): boolean => modifier.kind === ts.SyntaxKind.PrivateKeyword,
            ) === true
        if (ts.isConstructorDeclaration(member)) {
          return privateMember
        }
        const staticMember: boolean =
          ts
            .getModifiers(member)
            ?.some(
              (modifier: ts.Modifier): boolean => modifier.kind === ts.SyntaxKind.StaticKeyword,
            ) === true
        return privateMember && !staticMember
      })
      if (!barrier) {
        report(
          'java-style/nominal-class',
          '类必须以私有构造器或私有实例成员维持名义屏障；同构类禁止结构兼容。',
        )
      }
    }
    if (
      ts.isTypeReferenceNode(node) &&
      ts.isIdentifier(node.typeName) &&
      TypeRules.containerNames.has(node.typeName.text) &&
      !exempted(node)
    ) {
      for (const argument of node.typeArguments ?? []) {
        if (
          TypeRules.isOpaque(argument) ||
          (ts.isTypeReferenceNode(argument) &&
            ts.isIdentifier(argument.typeName) &&
            TypeRules.containerNames.has(argument.typeName.text))
        ) {
          report(
            'java-style/typed-dictionary',
            '字典的键和值应使用具体类型，嵌套结构请声明具名接口。',
          )
          break
        }
      }
    }
    if (
      ts.isIndexSignatureDeclaration(node) &&
      TypeRules.isOpaque(node.type) &&
      !exempted(node)
    ) {
      report('java-style/typed-dictionary', '索引签名应声明具体的值类型。')
    }
    if (ts.isTypeAliasDeclaration(node))
      report(
        'java-style/no-type-alias',
        '禁止 type 类型别名；有限值域使用 enum，对象契约使用 interface，行为使用 class。',
      )
    if (node.kind === ts.SyntaxKind.AnyKeyword)
      report('java-style/no-any', '禁止 any；输入边界使用具名 schema 收窄，内部使用明确类型。')
    if (
      ts.isConditionalTypeNode(node) ||
      ts.isInferTypeNode(node) ||
      ts.isMappedTypeNode(node) ||
      ts.isTemplateLiteralTypeNode(node)
    )
      report(
        'java-style/no-computed-type',
        '禁止动态类型计算；声明具名 interface、enum 或 class。',
      )
  }

  private static isOpaque(node: ts.TypeNode): boolean {
    if (
      node.kind === ts.SyntaxKind.AnyKeyword ||
      node.kind === ts.SyntaxKind.UnknownKeyword ||
      node.kind === ts.SyntaxKind.ObjectKeyword
    ) {
      return true
    }
    if (ts.isUnionTypeNode(node)) {
      return node.types.some((member: ts.TypeNode): boolean => TypeRules.isOpaque(member))
    }
    return false
  }
}
