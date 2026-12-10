import type { FlowTask } from '../types'

// ---------- tareas en segundo plano ----------
// El motor no da una lista en vivo: da una foto al terminar cada turno (classic.Stop) con lo que sigue en marcha,
// más las llamadas que las crean (tool.call) y el aviso de fin (prompt.submit con origen task-notification).
export const MAX_TASKS = 40

export type TaskSnap = { id: string; type: string; status: string; description?: string; command?: string; name?: string; tool?: string }
export type CronSnap = { id: string; schedule: string; recurring: boolean; prompt: string }
// lo que se sabe de una tarea antes de que aparezca en la foto: cuándo se lanzó y, si la llamada lo dijo, cuándo se para
export type Hint = { kind: FlowTask['kind']; at: number; until?: number }

const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
const one = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim()

const kindOf = (t: string): FlowTask['kind'] => (/monitor|mcp/i.test(t) ? 'monitor' : /workflow/i.test(t) ? 'workflow' : /shell|bash/i.test(t) ? 'shell' : 'other')
// null = sigue en marcha
const endOf = (s: string): FlowTask['status'] | null => (/fail|error/i.test(s) ? 'failed' : /kill|stop|cancel/i.test(s) ? 'stopped' : /complet|done|finish/i.test(s) ? 'done' : null)

// shortcut: nombres de campo de las llamadas (timeout, timeout_ms, delaySeconds) sin comprobar en una sesión real; si no están, solo se pierde "se detiene en".
export const hintFrom = (e: any, now: number): Hint | null => {
  const ms = (v: unknown) => (typeof v === 'number' && v > 0 ? now + v : undefined)
  if (e.tool === 'Bash') return e.run_in_background ? { kind: 'shell', at: now, until: ms(e.timeout) } : null
  if (e.tool === 'Monitor') return { kind: 'monitor', at: now, until: ms(e.timeout_ms ?? e.timeout) }
  if (e.tool === 'CronCreate') return { kind: 'cron', at: now }
  if (e.tool === 'ScheduleWakeup') return { kind: 'cron', at: now, until: ms(typeof e.delaySeconds === 'number' ? e.delaySeconds * 1000 : 0) }
  return null
}

// shortcut: el formato exacto del aviso no está verificado (se espera <task-id> y <status>); si no encaja, vale la foto del siguiente turno.
export const parseNotice = (text: string): { id: string; status: FlowTask['status'] } | null => {
  const id = /<task-id>\s*([^<\s]+)\s*<\/task-id>/.exec(text)?.[1]
  const st = /<status>\s*([^<]+?)\s*<\/status>/.exec(text)?.[1]
  const status = st ? endOf(st) : null
  return id && status ? { id, status } : null
}

export const endTask = (tasks: Record<string, FlowTask>, id: string, status: FlowTask['status'], now: number) => {
  const t = tasks[id]
  if (!t || t.status !== 'running') return { tasks, ended: undefined }
  const n = { ...t, status, ended: now }
  return { tasks: { ...tasks, [id]: n }, ended: n }
}

export function reconcile(prev: Record<string, FlowTask>, snap: TaskSnap[], crons: CronSnap[], hints: Hint[], now: number) {
  let out = { ...prev }
  const ended: FlowTask[] = []
  const seen = new Set<string>()
  const take = (kind: Hint['kind']) => {
    const i = hints.findIndex(h => h.kind === kind)
    return i < 0 ? undefined : hints.splice(i, 1)[0]
  }
  const add = (id: string, kind: FlowTask['kind'], desc: string, extra: Partial<FlowTask> = {}) => {
    const h = take(kind)
    out[id] = { id, kind, desc: cut(desc || kind, 120), status: 'running', started: h?.at ?? now, ended: 0, until: h?.until, ...extra }
  }
  for (const s of snap) {
    if (s.type === 'subagent') continue // los subagentes ya salen como agentes
    seen.add(s.id)
    const st = endOf(s.status)
    if (out[s.id]) {
      if (st) {
        const r = endTask(out, s.id, st, now)
        out = r.tasks
        if (r.ended) ended.push(r.ended)
      }
    } else if (!st) add(s.id, kindOf(s.type), one(s.description || s.command || s.name || s.tool))
  }
  for (const c of crons) {
    seen.add(c.id)
    if (!out[c.id]) add(c.id, 'cron', one(c.prompt), { schedule: c.schedule, recurring: c.recurring })
  }
  // lo que seguía en marcha y ya no está en la foto, terminó
  for (const t of Object.values(out)) {
    if (t.status !== 'running' || seen.has(t.id)) continue
    const r = endTask(out, t.id, 'done', now)
    out = r.tasks
    if (r.ended) ended.push(r.ended)
  }
  // sin tope crecería sin fin: se quedan las que siguen y las terminadas más recientes
  const all = Object.values(out)
  const keep = [...all.filter(t => t.status === 'running'), ...all.filter(t => t.status !== 'running').sort((a, b) => b.ended - a.ended).slice(0, MAX_TASKS)]
  return { tasks: Object.fromEntries(keep.map(t => [t.id, t])) as Record<string, FlowTask>, ended }
}

export const KIND_ICON: Record<FlowTask['kind'], string> = { shell: '▸', monitor: '◉', cron: '↻', workflow: '⎇', other: '•' }
export const KIND_LABEL: Record<FlowTask['kind'], string> = { shell: 'comando', monitor: 'monitor', cron: 'programada', workflow: 'workflow', other: 'tarea' }
