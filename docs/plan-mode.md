# Plan mode

In Plan mode the agent researches your code and writes a plan. It cannot edit files or run commands. You review the plan, change it, and press **Build** to hand it to the agent.

## Use it

1. Switch the chat to **Plan** (the mode picker in the message box, or **Plan** under Modes in the `/` menu) and describe the task.
2. The agent reads the code, asks questions when it needs to, and shows a plan card with an overview and the steps.
3. **View Plan** saves the plan in `.void/plans/` and opens it in the plan editor.
4. In the plan editor, check steps off, add steps, or press **Toggle Plan Source** to edit the text. Changes save after one second.
5. **Build**, on the card or in the plan editor, switches the chat to Agent mode and starts the work. Steps are checked off as the agent finishes them.

You can edit the plan while the agent works. Orbit merges your edits with the agent's progress: different sections, and different steps, never overwrite each other. When both of you change the same section, your version stays and a notification names the section.

## The plan file

Plans are markdown files in `.void/plans/`, so you can commit them and review them like code.

```markdown
---
title: "Safe division"
created: 2026-01-05T14:30:00.000Z
updated: 2026-01-05T14:35:00.000Z
status: in-progress
---

# Safe division

## Overview

Make divide() safe and tested.

## Implementation Checklist

1. [✓] Guard the divisor <!-- id:guard -->
2. [IN_PROGRESS] Add tests <!-- id:tests -->
3. [PENDING] Document the error <!-- id:docs -->
```

- `status` is `planning`, `approved`, `in-progress` or `completed`. Orbit updates it from the checklist.
- Steps can also be checkboxes: `- [ ]` not started, `- [/]` in progress, `- [x]` done, `- [-]` cancelled.
- The `id` comment ties a step to the agent's task list. Orbit adds it when it needs one.
- Headings and notes between steps stay where you put them.

## Tools

Plan mode offers the read-only tools, `AskQuestion`, `TodoWrite`, `task` with the `explore` subagent, `create_plan` and `read_plan`. The lists for all modes are in `common/prompt/prompts.ts` (`planModeToolNames`).

## How it works

Paths are relative to `src/vs/workbench/contrib/orbit/`.

| File | Role |
|------|------|
| `browser/planService.ts` | Saves a draft, opens a plan, builds a plan |
| `browser/planEditorInput.ts` | The open plan: loading, autosave, merging with the file |
| `browser/planEditorPane.ts` | Hosts the React plan editor |
| `browser/planTodoSyncService.ts` | Writes the agent's progress to the plan file |
| `browser/react/src/plan-editor-tsx/` | Plan editor UI and the Build button |
| `browser/react/src/sidebar-tsx/components/toolResults/PlanCard.tsx` | The card in chat |
| `common/planTemplate.ts` | Creates and parses plan files |
| `common/planChecklist.ts` | Reads and edits checklist lines, and merges two versions of a checklist |
| `common/planMerge.ts` | Merges two versions of a whole plan |
| `common/planFileLock.ts` | Serializes writes to one plan file within a window |

`create_plan` stores a draft on the chat thread (`planDraft`). Saving writes the file and links it to the thread (`linkedPlanPath`). The draft keeps the text it last wrote (`savedContent`), so when the agent revises the draft later, saving merges the new draft with edits made to the file.

Everything that writes a plan reads the file first, under the file lock, and merges three versions: the text both sides last agreed on, the file, and the new text. Two Orbit windows do not share the lock. They still merge, but two writes within the same few milliseconds can lose one of them.

## Tests

`npm run test-node` runs `planChecklist.test.ts`, `planTemplate.test.ts`, `planDraftHelpers.test.ts` and `planTodoSyncService.test.ts` in `test/common/`.
