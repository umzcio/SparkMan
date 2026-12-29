// A message that begins with `!` is a command for the shell, as in the agents' own programs.

/** The command in a message; null when it isn't one. `![…` is a picture in Markdown. */
export const commandIn = (text: string): string | null => /^!(?!\[)\s*(\S[^]*)$/.exec(text)?.[1].trimEnd() ?? null

/** Whether what is being written is going to be one. */
export const isShell = (text: string): boolean => /^!(?!\[)/.test(text)

/** What leaves the message box: only what looked like a command there may become one. */
export function toSend(text: string, files: boolean, shell = true): string {
  const said = text.trim()
  if (!isShell(said) || (shell && !files && isShell(text))) return said
  return ` ${said}`
}

/** What a command printed, or what it was: Claude Code writes the two down one after the other. */
export interface ShellText {
  command?: string
  output?: string
}

const BY = 'I ran this command myself:'

/** What an agent is told about a command somebody ran, in the way Claude Code tells it to Claude. */
export const shellText = (command: string, output: string, note = ''): string =>
  `${BY}\n<bash-input>${command}</bash-input>\n<bash-stdout>${output}</bash-stdout><bash-stderr>${note}</bash-stderr>`

const WHOLE = /^(?:I ran this command myself:\s*)?(?:<bash-input>([^]*?)<\/bash-input>\s*)?(?:<bash-stdout>([^]*)<\/bash-stdout>\s*<bash-stderr>([^]*)<\/bash-stderr>)?$/

/** Reads that again; null for any other message. */
export function shellIn(text: string): ShellText | null {
  if (!text.includes('<bash-')) return null
  const m = WHOLE.exec(text.trim())
  if (!m) return null
  const [, command, out, err] = m
  const output = out === undefined ? undefined : [out, err].map((s) => s.replace(/^\n+|\s+$/g, '')).filter(Boolean).join('\n')
  return { ...(command === undefined ? {} : { command: command.trim() }), ...(output === undefined ? {} : { output }) }
}

/** A message the way somebody wrote it: `! df -h`. */
export function asWritten(text: string): string {
  const command = shellIn(text)?.command
  return command === undefined ? text : `! ${command}`
}

/** A message to take along: a command with what it printed. */
export function inWords(text: string): string {
  const shell = shellIn(text)
  return shell ? [shell.command && `$ ${shell.command}`, shell.output].filter(Boolean).join('\n') : text
}
