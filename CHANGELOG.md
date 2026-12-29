# Changelog

## [v0.1.0] - 2026-12-29

### Added

- `memory_pause` tool: pause, resume or check AgentMemory for the current chat only.
- `/memory-pause` and `/memory-resume` commands.
- Paused chats save and recall nothing through AgentMemory; forks, branches and subagents start paused.
- `⏸ memory paused` footer status.
- Refusal to pause while AgentMemory is also loading directly.
