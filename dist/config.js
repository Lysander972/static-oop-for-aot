import tseslint from 'typescript-eslint';
import unicorn from 'eslint-plugin-unicorn';
import eslintComments from '@eslint-community/eslint-plugin-eslint-comments';
import { JavaStyle } from './JavaStyle.js';
import { createPlugin } from './JavaStylePlugin.js';
const typescript = ['**/*.{ts,tsx,mts,cts}'];
export function javaStyle(options) {
    const current = createPlugin(options ?? {});
    const implementation = options?.files ?? typescript;
    const typed = options?.typed ?? true;
    const ruleNames = Object.keys(current.rules).filter((name) => name !== 'checked-exceptions' || options?.exceptionRoot !== undefined);
    const rules = Object.fromEntries(ruleNames.map((name) => [`java-style/${name}`, 'error']));
    const configs = [
        {
            name: 'java-style/plugins',
            plugins: { 'java-style': current, unicorn, 'eslint-comments': eslintComments },
        },
        {
            name: 'java-style/typescript',
            files: [...typescript],
            languageOptions: {
                parser: tseslint.parser,
                parserOptions: {
                    jsDocParsingMode: 'all',
                    ...(options?.parserOptions ?? (typed ? { projectService: true } : {})),
                },
            },
            plugins: { '@typescript-eslint': tseslint.plugin },
            rules: {
                ...JavaStyle.rules,
                'eslint-comments/no-use': ['error', { allow: ['eslint-disable-next-line'] }],
                'eslint-comments/require-description': 'error',
                'java-style/declarations': 'error',
                'java-style/no-type-assertion': 'error',
                'java-style/named-exports': 'error',
                'java-style/no-union': 'error',
            },
        },
        {
            name: 'java-style/fallback',
            files: [...implementation, ...(options?.tests ?? [])],
            rules: { 'java-style/require-fallback-reason': 'error' },
        },
        {
            name: 'java-style/implementation',
            files: [...implementation],
            rules: {
                ...rules,
                ...JavaStyle.catchRules(options?.errorClassNames),
                'unicorn/no-useless-fallback-in-spread': 'error',
                ...(!typed
                    ? {
                        'java-style/checked-exceptions': 'off',
                        'java-style/list-subscript': 'off',
                        'java-style/no-redundant-option': 'off',
                    }
                    : {}),
            },
        },
        ...(!typed ? [{ ...tseslint.configs.disableTypeChecked, files: [...typescript] }] : []),
    ];
    return configs.filter((entry) => entry.files?.length !== 0);
}
