import { AsyncLocalStorage } from 'node:async_hooks'
import type { Model } from '../adapters/planner/model.js'
import { executionContext } from './demos.js'

/** One AI call as the user sees it. Kept in memory only: durable results live with the plan. */
export type Activity = {
  id: number
  kind: 'plan' | 'repair' | 'write' | 'review' | 'compare'
  nodeId?: string
  startedAt: string
  endedAt?: string
  failed?: boolean
  tokens?: number
  input?: number
  cached?: number
  output?: number
  /** Short reasoning summaries, newest last. */
  notes: string[]
}

const kinds = [
  ['nodes', 'plan'],
  ['patches', 'repair'],
  ['sourceNodeId', 'review'],
  ['evidenceComparable', 'compare'],
] as const

/** A review runs outside its step's execution, so the caller names the step. */
export const reviewing = new AsyncLocalStorage<string>()

export class ActivityLog {
  private rows = new Map<string, Activity[]>()
  private next = 1

  /** Calls are grouped by planner key, which exists before the plan does. */
  list(key: string | undefined): Activity[] {
    return structuredClone((key && this.rows.get(key)) || [])
  }

  /** Revising or confirming a plan moves it to a new key. Its history goes along. */
  carry(from: string, to: string) {
    const rows = this.rows.get(from)
    if (rows) this.rows.set(to, [...rows])
  }

  watch(key: string, model: Model): Model {
    return async (prompt, schema, tier, onNote, context) => {
      const fields = (schema as { properties?: object }).properties ?? {}
      const kind = kinds.find(([field]) => field in fields)?.[1] ?? 'write'
      const nodeId = kind === 'review' ? reviewing.getStore() : executionContext.getStore()?.packet.nodeId
      const row: Activity = {
        id: this.next++,
        kind,
        ...(nodeId && { nodeId }),
        startedAt: new Date().toISOString(),
        notes: [],
      }
      this.rows.set(key, [...(this.rows.get(key) ?? []), row].slice(-60))
      try {
        const result = await model(prompt, schema, tier, (note) => {
          onNote?.(note)
          if (note.trim()) row.notes = [...row.notes, note.trim().slice(0, 600)].slice(-20)
        }, context && {...context, key})
        for (const [key, field] of [['input','input_tokens'],['cached','cached_input_tokens'],['output','output_tokens']] as const) {
          const count = result.usage?.[field]
          if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) row[key] = count
        }
        if (row.input != null && row.output != null) row.tokens = row.input + row.output
        return result
      } catch (error) {
        row.failed = true
        throw error
      } finally {
        row.endedAt = new Date().toISOString()
      }
    }
  }
}
