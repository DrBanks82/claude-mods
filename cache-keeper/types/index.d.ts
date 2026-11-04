export type Keeper = { isOn: boolean; pings: number; note: string }

declare module 'claude-code' {
  interface PluginState {
    'cache-keeper': { keeper: Shaped<Keeper> }
  }
}
