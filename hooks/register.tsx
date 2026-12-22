import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Project, Row, View } from '../types'

// The CC Sessions menu bar app rewrites this file within seconds of any session changing.
const DATA = '/.cache/cc-sessions/data.json'
// Shared with that app: session id -> key of the reply that was marked done.
const DONE = '/.local/share/cc-sessions/done.json'
const PANE = 'cc-sessions'
const DAY = 864e5
const SHOWN = 8 // sessions listed when a project is expanded

const view = atom({ plugin: 'cc-sessions', key: 'view' } as const, { projects: [], mtimeMs: 0 } as View, { shape: 'view-2' })
const autoOpened = atom({ plugin: 'cc-sessions', key: 'autoOpened' } as const, false, { shape: 'auto-1' })
const open = atom({ plugin: 'cc-sessions', key: 'open' } as const, '', { shape: 'open-1' })

type Raw = { path: string; name: string; active: number; sessions: { id: string; key: string; done: boolean; title: string; ask: string; mtime: number }[] }

const isWaiting = (ask: string, ms: number, now = Date.now()) => ask !== '' && now - ms < 7 * DAY

/** data.json (cc_sessions.py) → the little the pane draws. */
export function toView(raw: Raw[], mtimeMs: number, now = Date.now()): View {
  const projects: Project[] = raw.map(p => ({
    name: p.name,
    path: p.path,
    active: p.active,
    waiting: p.sessions.filter(s => isWaiting(s.ask, s.mtime * 1000, now)).length,
    lastMs: (p.sessions[0]?.mtime ?? 0) * 1000,
    // kept past the newest 8: what waits, so the list matches the count, and recent done marks, so they can be undone
    sessions: p.sessions.filter((s, i) => i < SHOWN || isWaiting(s.done ? 'done' : s.ask, s.mtime * 1000, now)).map(s => ({ id: s.id, key: s.key, done: s.done, title: s.title, ask: s.ask, ms: s.mtime * 1000 })),
  }))
  projects.sort((a, b) => b.lastMs - a.lastMs)
  return { projects, mtimeMs }
}

/** Saves the mark. The menu bar app sees the file change and refreshes every count. */
async function setDone($: EngineInterface, row: Row, on: boolean) {
  const file = (await $.env.get('HOME')) + DONE
  try {
    let isSet = false
    // the app writes this file too: when it got in between, read again and retry
    for (let i = 0; i < 3 && !isSet; i++) {
      const version = await $.fs.stat(file).then(s => s.version, () => 0)
      const { [row.id]: _, ...rest } = version === 0 ? {} : (JSON.parse(await $.fs.read(file)) as Record<string, string>)
      const next = JSON.stringify(on ? { ...rest, [row.id]: row.key } : rest)
      const wrote = await $.fs.write(file, next, { ifVersion: version ?? 0 })
      isSet = wrote?.isSet ?? true // an older Claude Code writes unconditionally and answers nothing
    }
    if (!isSet) throw new Error('the marks file kept changing')
  } catch (err) {
    $.ui.toast(`Could not save the mark: ${err instanceof Error ? err.message : err}`)
    return
  }
  // Show it now; the refreshed data follows in a few seconds (an undone question comes back with it).
  await update($, view, v => ({
    ...v,
    projects: v.projects.map(p => {
      if (!p.sessions.some(s => s.id === row.id)) return p
      const sessions = p.sessions.map(s => (s.id === row.id ? { ...s, done: on, ask: on ? '' : s.ask } : s))
      return { ...p, sessions, waiting: sessions.filter(s => isWaiting(s.ask, s.ms)).length }
    }),
  }))
}

