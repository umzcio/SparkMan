/**
 * SparkMan's read-only tools for Claude Code in terminals on this host:
 *   pnpm claude:tools on       every login on this host gets them
 *   pnpm claude:tools off      takes them out again
 *   pnpm claude:tools status
 * Run it as the user SparkMan runs as, after SparkMan has started once.
 */
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ENTRY_FILE, type McpEntry } from './claude/fleet-mcp.ts'
import { createProfiles } from './claude/profiles.ts'
import { terminalTools } from './claude/terminal-tools.ts'

const want = process.argv[2]
if (want !== 'on' && want !== 'off' && want !== 'status') {
  console.error('usage: pnpm claude:tools on | off | status')
  process.exit(2)
}
const dirs = process.env.SPARKMAN_DATA_DIR ? [process.env.SPARKMAN_DATA_DIR] : ['/var/lib/sparkman/host-sessions', path.join(os.homedir(), '.sparkman', 'host-sessions')]
const file = dirs.map((d) => path.join(d, ENTRY_FILE)).find((f) => existsSync(f))
if (want === 'on' && !file) {
  console.error(`No ${ENTRY_FILE} in ${dirs.join(' or ')}. Start SparkMan first, as this user, or name its data folder in SPARKMAN_DATA_DIR.`)
  process.exit(1)
}
const { CLAUDE_CONFIG_DIR: _, ...env } = process.env
const all = await terminalTools(want, { profiles: createProfiles({ env }), entry: file ? (JSON.parse(readFileSync(file, 'utf8')) as McpEntry) : null, claude: process.env.SPARKMAN_CLAUDE_BIN })
if (all.length === 0) console.log('No Claude login on this host.')
for (const p of all) console.log(`${p.name}: ${p.on ? (p.detail ?? 'on') : 'off'}`)
if (want === 'on') console.log('New sessions have them. In one that is running, type /reload-plugins.')
