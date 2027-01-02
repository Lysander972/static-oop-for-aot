# static-oop-for-aot

[AOT 语法子集](./AOT-SUBSET.md) 记录封闭世界的接受条件、语法集合、库符号集合、使用者扩展白名单，以及各规则的接受与拒绝形态。

An ESLint flat config for static OOP TypeScript aimed at AOT compilation. Install it alongside ESLint, TypeScript and typescript-eslint.

```sh
npm install -D static-oop-for-aot eslint typescript typescript-eslint
```

In a project with a tsconfig.json, use one entry in eslint.config.mjs.

```js
import plugin from 'static-oop-for-aot'

export default [ ...plugin.configs.recommended ]
```

Run ESLint normally. The preset uses the TypeScript project service by default.
Supply `parserOptions` to share an existing project.

## Configuration

Use `staticOop` to select files, switch individual checks or replace ESLint rule options.

```js
import { staticOop } from 'static-oop-for-aot'

export default staticOop({
  files: ['src/**/*.ts'],
  tests: ['src/**/*.test.ts'],
  ignores: ['src/generated/**'],
  syntax: { optionalMembers: false, definiteAssignmentAssertions: false },
  rules: {
    'static-oop/no-union': false,
    'no-param-reassign': ['warn', { props: false }],
    eqeqeq: ['error', 'always', { null: 'ignore' }],
  },
})
```

- `files` defaults to all TS, TSX, MTS and CTS files. Supplying it scopes the parser,
  plugins and rules together. Files matched by `tests` receive the shared TypeScript
  checks, including fallback documentation, and skip implementation checks even
  when they also match `files`. `ignores` excludes files from the entire preset.
- `rules: 'all'` enables every available check. In a rule map, `true` preserves
  the preset parameters, `false` disables the rule and an ESLint tuple replaces
  its severity and parameters. Omitted rules retain their defaults.
- `typed: false` skips rules that require a TypeScript program, including with
  `rules: 'all'`. Other ESLint configurations retain their own rule settings.
- `syntax` controls individual restrictions within `static-oop/declarations`
  (`typePredicates`, `optionalParameters`, `optionalMembers`, `undefinedTypes`,
  `readonlyFields`, `readonlyInputs`, `topLevel`, `standaloneFunctions`) and
  `static-oop/no-type-assertion` (`typeAssertions`, `definiteAssignmentAssertions`).
  Each defaults to `true`. Set `allowDefaultFunction: true` to allow a default
  function export while keeping other top-level restrictions.
- `baseline` maps project-relative paths to previous source text for `no-union`,
  `no-reflection`, `no-internal-unknown` and `catch-dispatch`. Set `strict: true`
  to check the full source for all four rules.
- `whitelist` 扩展库白名单。值为 `true` 时该库导出全部进入白名单；值为成员名列表时仅清单中的导出或成员进入白名单。扩展项与内置集合取并集。
- `syntaxWhitelist` 扩展 `static-oop/closed-world` 的语法白名单，值为 TypeScript `SyntaxKind` 列表，与内置语法集合取并集。每个子节点仍独立检查。可添加节点种类或运算符种类，节点种类也可放开该节点的上下文限制。其他规则通过 `syntax` 和 `rules` 分别配置。`declare` 修饰符默认允许。

```js
import ts from 'typescript'
import { staticOop } from 'static-oop-for-aot'

export default staticOop({
  syntaxWhitelist: [ts.SyntaxKind.TypeAliasDeclaration, ts.SyntaxKind.UnionType],
  whitelist: {
    'my-lib': true,
    'other-lib': ['read', 'write'],
    Math: ['max', 'min'],
  },
  rules: {
    'static-oop/no-type-alias': false,
    'static-oop/no-union': false,
  },
})
```

## Static checks

The recommended preset enables `@typescript-eslint/no-unused-vars` and
`jsdoc/no-undefined-types` together. A type referenced only in JSDoc, such as
`@throws {ReadFailure}`, counts as used. Other unused names in the same import
are still reported. To use ESLint as the sole check for unused declarations,
leave TypeScript's `noUnusedLocals` and `noUnusedParameters` disabled.
To disable the ESLint check, set `'@typescript-eslint/no-unused-vars': false`
in `rules`.

`static-oop/no-type-assertion` rejects both forms of type assertion and definite
assignment assertions on variables, fields and auto-accessors. Initialize each value
before use. The typed preset checks unsafe assignments, arguments, member access,
calls and returns from `any`. Validate external data before using its members.

