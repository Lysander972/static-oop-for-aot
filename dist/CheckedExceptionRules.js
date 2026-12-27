import ts from 'typescript';
import assert from 'node:assert/strict';
import { Option } from '@bloodyowl/boxed';
import path from 'node:path';
export class CheckedExceptionRules {
    program;
    root;
    constructor(program, root) {
        this.program = program;
        this.root = root;
    }
    check(source) {
        const { program, root } = this;
        const checker = program.getTypeChecker();
        const findings = { entries: [], caught: new Map() };
        const visit = (node) => {
            if (ts.isFunctionLike(node)) {
                CheckedExceptionRules.validateThrowsTags(node, program, checker, root, findings);
                switch (node.kind) {
                    case ts.SyntaxKind.FunctionDeclaration:
                    case ts.SyntaxKind.MethodDeclaration:
                    case ts.SyntaxKind.Constructor:
                    case ts.SyntaxKind.GetAccessor:
                    case ts.SyntaxKind.SetAccessor:
                    case ts.SyntaxKind.FunctionExpression:
                    case ts.SyntaxKind.ArrowFunction:
                        if (node.body)
                            CheckedExceptionRules.checkFunction(node, program, checker, root, findings);
                        break;
                    case ts.SyntaxKind.MethodSignature:
                    case ts.SyntaxKind.CallSignature:
                    case ts.SyntaxKind.ConstructSignature:
                    case ts.SyntaxKind.IndexSignature:
                    case ts.SyntaxKind.FunctionType:
                    case ts.SyntaxKind.ConstructorType:
                    case ts.SyntaxKind.JSDocFunctionType:
                        break;
                }
            }
            ts.forEachChild(node, visit);
        };
        visit(source);
        return findings.entries;
    }
    static checkFunction(declaration, program, checker, root, findings) {
        const body = declaration.body;
        assert(body);
        const declared = CheckedExceptionRules.throwsTypes(declaration, program, checker, root);
        const actual = CheckedExceptionRules.effects(body, declaration, program, checker, root, findings);
        const escaping = actual.filter((exception) => !exception.rethrowBinding);
        const reported = new Set();
        for (const exception of escaping) {
            const symbol = exception.type.getSymbol();
            assert(symbol);
            if (escaping.some((other) => other.type.getSymbol() !== symbol &&
                CheckedExceptionRules.inherits(exception.type, other.type, checker)))
                continue;
            if (!declared.some((candidate) => CheckedExceptionRules.inherits(exception.type, candidate.type, checker)) &&
                !reported.has(symbol)) {
                reported.add(symbol);
                findings.entries.push({
                    position: declaration.getStart(),
                    message: '缺少覆盖 ' + checker.typeToString(exception.type) + ' 的 JSDoc @throws 契约。',
                });
            }
        }
    }
    static validateThrowsTags(declaration, program, checker, root, findings) {
        const tags = CheckedExceptionRules.jsDocTags(declaration);
        for (const tag of tags) {
            if (tag.tagName.text !== 'throws')
                continue;
            if (!ts.isJSDocThrowsTag(tag) || !tag.typeExpression) {
                findings.entries.push({
                    position: tag.getStart(),
                    message: '@throws 必须声明异常类型。',
                });
                continue;
            }
            for (const member of CheckedExceptionRules.contractMembers(tag.typeExpression.type, program, checker)) {
                if (CheckedExceptionRules.checkedType(member, root, checker).isNone()) {
                    findings.entries.push({
                        position: tag.getStart(),
                        message: '@throws 类型必须继承 ' + checker.typeToString(root) + '。',
                    });
                }
            }
        }
    }
    static throwsTypes(declaration, program, checker, root) {
        return CheckedExceptionRules.jsDocTags(declaration).flatMap((tag) => {
            if (!ts.isJSDocThrowsTag(tag) || !tag.typeExpression)
                return [];
            const members = CheckedExceptionRules.contractMembers(tag.typeExpression.type, program, checker);
            return members.flatMap((member) => {
                const checked = CheckedExceptionRules.checkedType(member, root, checker);
                return checked.isSome()
                    ? [{ type: checked.value, node: tag, rethrowBinding: false }]
                    : [];
            });
        });
    }
    static checkedType(type, root, checker) {
        const alias = Option.fromUndefined(type.aliasSymbol);
        const constraint = (type.flags & ts.TypeFlags.TypeParameter) !== 0
            ? Option.fromUndefined(checker.getBaseConstraintOfType(type))
            : Option.Some(alias.isSome() ? checker.getApparentType(type) : type);
        if (constraint.isSome() &&
            (constraint.value.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) === 0 &&
            (CheckedExceptionRules.inherits(constraint.value, root, checker) ||
                checker.isTypeAssignableTo(constraint.value, root)))
            return constraint;
        return Option.None();
    }
    static contractMembers(node, program, checker) {
        const type = CheckedExceptionRules.contractType(node, program, checker);
        return type.isUnion() ? type.types : [type];
    }
    static contractType(node, program, checker) {
        const type = checker.getTypeFromTypeNode(node);
        if ((type.flags & ts.TypeFlags.Any) === 0 ||
            !ts.isImportTypeNode(node) ||
            !ts.isLiteralTypeNode(node.argument) ||
            !ts.isStringLiteral(node.argument.literal))
            return type;
        const importedName = Option.fromUndefined(node.qualifier);
        if (importedName.isNone())
            return type;
        const host = {
            ...ts.sys,
            directoryExists: (directoryName) => ts.sys.directoryExists(directoryName) ||
                program.getSourceFiles().some((source) => {
                    const relative = path.relative(directoryName, source.fileName);
                    return (!path.isAbsolute(relative) &&
                        relative !== '..' &&
                        !relative.split(path.sep).includes('..'));
                }),
            fileExists: (fileName) => program.getSourceFile(fileName) !== undefined || ts.sys.fileExists(fileName),
            readFile: (fileName) => Option.fromUndefined(program.getSourceFile(fileName)).match({
                Some: (source) => source.text,
                None: () => ts.sys.readFile(fileName),
            }),
        };
        const resolved = Option.fromUndefined(ts.resolveModuleName(node.argument.literal.text, node.getSourceFile().fileName, program.getCompilerOptions(), host).resolvedModule);
        if (resolved.isNone())
            return type;
        const source = Option.fromUndefined(program.getSourceFile(resolved.value.resolvedFileName));
        if (source.isNone())
            return type;
        let symbol = Option.fromUndefined(checker.getSymbolAtLocation(source.value));
        const names = [];
        let qualifier = importedName.value;
        while (ts.isQualifiedName(qualifier)) {
            names.unshift(qualifier.right.text);
            qualifier = qualifier.left;
        }
        names.unshift(qualifier.text);
        for (const name of names) {
            if (symbol.isNone())
                return type;
            symbol = Option.fromUndefined(checker
                .getExportsOfModule(symbol.value)
                .find((item) => item.name === name));
            if (symbol.isSome() && (symbol.value.flags & ts.SymbolFlags.Alias) !== 0)
                symbol = Option.Some(checker.getAliasedSymbol(symbol.value));
        }
        return symbol.isNone() ? type : checker.getDeclaredTypeOfSymbol(symbol.value);
    }
    static jsDocTags(declaration) {
        const direct = ts.getJSDocTags(declaration);
        const parent = (ts.isArrowFunction(declaration) || ts.isFunctionExpression(declaration)) &&
            ts.isVariableDeclaration(declaration.parent)
            ? Option.Some(declaration.parent)
            : Option.None();
        return parent.isSome() ? [...direct, ...ts.getJSDocTags(parent.value)] : direct;
    }
    static effects(body, owner, program, checker, root, findings) {
        const effects = [];
        const collect = (node) => {
            if (node !== body && ts.isFunctionLike(node))
                return;
            if (ts.isTryStatement(node)) {
                const attempted = CheckedExceptionRules.effects(node.tryBlock, owner, program, checker, root, findings);
                const caught = Option.fromUndefined(node.catchClause);
                effects.push(...(caught.isSome()
                    ? CheckedExceptionRules.catchEffects(caught.value, attempted, owner, program, checker, root, findings)
                    : attempted));
                const finalizer = Option.fromUndefined(node.finallyBlock);
                if (finalizer.isSome())
                    effects.push(...CheckedExceptionRules.effects(finalizer.value, owner, program, checker, root, findings));
                return;
            }
            if (ts.isThrowStatement(node))
                effects.push(...CheckedExceptionRules.throwEffects(node.expression, checker, root, findings));
            if (ts.isCallExpression(node) || ts.isNewExpression(node))
                effects.push(...CheckedExceptionRules.callEffects(node, program, checker, root));
            ts.forEachChild(node, collect);
        };
        collect(body);
        return CheckedExceptionRules.uniqueTypes(effects, checker);
    }
    static throwEffects(expression, checker, root, findings) {
        const symbol = ts.isIdentifier(expression)
            ? Option.fromUndefined(checker.getSymbolAtLocation(expression))
            : Option.None();
        if (symbol.isSome()) {
            const caught = Option.fromUndefined(findings.caught.get(symbol.value));
            if (caught.isSome())
                return CheckedExceptionRules.narrowCaught(caught.value, checker.getTypeAtLocation(expression), checker);
        }
        const thrown = CheckedExceptionRules.expressionTypes(expression, checker, root);
        if (thrown.length === 0 &&
            symbol.isSome() &&
            symbol.value.declarations?.some((declaration) => ts.isVariableDeclaration(declaration) && ts.isCatchClause(declaration.parent)) === true)
            return [
                { type: checker.getTypeAtLocation(expression), node: expression, rethrowBinding: true },
            ];
        return thrown;
    }
    static narrowCaught(caught, narrowed, checker) {
        const members = narrowed.isUnion() ? narrowed.types : [narrowed];
        const effects = [];
        for (const exception of caught) {
            for (const member of members) {
                if (CheckedExceptionRules.inherits(exception.type, member, checker))
                    effects.push(exception);
                else if (CheckedExceptionRules.inherits(member, exception.type, checker))
                    effects.push({ ...exception, type: member });
            }
        }
        return effects;
    }
    static callEffects(node, program, checker, root) {
        const declaration = Option.fromUndefined(checker.getResolvedSignature(node)?.declaration);
        return declaration.isSome()
            ? CheckedExceptionRules.throwsTypes(declaration.value, program, checker, root)
            : [];
    }
    static catchEffects(clause, attempted, owner, program, checker, root, findings) {
        const binding = Option.fromUndefined(clause.variableDeclaration);
        const rootBranches = clause.block.statements
            .filter(ts.isIfStatement)
            .filter((branch) => CheckedExceptionRules.branchType(branch.expression, binding, checker, root).isSome());
        if (attempted.length === 0 && rootBranches.length === 0)
            return CheckedExceptionRules.effects(clause.block, owner, program, checker, root, findings);
        const parsed = CheckedExceptionRules.dispatch(clause, binding, checker, root);
        if (parsed.isNone()) {
            findings.entries.push({
                position: clause.getStart(),
                message: '受检异常捕获必须使用按类型分派并以直接重抛收尾的 if 链。',
            });
            return [
                ...attempted,
                ...CheckedExceptionRules.effects(clause.block, owner, program, checker, root, findings).filter((effect) => !effect.rethrowBinding),
            ];
        }
        const dispatch = parsed.value;
        CheckedExceptionRules.checkBranchOrder(dispatch.branches, checker, findings);
        const uncovered = dispatch.passthrough ? [...attempted] : [];
        uncovered.push(...CheckedExceptionRules.uncoveredExceptions(clause, dispatch.passthrough ? [] : attempted, dispatch.branches, checker, findings));
        assert(binding.isSome());
        const symbol = checker.getSymbolAtLocation(binding.value.name);
        assert(symbol);
        const earlier = [];
        for (const branch of dispatch.branches) {
            const matching = [];
            for (const exception of attempted) {
                const type = CheckedExceptionRules.inherits(exception.type, branch.type, checker)
                    ? exception.type
                    : branch.type;
                if (CheckedExceptionRules.inherits(type, exception.type, checker) &&
                    earlier.every((parent) => !CheckedExceptionRules.inherits(type, parent, checker)))
                    matching.push({ ...exception, type });
            }
            findings.caught.set(symbol, matching);
            uncovered.push(...CheckedExceptionRules.effects(branch.body, owner, program, checker, root, findings));
            findings.caught.delete(symbol);
            earlier.push(branch.type);
        }
        return CheckedExceptionRules.uniqueTypes(uncovered, checker);
    }
    static uncoveredExceptions(clause, attempted, branches, checker, findings) {
        const uncovered = [];
        for (const exception of attempted) {
            const branch = Option.fromUndefined(branches.find((candidate) => CheckedExceptionRules.inherits(exception.type, candidate.type, checker)));
            if (branch.isNone()) {
                findings.entries.push({
                    position: clause.getStart(),
                    message: '分派链未覆盖 try 调用声明的异常类型 ' + checker.typeToString(exception.type) + '.',
                });
                uncovered.push(exception);
            }
        }
        return uncovered;
    }
    static checkBranchOrder(branches, checker, findings) {
        for (const [index, current] of branches.entries()) {
            for (const earlier of branches.slice(0, index)) {
                if (CheckedExceptionRules.inherits(current.type, earlier.type, checker))
                    findings.entries.push({
                        position: current.body.getStart(),
                        message: '异常分支必须按具体派生类型到父类型排列。',
                    });
            }
        }
    }
    static dispatch(clause, binding, checker, root) {
        if (binding.isNone() ||
            !ts.isIdentifier(binding.value.name) ||
            clause.block.statements.length !== 1)
            return Option.None();
        const first = clause.block.statements[0];
        assert(first);
        if (ts.isThrowStatement(first) &&
            ts.isIdentifier(first.expression) &&
            first.expression.text === binding.value.name.text)
            return Option.Some({ branches: [], passthrough: true });
        if (!ts.isIfStatement(first))
            return Option.None();
        const branches = [];
        let current = first;
        for (;;) {
            const type = CheckedExceptionRules.branchType(current.expression, binding, checker, root);
            if (type.isNone())
                return Option.None();
            branches.push({ type: type.value, body: current.thenStatement });
            const otherwise = Option.fromUndefined(current.elseStatement);
            if (otherwise.isNone())
                return Option.None();
            if (ts.isIfStatement(otherwise.value)) {
                current = otherwise.value;
                continue;
            }
            if (!ts.isBlock(otherwise.value) || otherwise.value.statements.length !== 1)
                return Option.None();
            const rethrow = otherwise.value.statements[0];
            assert(rethrow);
            if (!ts.isThrowStatement(rethrow) ||
                !ts.isIdentifier(rethrow.expression) ||
                rethrow.expression.text !== binding.value.name.text)
                return Option.None();
            return Option.Some({ branches, passthrough: false });
        }
    }
    static branchType(expression, binding, checker, root) {
        if (binding.isNone() ||
            !ts.isIdentifier(binding.value.name) ||
            !ts.isBinaryExpression(expression) ||
            expression.operatorToken.kind !== ts.SyntaxKind.InstanceOfKeyword ||
            !ts.isIdentifier(expression.left) ||
            expression.left.text !== binding.value.name.text)
            return Option.None();
        const signatures = checker
            .getTypeAtLocation(expression.right)
            .getConstructSignatures();
        const signature = Option.fromUndefined(signatures[0]);
        if (signature.isNone())
            return Option.None();
        const type = checker.getReturnTypeOfSignature(signature.value);
        return CheckedExceptionRules.inherits(type, root, checker) ||
            CheckedExceptionRules.inherits(root, type, checker)
            ? Option.Some(type)
            : Option.None();
    }
    static expressionTypes(expression, checker, root) {
        const type = checker.getTypeAtLocation(expression);
        const members = type.isUnion() ? type.types : [type];
        return members
            .filter((member) => CheckedExceptionRules.inherits(member, root, checker))
            .map((member) => ({
            type: member,
            node: expression,
            rethrowBinding: false,
        }));
    }
    static uniqueTypes(exceptions, checker) {
        const unique = [];
        for (const exception of exceptions) {
            if (!unique.some((candidate) => ((!ts.isIdentifier(exception.node) && !ts.isIdentifier(candidate.node)) ||
                (ts.isIdentifier(exception.node) &&
                    ts.isIdentifier(candidate.node) &&
                    checker.getSymbolAtLocation(exception.node) ===
                        checker.getSymbolAtLocation(candidate.node))) &&
                CheckedExceptionRules.inherits(exception.type, candidate.type, checker) &&
                CheckedExceptionRules.inherits(candidate.type, exception.type, checker)))
                unique.push(exception);
        }
        return unique;
    }
    static inherits(type, parent, checker) {
        const parentSymbol = Option.fromUndefined(parent.getSymbol());
        const pending = [type];
        const visited = new Set();
        while (pending.length > 0) {
            const current = pending.pop();
            assert(current);
            const symbol = Option.fromUndefined(current.getSymbol());
            if (symbol.isNone() || visited.has(symbol.value))
                continue;
            if (parentSymbol.isSome() &&
                symbol.value === parentSymbol.value &&
                checker.isTypeAssignableTo(current, parent))
                return true;
            visited.add(symbol.value);
            const bases = Option.fromUndefined(checker.getDeclaredTypeOfSymbol(symbol.value).getBaseTypes());
            if (bases.isSome())
                pending.push(...bases.value);
        }
        return false;
    }
}
