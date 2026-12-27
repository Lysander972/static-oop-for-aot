import type { Linter } from 'eslint';
export interface RestrictedSelector {
    readonly selector: string;
    readonly message: string;
}
export declare class JavaStyle {
    private constructor();
    static readonly rules: Linter.RulesRecord;
    static catchRules(errorClassNames?: readonly {
        name: string;
        argumentPosition: number;
    }[]): Linter.RulesRecord;
    static syntax(topLevelExceptions?: string, exportExceptions?: string): {
        typeAssertion: RestrictedSelector;
        exportedDeclarations: RestrictedSelector;
        restrictedSyntax: RestrictedSelector[];
        namedFailure: RestrictedSelector;
    };
    static attributes(paths: readonly string[], names: readonly string[]): string;
}
