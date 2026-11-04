import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Check, Snapshot, Status } from '../types'

// The /aios dashboard, kept beside the chat. Read-only: approving stays
// with William (aios-approve <id>, or state: approved in Obsidian).

const HOME = '/Users/williambanks'
const STATUS = `${HOME}/.claude/aios/bin/aios-status`
const CHECKER = `${HOME}/dev/drbanksai-vault/system/tools/check-deliverable.py`
const PANE = 'aios'
const EVERY_MS = 5 * 60 * 1000

// Pages the deliverable standard covers; app code and build output are not deliverables.
const DELIVERABLE_ROOTS = [`${HOME}/dev/drbanksai-vault/`, `${HOME}/vault/`, `${HOME}/Documents/`]
const NOT_DELIVERABLE = /\/(node_modules|dist|build|public|src|\.next)\//

const snapshot = atom({ plugin: 'aios-panel', key: 'snapshot' } as const, null, { shape: 'snapshot-1' })
const checks = atom({ plugin: 'aios-panel', key: 'checks' } as const, [], { shape: 'checks-1' })

const failing = (s: Status) => s.loops.filter(loop => !loop.ok)
const waiting = (s: Status) => s.proposed.length + s.approved.length

const ago = (now: number, at: number) => {
  const minutes = Math.round((now - at) / 60000)

  return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes}m ago` : `${Math.round(minutes / 60)}h ago`
}

// One line for the status bar, so trouble shows even with the pane closed.
function headline(s: Status) {
  const bad = failing(s).length
  const parts = [
    waiting(s) > 0 ? `${waiting(s)} waiting for you` : null,
    !s.watcher.loaded || s.stuck ? 'watcher needs a look' : null,
    bad > 0 ? `${bad} loop${bad === 1 ? '' : 's'} failing` : null,
  ].filter(Boolean)

  return parts.length === 0 ? undefined : `AIOS: ${parts.join(', ')}`
}

async function refresh($: EngineInterface, isQuiet = true) {
  const before = await read($, snapshot)
  const at = await $.clock.now()
  let next: Snapshot

  try {
    const ran = await $.process.run([STATUS], { timeoutMs: 60_000 })
    next = ran.exitCode === 0
      ? { status: JSON.parse(ran.stdout) as Status, error: null, at }
      : { status: before?.status ?? null, error: ran.stderr.trim() || `exit ${ran.exitCode}`, at }
  } catch (err) {
    next = { status: before?.status ?? null, error: String(err), at }
  }

  await update($, snapshot, () => next)

  if (next.status === null) {
    return
  }

  $.ui.status(headline(next.status))

  // Toast only on news: a loop that just started failing, or a new item waiting.
  const wasBad = new Set(before?.status ? failing(before.status).map(loop => loop.id) : [])
  const newlyBad = failing(next.status).filter(loop => !wasBad.has(loop.id))
  const moreWaiting = before?.status ? waiting(next.status) > waiting(before.status) : waiting(next.status) > 0

  if (!isQuiet || newlyBad.length > 0 || moreWaiting) {
    const text = headline(next.status)
    if (text !== undefined) $.ui.toast(text)
  }
}

async function checkPage($: EngineInterface, file: string) {
  const ran = await $.process.run(['python3', CHECKER, file], { timeoutMs: 120_000 })
  const findings = ran.stdout
    .split('\n')
    .filter(line => /^ {2}[A-Z]+ /.test(line))
    .map(line => line.trim())
  const check: Check = { file, ok: ran.stdout.includes(': conforms'), findings, at: await $.clock.now() }

  await update($, checks, list => [check, ...list.filter(one => one.file !== file)].slice(0, 8))

  if (!check.ok) {
    $.ui.toast(`Deliverable check: ${file.split('/').at(-1)} has ${findings.length} finding${findings.length === 1 ? '' : 's'}`)
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'aios-panel', description: 'Open the AIOS status pane beside the chat' })
    $.clock.after(0, () => refresh($))
    $.clock.every(EVERY_MS, () => refresh($))

    return started
  })

  on('command.run', { command: 'aios-panel' }, async $ => {
    await $.ui.open({ id: PANE, title: 'AIOS' })
    await refresh($, false)

    return { text: 'AIOS pane opened.' }
  })

  // After an .html deliverable is written, show whether it meets the standard.
  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    const tool = String(e.tool)
    const file = tool === 'Write' || tool === 'Edit' ? String((e as { file_path?: unknown }).file_path ?? '') : ''

    if (
      file.endsWith('.html') &&
      DELIVERABLE_ROOTS.some(root => file.startsWith(root)) &&
      !NOT_DELIVERABLE.test(file)
    ) {
      $.clock.after(0, () => checkPage($, file))
    }

    return ran
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const snap = await read($, snapshot)
    const pages = await read($, checks)
    const now = await $.clock.now()
    const s = snap?.status ?? null

    return (
      <Box flexDirection="column">
        <Box>
          <Text dimColor>{snap ? `Checked ${ago(now, snap.at)} ` : 'Checking… '}</Text>
          <Button key="refresh" label="Refresh" onPress={() => refresh($, false)} />
        </Box>
        {snap?.error ? <Text color="error">Status check failed: {snap.error}</Text> : null}

        {s === null ? null : (
          <>
            <Text bold>Waiting for you</Text>
            {waiting(s) === 0 ? (
              <Text color="success">Nothing waiting.</Text>
            ) : (
              [...s.proposed, ...s.approved].map(line => <Text color="warning">{line}</Text>)
            )}
            {waiting(s) > 0 ? <Text dimColor>Approve with aios-approve id, or state: approved in Obsidian.</Text> : null}

            <Text bold>Watcher</Text>
            <Text color={s.watcher.loaded && !s.stuck ? 'success' : 'error'}>
              {!s.watcher.loaded ? 'Not loaded.' : s.stuck ? 'An approved action did not commit.' : 'Running, nothing stuck.'}
            </Text>
            {s.watcher.lastTick ? <Text dimColor>Last tick: {s.watcher.lastTick}</Text> : null}

            <Text bold>Loops</Text>
            {s.loops.map(loop => (
              <Text color={loop.ok ? 'success' : 'error'}>
                {loop.ok ? 'PASS' : 'FAIL'} {loop.id}: {loop.label}
              </Text>
            ))}

            <Text bold>Latest corrections</Text>
            {s.corrections.map(c => (
              <Text>
                <Text dimColor>{c.date} {c.scope}: </Text>
                {c.rule.length > 220 ? `${c.rule.slice(0, 220)}…` : c.rule}
              </Text>
            ))}
          </>
        )}

        <Text bold>Deliverable checks</Text>
        {pages.length === 0 ? <Text dimColor>No pages written this session.</Text> : null}
        {pages.map(page => (
          <>
            <Text color={page.ok ? 'success' : 'error'}>
              {page.ok ? 'conforms' : `${page.findings.length} findings`} {page.file.split('/').at(-1)}
            </Text>
            {page.findings.slice(0, 4).map(f => <Text dimColor>  {f}</Text>)}
          </>
        ))}
      </Box>
    )
  })
}
