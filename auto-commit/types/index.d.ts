declare module 'claude-code' {
  interface PluginState {
    'auto-commit': {
      // Absolute paths this session wrote, edited, created or deleted.
      changed: Shaped<string[]>
      // Deletions already in the working tree, so only new ones count as this session's.
      knownDeleted: Shaped<string[]>
    }
  }
}
