import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

// Hard stops for rules William has written down and Claude has broken.
// Each deny names the rule and what to do instead. Shell parsing is best
// effort: it catches the ordinary spellings, not a determined workaround.

const HOME = '/Users/williambanks'
const VAULT = `${HOME}/dev/drbanksai-vault`
const VAULT_ROOTS = [VAULT, `${HOME}/vault`]
const CHECKER = `${VAULT}/system/tools/check-deliverable.py`
const PYTHONS = ['python3', `${HOME}/opt/anaconda3/bin/python3`]

// gc-groundup sessions: the venture folder and the gc-* code folders.
const GC_GROUNDUP = /\/ventures\/gc-groundup[^/]*(\/|$)|\/dev\/gc-[^/]+(\/|$)/

const codexRounds = atom({ plugin: 'guardrails', key: 'codexRounds' } as const, null)

type Seg = { cwd: string; words: string[] }

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'codex-budget',
      description: 'Set how many Codex rounds this session may run (no number: show what is left)',
      argumentHint: '[rounds]',
    })

    return next(e)
  })

  on('command.run', { command: 'codex-budget' }, async ($, e) => {
    const left = await read($, codexRounds)
    const arg = e.args.trim()

    if (arg === '') {
      return { text: left === null ? 'No Codex budget set this session.' : `Codex rounds left: ${left}.` }
    }
    if (e.origin?.kind !== 'composer' && e.origin?.kind !== 'bridge') {
      return { text: 'Only William can set the Codex budget, by typing /codex-budget himself.' }
    }
    if (await isGcGroundup($)) {
      return { text: 'Refused: gc-groundup sessions never run codex exec. Astra reviews run in William\'s own Codex session.' }
    }
    if (!/^\d+$/.test(arg)) return { text: 'Usage: /codex-budget <whole number of rounds>' }

    const rounds = Number(arg)
    await update($, codexRounds, () => rounds)
    $.ui.status(`Codex rounds left: ${rounds}`)

    return { text: `Codex budget set: ${rounds} round${rounds === 1 ? '' : 's'} (one codex exec call = one round).` }
  })

  // Rule 1: never the Artifact open action (William, 2026-10-03).
  // Rule 5: no publish of a vault or kit-built page that fails check-deliverable.
  on('tool.call', { tool: 'Artifact' }, async ($, e, next) => {
    if (e.tool !== 'Artifact') return next(e)

    if (e.action === 'open') {
      return block($, 'Artifact open',
        'never use the Artifact open action (William, 2026-10-03). Open the claude.ai link with the built-in browser: preview_start {url}, then confirm with tabs_context that the Browser pane is displayed.')
    }

    const isPublish = (e.action ?? 'publish') === 'publish'
    if (!isPublish || e.asset || !e.file_path?.endsWith('.html')) return next(e)

    const page = resolvePath(e.file_path, await $.session.cwd())
    const isKitBuild = page.endsWith('.artifact.html')
    if (!isKitBuild && !inVault(page)) return next(e)

    const target = isKitBuild ? `${page.slice(0, -'.artifact.html'.length)}.html` : page
    const checked = await runChecker($, target)
    if (checked.ok) return next(e)

    return block($, 'unchecked publish',
      `${target} does not pass check-deliverable.py, so it cannot be published yet (vault deliverable standard). Fix every finding, rebuild, then publish.\n\n${checked.report}`)
  })

  // Rule 2: never Claude in Chrome (global CLAUDE.md).
  on('tool.call', { tool: /^mcp__claude-in-chrome__/ }, $ =>
    block($, 'Claude in Chrome',
      'never use the Claude in Chrome tools (global CLAUDE.md). Use the built-in browser (mcp__Claude_Browser__*) or the gstack /browse skill through ~/.gstack/bin/sbrowse.'),
  )

  // Rule 3: nothing in the vault is ever deleted (Invariant 6).
  // Rule 4: codex exec only on a budget William set, never in gc-groundup.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (e.tool !== 'Bash') return next(e)

    const segs = segments(e.command, await $.session.cwd())

    const deleted = segs.flatMap(deletionTargets).find(p => inVault(p) && !p.includes('/.git/'))
    if (deleted !== undefined) {
      return block($, 'vault delete',
        `nothing in the vault is ever deleted (vault Invariant 6). Move it instead: mkdir -p archive/<zone>/<YYYY-MM-DD>-<reason>/ and mv it there. Blocked target: ${deleted}`)
    }

    const codexRuns = segs.filter(isCodexRun).length
    if (codexRuns > 0) {
      if (await isGcGroundup($)) {
        return block($, 'codex in gc-groundup',
          'gc-groundup sessions never run codex exec (correction 2026-09-21). Prepare the review-request file and hand William its path; he runs Astra in his own session.')
      }
      const left = await read($, codexRounds)
      if (left === null || left < codexRuns) {
        return block($, 'codex without budget',
          left === null
            ? 'Codex runs only when William asks and after he sets a round budget. He sets it by typing /codex-budget <rounds>.'
            : `this command needs ${codexRuns} Codex round(s) and ${left} remain. Ask William to raise the budget with /codex-budget <rounds>.`)
      }
      await update($, codexRounds, n => (n ?? 0) - codexRuns)
      $.ui.status(`Codex rounds left: ${left - codexRuns}`)
    }

    return next(e)
  })
}

