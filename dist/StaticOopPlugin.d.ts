import type { Rule, Linter } from 'eslint';
import { type OptionContract } from './FieldPresence.js';
export interface StaticOopOptions {
    files?: readonly string[];
    tests?: readonly string[];
    typed?: boolean;
    parserOptions?: Linter.ParserOptions;
    exceptionRoot?: {
        file: string;
        name: string;
    };
    errorClassNames?: readonly {
        name: string;
        argumentPosition: number;
    }[];
    optionContract?: OptionContract;
    baseline?: ReadonlyMap<string, string>;
    strict?: boolean;
    topLevelExceptions?: string;
    exportExceptions?: string;
    dictionaryTag?: string;
    externalInputTag?: string;
    modulePathTag?: string;
}
export declare function createPlugin(options: StaticOopOptions): {
    meta: {
        name: string;
        version: string;
    };
    rules: {
        declarations: Rule.RuleModule;
        'no-type-assertion': Rule.RuleModule;
        'named-exports': Rule.RuleModule;
        'named-errors': Rule.RuleModule;
        'no-inline-object': Rule.RuleModule;
        'nominal-class': Rule.RuleModule;
        'typed-dictionary': Rule.RuleModule;
        'no-type-alias': Rule.RuleModule;
        'no-any': Rule.RuleModule;
        'no-computed-type': Rule.RuleModule;
        "no-union": Rule.RuleModule;
        "no-reflection": Rule.RuleModule;
        "no-internal-unknown": Rule.RuleModule;
        "catch-dispatch": Rule.RuleModule;
        'require-fallback-reason': Rule.RuleModule;
        'list-subscript': Rule.RuleModule;
        'checked-exceptions': Rule.RuleModule;
        'no-redundant-option': Rule.RuleModule;
    };
};
