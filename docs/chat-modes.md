# Chat modes

Switch the mode in the menu below the chat, or type `/` and the name of the mode.

| Mode | Use it to | Edits files | Runs commands | MCP tools |
|------|-----------|-------------|---------------|-----------|
| **Agent** | Get a change made | Yes | Yes | Yes |
| **Plan** | Agree on an approach first. See [Plan mode](./plan-mode.md) | No | No | No |
| **Debug** | Find the cause of a bug from what the program does | Yes | Yes | Yes |
| **Ask** | Ask about the code | No | No | No |

Edits and commands still need your approval, unless you allowed them in Settings.

## Debug mode

Use Debug mode when reading the code is not enough to explain a bug.

1. Describe what goes wrong and what you expected.
2. The agent lists possible causes and adds temporary log lines. Each one is marked `orbit-debug`.
3. If a test or a command shows the bug, the agent runs it. If not, it gives you steps to reproduce the bug and waits until you have done them.
4. The agent reads the output, says which cause it confirms, and fixes that cause.
5. You reproduce the bug again. When it is gone, the agent removes every line marked `orbit-debug`.

If you stop before the last step, search the project for `orbit-debug` to find lines that are left.

## For developers

- The type is `ChatMode` in `common/orbitSettingsTypes.ts`. Ask is stored as `normal`, the name it had before, so saved settings keep working. `displayInfoOfChatMode` holds the names shown to users.
- `availableTools` in `common/prompt/prompts.ts` decides which tools each mode gets.
- `modeInstructions` in the same file holds the part of the system prompt for each mode.
- A task sent to a self-hosted runner from Debug mode runs in Agent mode, because runners do not know Debug.
