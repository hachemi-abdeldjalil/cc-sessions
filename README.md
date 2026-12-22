# CC Sessions

See all your Claude Code projects, their recent sessions, and which ones are waiting for your answer.

It has two parts, and you need both:

- **A Mac menu bar app** that shows how many sessions wait on you, with a live dashboard. It reads the session files Claude Code keeps on your Mac.
- **A Claude Code plugin** that shows the same list in a Sessions pane, with a count above the message box.

A session counts as waiting when Claude's last message ends with a question and is less than 7 days old. **Mark done** removes it from the count until Claude replies again.

## Requirements

- macOS 14.4 or later
- Claude Code (the desktop app, for the pane and the "Open in Claude Code" buttons)
- Apple's command line tools (`xcode-select --install`): the app is built on your Mac

## Install

### 1. The Mac app

```bash
git clone https://github.com/hachemi-abdeldjalil/cc-sessions.git
zsh cc-sessions/app/install.sh
```

This puts `CC Sessions.app` in `~/Applications` and starts it. It also adds a `cc-sessions` command in `~/.local/bin`; if your terminal can't find it, add that folder to your `PATH`.

### 2. The plugin

At the prompt of a Claude Code terminal session:

```
/plugin install cc-sessions --marketplace hachemi-abdeldjalil/cc-sessions
```

Answer `y` to add the marketplace, then choose a scope. Or from a shell:

```bash
claude plugin install cc-sessions --marketplace hachemi-abdeldjalil/cc-sessions
```

In the desktop app: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `hachemi-abdeldjalil/cc-sessions`, then **Add plugin**.

## Use

- The Sessions pane opens by itself in a new desktop session. Type `/sessions` to open it again.
- Click the menu bar icon for the waiting list, the dashboard and **Open at login**.
- Run `cc-sessions` in a terminal to open the dashboard.

## Privacy

It reads `~/.claude/projects` and writes to `~/.cache/cc-sessions` and `~/.local/share/cc-sessions`. It sends nothing over the network. The cache holds excerpts of your sessions, so treat it like the sessions themselves.

## Uninstall

Turn off **Open at login** and quit the app from its menu, remove the plugin, then:

```bash
rm -rf ~/Applications/"CC Sessions.app" ~/.local/bin/cc-sessions ~/.local/share/cc-sessions ~/.cache/cc-sessions
```
