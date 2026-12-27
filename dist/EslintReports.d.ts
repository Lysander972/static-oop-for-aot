import type { Rule } from 'eslint';
import { Diagnostic } from './Diagnostic.js';
export declare class EslintReports {
    private constructor();
    static forFile(context: Rule.RuleContext, issues: readonly Diagnostic[]): void;
}
