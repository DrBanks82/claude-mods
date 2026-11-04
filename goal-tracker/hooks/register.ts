import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Goal } from '../types'

// /goal keeps Claude working until a finish line is met. This keeps that
// finish line in the status line, with how long it has run and how many
// turns it has taken, and says so when the goal is met or cleared.

const goal = atom({ plugin: 'goal-tracker', key: 'goal' } as const, null, { shape: 'goal-1' })

const minutes = (ms: number) => {
  const m = Math.round(ms / 60000)

  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`
}

const short = (text: string) => (text.length > 70 ? `${text.slice(0, 70)}…` : text)

async function show($: EngineInterface) {
  const g = await read($, goal)

  if (g === null) {
    $.ui.status(undefined)
    return
  }

  const ran = minutes((await $.clock.now()) - g.startedAt)
  $.ui.status(`${g.isMet ? 'Goal met' : 'Goal'} · ${ran} · ${g.turns} turn${g.turns === 1 ? '' : 's'} · ${short(g.condition)}`)
}

async function start($: EngineInterface, condition: string) {
  const startedAt = await $.clock.now()
  await update($, goal, () => ({ condition, startedAt, turns: 0, isMet: false }))
  await show($)
}

async function clear($: EngineInterface) {
  await update($, goal, () => null)
  await show($)
}

// A row's words, whether its content is a string or a list of blocks.
function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''

  return content
    .map(block => (block && typeof block === 'object' && 'text' in block ? String((block as { text: unknown }).text) : ''))
    .join(' ')
}

export const register: Register = on => {
  // A reload keeps the goal; put it back in the status line.
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await show($)

    return started
  })

  // William typed /goal <condition>, or /goal clear.
  on('command.run', { command: 'goal' }, async ($, e, next) => {
    const ran = await next(e)
    const arg = e.args.trim()

    if (arg === 'clear') {
      await clear($)
    } else if (arg !== '') {
      await start($, arg)
    }

    return ran
  })

  // Claude proposed a goal and it was set.
  on('tool.call', { tool: 'ProposeGoal' }, async ($, e, next) => {
    const ran = await next(e)

    if (e.tool === 'ProposeGoal' && !ran.isError) {
      await start($, e.condition)
    }

    return ran
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)

    if (e.agentId === undefined && (await read($, goal)) !== null) {
      await update($, goal, g => (g === null ? g : { ...g, turns: g.turns + 1 }))
      await show($)
    }

    return done
  })

  // The engine's own notices say when the goal is met or cleared.
  on('session.append', { door: 'notice' }, async ($, e, next) => {
    const stored = await next(e)
    const words = textOf(e.message.content).toLowerCase()
    const g = await read($, goal)

    if (g !== null && words.includes('goal')) {
      if (/\b(met|achieved|complete[d]?|reached)\b/.test(words)) {
        await update($, goal, x => (x === null ? x : { ...x, isMet: true }))
        $.ui.toast(`Goal met after ${minutes((await $.clock.now()) - g.startedAt)}: ${short(g.condition)}`)
        await show($)
      } else if (/\bclear(ed)?\b/.test(words)) {
        await clear($)
      }
    }

    return stored
  })

  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      await clear($)
    }

    return next(e)
  })
}