`static-oop/list-subscript` checks array literals, numeric array constructors,
negative indices, writes beyond a known length and length expansion. Use `push` or
write the next element. Local aliases share length information. Branches retain
separate lengths until they merge. A closure changes the captured length when called.
Loop checks account for repeated removals, and switch exits include fallthrough
and the unmatched path. Expanding the length with arithmetic also creates holes.

## Checked exceptions

Import `CheckedException` and `UncheckedException` from this package. Declare escaping checked exceptions with official JSDoc `@throws {Type}`. Unchecked exceptions follow Java `RuntimeException`: throw them without a declaration, and document them with `@throws` only when useful.

```ts
import { CheckedException, UncheckedException } from 'static-oop-for-aot'

class ReadFailure extends CheckedException {
  private readonly path: string
  public constructor(path: string) {
    super(path)
    this.path = path
  }
}

class InvalidState extends UncheckedException {
  private readonly reason: string
  public constructor(reason: string) {
    super(reason)
    this.reason = reason
  }
}

class Reader {
  /** @throws {ReadFailure} */
  public static read(path: string): void {
    if (path.length === 0) throw new ReadFailure(path)
  }

  public static requireReady(ready: boolean): void {
    if (!ready) throw new InvalidState('not ready')
  }
}
```

- `static-oop/checked-exceptions` checks direct throws, calls, typed catches and rethrows.
  Use one `@throws {A}` tag per class. A superclass covers its subclasses.
  Checked exception classes extend `CheckedException`. Unchecked exception classes
  extend `UncheckedException`. Callers must catch or declare checked exceptions.
  Unchecked exceptions may escape without `@throws`.
  Functions, arrows, object literal methods, constructors and accessors infer escaping
  exceptions. A caller must catch them or declare them on the enclosing class method.
  Top-level code must catch them. Constructing an instance includes its field initializers.
  Reading a getter and assigning to a setter check the corresponding accessor.
  Static fields, static blocks and computed member names run at class definition.
- Put `@throws {A}` on instance methods, static methods, interface methods, abstract
  methods, constructors, accessors and overload signatures. Overloads share the
  implementation contract unless an overload signature declares `@throws {A}`.
  `jsdoc/require-throws-type` requires a type on every `@throws` tag.
  `jsdoc/no-undefined-types` requires the type name to resolve in the current file
  and marks that import or local declaration as used.
  JSDoc `import()` and `@import` are rejected.
  Direct calls and method references through an interface or abstract class use
  the static signature contract. Overload resolution selects the contract for
  the invocation. Storing a reference does not execute it.
  Overrides and implementations may narrow the inherited checked list and must not widen it.
  They may add unchecked exceptions.
  Tuple indexing, array arguments, spread, `for...of` and `forEach` propagate exceptions
  when the selected callback runs. Storing a callback does not invoke it.
  The checker follows local array replacements, slices, conditional selections and
  iteration callbacks including `map` and `some`. For local maps it follows literals
  and key variables from `set` to `get`. A later write replaces the earlier callback for that key.
  A concrete receiver still uses the implementing method declaration.
- Bound functions propagate on invocation. Calls through `call` and `apply`, tagged
  templates and JSX components also participate in exception checking.
- Creating a callback defers its exceptions until invocation. For example, passing
  `() => Reader.read(path)` to a function that calls it propagates `ReadFailure`
  unless that function catches it. When only a callback parameter signature is
  available, the rule assumes that the callee may invoke the callback.
- `static-oop/no-redundant-throws` reports repeated types, subclasses already covered
  by a declared parent, and types that cannot escape the method. An instance
  method may also reserve a type needed by an override, even when its own
  default body is quiet. A signature without a body only checks for duplicate
  or covered tags when determining redundancy.
- Both rules are enabled by default and disabled in syntax-only mode.
  A typed catch dispatches from specific to general and rethrows the original binding
  in its final `else`.

The exception hierarchy and Option implementation are fixed. Remove `exceptionRoot`
and `optionContract` from previous configurations. Import `Option`, `Dict` and
`Result` from this package. `static-oop/no-redundant-option`
checks `Option` variables and fields whose writes always produce `Some`.
`static-oop/no-redundant-nullable` reports a nullable variable or field when every
write is non-nullish. Both checks use the project's TypeScript types and run by
default in typed mode. Each `??`, `??=` and `getOr(...)` call requires its own
`@fallback` reason on the enclosing declaration.

`static-oop/no-nested-option` rejects consecutive Option layers in both
annotations and inferred results. Return an existing Option directly.
When `lookup` returns an Option, use `item.flatMap(lookup)`.
`Option<ReadonlyArray<Option<T>>>` is allowed because the collection and
its elements have independent presence.

