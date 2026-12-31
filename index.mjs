import { Preset } from './dist/index.js'
import { StaticOopPlugin } from './dist/eslint/StaticOopPlugin.js'
import { LibraryAllow } from './dist/rules/ClosedWorld.js'
import manifest from './package.json' with { type: 'json' }

export { StaticDispatch } from './dist/analysis/StaticDispatch.js'
export { DispatchPlan } from './dist/analysis/DispatchPlan.js'
export { CheckedExceptionRules } from './dist/rules/CheckedExceptionRules.js'
export { CheckedException } from './dist/runtime/CheckedException.js'
export { UncheckedException } from './dist/runtime/UncheckedException.js'
export { Dict, Option, Result } from './dist/runtime/Boxed.js'
export { default as pluginNamespace } from './namespace.mjs'

function libraryTable(whitelist) {
  const table = new Map()
  for (const [library, allow] of Object.entries(whitelist ?? {})) {
    table.set(library, allow === true ? LibraryAllow.all() : LibraryAllow.listed(allow))
  }
  return table
}

export function staticOop(options = {}) {
  const all = options.rules === 'all'
  const overrides = new Map()
  if (!all) {
    for (const [id, value] of Object.entries(options.rules ?? {})) {
      if (typeof value === 'boolean') overrides.set(id, value ? 'error' : 'off')
      else if (Array.isArray(value) && value.length > 0) overrides.set(id, value)
      else throw new TypeError('Invalid static-oop rule switch: ' + id)
    }
  }
  return Preset.configure(
    { ...options, whitelist: libraryTable(options.whitelist) },
    all,
    overrides,
    manifest,
  )
}

export default { ...StaticOopPlugin.create({}, manifest), configs: { recommended: staticOop() } }
