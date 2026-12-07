/**
 * Host half of @local/dsh-taskboard.
 *
 * Exposes the `taskboard` Typert Remote service backed by a dedicated
 * `storageDomain` ('taskboard', table 'states').  The Client half (client.js)
 * mounts a hand-written Remote contribution and drives the board UI.
 *
 * All Remote methods are marked manually (instead of with TC39 decorators) so
 * this file stays plain ESM and needs no build step.  The marker shape matches
 * `@deepseek-ai/dsh-typert-protocol`'s `remoteMethods()` reader exactly.
 */

import path from 'node:path'
import { createRequire } from 'node:module'

// A link-installed bundle lives outside DSH's node_modules, so bare ESM imports
// cannot resolve @deepseek-ai/* or zod from here. Resolve them from the very same
// instances the host uses (the pattern used by the working session-sync bundle).
// Node 22.12+ / 24 can require() pure-ESM packages that have no top-level await.
function resolveDep(name) {
  const requires = []
  if (process.resourcesPath) {
    try {
      requires.push(createRequire(path.join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json')))
    } catch {}
  }
  if (process.env.DSH_INSTALL_DIR) {
    try {
      requires.push(createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json')))
    } catch {}
  }
  requires.push(createRequire(import.meta.url))
  for (const req of requires) {
    try {
      return req(name)
    } catch {}
  }
  return requires[requires.length - 1](name)
}

const z = resolveDep('@deepseek-ai/schemastery')
const zod = resolveDep('zod')
const { TypertRemoteService } = resolveDep('@deepseek-ai/dsh-typert-protocol')
const { defineDomain, domainTable } = resolveDep('@deepseek-ai/dsh-storage-domain')

const REMOTE_METHOD_DESCRIPTOR = '@deepseek-ai/dsh-typert-protocol/remote-methods'

const COLUMNS = ['reply', 'progress', 'unread', 'read', 'done']

// Record schemas inside domain specs use zod (NOT schemastery).
const taskStateSchema = zod.object({
  sessionId: zod.string(),
  column: zod.enum(['reply', 'progress', 'unread', 'read', 'done']),
  updatedAt: zod.number(),
})

const taskboardDomain = defineDomain({
  name: 'taskboard',
  version: 1,
  layout: 'per-record',
  tables: {
    states: domainTable(taskStateSchema),
  },
})

/** Attach the source-mode Remote marker the Gateway reads from the prototype. */
function markRemoteMethods(prototype, markers) {
  Object.defineProperty(prototype, REMOTE_METHOD_DESCRIPTOR, {
    configurable: true,
    value: Object.freeze({
      version: 1,
      methods: Object.freeze(
        markers.map(({ method, mode }) =>
          Object.freeze({
            method,
            ...(mode === undefined ? {} : { mode }),
            invocation: Object.freeze({ kind: 'direct' }),
          }),
        ),
      ),
    }),
  })
}

class TaskboardService extends TypertRemoteService {
  static inject = ['storageDomain']

  // `volatile()` is required: dsh-settings' volatileForm() excludes any entry
  // whose nearest volatile ancestor is absent, which would hide this field from
  // the settings mirror and leave configForms unavailable in the Client.
  static Config = z.object({
    columnLimit: z.number().min(1).max(50).default(5).volatile(),
  })

  constructor(ctx, config = {}) {
    super(ctx, 'taskboard')
    this.config = config
    this.records = new Map()
    this.listeners = new Set()
    this.chain = Promise.resolve()
    this.stopping = false

    this.ready = ctx.storageDomain
      .open(taskboardDomain)
      .then((domain) => {
        this.domain = domain
        const table = domain.table('states')
        for (const [key, value] of table.entries()) {
          if (value && typeof value === 'object' && COLUMNS.includes(value.column)) {
            this.records.set(String(key), {
              sessionId: typeof value.sessionId === 'string' ? value.sessionId : String(key),
              column: value.column,
              updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : Date.now(),
            })
          }
        }
        return domain
      })
      .catch((error) => {
        this.storageError = error
        return undefined
      })

    ctx.on('dispose', () => {
      this.stopping = true
      for (const listener of this.listeners) {
        try {
          listener()
        } catch {
          // ignore
        }
      }
      this.listeners.clear()
    })
  }

  snapshot() {
    return [...this.records.values()].map((state) => ({ ...state }))
  }

  emitChanged() {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      } catch {
        // ignore
      }
    }
  }

  serialize(work) {
    if (this.stopping) return Promise.reject(new Error('taskboard service is stopping'))
    const pending = this.chain.then(async () => {
      await this.ready
      return work()
    })
    this.chain = pending.catch(() => undefined)
    return pending
  }

  async list() {
    await this.ready
    return this.snapshot()
  }

  async setState(input) {
    const sessionId = input && typeof input.sessionId === 'string' ? input.sessionId : ''
    const column = input && input.column
    if (!sessionId) throw new Error('taskboard/setState requires sessionId')
    if (!COLUMNS.includes(column)) throw new Error(`taskboard/setState: invalid column ${String(column)}`)
    const state = { sessionId, column, updatedAt: Date.now() }
    await this.serialize(async () => {
      this.records.set(sessionId, state)
      await this.domain.table('states').put(sessionId, state)
    })
    this.emitChanged()
    return { ...state }
  }

  async clear(input) {
    const sessionId = input && typeof input.sessionId === 'string' ? input.sessionId : ''
    if (!sessionId) throw new Error('taskboard/clear requires sessionId')
    await this.serialize(async () => {
      this.records.delete(sessionId)
      await this.domain.table('states').delete(sessionId)
    })
    this.emitChanged()
    return { ok: true }
  }

  async *changes(signal) {
    yield this.snapshot()
    while (!(signal && signal.aborted)) {
      const changed = await new Promise((resolve) => {
        const listener = () => {
          cleanup()
          resolve(true)
        }
        const onAbort = () => {
          cleanup()
          resolve(false)
        }
        const cleanup = () => {
          this.listeners.delete(listener)
          if (signal) signal.removeEventListener('abort', onAbort)
        }
        this.listeners.add(listener)
        if (signal) signal.addEventListener('abort', onAbort, { once: true })
      })
      if (!changed || (signal && signal.aborted)) return
      yield this.snapshot()
    }
  }
}

markRemoteMethods(TaskboardService.prototype, [
  { method: 'list' },
  { method: 'setState' },
  { method: 'clear' },
  { method: 'changes', mode: 'stream' },
])

export default TaskboardService
