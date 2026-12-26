# Subagents

The main agent can hand a bounded task to a subagent with the `task` tool. A subagent has its own conversation, its own set of tools, and returns one report. It does not see the parent's conversation, and it cannot start subagents itself.

## Built-in subagents

| Name | Tools | Use |
|------|-------|-----|
| `explore` | Read-only | Find files, search code, understand how something works |
| `plan` | Read-only | Design an implementation and list the affected files |
| `general` | All, including edits and the terminal | Multi-step work that needs research and changes |

In Plan mode only `explore` is available.

## Your own subagents

Put a markdown file in `~/.orbit/agents/` for all your projects, or in `.orbit/agents/` for one project. Project files are read only in trusted workspaces. You can also manage them in **Customize > Subagents**.

```markdown
---
agentType: reviewer
whenToUse: Reviews a change for bugs and risks before it is committed.
permissionMode: read_only
maxTurns: 30
---

You review code changes. Report bugs first, with file and line.
```

| Field | Meaning |
|-------|---------|
| `agentType` | The name. A letter, then letters, digits, `-` or `_` |
| `whenToUse` | Tells the main agent when to use it |
| `permissionMode` | `read_only`, `safe_write` (files, no terminal) or `full` |
| `disallowedTools` | Comma-separated tool names, when you need something other than a mode |
| `maxTurns` | How many model turns it can take. The default is 40 |

Tool limits are enforced when a tool runs, not only in the prompt.

## Code

Paths are relative to `src/vs/workbench/contrib/orbit/`.

| File | Role |
|------|------|
| `common/subAgentRegistry.ts` | Definitions and permission modes |
| `browser/subAgentService.ts` | Runs a subagent: model loop, tools, cancellation |
| `browser/projectAgentLoader.ts` | Loads the markdown files |
| `browser/toolsService.ts` | The `task` tool |
| `browser/react/src/sidebar-tsx/components/subAgent/` | Cards and the conversation popup |

To add a built-in subagent, add a definition to `common/subAgentRegistry.ts`.
