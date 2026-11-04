export type Loop = { id: string; label: string; ok: boolean }
export type Correction = { date: string; scope: string; rule: string }
export type Status = {
  proposed: string[]
  approved: string[]
  watcher: { loaded: boolean; lastExit: string | null; lastTick: string }
  stuck: boolean
  loops: Loop[]
  ledger: string[]
  corrections: Correction[]
}
export type Snapshot = { status: Status | null; error: string | null; at: number }
export type Check = { file: string; ok: boolean; findings: string[]; at: number }

declare module 'claude-code' {
  interface PluginState {
    'aios-panel': { snapshot: Shaped<Snapshot | null>; checks: Shaped<Check[]> }
  }
}
