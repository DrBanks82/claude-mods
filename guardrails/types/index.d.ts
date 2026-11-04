export type CodexRounds = number | null

declare module 'claude-code' {
  interface PluginState {
    guardrails: {
      /** Codex rounds left this session; null until William sets a budget. */
      codexRounds: CodexRounds
    }
  }
}
