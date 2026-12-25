# Rules and slash commands

Orbit reads the project configuration that Cursor and other agents use, so a project that has it works without changes. Files in a project are read only when you trust the workspace.

## Rules

| File | When it applies |
|------|-----------------|
| `.cursor/rules/**/*.mdc`, `.md` and `.orbit/rules/**/*.mdc`, `.md` | As its frontmatter says, see below |
| `AGENTS.md`, `CLAUDE.md` | In the project root: always. In a subfolder: when the chat touches a file in that folder |
| `.cursorrules`, `.orbitrules` in the project root | Always |
| `~/.orbit/rules/**/*.mdc`, `.md` | In all your projects, as its frontmatter says |
| **AI instructions** in Orbit's settings | Always |

To create a rule, run **Orbit: New Rule...** from the command palette.

```markdown
---
description: How we write database migrations
globs: db/migrations/**, *.sql
alwaysApply: false
---

Never edit a migration that has shipped. Add a new one.
```

| Frontmatter | The rule applies |
|-------------|------------------|
| `alwaysApply: true`, or no frontmatter | In every request |
| `globs` | When a file in the chat matches. `*.ts` matches in any folder, `src/**` starts at the project root, and `!**/*.test.ts` excludes |
| only `description` | When the agent decides that the description fits the task. It then reads the file |
| neither | Only when you attach the file with `@` |

A file is in the chat when you attach it or when the agent reads, searches or edits it.

General rules come first and specific ones last: settings, your own rules, the project root, then subfolders by depth. The agent is told that later rules win. Together they can take 60,000 characters. Beyond that, the most specific rules are kept and the agent gets the paths of the rest. Files over 256 KB are skipped.

## Slash commands

A markdown file in `.cursor/commands/` or `.orbit/commands/`, in the project or in your home folder, becomes a command. `review-changes.md` is `/review-changes` in the chat's slash menu, and its text is added to your message.

To create one, run **Orbit: New Slash Command...** from the command palette.

```markdown
---
description: Review what I changed
---

Review the uncommitted changes. List bugs first, then risks, with file and line.
```

The description is optional: without it, the menu shows the first line. A project command wins over one of yours with the same name, and both win over a built-in command.

## Code

`common/projectRules.ts` parses, matches and orders rules. `browser/projectRulesService.ts` finds the files. `common/slashCommands/customCommands.ts` and `browser/customCommandsService.ts` do the same for commands.
