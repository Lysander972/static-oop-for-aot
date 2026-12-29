import { Preset } from './dist/index.js'

export { StaticDispatch } from './dist/analysis/StaticDispatch.js'
export { DispatchPlan } from './dist/analysis/DispatchPlan.js'
export { default as pluginNamespace } from './namespace.mjs'

export function staticOop(options = {}) {
  return Preset.configure(
    options,
    options.rules === 'all',
    new Map(options.rules === 'all' ? [] : Object.entries(options.rules ?? {})),
  )
}

export default { ...Preset.plugin, configs: { recommended: staticOop() } }
