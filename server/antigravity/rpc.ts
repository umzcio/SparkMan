import { spawnAcp, type AcpTransport } from '../host-sessions/acp.ts'

export { AcpClient, AcpError, type AcpFrame, type AcpTransport } from '../host-sessions/acp.ts'

export const spawnAgy = (bin: string, cwd: string, env: Record<string, string>): AcpTransport => spawnAcp(bin, ['acp', '--disable-telemetry'], cwd, env)
