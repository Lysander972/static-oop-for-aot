import { staticOop } from 'static-oop-for-aot'

export default [
  {
    files: ['*.mjs'],
    rules: {
      eqeqeq: ['error', 'always'],
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'Program > VariableDeclaration, Program > ExportNamedDeclaration > VariableDeclaration',
          message: '禁止顶层变量声明，包括导出的变量。',
        },
      ],
    },
  },
  ...staticOop({
    files: ['src/**/*.ts'],
    externalInputTag: 'externalInput',
    rules: 'all',
    whitelist: {
      eslint: true,
      'ts-api-utils': true,
      'typescript-eslint': true,
      'eslint-plugin-unicorn': true,
      '@eslint-community/eslint-plugin-eslint-comments': true,
      'eslint-plugin-jsdoc': true,
      '@eslint/core': true,
      node: true,
      '@bloodyowl/boxed': true,
      Error: true,
      Object: true,
      Partial: true,
      Record: true,
    },
  }),
]