function block($: EngineInterface, label: string, why: string) {
  $.ui.toast(`Guardrail blocked: ${label}`)

  return { deny: `Guardrail: ${why}` }
}

async function isGcGroundup($: EngineInterface) {
  const [root, cwd] = await Promise.all([$.session.root(), $.session.cwd()])

  return GC_GROUNDUP.test(root) || GC_GROUNDUP.test(cwd)
}

async function runChecker($: EngineInterface, target: string) {
  for (const python of PYTHONS) {
    try {
      const run = await $.process.run([python, CHECKER, target], { cwd: VAULT, timeoutMs: 60_000 })
      const report = `${run.stdout}${run.stderr}`.trim().slice(0, 1500)

      return { ok: run.exitCode === 0, report }
    } catch {
      // this python was not found or timed out; try the next
    }
  }

  return { ok: false, report: 'The checker could not run (no python3 found).' }
}

function inVault(path: string) {
  return VAULT_ROOTS.some(root => path === root || path.startsWith(`${root}/`))
}

function resolvePath(raw: string, cwd: string) {
  let p = raw
    .replace(/^~(?=\/|$)/, HOME)
    .replace(/^\$\{?HOME\}?(?=\/|$)/, HOME)
    .replace(/^\$\{?VAULT_ROOT\}?(?=\/|$)/, VAULT)
  if (!p.startsWith('/')) p = `${cwd}/${p}`

  const out: string[] = []
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }

  return `/${out.join('/')}`
}

// A path we can place; a word holding some other variable is unknown and skipped.
function placeable(word: string) {
  return !/\$/.test(word.replace(/^\$\{?(HOME|VAULT_ROOT)\}?/, ''))
}

// ---- shell reading: heredoc bodies out, then simple commands with their cwd

function stripHeredocs(command: string) {
  const out: string[] = []
  const pending: string[] = []
  for (const line of command.split('\n')) {
    if (pending.length > 0) {
      if (line.trim() === pending[0]) pending.shift()
      continue
    }
    out.push(line)
    for (const m of line.matchAll(/(?<!<)<<-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g)) pending.push(m[2])
  }

  return out.join('\n')
}

