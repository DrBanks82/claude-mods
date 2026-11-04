export type Reading = { percent: number; tokens: number; window: number }

declare module 'claude-code' {
  interface PluginState {
    'context-meter': {
      reading: Reading | null
      hasWarned: boolean
      hasNudged: boolean
      hasPressed: boolean
      hasSaved: boolean
      restoreLine: string | null
    }
  }
}
