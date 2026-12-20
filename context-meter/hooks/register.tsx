import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionContextUsage } from 'claude-code'

import type { Reading } from '../types'

// At this share of the window the band turns red and Claude is asked to save the session.
const LIMIT = 50
// From this share the band turns amber and a one-time heads-up toast goes out.
const NEAR = 40
// If the save never finished by this share, Claude is asked again, firmly.
const BACKSTOP = 65

const reading = atom({ plugin: 'context-meter', key: 'reading' } as const, null)
const hasWarned = atom({ plugin: 'context-meter', key: 'hasWarned' } as const, false)
const hasNudged = atom({ plugin: 'context-meter', key: 'hasNudged' } as const, false)
const hasPressed = atom({ plugin: 'context-meter', key: 'hasPressed' } as const, false)
// True once any main reply has ended with a restore line since the last /clear.
const hasSaved = atom({ plugin: 'context-meter', key: 'hasSaved' } as const, false)
// The restore line of a save that is the latest reply; null once anything happens after it.
const restoreLine = atom({ plugin: 'context-meter', key: 'restoreLine' } as const, null)

const size = (tokens: number) =>
  tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(1)}M` : `${Math.round(tokens / 1000)}K`

// Sent as its own turn: once when a turn first ends at or past LIMIT, again at BACKSTOP if no save
// has finished, and on every press of Save session. It spells out the close sequence from CLAUDE.md.
const saveRequest = (percent: number, isBackstop = false) =>
  (isBackstop
    ? `Context is at ${percent}% and the session has still not been saved. Stop the current work now. `
    : `Context is at ${percent}%. Save this session now. `) +
  'Run the close sequence: write the session handoff (.md, then .html), update STATE.md, ' +
  'update BOARD.md, run /context-save, then tell me it is safe to clear. ' +
  'End the reply with the /context-restore command in its own fenced code block, nothing after it. ' +
  'Start no other work.'

// The last `/context-restore from <path>` line of a reply, or null when it has none.
const findRestoreLine = (answer: string) =>
  [...answer.matchAll(/^\s*(\/context-restore from \S.*?)\s*$/gm)].at(-1)?.[1] ?? null

// Clears the conversation and runs the save's restore line in the fresh one.
// The mod keeps running across /clear, so the line it read before the clear is still in hand.
// A mod may not type a "/" line as a prompt, so the restore runs as the command it names.
// A clear with no restore after it loses the session, so nothing is cleared unless
// /context-restore is installed; if it still fails after the clear, the line goes in the prompt box.
async function clearAndReload($: EngineInterface) {
  const line = await read($, restoreLine)

  if (line === null) {
    return
  }

  if (!(await $.command.list()).some(c => c.name === 'context-restore')) {
    $.ui.toast('Not cleared: /context-restore is not installed, so the session could not be reloaded.')
    return
  }

  await update($, restoreLine, () => null)
  await $.command.run({ command: 'clear' })

  try {
    await $.command.run({ command: 'context-restore', args: line.slice('/context-restore '.length) })
  } catch {
    await $.prompt.fill({ text: line })
    $.ui.toast('Cleared, but the restore did not start. The restore line is in the prompt box: press Enter.')
  }
}

async function record($: EngineInterface, context: SessionContextUsage, isTurnEnd: boolean) {
  const now: Reading | null =
    context.percent === undefined
      ? null
      : { percent: context.percent, tokens: context.tokens ?? 0, window: context.window }

  await update($, reading, () => now)

  if (!isTurnEnd || now === null) {
    return
  }

  if (now.percent >= NEAR && now.percent < LIMIT && !(await read($, hasNudged))) {
    await update($, hasNudged, () => true)
    $.ui.toast(`Context is ${now.percent}% used. Wrap up the current piece; the session saves at ${LIMIT}%.`)
    return
  }

  const isBackstop =
    now.percent >= BACKSTOP && (await read($, hasWarned)) && !(await read($, hasPressed)) && !(await read($, hasSaved))

  if (now.percent < LIMIT || ((await read($, hasWarned)) && !isBackstop)) {
    return
  }

  await update($, hasWarned, () => true)
  await update($, hasNudged, () => true)

  if (isBackstop) {
    await update($, hasPressed, () => true)
  }

  $.ui.toast(
    isBackstop
      ? `Context is ${now.percent}% used and the session is not saved yet. Claude is asked again to save.`
      : `Context is ${now.percent}% used. Claude is saving the session; clear once it says it is safe.`,
  )

  // Only where someone is watching: a headless run would end before the turn could start.
  if ((await $.session.surfaces()).length > 0) {
    $.clock.after(0, () => {
      void $.prompt.submit({ text: saveRequest(now.percent, isBackstop), asUser: true })
    })
  }
}

export const register: Register = on => {
  // A reload or a resumed session starts with the window's current fill.
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await record($, (await $.session.usage()).context, false)

    return started
  })

  on('session.measure', async ($, e, next) => {
    if (e.changed.includes('context')) {
      await record($, e.context, true)
    }

    return next(e)
  })

  // A main-loop reply that ends a save offers Clear and reload; any other reply takes it away.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)

    if (e.agentId === undefined) {
      const line = e.reason === 'answer' ? findRestoreLine(e.answer) : null
      await update($, restoreLine, () => line)

      if (line !== null) {
        await update($, hasSaved, () => true)
      }
    }

    return done
  })

  // A new prompt is new work the save does not hold.
  on('prompt.submit', async ($, e, next) => {
    await update($, restoreLine, () => null)

    return next(e)
  })

  // A /clear empties the window: no reading until the next turn, and the save can be asked again.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      await update($, reading, () => null)
      await update($, hasWarned, () => false)
      await update($, hasNudged, () => false)
      await update($, hasPressed, () => false)
      await update($, hasSaved, () => false)
      await update($, restoreLine, () => null)
    }

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, reading)

    if (e.props.hasSurvey || now === null) {
      return next(e)
    }

    const isOver = now.percent >= LIMIT
    const color = isOver ? 'error' : now.percent >= NEAR ? 'warning' : 'subtle'
    // Not gated on isWorking: the save reply sets the line while the turn is still closing, and a
    // later flip of isWorking alone may never redraw the band. Any new prompt clears the line anyway.
    const canReload = (await read($, restoreLine)) !== null
    const { Box, Button, Text } = $.ui.resolve(e)

    return (
      <Box>
        <Text color={color}>
          Context {now.percent}% used ({size(now.tokens)} of {size(now.window)})
          {isOver ? '. Saving the session; clear when Claude says it is safe.' : ''}{' '}
        </Text>
        <Button
          key="save"
          label="Save session"
          onPress={() => $.prompt.submit({ text: saveRequest(now.percent), asUser: true })}
        />
        {canReload ? (
          <>
            <Text> </Text>
            <Button key="reload" label="Clear and reload" onPress={() => clearAndReload($)} />
          </>
        ) : null}
      </Box>
    )
  })
}
