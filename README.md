# static-oop-for-aot

An ESLint flat config for static OOP TypeScript aimed at AOT compilation. Install it alongside ESLint, TypeScript and typescript-eslint.

```sh
npm install -D static-oop-for-aot eslint typescript typescript-eslint
```

In a project with a tsconfig.json, use one entry in eslint.config.mjs.

```js
import plugin from 'static-oop-for-aot'

export default [ ...plugin.configs.recommended ]
```

To check a specific exception hierarchy, use the configurable preset.

```js
import { staticOop } from 'static-oop-for-aot'

export default [
  ...staticOop({
    files: ['src/**/*.ts'],
    exceptionRoot: { file: 'src/errors.ts', name: 'AppError' },
  }),
]
```

Run ESLint normally. The preset uses the TypeScript project service by default. You can supply parserOptions to share an existing project. The default exception root is Error. A configured root must resolve to a class in that project.

The rules keep class identity, member access and exception flow static so an AOT compiler can see every dispatch. They check explicit types, named class layouts, immutable inputs, dictionary contracts, union types, static access and list indexing. Checked exceptions flow through calls, JSDoc @throws contracts and typed catch branches. The catch chain must end by rethrowing the original binding. Optional fields use @bloodyowl/boxed by default. The optional optionContract describes the declaration suffix and constructors of another Option implementation. Each nullish default requires a reason on its owning declaration via @fallback.

`static-oop/no-reflection` requires stable class layouts. Use named class declarations, fixed base classes, overrides and ordinary `instanceof`. Class expressions, decorators, prototype access or replacement, `Reflect`, `Proxy` and `Symbol.hasInstance` are rejected. Iteration protocols and normal getters and setters remain available. Emitters can reuse `StaticDispatch.violates(node, () => checker)` from the package on TypeScript AST nodes before generating code.

Use `staticOop({ rules: 'all' })` to enable every check or `staticOop({ rules: { 'static-oop/no-union': false, 'no-eval': true } })` to switch individual checks. Keys use the complete ESLint rule ID. Switches apply to every scope where the preset registers the rule and preserve its options. Syntax-only mode always excludes checks requiring a TypeScript program.

The typed rule rejects writes to declared instance and static methods, including assignment through a typed alias, destructuring, deletion and overlapping `Object.assign` keys. Override methods in a subclass. Keep replaceable callbacks in function-valued fields. Setters and ordinary data fields remain writable.

When passing or returning an object, preserve its method signatures. A method such as `run(): number` can satisfy another method signature or `readonly run: () => number`. A writable `run: () => number` would allow callers to replace the method, so the checker reports the conversion itself.

Emitters can construct `new DispatchPlan(program.getTypeChecker(), sources)` once per program. `plan.isIntermediate(declaration)` identifies internal base classes used only for inheritance, types or ordinary `instanceof`. A constructor passed to a factory, exported, stored or constructed retains its inherited slots. The plan preserves the prototype chain and assumes the emitter has checked `StaticDispatch.violates`.

`npm run check` builds the local plugin, checks the architecture with requirements-trace and lints src with that build. The preset includes Unicorn and ESLint Comments. The optional baseline is a map of project-relative paths to previous source text. Without it, checks apply to all declarations. The typed option defaults to true. Setting it to false is for syntax-only use without a TypeScript project.
