import { readFileSync } from 'node:fs'
import os from 'node:os'
import type { HostInfo } from '../../src/host-sessions/protocol.ts'

/** The system by its short name, `ubuntu` or `debian`, as /etc/os-release has it. */
export function systemOf(platform: string, release: string | null): string {
  if (platform === 'darwin') return 'macos'
  return (platform === 'linux' && /^ID="?([\w.-]+)"?$/m.exec(release ?? '')?.[1]) || platform
}

export function thisHost(): HostInfo {
  let release: string | null = null
  try {
    release = readFileSync('/etc/os-release', 'utf8')
  } catch {
    // not a Linux, or one without it
  }
  return { name: os.hostname().split('.')[0], os: systemOf(process.platform, release) }
}
