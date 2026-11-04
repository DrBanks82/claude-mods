import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Keeper } from '../types'

// The saved context (prompt cache) lapses an hour after its last use. Coming
// back after that re-sends the whole conversation at full price. While the
// session sits idle, one tiny question shortly before the hour reads the cache
// and resets its clock, at about a tenth of the cost of rebuilding it.

// Just under the hour the cache lasts, so each ping lands while it is warm.
const PING_AFTER_MS = 55 * 60 * 1000
// About three idle hours, then let it lapse: past that William has likely moved on.
const MAX_PINGS = 3
// Below this the conversation is cheap to rebuild and a ping is not worth it.
const MIN_TOKENS = 40_000

const keeper = atom({ plugin: 'cache-keeper', key: 'keeper' } as const, { isOn: true, pings: 0, note: '' }, {
  shape: 'keeper-1',
})

// The pending timer; a module variable since a reload drops timers anyway.
let timer: { cancel: () => void } | null = null

function stop() {
  timer?.cancel()
  timer = null
}

async function arm($: EngineInterface) {
  stop()
  const k = await read($, keeper)

  if (!k.isOn || k.pings >= MAX_PINGS) {
    return
  }

  timer = $.clock.after(PING_AFTER_MS, () => ping($))
}

async function ping($: EngineInterface) {
  timer = null
  const { context } = await $.session.usage()
  const tokens = context.tokens ?? 0

  if (tokens < MIN_TOKENS) {
    return
  }

  const reply = await $.model.fork({ prompt: 'Cache keep-alive. Reply with the single word OK.' })

  if (!reply.isAnswered) {
    await update($, keeper, k => ({ ...k, note: `ping skipped: ${reply.reason}` }))
    return
  }

  const served = reply.usage.cache_read_input_tokens

  // Most of the conversation should come from the cache; if not, it had already
  // lapsed (a shorter cache lifetime) and further pings would only add cost.
  if (served < tokens / 2) {
    await update($, keeper, k => ({ ...k, pings: MAX_PINGS, note: 'the cache had already lapsed; stopped until your next message' }))
    $.ui.status(undefined)
    return
  }

  const k = await update($, keeper, k => ({ ...k, pings: k.pings + 1, note: `kept warm ${k.pings + 1} of ${MAX_PINGS}` }))
  $.ui.status(`Cache kept warm (${k.pings}/${MAX_PINGS})`)
  await arm($)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({
      name: 'cache-keeper',
      description: 'Keep an idle session\'s saved context warm (on, off, or no argument for status)',
      argumentHint: '[on|off]',
    })

    return started
  })

  on('command.run', { command: 'cache-keeper' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()

    if (arg === 'on' || arg === 'off') {
      await update($, keeper, k => ({ ...k, isOn: arg === 'on', pings: 0, note: '' }))
      if (arg === 'off') {
        stop()
        $.ui.status(undefined)
      }

      return { text: `Cache keeper is ${arg}.` }
    }

    const k = await read($, keeper)

    return { text: `Cache keeper is ${k.isOn ? 'on' : 'off'}${k.note ? `: ${k.note}` : ''}.` }
  })

  // Any new message is activity: the cache is fresh again, so start the count over.
  on('prompt.submit', async ($, e, next) => {
    stop()
    await update($, keeper, k => ({ ...k, pings: 0, note: '' }))
    $.ui.status(undefined)

    return next(e)
  })

  // The main conversation went idle: the hour starts now.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)

    if (e.agentId === undefined) {
      await arm($)
    }

    return done
  })

  on('session.end', async ($, e, next) => {
    stop()

    return next(e)
  })
}
