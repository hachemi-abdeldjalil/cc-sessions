/** `key` names Claude's last reply: a done mark holds only while it is the same. */
export type Row = { id: string; key: string; done: boolean; title: string; ask: string; ms: number }
export type Project = {
  name: string
  path: string
  active: number
  waiting: number
  lastMs: number
  sessions: Row[]
}
export type View = { projects: Project[]; mtimeMs: number }

declare module 'claude-code' {
  interface PluginState {
    'cc-sessions': {
      view: Shaped<View>
      /** path of the project whose sessions are expanded, '' for none */
      open: Shaped<string>
      /** the pane opened by itself in this session already */
      autoOpened: Shaped<boolean>
    }
  }
}