`static-oop/no-redundant-option-check` reports an `isSome()`, `isNone()` or
`tag` comparison whose result is already known. After
`if (item.isNone()) return`, use `item.get()` or `item.value` directly.
The rule follows TypeScript's flow type at each use, including short circuits,
early exits, assignments and joins. It also recognizes definite factory results
such as `Option.None()` and `Option.Some(0)` through constant bindings.
This typed rule is enabled by default and can be disabled independently of
`static-oop/no-redundant-option`.

`static-oop/no-mutable-arrow-capture` requires effectively final bindings in
arrow functions. Assign a local once on every path before creating the arrow.
Reassigning it anywhere in its scope, including inside the arrow, is an error.
For a changing loop index, capture a per-iteration `const` instead. A stable
object reference can still be used to update fields or array elements.
The rule runs on implementation files even with `typed: false`.

`static-oop/no-redundant-null-check` rejects equality and ordering comparisons
between a non-nullable value and `null` or `undefined` in either order. It also
rejects `typeof` comparisons with `==`, `===`, `!=` or `!==` when the type at the
comparison site makes the result always true or always false. The rule covers
all eight `typeof` results, either operand order, `switch` cases and `Object.is`.

For example, `typeof value === 'object'` distinguishes an array from
`undefined`. Repeating it inside the array branch is an error. The same check
is already redundant for an array or `null` because both produce `'object'`.
Probing for a member with
`typeof row.id === 'undefined'` also violates `static-oop/no-reflection`,
even when the member is optional.

`static-oop/no-reflection` requires stable class layouts. Use named class declarations, fixed base classes, overrides and ordinary `instanceof`. Class expressions, decorators, prototype access or replacement, `Reflect`, `Proxy` and `Symbol.hasInstance` are rejected. Iteration protocols and normal getters and setters remain available. Emitters can reuse `StaticDispatch.violates(node, () => checker)` from the package on TypeScript AST nodes before generating code.

The typed rule rejects writes to declared instance and static methods, including assignment through a typed alias, destructuring, deletion and overlapping `Object.assign` keys. Override methods in a subclass. Keep replaceable callbacks in function-valued fields. Setters and ordinary data fields remain writable.

The same check follows constant aliases, nested fields, index signatures, generic
collections, factory results and constructor signatures. Calls through `bind`,
`call` and `apply` must supply a receiver compatible with the method.

Callback analysis follows local map keys and set values. Array edits track
positions after insertion, removal, reversal and fill. Different lengths at a
branch remain separate until the next operation runs. The generated tests in
`test/aot-*.test.mjs` compare diagnostics against executed callback and
array operations, and compare method diagnostics with the emitter's shared check.
The seeded sequences use a fixed starting value so every reported sequence
number can be reproduced. Each sequence runs with both branch outcomes.
These checks run with `npm test`.
Bulk writes to instances and interface parameters must use declared fields,
including calls through bound `Object.assign` and spread tuples. Generic parameters
retain the permissions of their constraints. A readonly callback
must stay readonly across parameter boundaries. Bind instance methods before
passing them as callbacks, or explicitly declare `this: void`. The reflection rule also
checks aliases of the built-in Object APIs and dynamic Function construction.

When passing or returning an object, preserve its method signatures. A method such as `run(): number` can satisfy another method signature or `readonly run: () => number`. A writable `run: () => number` would allow callers to replace the method, so the checker reports the conversion itself.

Emitters can construct `new DispatchPlan(program.getTypeChecker(), sources)` once per program. `plan.isIntermediate(declaration)` identifies internal base classes used only for inheritance, types or ordinary `instanceof`. A constructor passed to a factory, exported, stored or constructed retains its inherited slots. The plan preserves the prototype chain and assumes the emitter has checked `StaticDispatch.violates`.

## Development

Run `node --test test/option-fuzz.test.mjs` after building to test Option checks.
The suite compares generated control flow with TypeScript's nullable types,
factory outcomes with Boxed at runtime, and nested types with the generated
layer counts. Set `OPTION_FUZZ_SEED` to an integer to explore another batch
or replay the seed printed with a failure. The default seeds run in `npm test`.

`npm run check` builds the plugin, checks the architecture with requirements-trace,
lints the source with the local build and runs `npm run check:duplicates`.
The last step runs jscpd on this library's `src` with a zero duplication threshold.
The exported presets use static ESLint checks only. Installing the package as a
dependency leaves jscpd out of the consumer's dependency tree.
