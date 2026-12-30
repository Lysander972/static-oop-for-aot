import { Preset } from './dist/index.js'

export { StaticDispatch } from './dist/analysis/StaticDispatch.js'
export { DispatchPlan } from './dist/analysis/DispatchPlan.js'
export { default as pluginNamespace } from './namespace.mjs'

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
  return Preset.configure(options, all, overrides)
}

export default { ...Preset.plugin, configs: { recommended: staticOop() } }
