/** What somebody may have started Claude Code with that a conversation doesn't remember, by how much follows it. */
const NONE = ['--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--strict-mcp-config', '--chrome', '--no-chrome', '--ide', '--verbose', '--disable-slash-commands', '--bare', '--safe-mode', '--restricted', '--brief', '--ax-screen-reader', '--exclude-dynamic-system-prompt-sections']
const ONE = ['--fallback-model', '--settings', '--setting-sources', '--system-prompt', '--system-prompt-file', '--append-system-prompt', '--append-system-prompt-file', '--agent', '--agents', '--autocompact', '--plugin-dir', '--plugin-url', '--remote-control-session-name-prefix']
const SOME = ['--add-dir', '--mcp-config', '--allowedTools', '--allowed-tools', '--disallowedTools', '--disallowed-tools', '--tools', '--betas', '--file']
/** may have a name, or none */
const MAYBE = ['--remote-control']

/**
 * The options of a running Claude Code that it needs again when its conversation is opened anew. Left out: which
 * conversation, its first message, and what the conversation knows itself, such as its name and model.
 */
export function keptOptions(argv: string[]): string[] {
  const kept: string[] = []
  for (let i = 1; i < argv.length; i++) {
    const [flag, inside] = argv[i].startsWith('--') && argv[i].includes('=') ? [argv[i].slice(0, argv[i].indexOf('=')), true] : [argv[i], false]
    const many = NONE.includes(flag) ? 0 : ONE.includes(flag) || MAYBE.includes(flag) ? 1 : SOME.includes(flag) ? Infinity : -1
    if (many < 0) continue
    kept.push(argv[i])
    if (inside) continue
    for (let n = 0; n < many && i + 1 < argv.length && (ONE.includes(flag) || !argv[i + 1].startsWith('-')); n++) kept.push(argv[++i])
  }
  return kept
}

/** What `--model` said, if anything. */
export function modelIn(argv: string[]): string | undefined {
  const at = argv.findLastIndex((a) => a === '--model' || a.startsWith('--model='))
  return at < 0 ? undefined : argv[at] === '--model' ? argv[at + 1] : argv[at].slice('--model='.length)
}

/** `Opus 5.5` in Claude Code's list, as `--model` wants it; undefined for one that isn't called by its version. */
export function modelBy(label: string): string | undefined {
  const m = /^(Opus|Sonnet|Haiku|Fable) (\d+)(?:\.(\d+))?( .*\b1M\b.*)?$/.exec(label.trim())
  return m ? `claude-${m[1].toLowerCase()}-${m[2]}${m[3] ? `-${m[3]}` : ''}${m[4] ? '[1m]' : ''}` : undefined
}
