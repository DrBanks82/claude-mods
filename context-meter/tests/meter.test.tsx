import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const BAND = {
  plugin: 'context-meter',
  component: 'AbovePrompt',
  requestId: 'above-prompt',
  props: {
    hasSurvey: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const measure = (percent: number) => ({
  context: { percent, tokens: percent * 10_000, window: 1_000_000 },
  rateLimits: [],
  changed: ['context' as const],
})

const reply = (answer: string, agentId?: string) => ({
  answer,
  durationMs: 1,
  isAborted: false,
  turnId: 'turn',
  reason: 'answer' as const,
  ...(agentId === undefined ? {} : { agentId }),
})

const SAVED =
  'Saved. It is safe to clear.\n\n```\n/context-restore from ventures/aeo/handoffs/SESSION HANDOFF.md\n```'
const RESTORE = '/context-restore from ventures/aeo/handoffs/SESSION HANDOFF.md'

// Nothing sits beneath the plugin: these hooks stand for the engine, and record what reached it.
function engine(
  on: On,
  surfaces: readonly ('desktop' | 'terminal')[] = ['desktop'],
  { hasRestore = true, restoreFails = false } = {},
) {
  const toasts: string[] = []
  const prompts: string[] = []
  const commands: string[] = []
  const fills: string[] = []
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('command.list', () => ({
    value: [
      { name: 'clear', description: 'Clear the conversation', source: 'builtin' as const },
      ...(hasRestore
        ? [{ name: 'context-restore', description: 'Restore working context', source: 'user' as const }]
        : []),
    ],
  }))
  on('command.run', (_, e) => {
    if (restoreFails && e.command === 'context-restore') {
      throw new Error('unknown command')
    }
    commands.push(e.args === '' ? `/${e.command}` : `/${e.command} ${e.args}`)
    return { text: '' }
  })
  on('prompt.fill', (_, e) => {
    fills.push(e.text)
    return { isFilled: true, text: e.text, cursor: e.text.length }
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.surfaces', () => ({ value: surfaces }))
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  on('prompt.submit', (_, e) => {
    prompts.push(e.text)
    return { text: e.text }
  })
  return { toasts, prompts, commands, fills, clock: mock.clock(on) }
}

test('right after a save, Clear and reload clears and then sends the restore line', async ($, on) => {
  const { prompts, commands, clock } = engine(on)

  await $.session.measure(measure(30))
  await $.turn.complete(reply(SAVED))
  await clock.settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ key: 'reload' })).toBeDefined()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'reload' })
  await ui.unmount()

  expect(commands).toEqual(['/clear', RESTORE])
  expect(prompts).toEqual([])
})

test('Clear and reload clears nothing when /context-restore is not installed', async ($, on) => {
  const { toasts, commands, clock } = engine(on, ['desktop'], { hasRestore: false })

  await $.session.measure(measure(30))
  await $.turn.complete(reply(SAVED))
  await clock.settle()

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'reload' })
  await ui.unmount()

  expect(commands).toEqual([])
  expect(toasts).toEqual(['Not cleared: /context-restore is not installed, so the session could not be reloaded.'])
})

test('if the restore fails after the clear, its line waits in the prompt box', async ($, on) => {
  const { toasts, commands, fills, clock } = engine(on, ['desktop'], { restoreFails: true })

  await $.session.measure(measure(30))
  await $.turn.complete(reply(SAVED))
  await clock.settle()

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'reload' })
  await ui.unmount()

  expect(commands).toEqual(['/clear'])
  expect(fills).toEqual([RESTORE])
  expect(toasts).toEqual(['Cleared, but the restore did not start. The restore line is in the prompt box: press Enter.'])
})

test('Clear and reload is offered only while the save is the latest thing', async ($, on) => {
  const { commands, clock } = engine(on)
  const offersReload = async (props: { isWorking?: boolean } = {}) => {
    const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, ...props }, surface: 'desktop' })
    const button = await ui.find({ key: 'reload' })
    await ui.unmount()
    return button !== undefined
  }

  await $.session.measure(measure(30))
  await clock.settle()
  expect(await offersReload()).toBe(false)

  await $.turn.complete(reply(SAVED))
  expect(await offersReload()).toBe(true)
  // The save reply lands while the turn is still closing; the button must already be there.
  expect(await offersReload({ isWorking: true })).toBe(true)

  await $.turn.complete(reply('Here is the next change.'))
  expect(await offersReload()).toBe(false)

  await $.turn.complete(reply(SAVED))
  await $.prompt.submit({ text: 'one more thing', wait: false, origin: { kind: 'composer' } })
  expect(await offersReload()).toBe(false)

  await $.turn.complete(reply(SAVED, 'subagent-1'))
  expect(await offersReload()).toBe(false)

  expect(commands).toEqual([])
})

