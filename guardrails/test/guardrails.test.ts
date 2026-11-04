import { describe, expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const VAULT = '/Users/williambanks/dev/drbanksai-vault'
const SCRATCH = '/private/tmp/claude-501/scratch'
const GC = `${VAULT}/ventures/gc-groundup-2026-07`

type Answer = { isError?: boolean; text?: string; deny?: string }
const isRefused = (r: Answer) => r.isError === true || typeof r.deny === 'string'
const reason = (r: Answer) => r.deny ?? r.text ?? ''

type World = { ran: string[]; checked: string[][]; rounds: () => unknown }

// Everything beneath the plugin: the session's folders, state in memory, the
// checker's exit code, and a bottom tool.call that records what actually ran.
function world(on: On, opts: { cwd: string; root?: string; checkerExit?: number; rounds?: number | null }): World {
  const ran: string[] = []
  const checked: string[][] = []
  const state = new Map<string, unknown>([['codexRounds', opts.rounds ?? null]])
  let version = 1

  on('session.cwd', () => ({ value: opts.cwd }))
  on('session.root', () => ({ value: opts.root ?? opts.cwd }))
  on('state.get', ($, e) => ({ value: { value: state.get(e.key) as never, version } }))
  on('state.set', ($, e) => {
    state.set(e.key, e.value)
    version++
    return { value: { isSet: true as const, version } }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('process.run', ($, e) => {
    checked.push([...e.argv])
    return { value: { exitCode: opts.checkerExit ?? 0, stdout: 'PLAIN jargon found', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.call', ($, e) => {
    ran.push(e.tool === 'Bash' ? e.command : e.tool)
    return { result: 'ok' } as never
  })

  return { ran, checked, rounds: () => state.get('codexRounds') }
}

async function bash($: { tool: { call: (i: never) => Promise<Answer> } }, command: string) {
  return $.tool.call({ tool: 'Bash', command } as never)
}

describe('rule 1: Artifact open', () => {
  test('is refused and never reaches the tool', async ($, on) => {
    const w = world(on, { cwd: VAULT })
    const r: Answer = await $.tool.call({ tool: 'Artifact', action: 'open', url: 'https://claude.ai/artifact/x' } as never)
    expect(isRefused(r)).toBe(true)
    expect(reason(r)).toContain('preview_start')
    expect(w.ran).toEqual([])
  })
})

describe('rule 2: Claude in Chrome', () => {
  test('is refused', async ($, on) => {
    const w = world(on, { cwd: VAULT })
    const r: Answer = await $.tool.call({ tool: 'mcp__claude-in-chrome__navigate', url: 'https://example.com' } as never)
    expect(isRefused(r)).toBe(true)
    expect(w.ran).toEqual([])
  })
})

describe('rule 3: vault deletes', () => {
  const refused = [
    ['relative rm inside the vault', VAULT, 'rm -f notes/old.md'],
    ['rm through the ~/vault link', SCRATCH, 'rm -rf ~/vault/content/draft.md'],
    ['cd into the vault, then rm', SCRATCH, `cd ${VAULT}/knowledge && rm stale.json 2>/dev/null`],
    ['find -delete', VAULT, "find . -name '*.log' -delete"],
    ['xargs rm', VAULT, "ls *.tmp | xargs -n 1 rm"],
    ['git clean -fd', VAULT, 'git clean -fd'],
    ['git rm', VAULT, 'git rm system/old.md'],
    ['bash -c rm', VAULT, 'bash -c "rm draft.md"'],
    ['$VAULT_ROOT spelling', SCRATCH, 'rm "$VAULT_ROOT/content/x.md"'],
  ] as const
  for (const [name, cwd, command] of refused) {
    test(`refuses ${name}`, async ($, on) => {
      const w = world(on, { cwd })
      const r = await bash($ as never, command)
      expect(isRefused(r)).toBe(true)
      expect(reason(r)).toContain('archive/')
      expect(w.ran).toEqual([])
    })
  }

  const allowed = [
    ['rm in the scratchpad', SCRATCH, 'rm -rf build/'],
    ['cd out of the vault, then rm', VAULT, `cd ${SCRATCH} && rm -rf out`],
    ['git rm --cached', VAULT, 'git rm --cached secrets.env'],
    ['mv into archive', VAULT, 'mv old.md archive/content/2026-10-08-superseded/'],
    ['a stale git lock', VAULT, 'rm .git/index.lock'],
    ['rm only mentioned in a comment', VAULT, 'ls # then rm -rf everything'],
    ['rm only mentioned in quotes', VAULT, 'grep -rn "rm -rf" system/tools'],
  ] as const
  for (const [name, cwd, command] of allowed) {
    test(`allows ${name}`, async ($, on) => {
      const w = world(on, { cwd })
      const r = await bash($ as never, command)
      expect(isRefused(r)).toBe(false)
      expect(w.ran).toEqual([command])
    })
  }
})

const CODEX = `codex exec --sandbox read-only --skip-git-repo-check - <<'FRENEMY_PROMPT'
Review this plan. Do not rm -rf anything.
FRENEMY_PROMPT`

describe('rule 4: Codex', () => {
  test('refuses codex exec with no budget set', async ($, on) => {
    const w = world(on, { cwd: VAULT })
    const r = await bash($ as never, CODEX)
    expect(isRefused(r)).toBe(true)
    expect(reason(r)).toContain('/codex-budget')
    expect(w.ran).toEqual([])
  })

  test('spends the budget one round per call, then refuses', async ($, on) => {
    const w = world(on, { cwd: VAULT, rounds: 1 })
    const first = await bash($ as never, CODEX)
    expect(isRefused(first)).toBe(false)
    expect(w.rounds()).toBe(0)
    const second = await bash($ as never, CODEX)
    expect(isRefused(second)).toBe(true)
    expect(w.ran).toEqual([CODEX])
  })

  test('refuses codex exec in gc-groundup even with a budget', async ($, on) => {
    const w = world(on, { cwd: GC, rounds: 5 })
    const r = await bash($ as never, CODEX)
    expect(isRefused(r)).toBe(true)
    expect(reason(r)).toContain('gc-groundup')
    expect(w.rounds()).toBe(5)
  })

  test('does not count text that only mentions codex exec', async ($, on) => {
    const w = world(on, { cwd: VAULT })
    const r = await bash($ as never, 'grep -rn "codex exec" CLAUDE.md && codex --version')
    expect(isRefused(r)).toBe(false)
    expect(w.ran.length).toBe(1)
  })

  test('only William can set the budget', async ($, on) => {
    const w = world(on, { cwd: VAULT })
    const r = await $.command.run({ command: 'codex-budget', args: '3' })
    expect(reason(r)).toContain('Only William')
    expect(w.rounds()).toBe(null)
  })
})

describe('rule 5: publish gate', () => {
  test('refuses a kit page whose record fails the checker, and checks NAME.html', async ($, on) => {
    const w = world(on, { cwd: VAULT, checkerExit: 1 })
    const r: Answer = await $.tool.call({ tool: 'Artifact', file_path: 'ventures/x/REPORT.artifact.html', icon: 'chart' } as never)
    expect(isRefused(r)).toBe(true)
    expect(reason(r)).toContain('PLAIN jargon found')
    expect(w.checked[0]?.[2]).toBe(`${VAULT}/ventures/x/REPORT.html`)
    expect(w.ran).toEqual([])
  })

  test('publishes a page that conforms', async ($, on) => {
    const w = world(on, { cwd: VAULT, checkerExit: 0 })
    const r: Answer = await $.tool.call({ tool: 'Artifact', file_path: `${VAULT}/ventures/x/REPORT.artifact.html` } as never)
    expect(isRefused(r)).toBe(false)
    expect(w.ran).toEqual(['Artifact'])
  })

  test('leaves pages outside the vault alone', async ($, on) => {
    const w = world(on, { cwd: '/Users/williambanks/dev/wylie-scrollcraft', checkerExit: 1 })
    const r: Answer = await $.tool.call({ tool: 'Artifact', file_path: 'index.html' } as never)
    expect(isRefused(r)).toBe(false)
    expect(w.checked).toEqual([])
  })
})
