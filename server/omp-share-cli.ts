/**
 * Lets SparkMan's omp page take part in the omp sessions somebody starts in terminals on this host:
 *   pnpm omp:share on       puts an extension into omp's own folder (~/.omp/agent/extensions)
 *   pnpm omp:share off      takes it out again
 *   pnpm omp:share status
 * Run it as the user SparkMan runs as, after SparkMan has started once.
 */
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SHARE_FILE, shareTerminals } from './omp/share.ts'

const want = process.argv[2]
if (want !== 'on' && want !== 'off' && want !== 'status') {
  console.error('usage: pnpm omp:share on | off | status')
  process.exit(2)
}
const dirs = process.env.SPARKMAN_DATA_DIR ? [process.env.SPARKMAN_DATA_DIR] : ['/var/lib/sparkman/host-sessions', path.join(os.homedir(), '.sparkman', 'host-sessions')]
const share = dirs.map((d) => path.join(d, 'omp', SHARE_FILE)).find((f) => existsSync(f)) ?? null
try {
  const on = shareTerminals(want, { home: process.env.PI_CODING_AGENT_DIR ?? path.join(os.homedir(), '.omp', 'agent'), share })
  console.log(on ? 'on' : 'off')
  if (want === 'on') console.log('Every omp that is started from now on has it.')
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
}
