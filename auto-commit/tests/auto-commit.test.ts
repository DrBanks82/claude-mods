import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// Nothing sits beneath the plugin: these hooks stand for the engine and record what reached it.
// `shell` is what changed_since.py prints after a shell command; `startDeleted` at session start.
function engine(on: On, opts: { shell?: string; startDeleted?: string; toolFails?: boolean } = {}) {
  const runs: (readonly string[])[] = []
  const toasts: string[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('tool.call', () => (opts.toolFails ? { result: {}, isError: true } : { result: {} }) as never)
  on('process.run', (_, e) => {
    runs.push(e.argv)
    const isBaseline = e.argv.includes('9999999999')
    const stdout = e.argv.some(a => a.endsWith('changed_since.py'))
      ? (isBaseline ? opts.startDeleted : opts.shell) ?? ''
      : e.argv[0] === '/bin/sh' && e.argv[2] === 'printf %s "$HOME"'
        ? '/home/test'
        : ''
    return { value: { exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('fs.read', () => {
    throw new Error('missing')
  })
  on('ui.toast', (_, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  mock.clock(on)
  const commits = () => runs.filter(argv => argv.some(a => a.endsWith('commit_session.py')))
  return { runs, toasts, commits }
}

const end = (reason: 'clear' | 'prompt_input_exit') => ({ reason, sessionId: 's1', resume: { id: 's1' } })

test('files written or edited are committed, and only those, when the session is cleared', async ($, on) => {
  const { commits, toasts } = engine(on)

  await $.tool.call({ tool: 'Write', file_path: '/repo/a.md', content: 'x' })
  await $.tool.call({ tool: 'Edit', file_path: '/repo/b.md', old_string: 'a', new_string: 'b' })
  await $.tool.call({ tool: 'Edit', file_path: '/repo/a.md', old_string: 'x', new_string: 'y' })
  await $.session.end(end('clear'))

  expect(commits().length).toBe(1)
  const argv = commits()[0]!
  expect(argv.slice(-4)).toEqual(['clear', 's1', '/repo/a.md', '/repo/b.md'])
  expect(toasts).toEqual(['Committing 2 files from the session you cleared.'])
})

test('after a clear the list starts empty, so the next session commits only its own files', async ($, on) => {
  const { commits } = engine(on)

  await $.tool.call({ tool: 'Write', file_path: '/repo/a.md', content: 'x' })
  await $.session.end(end('clear'))
  await $.tool.call({ tool: 'Write', file_path: '/repo/c.md', content: 'x' })
  await $.session.end(end('prompt_input_exit'))

  expect(commits().length).toBe(2)
  expect(commits()[1]!.slice(-3)).toEqual(['prompt_input_exit', 's1', '/repo/c.md'])
})

test('a failed edit is not recorded, and a session with no changes commits nothing', async ($, on) => {
  const { commits } = engine(on, { toolFails: true })

  await $.tool.call({ tool: 'Edit', file_path: '/repo/a.md', old_string: 'a', new_string: 'b' })
  await $.session.end(end('prompt_input_exit'))

  expect(commits()).toEqual([])
})

test('a shell command records the files it touched and only deletions that are new', async ($, on) => {
  const { commits } = engine(on, {
    startDeleted: 'D /repo/old-gone.md\n',
    shell: 'M /repo/moved/new.md\nD /repo/old-gone.md\nD /repo/moved-from.md\n',
  })

  await $.session.start({ cwd: '/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git mv moved-from.md moved/new.md' })
  await $.session.end(end('prompt_input_exit'))

  expect(commits()[0]!.slice(4)).toEqual(['prompt_input_exit', 's1', '/repo/moved/new.md', '/repo/moved-from.md'])
})
