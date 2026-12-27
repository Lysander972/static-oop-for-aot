import ts from 'typescript';
import { Option } from '@bloodyowl/boxed';
export var StyleRule;
(function (StyleRule) {
    StyleRule["Union"] = "no-union";
    StyleRule["Catch"] = "catch-dispatch";
    StyleRule["Unknown"] = "no-internal-unknown";
    StyleRule["Runtime"] = "no-reflection";
})(StyleRule || (StyleRule = {}));
const messages = {
    [StyleRule.Union]: '禁止新增联合类型或联合投影；可空使用 Option，有限值域直接使用枚举。',
    [StyleRule.Catch]: 'catch 的绑定使用显式 unknown；类型分派使用 if 链并在最终 else 原样重抛。',
    [StyleRule.Unknown]: 'unknown 只允许用于 catch 或已说明理由的外部输入边界。',
    [StyleRule.Runtime]: '禁止动态基类、装饰器、原型反射、自定义 instanceof、计算键和属性存在性探测；使用具名成员、静态继承或具名集合。',
};
export class StaticRules {
    constructor() { }
    static check(sourceFile, baseline, rule, report, boundaries) {
        if (sourceFile.text === baseline)
            return;
        const relativePath = sourceFile.fileName;
        const previous = new Map();
        for (const finding of StaticRules.findings(ts.createSourceFile(relativePath, baseline, ts.ScriptTarget.Latest, true), rule, boundaries)) {
            const count = Option.fromUndefined(previous.get(finding.identity));
            previous.set(finding.identity, count.isSome() ? count.value + 1 : 1);
        }
        for (const finding of StaticRules.findings(sourceFile, rule, boundaries)) {
            const count = Option.fromUndefined(previous.get(finding.identity));
            if (count.isSome() && count.value > 0) {
                previous.set(finding.identity, count.value - 1);
            }
            else {
                report(finding.position, messages[rule]);
            }
        }
    }
    static findings(sourceFile, rule, boundaries) {
        const findings = [];
        const printer = ts.createPrinter({ removeComments: true });
        const scope = [];
        const context = boundaries(sourceFile);
        const visit = (node) => {
            const name = ts.isDeclarationStatement(node) ||
                ts.isFunctionLike(node) ||
                ts.isClassExpression(node) ||
                ts.isVariableDeclaration(node) ||
                ts.isPropertyDeclaration(node) ||
                ts.isPropertySignature(node) ||
                ts.isParameter(node) ||
                ts.isTypeParameterDeclaration(node) ||
                ts.isBindingElement(node)
                ? Option.fromUndefined(ts.getNameOfDeclaration(node))
                : Option.None();
            if (name.isSome()) {
                scope.push(String(node.kind) +
                    ':' +
                    printer.printNode(ts.EmitHint.Unspecified, name.value, sourceFile));
            }
            if (rule === StyleRule.Union && ts.isUnionTypeNode(node)) {
                const members = node.types
                    .map((member) => printer.printNode(ts.EmitHint.Unspecified, member, sourceFile))
                    .sort((left, right) => left.localeCompare(right));
                findings.push({
                    identity: JSON.stringify([scope, StaticRules.parentKind(node), members]),
                    position: node.getStart(sourceFile),
                });
            }
            if (rule === StyleRule.Union
                ? StaticRules.isUnionProjection(node)
                : rule === StyleRule.Runtime
                    ? context.isRuntimeReflection(node)
                    : rule === StyleRule.Catch
                        ? ts.isCatchClause(node) && StaticRules.violatesCatch(node)
                        : node.kind === ts.SyntaxKind.UnknownKeyword &&
                            !StaticRules.isRejectionBinding(node) &&
                            !context.externalInputs.some((range) => node.pos >= range.start && node.end <= range.end)) {
                findings.push({
                    identity: JSON.stringify([
                        scope,
                        StaticRules.parentKind(node),
                        printer.printNode(ts.EmitHint.Unspecified, node, sourceFile),
                    ]),
                    position: node.getStart(sourceFile),
                });
            }
            ts.forEachChild(node, visit);
            if (name.isSome())
                scope.pop();
        };
        visit(sourceFile);
        return findings;
    }
    static parentKind(node) {
        if (node.parent === undefined)
            return null;
        return node.parent.kind;
    }
    static isRejectionBinding(node) {
        const parameter = node.parent;
        if (ts.isVariableDeclaration(parameter))
            return ts.isCatchClause(parameter.parent);
        if (!ts.isParameter(parameter))
            return false;
        const callback = parameter.parent;
        const call = callback.parent;
        if ((!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) ||
            !ts.isCallExpression(call) ||
            !ts.isPropertyAccessExpression(call.expression) ||
            callback.parameters[0] !== parameter)
            return false;
        return ((call.expression.name.text === 'catch' && call.arguments[0] === callback) ||
            (call.expression.name.text === 'then' && call.arguments[1] === callback));
    }
    static violatesCatch(clause) {
        const binding = Option.fromUndefined(clause.variableDeclaration);
        if (binding.isNone())
            return false;
        const { name, type } = binding.value;
        if (!ts.isIdentifier(name) || type?.kind !== ts.SyntaxKind.UnknownKeyword)
            return true;
        const branches = clause.block.statements.filter(ts.isIfStatement);
        if (branches.length === 0)
            return false;
        if (branches.length !== 1 || clause.block.statements.length !== 1)
            return true;
        let current = branches[0];
        if (!current)
            return false;
        for (;;) {
            if (!StaticRules.matchesException(current.expression, name.text))
                return true;
            const otherwise = Option.fromUndefined(current.elseStatement);
            if (otherwise.isNone())
                return true;
            if (ts.isIfStatement(otherwise.value)) {
                current = otherwise.value;
            }
            else {
                if (!ts.isBlock(otherwise.value) || otherwise.value.statements.length !== 1)
                    return true;
                const rethrow = otherwise.value.statements[0];
                return (!rethrow ||
                    !ts.isThrowStatement(rethrow) ||
                    !ts.isIdentifier(rethrow.expression) ||
                    rethrow.expression.text !== name.text);
            }
        }
    }
    static matchesException(expression, binding) {
        const value = StaticRules.memberExpression(expression);
        if (!ts.isBinaryExpression(value))
            return false;
        const subject = StaticRules.memberExpression(value.left);
        return (value.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword &&
            ts.isIdentifier(subject) &&
            subject.text === binding);
    }
    static isUnionProjection(node) {
        if (ts.isTemplateLiteralTypeNode(node))
            return true;
        if (!ts.isIndexedAccessTypeNode(node))
            return false;
        let index = node.indexType;
        while (ts.isParenthesizedTypeNode(index))
            index = index.type;
        return (!ts.isLiteralTypeNode(index) ||
            (!ts.isStringLiteral(index.literal) && !ts.isNumericLiteral(index.literal)));
    }
    static memberExpression(expression) {
        let value = expression;
        while (ts.isParenthesizedExpression(value) ||
            ts.isAsExpression(value) ||
            ts.isTypeAssertionExpression(value) ||
            ts.isNonNullExpression(value) ||
            ts.isSatisfiesExpression(value))
            value = value.expression;
        return value;
    }
}
