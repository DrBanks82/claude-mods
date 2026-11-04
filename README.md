# claude-mods

William Banks's Claude Code mods, one folder each:

| Mod | What it does |
|---|---|
| context-meter | Shows how much of the context window is used above the prompt; asks for a save at 50% |
| aios-panel | A pane with the AIOS approval queue, watcher, loop checks and deliverable checks |
| goal-tracker | Shows the active /goal in the status line |
| cache-keeper | Keeps an idle session's saved context warm for up to three hours |
| guardrails | Hard stops for standing rules (no Claude in Chrome, no vault deletes, Codex on a budget) |
| auto-commit | Commits the files a session changed when it is cleared or closed |

Several mods read files on the machine they were written for (the AIOS status script, the vault's
deliverable checker). Where those are missing they do nothing.

## Install

At the prompt of a terminal session, one line per mod:

```
/plugin install context-meter --marketplace DrBanks82/claude-mods
```

From a shell:

```bash
claude plugin install context-meter --marketplace DrBanks82/claude-mods
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins,
Add marketplace with `DrBanks82/claude-mods`, then Add plugin.

Every cloud session for a repository gets all six when that repository's `.claude/settings.json` holds:

```json
{
  "extraKnownMarketplaces": {
    "claude-mods": { "source": { "source": "github", "repo": "DrBanks82/claude-mods" } }
  },
  "enabledPlugins": {
    "aios-panel@claude-mods": true,
    "auto-commit@claude-mods": true,
    "cache-keeper@claude-mods": true,
    "context-meter@claude-mods": true,
    "goal-tracker@claude-mods": true,
    "guardrails@claude-mods": true
  }
}
```
