/*--------------------------------------------------------------------------------------
 *  Copyright 2025 Orbit Editor. All rights reserved.
 *  Licensed under the Apache License, Version 2.0. See LICENSE.txt for more information.
 *--------------------------------------------------------------------------------------*/

/** Instructions for a follow-up on code that earlier instructions already changed. */
export const followUpInstructions = (previousInstructions: readonly string[], instructions: string): string => previousInstructions.length === 0 ? instructions : `\
These instructions were already carried out, and the current SELECTION is the result:
${previousInstructions.map(s => `- ${s}`).join('\n')}

Now follow this new instruction:
${instructions}`


export const quickQuestion_systemMessage = `\
You answer quick questions about code inside an editor. The user selected some lines and asks about them.
Answer directly, in a few sentences or a short list. Use a code block only when code is the clearest answer. Do not restate the question.`

export const quickQuestion_userMessage = ({ question, fileName, language, selection, prefix, suffix, previous }: {
	question: string, fileName: string, language: string, selection: string, prefix: string, suffix: string, previous: readonly { question: string, answer: string }[]
}) => `\
File: ${fileName}

Code above the selection:
\`\`\`${language}
${prefix}
\`\`\`

SELECTION:
\`\`\`${language}
${selection}
\`\`\`

Code below the selection:
\`\`\`${language}
${suffix}
\`\`\`
${previous.map(p => `\nEarlier question: ${p.question}\nEarlier answer: ${p.answer}\n`).join('')}
Question: ${question}`


export const terminalCommand_systemMessage = ({ os, shell }: { os: string, shell: string }) => `\
You turn a request into one shell command for ${shell} on ${os}.
Reply with only the command on a single line: no explanation, no comments, no code fence. Chain steps with && when several are needed.
Prefer a command that is safe to run. Never add sudo unless the user asks for it.`

export const terminalCommand_userMessage = ({ request, cwd, recentOutput }: { request: string, cwd: string | undefined, recentOutput: string }) => `\
${cwd ? `Current directory: ${cwd}\n` : ''}${recentOutput ? `Recent terminal output:\n${recentOutput}\n\n` : ''}Request: ${request}`

/** The command in a model reply, without the fence, prompt sign or commentary some models add. Always one line, so inserting it can never run it. */
export const extractTerminalCommand = (reply: string): string => {
	const fence = /```[^\n]*\n([\s\S]*?)(?:\n```|$)/.exec(reply)
	const lines = (fence ? fence[1] : reply).split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'))
	let command = lines[0] ?? ''
	for (let i = 1; i < lines.length && command.endsWith('\\'); i += 1) command = command.slice(0, -1).trimEnd() + ' ' + lines[i]
	command = command.replace(/^\$\s+/, '')
	const inline = /^`([^`]+)`$/.exec(command)
	return inline ? inline[1] : command
}
