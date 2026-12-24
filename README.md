# ts-java-rules

Java-style checks for TypeScript projects. MIT licensed, ESM, built and tested with TypeScript 6.0.3, ESLint 10.10 and Node 24. Includes TypeScript sources and declarations. The rule engine uses `@bloodyowl/boxed` for optional values.

```sh
npm install --save-dev ts-java-rules typescript eslint typescript-eslint
```

## ESLint flat config

```js
import tseslint from 'typescript-eslint'
import { JavaStyle } from 'ts-java-rules'

const { restrictedSyntax, namedFailure } = JavaStyle.syntax()
export default [
  ...tseslint.configs.strictTypeChecked,
  {
    files: ['**/*.ts'],
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      ...JavaStyle.rules,
      ...JavaStyle.catchRules(),
      'no-restricted-syntax': [...restrictedSyntax, namedFailure],
    },
  },
]
```

This enforces explicit annotations and accessibility, private mutable state, read-only collection inputs, strict booleans, no non-null assertions or optional members, named errors and cause preservation. Pass custom error constructors and their options argument positions to `catchRules`. Hosts can supply additional top-level and named-export exclusion selectors to `syntax`.

## Compiler checks

Run these separately from ESLint. Reuse a strict TypeScript Program. Pass only the application files you want analyzed. Include the root class in that Program and give it a private brand so unrelated errors are distinct.

```js
import ts from 'typescript'
import { CheckedExceptionRules, FieldPresence, StaticRules, StyleRule, TypeRules } from 'ts-java-rules'

export function check(program, sources, exceptionRootSymbol) {
  const exceptions = new CheckedExceptionRules(program, { symbol: exceptionRootSymbol })
  const findings = []
  for (const source of sources) {
    const report = diagnostic => findings.push(diagnostic)
    const visit = node => {
      TypeRules.checkNode(node, report, () => false)
      ts.forEachChild(node, visit)
    }
    visit(source)
    for (const rule of [StyleRule.Union, StyleRule.Unknown, StyleRule.Catch])
      findings.push(...StaticRules.check(source, '', rule))
    findings.push(...exceptions.check(source))
  }
  findings.push(...FieldPresence.check(program, sources))
  return findings
}
```

* `FallbackRule.check(source)` checks that each nullish default has a reason on its owning declaration. `AccessRules.listSubscripts(program, source)` checks numeric access against actual list types.
* `TypeRules.checkNode` checks class identity, opaque dictionaries, type aliases, any and dynamic type computation. Its third argument marks exempt dictionary declarations.
* `StaticRules.check` compares declaration identities and occurrence counts against previous source text. Pass an empty string for strict checking. The optional boundary factory supplies external-input ranges and a host predicate for `StyleRule.Runtime`.
* `CheckedExceptionRules` follows declared JSDoc `@throws {ReadError}` contracts across TypeScript call signatures and checks direct throws, narrower branches first, coverage and final rethrow. It checks the selected exception hierarchy. Use `StyleRule.Catch` alongside it for explicit unknown bindings and syntax.
  Obtain the root class symbol from the same Program with `program.getTypeChecker().getSymbolAtLocation(rootClass.name)` and pass it as `symbol`. The package has no project paths or class-name assumptions.
* `FieldPresence.check` reports optional fields whose observed writes are all provably present. Include all writers in the input. It recognizes Boxed Option by default. Supply an `OptionContract` for a different Some/None declaration and its constructors. The rule does not perform whole-program reachability analysis.

See [the sample](test/sample.ts) and [behavior tests](test/rules.test.mjs). To develop, run `npm ci`, `npm run build` and `npm test`.

## Releases

GitHub Actions in `publish.yml` builds, tests and packages every main push and pull request.
A version tag such as `v0.1.1` publishes the verified tarball through npm Trusted Publishing.
The tag must match `package.json`. Configure the npm trusted publisher for
`Lysander972/ts-java-rules` and workflow `publish.yml`. No npm token is stored in CI.

## ESLint plugins

Import `unicorn`, `eslintComments` from `ts-java-rules/eslint` to register the shared plugins in flat config. The rules package pins the plugin versions. Loading the TypeScript checks alone does not load these plugins. The consumer supplies ESLint, TypeScript and typescript-eslint.