function ago(ms: number) {
  const m = (Date.now() - ms) / 6e4
  if (m < 60) return `${Math.max(1, Math.floor(m))}m`
  if (m < 1440) return `${Math.floor(m / 60)}h`
  return `${Math.floor(m / 1440)}d`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'sessions', description: 'Show your Claude Code projects and the sessions waiting on you' })
    const file = (await $.env.get('HOME')) + DATA

    // Once per session, so closing it sticks. Not in the terminal, where it can take the prompt's room.
    if (e.surface !== 'terminal' && !(await read($, autoOpened))) {
      await update($, autoOpened, () => true)
      void $.ui.open({ id: PANE, title: 'Sessions' }).catch(() => undefined)
    }

    // Cheap: a stat every 2s; the 0.5 MB read only when the file changed.
    $.clock.every(2000, async () => {
      const stat = await $.fs.stat(file).catch(() => undefined)
      if (!stat || stat.mtimeMs === (await read($, view)).mtimeMs) return
      const raw = JSON.parse(await $.fs.read(file)) as Raw[]
      await update($, view, () => toView(raw, stat.mtimeMs))
    })

    return next(e)
  })

  on('command.run', { command: 'sessions' }, async $ => {
    const { isPlaced } = await $.ui.open({ id: PANE, title: 'Sessions' })
    return { text: isPlaced ? 'Sessions pane opened.' : 'This window cannot show panes.' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const { projects, mtimeMs } = await read($, view)
    if (e.props.hasSurvey || mtimeMs === 0) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const n = projects.reduce((sum, p) => sum + p.waiting, 0)

    return (
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Text color={n ? 'warning' : undefined} dimColor={n === 0}>
          {n ? `${n} session${n > 1 ? 's' : ''} waiting on you` : 'No sessions waiting on you'}
        </Text>
        <Button key="open-sessions" onPress={() => void $.ui.open({ id: PANE, title: 'Sessions' })}>Open sessions</Button>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const { projects, mtimeMs } = await read($, view)
    const expanded = await read($, open)
    const resume = (id: string) => () => void $.process.run(['open', `claude://resume?session=${id}`])
    const waiting = projects.flatMap(p =>
      p.sessions.filter(s => isWaiting(s.ask, s.ms)).map(s => ({ ...s, project: p.name, isSsh: p.path.startsWith('SSH:') })),
    )

    if (mtimeMs === 0) return <Text dimColor>Waiting for the CC Sessions menu bar app's data…</Text>
    if (e.props.placement === 'widget') return <Text>{waiting.length ? `${waiting.length} waiting on you` : 'Nothing waiting'}</Text>

    return (
      <Box flexDirection="column">
        <Text bold>{waiting.length ? `Waiting on you (${waiting.length})` : 'Nothing waiting on you'}</Text>
        {waiting.map(s => (
          <Box key={`w-${s.id}`} flexDirection="column" marginTop={1}>
            {s.isSsh
              ? <Text>{s.project} · {s.title}</Text>
              : <Button key={`wb-${s.id}`} onPress={resume(s.id)}>{s.project} · {s.title} <Text dimColor>{ago(s.ms)}</Text></Button>}
            <Text color="warning" maxLines={3}>{s.ask}</Text>
            <Button key={`wd-${s.id}`} dimColor onPress={() => setDone($, s, true)}>Mark done</Button>
          </Box>
        ))}

        <Box marginTop={1}><Text bold>Projects</Text></Box>
        {projects.map(p => (
          <Box key={`p-${p.path}`} flexDirection="column">
            <Button key={`pb-${p.path}`} plain onPress={() => void update($, open, cur => (cur === p.path ? '' : p.path))}>
              {expanded === p.path ? '▾ ' : '▸ '}{p.name} <Text dimColor>{ago(p.lastMs)}{p.waiting ? ` · ${p.waiting} waiting` : ''}{p.active ? ` · ${p.active} active` : ''}</Text>
            </Button>
            {expanded === p.path && p.sessions.map(s => (
              <Box key={`s-${s.id}`} flexDirection="row" justifyContent="space-between" gap={1} marginLeft={2}>
                {p.path.startsWith('SSH:')
                  ? <Text>{s.title} <Text dimColor>{ago(s.ms)}</Text></Text>
                  : <Button key={`sb-${s.id}`} dimColor={!s.ask} onPress={resume(s.id)}>{s.title} <Text dimColor>{ago(s.ms)}</Text></Button>}
                <Button key={`sd-${s.id}`} dimColor onPress={() => setDone($, s, !s.done)}>{s.done ? 'Undo done' : 'Mark done'}</Button>
              </Box>
            ))}
          </Box>
        ))}
      </Box>
    )
  })
}
