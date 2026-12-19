import { registerHooks } from 'node:module'

const stub = new URL('./protocol-stub.mjs', import.meta.url).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@deepseek-ai/dsh-typert-protocol') {
      return { url: stub, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const host = await import('../../lib/index.js')
export const PluginsUpdater = host.PluginsUpdater
