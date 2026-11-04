import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

const changed = atom({ plugin: 'auto-commit', key: 'changed' } as const, [], { shape: 'paths-1' })
const knownDeleted = atom({ plugin: 'auto-commit', key: 'knownDeleted' } as const, [], { shape: 'paths-1' })

// The outcome of the last run is shown once, in the next session after it.
const LAST_SHOWN = 'lastShown'

const script = ($: EngineInterface, name: string) => `${$.plugin.root}/scripts/${name}`

const remember = ($: EngineInterface, paths: readonly string[]) =>
  paths.length === 0 ? Promise.resolve() : update($, changed, list => [...new Set([...list, ...paths])])

// What a shell command changed in the session's repo: files touched since it started, and deletions
// that were not there before. A failed check only loses that command's files; it never blocks it.
async function checkShell($: EngineInterface, startedMs: number) {
  try {
    const out = await $.process.run(['python3', '-I', script($, 'changed_since.py'), String(startedMs / 1000 - 1)], {
      timeoutMs: 15_000,
    })
    const lines = out.stdout.split('\n').filter(line => line.length > 2)
    const modified = lines.filter(line => line.startsWith('M ')).map(line => line.slice(2))
    const deleted = lines.filter(line => line.startsWith('D ')).map(line => line.slice(2))
    const before = new Set(await read($, knownDeleted))
    const newlyDeleted = deleted.filter(path => !before.has(path))

    await update($, knownDeleted, () => deleted)
    await remember($, [...modified, ...newlyDeleted])
  } catch {
    // Not a git repo, or git was busy: nothing to record.
  }
}

// The deletions already in the tree when the session starts belong to someone else.
async function baseline($: EngineInterface) {
  try {
    const out = await $.process.run(['python3', '-I', script($, 'changed_since.py'), '9999999999'], { timeoutMs: 15_000 })
    const deleted = out.stdout
      .split('\n')
      .filter(line => line.startsWith('D '))
      .map(line => line.slice(2))

    await update($, knownDeleted, () => deleted)
  } catch {
    await update($, knownDeleted, () => [])
  }
}

async function showLastRun($: EngineInterface) {
  try {
    const home = (await $.process.run(['/bin/sh', '-c', 'printf %s "$HOME"'])).stdout
    const line = (await $.fs.read(`${home}/.claude/auto-commit/last.txt`)).trim()

    if (line !== '' && line !== (await $.store.get(LAST_SHOWN))) {
      await $.store.set(LAST_SHOWN, line)
      $.ui.toast(`Auto-commit, last session: ${line.split('\t')[1] ?? line}`)
    }
  } catch {
    // No run yet.
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await baseline($)
    await showLastRun($)

    return started
  })

  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && ran.isError !== true) await remember($, [e.file_path])
    return ran
  })

  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && ran.isError !== true) await remember($, [e.file_path])
    return ran
  })

  on('tool.call', { tool: 'NotebookEdit' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny === undefined && ran.isError !== true) await remember($, [e.notebook_path])
    return ran
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const startedMs = await $.clock.now()
    const ran = await next(e)
    if (ran.deny === undefined) await checkShell($, startedMs)
    return ran
  })

  // Clear, exit, close or resume: hand the list to a detached commit, so a slow pre-commit check
  // (gitleaks) never holds up the exit, then start the next conversation with an empty list.
  on('session.end', async ($, e, next) => {
    const paths = await read($, changed)

    if (paths.length > 0) {
      try {
        await $.process.run(
          [
            '/bin/sh',
            '-c',
            'nohup python3 -I "$0" "$@" >>"$HOME/.claude/auto-commit/errors" 2>&1 </dev/null &',
            script($, 'commit_session.py'),
            e.reason,
            e.sessionId,
            ...paths,
          ],
          { timeoutMs: 1_000 },
        )

        if (e.reason === 'clear') {
          $.ui.toast(`Committing ${paths.length} file${paths.length === 1 ? '' : 's'} from the session you cleared.`)
        }
      } catch {
        // The commit could not start; the files stay as they are, uncommitted.
      }
    }

    await update($, changed, () => [])

    return next(e)
  })
}