test('the band shows the fill, and at 50% Claude is asked once to save', async ($, on) => {
  const { toasts, prompts, clock } = engine(on)

  await $.session.measure(measure(23))
  await clock.settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const row = await ui.find({ type: 'Text', text: /Context/ })
    expect(row?.text.trimEnd()).toBe('Context 23% used (230K of 1.0M)')
    await ui.unmount()
  }
  expect(toasts).toEqual([])
  expect(prompts).toEqual([])

  await $.session.measure(measure(52))
  await $.session.measure(measure(57))
  await clock.settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const row = await ui.find({ type: 'Text', text: /Context/ })
    expect(row?.text.trimEnd()).toBe(
      'Context 57% used (570K of 1.0M). Saving the session; clear when Claude says it is safe.',
    )
    await ui.unmount()
  }
  expect(toasts).toEqual([
    'Context is 52% used. Claude is saving the session; clear once it says it is safe.',
  ])
  expect(prompts.length).toBe(1)
  expect(prompts[0]).toContain('Context is at 52%')
  expect(prompts[0]).toContain('/context-save')
})

test('Save session asks Claude to save, on every surface that draws the band', async ($, on) => {
  const { toasts, prompts, clock } = engine(on)

  await $.session.measure(measure(31))
  await clock.settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'save' })
    await ui.unmount()
  }

  expect(prompts.length).toBe(2)
  expect(prompts[0]).toContain('Context is at 31%')
  expect(prompts[0]).toContain('/context-save')
  expect(toasts).toEqual([])
})

test('a headless run gets the warning but no save turn', async ($, on) => {
  const { toasts, prompts, clock } = engine(on, [])

  await $.session.measure(measure(60))
  await clock.settle()

  expect(toasts.length).toBe(1)
  expect(prompts).toEqual([])
})

test('a /clear hides the band and lets the save be asked again', async ($, on) => {
  const { prompts, clock } = engine(on)
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })

  await $.session.measure(measure(60))
  await $.session.end({ reason: 'clear', sessionId: 'one', resume: { id: 'one' } })
  await clock.settle()

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Context/ })).toBeUndefined()
  await ui.unmount()

  await $.session.measure(measure(51))
  await clock.settle()
  expect(prompts.length).toBe(2)
})

test('at 40% a one-time heads-up toast goes out, with no save turn', async ($, on) => {
  const { toasts, prompts, clock } = engine(on)

  await $.session.measure(measure(41))
  await $.session.measure(measure(45))
  await clock.settle()

  expect(toasts).toEqual(['Context is 41% used. Wrap up the current piece; the session saves at 50%.'])
  expect(prompts).toEqual([])
})

test('the save request spells out the full close sequence', async ($, on) => {
  const { prompts, clock } = engine(on)

  await $.session.measure(measure(50))
  await clock.settle()

  expect(prompts.length).toBe(1)
  for (const step of ['handoff', 'STATE.md', 'BOARD.md', '/context-save', '/context-restore']) {
    expect(prompts[0]).toContain(step)
  }
})

test('at 65% with no finished save, Claude is asked again once', async ($, on) => {
  const { toasts, prompts, clock } = engine(on)

  await $.session.measure(measure(52))
  await $.turn.complete(reply('Still working on the next change.'))
  await $.session.measure(measure(66))
  await $.session.measure(measure(70))
  await clock.settle()

  expect(prompts.length).toBe(2)
  expect(prompts[1]).toContain('still not been saved')
  expect(toasts[1]).toContain('not saved yet')
})

test('no second request at 65% once a save has finished', async ($, on) => {
  const { prompts, clock } = engine(on)

  await $.session.measure(measure(52))
  await $.turn.complete(reply(SAVED))
  await $.session.measure(measure(66))
  await clock.settle()

  expect(prompts.length).toBe(1)
})