function splitWords(command: string): string[][] {
  const cmds: string[][] = [[]]
  let word = ''
  let hasWord = false
  let quote: '' | "'" | '"' = ''
  const endWord = () => {
    if (hasWord) cmds[cmds.length - 1].push(word)
    word = ''
    hasWord = false
  }

  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (quote === "'") {
      if (c === "'") quote = ''
      else word += c
    } else if (quote === '"') {
      if (c === '"') quote = ''
      else if (c === '\\' && i + 1 < command.length) word += command[++i]
      else word += c
    } else if (c === "'" || c === '"') {
      quote = c
      hasWord = true
    } else if (c === '\\' && i + 1 < command.length) {
      word += command[++i]
      hasWord = true
    } else if (c === '#' && !hasWord) {
      while (i + 1 < command.length && command[i + 1] !== '\n') i++
    } else if (/\s/.test(c) && c !== '\n') {
      endWord()
    } else if (/[;&|()`\n]/.test(c)) {
      endWord()
      cmds.push([])
    } else {
      word += c
      hasWord = true
    }
  }
  endWord()

  return cmds.filter(words => words.length > 0)
}

const WRAPPERS = new Set(['sudo', 'env', 'nohup', 'time', 'command', 'exec', 'nice', 'caffeinate', 'xargs', 'timeout', 'gtimeout'])
// Wrapper flags that take the next word as their value.
const VALUE_FLAGS = new Set(['-n', '-I', '-L', '-P', '-s', '-E', '-d', '-J', '-R', '-u', '-k', '-S', '-C'])

function segments(command: string, startCwd: string): Seg[] {
  const segs: Seg[] = []
  let cwd = startCwd

  for (const raw of splitWords(stripHeredocs(command))) {
    const words = dropRedirects(raw)
    let i = 0
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i])) i++
    let fromStdin = false
    while (i < words.length && WRAPPERS.has(base(words[i]))) {
      const wrapper = base(words[i])
      if (wrapper === 'xargs') fromStdin = true
      i++
      while (i < words.length && (words[i].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))) {
        i += VALUE_FLAGS.has(words[i]) ? 2 : 1
      }
      if ((wrapper === 'timeout' || wrapper === 'gtimeout') && /^\d/.test(words[i] ?? '')) i++
    }
    const cmd = words.slice(i)
    if (cmd.length === 0) continue

    const name = base(cmd[0])
    if ((name === 'cd' || name === 'pushd') && cmd[1] !== '-') {
      const dest = cmd[1] ?? HOME
      if (placeable(dest)) cwd = resolvePath(dest, cwd)
      continue
    }
    if (['bash', 'sh', 'zsh'].includes(name)) {
      const c = cmd.indexOf('-c')
      if (c !== -1 && cmd[c + 1] !== undefined) segs.push(...segments(cmd[c + 1], cwd))
      continue
    }

    segs.push({ cwd, words: fromStdin ? [...cmd, '<stdin>'] : cmd })
  }

  return segs
}

function dropRedirects(words: string[]) {
  const out: string[] = []
  for (let i = 0; i < words.length; i++) {
    if (/^\d*[<>]+$/.test(words[i])) i++
    else if (!/^\d*[<>]/.test(words[i])) out.push(words[i])
  }

  return out
}

function base(word: string) {
  return word.slice(word.lastIndexOf('/') + 1)
}

function deletionTargets({ cwd, words }: Seg): string[] {
  const [first, ...args] = words
  const name = base(first)
  const operands = (list: string[]) => {
    const dash = list.indexOf('--')
    const before = dash === -1 ? list : list.slice(0, dash)
    const after = dash === -1 ? [] : list.slice(dash + 1)

    return [...before.filter(w => !w.startsWith('-')), ...after]
  }
  const place = (list: string[]) =>
    list.flatMap(w => (w === '<stdin>' ? [cwd] : placeable(w) ? [resolvePath(w, cwd)] : []))

  if (['rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash'].includes(name)) return place(operands(args))

  if (name === 'mv') {
    const ops = operands(args)
    const dest = ops[ops.length - 1] ?? ''
    if (ops.length >= 2 && (dest === '/dev/null' || dest.includes('.Trash'))) return place(ops.slice(0, -1))
    return []
  }

  if (name === 'find') {
    const execsRemove = args.some((w, k) => (w === '-exec' || w === '-execdir') && ['rm', 'unlink', 'shred'].includes(base(args[k + 1] ?? '')))
    if (!args.includes('-delete') && !execsRemove) return []
    const roots: string[] = []
    for (const w of args) {
      if (w.startsWith('-') || w === '(' || w === '!') break
      roots.push(w)
    }
    return place(roots.length > 0 ? roots : ['.'])
  }

  if (name === 'git') {
    let gitCwd = cwd
    let k = 0
    while (k < args.length && args[k].startsWith('-')) {
      if (args[k] === '-C' && args[k + 1] !== undefined) {
        if (placeable(args[k + 1])) gitCwd = resolvePath(args[k + 1], gitCwd)
        k += 2
      } else k++
    }
    const sub = args[k]
    const rest = args.slice(k + 1)
    if (sub === 'rm' && !rest.includes('--cached')) {
      return operands(rest).flatMap(w => (placeable(w) ? [resolvePath(w, gitCwd)] : []))
    }
    if (sub === 'clean' && rest.some(w => w === '--force' || /^-[a-zA-Z]*f/.test(w)) && !rest.some(w => w === '-n' || w === '--dry-run')) {
      return [gitCwd]
    }
  }

  return []
}

function isCodexRun({ words }: Seg) {
  if (base(words[0]) !== 'codex') return false

  return words.slice(1).some(w => w === 'exec' || w === 'e' || w === 'review')
}
