import ts from 'typescript';
export class FallbackRule {
    constructor() { }
    static check(sourceFile, emit) {
        const report = (node, message) => emit(node.getStart(sourceFile), message);
        const fallbackTag = 'fallback';
        const visit = (node, remaining) => {
            if (node.kind === ts.SyntaxKind.QuestionQuestionToken ||
                node.kind === ts.SyntaxKind.QuestionQuestionEqualsToken) {
                if (remaining > 0)
                    return remaining - 1;
                report(node, '空值兜底须在所属方法声明逐处登记 @fallback 并说明理由。');
                return 0;
            }
            const newScope = ts.isFunctionLike(node);
            let available = newScope ? 0 : remaining;
            const ownsFallbacks = ts.isFunctionDeclaration(node) ||
                ts.isMethodDeclaration(node) ||
                ts.isConstructorDeclaration(node) ||
                ts.isGetAccessorDeclaration(node) ||
                ts.isSetAccessorDeclaration(node);
            for (const tag of ts.getJSDocTags(node)) {
                if (tag.tagName.text !== fallbackTag)
                    continue;
                const reason = ts.getTextOfJSDocComment(tag.comment);
                if (ownsFallbacks && reason) {
                    available += 1;
                }
                else {
                    report(tag, '@fallback 必须在所属方法声明上说明缺失条件和默认值的业务理由。');
                }
            }
            ts.forEachChild(node, (child) => {
                available = visit(child, available);
            });
            return newScope ? remaining : available;
        };
        visit(sourceFile, 0);
    }
}
