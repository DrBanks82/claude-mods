export type Goal = { condition: string; startedAt: number; turns: number; isMet: boolean }

declare module 'claude-code' {
  interface PluginState {
    'goal-tracker': { goal: Shaped<Goal | null> }
  }
}
