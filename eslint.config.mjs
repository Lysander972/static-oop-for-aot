import { staticOop } from 'static-oop-for-aot'

export default [
  ...staticOop({
    files: ['src/**/*.ts'],
    rules: {
      'static-oop/no-inline-object': false,
      'static-oop/require-fallback-reason': false,
      'static-oop/checked-exceptions': false,
      'static-oop/no-reflection': false,
      'static-oop/declarations': false,
      'static-oop/no-union': false,
      'static-oop/named-errors': false,
      'static-oop/named-exports': false,
      'static-oop/no-type-alias': false,
      'static-oop/no-type-assertion': false,
      '@typescript-eslint/typedef': false,
      '@typescript-eslint/explicit-function-return-type': false,
      '@typescript-eslint/strict-boolean-expressions': false,
      '@typescript-eslint/no-unnecessary-condition': false,
      'static-oop/nominal-class': false,
    },
  }),
  {
    files: ['src/index.ts'],
    rules: { 'static-oop/no-computed-type': 'off' },
  },
]
