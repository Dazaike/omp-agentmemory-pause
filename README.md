# omp-agentmemory-pause

Your agent remembers everything. You did not think this through. Tell it to `pause memory` and AgentMemory goes dark for **that one chat**. Every other chat keeps taking notes.

`v0.1.0` `zero-fluff` `one file`

## Requirements

- [OMP](https://github.com/can1357/oh-my-pi). Tested on 19.8.16.
- [AgentMemory](https://github.com/rohitg00/agentmemory) wired into OMP with `agentmemory connect omp`, so that `~/.omp/agent/agentmemory/` exists. Tested on 0.9.40.

## Install

1. Put `memory-pause.ts` in `~/.omp/agent/extensions/`. That exact folder. It imports AgentMemory by relative path.
2. Add one line to `~/.omp/agent/config.yml`:

   ```yaml
   disabledExtensions:
     - extension-module:index
   ```

3. Restart OMP.

Step 2 is not optional. This file wraps AgentMemory and loads it itself. Without that line a second, unwrapped copy loads beside it and records your "paused" chat. The extension checks for the line and refuses to pause without it.

`extension-module:index` also disables any other extension whose entry file is named `index.mjs`. Check yours.

## Use

| You do | It does |
|---|---|
| Say `pause memory for this chat` | The agent calls `memory_pause`. That sentence is already recorded, because you said it out loud first. |
| `/memory-pause` | Pauses without recording anything. |
| `/memory-resume` | Memory returns from your next message. |

The footer reads `⏸ memory paused` while it is.

## What paused means

- Nothing is saved. Nothing is recalled. `memory_search` and `memory_save` refuse.
- The session still registers with AgentMemory: session id, project and working directory.
- Forks, branches and subagents of a paused chat start paused.
- The pause survives restarts. One small state file per chat lives in `~/.omp/agent/memory-pause/`, and nothing tidies them up.

## What paused does not mean

- Deletion. Everything recorded before the pause is still stored.
- Amnesia. After you resume, replies that mention what you discussed while paused can be recorded.
- A security boundary. It tells the agent not to reach AgentMemory through its API or CLI. It does not stop a shell.

## Uninstall

Delete `memory-pause.ts` **and** the `extension-module:index` line. Delete only the file and AgentMemory stays switched off everywhere, silently, while you wonder why your agent forgot your name.
