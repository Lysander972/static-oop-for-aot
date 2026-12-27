import path from 'node:path';
import { Diagnostic } from './Diagnostic.js';
export class EslintReports {
    constructor() { }
    static forFile(context, issues) {
        const file = path.normalize(context.filename);
        for (const issue of issues) {
            if (path.normalize(issue.filePath) !== file)
                continue;
            context.report({
                loc: { line: issue.line, column: issue.column - 1 },
                message: issue.message,
            });
        }
    }
}
