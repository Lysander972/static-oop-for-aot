import tseslint from 'typescript-eslint';
import unicorn from 'eslint-plugin-unicorn';
import eslintComments from '@eslint-community/eslint-plugin-eslint-comments';
import { StaticOop } from './StaticOop.js';
import { createPlugin } from './StaticOopPlugin.js';
import { pluginNamespace } from './StaticDispatch.js';
export { pluginNamespace, StaticDispatch } from './StaticDispatch.js';
const plugin = createPlugin({});
const typescript = ['**/*.{ts,tsx,mts,cts}'];
const rule = (name) => pluginNamespace + '/' + name;
export function staticOop(options) {
    const current = options ? createPlugin(options) : plugin;
    const implementation = options?.files ?? typescript;
    const typed = options?.typed ?? true;
    const rules = Object.fromEntries(Object.keys(current.rules).map(name => [rule(name), 'error']));
    const configs = [
        {
            name: rule('plugins'),
            plugins: { [pluginNamespace]: current, unicorn, 'eslint-comments': eslintComments },
        },
        {
            name: rule('typescript'),
            files: typescript,
            languageOptions: {
                parser: tseslint.parser,
                parserOptions: { jsDocParsingMode: 'all', ...(options?.parserOptions ?? (typed ? { projectService: true } : {})) },
            },
            plugins: { '@typescript-eslint': tseslint.plugin },
            rules: {
                ...StaticOop.rules,
                'eslint-comments/no-use': ['error', { allow: ['eslint-disable-next-line'] }],
                'eslint-comments/require-description': 'error',
                [rule('declarations')]: 'error',
                [rule('no-type-assertion')]: 'error',
                [rule('named-exports')]: 'error',
                [rule('no-union')]: 'error',
            },
        },
        {
            name: rule('fallback'),
            files: [...implementation, ...(options?.tests ?? [])],
            rules: { [rule('require-fallback-reason')]: 'error' },
        },
        {
            name: rule('implementation'),
            files: [...implementation],
            rules: {
                ...rules,
                ...StaticOop.catchRules(options?.errorClassNames),
                'unicorn/no-useless-fallback-in-spread': 'error',
                ...(!typed && {
                    [rule('checked-exceptions')]: 'off',
                    [rule('list-subscript')]: 'off',
                    [rule('no-redundant-option')]: 'off',
                }),
            },
        },
        ...(!typed ? [{ ...tseslint.configs.disableTypeChecked, files: typescript }] : []),
    ];
    return configs.filter(entry => entry.files?.length !== 0);
}
const eslintPlugin = Object.assign(plugin, { configs: { recommended: staticOop() } });
export default eslintPlugin;
