import { spawn } from 'node:child_process'
import type { OtherHostConfig } from './config.ts'

const LONGEST_MS = 5 * 60_000

/** Brings a helper up to date, as `pnpm hosts:add` does; what went wrong is the error's message. */
export type Install = (cfg: OtherHostConfig) => Promise<void>

// eslint-disable-next-line no-control-regex
const plain = (s: string) => s.replace(/\u001b\[[\d;]*m/g, '').replace(/^!!\s*/, '').trim()

export function createInstall(script: string, hostsFile: string, run: typeof spawn = spawn): Install {
  return (cfg) =>
    new Promise((resolve, reject) => {
      const child = run('bash', [script, cfg.ssh ?? cfg.id, '--id', cfg.id], { env: { ...process.env, SPARKMAN_HOSTS_FILE: hostsFile }, stdio: ['ignore', 'pipe', 'pipe'], timeout: LONGEST_MS })
      let said = ''
      const hear = (d: Buffer) => void (said = (said + d.toString('utf8')).slice(-20_000))
      child.stdout?.on('data', hear)
      child.stderr?.on('data', hear)
      child.on('error', reject)
      child.on('close', (code, signal) => {
        if (code === 0) return resolve()
        const lines = said.split('\n').map(plain).filter(Boolean)
        console.warn(`  other hosts: ${cfg.id} couldn’t be updated:\n    ${lines.slice(-20).join('\n    ')}`)
        reject(new Error(signal ? 'It took longer than five minutes.' : (lines.at(-1) ?? 'It ended without a word.')))
      })
    })
}
