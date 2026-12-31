import { DEFAULT_POLICY, DEFAULT_RACK_POLICY } from '@/lib/cooling'
import { logQueryWindow } from '@/lib/log-query'
import type { ClientEvent, FleetConfig, SparkManClient } from './client'
import type {
  SuiteRun, SuiteTarget, BenchResultRecord, Leaderboard, ActivityEvent, AlertRule, ApiKey, BenchRun, CoolingPoint, CoolingState, Deployment, DeploymentHistory, DeploymentUse, NetworkState, StorageState, FailureInjection, Launcher, LibraryEntry, FleetNode, FleetSummary, FleetTemps,
  GatewayInfo, GatewayPoint, GatewayRoute, GpuProcess, Incident, JobDetail, JobList, LogQueryInput, LogFacets, LogFields, LogPatternResult, SavedLogSearch, LogQueryResult, MetricPoint, NodeHealth, NodeInventory,
  NodeUpdateStatus, Rollout, SparkToolEnvelope, TimeRange, UsageReport,
  ShowcaseSession,
} from './types'

const SERIES_POINTS = 120
const RANGE_MS: Record<TimeRange, number> = { '15m': 900_000, '1h': 3_600_000, '6h': 21_600_000, '24h': 86_400_000, '7d': 604_800_000 }

function times(range: TimeRange): number[] {
  const step = RANGE_MS[range] / SERIES_POINTS
  const end = Math.floor(Date.now() / step) * step
  return Array.from({ length: SERIES_POINTS }, (_, i) => end - (SERIES_POINTS - 1 - i) * step)
}

const notConnected = (what: string) => Promise.reject(new Error(`${what} isn't connected yet.`))

/**
 * Production stand-in for areas whose backend isn't built: empty data and refused actions, never
 * simulated values. LiveClient replaces it method by method as areas go live.
 */
export class NullClient implements SparkManClient {
  async listNodes(): Promise<FleetNode[]> { return [] }
  async getNode(): Promise<FleetNode | null> { return null }
  async getNodeMetrics(): Promise<MetricPoint[]> { return [] }
  async getTemperatures(): Promise<FleetTemps> { return { t: [], nodes: [] } }
  async getNodeProcesses(): Promise<GpuProcess[]> { return [] }
  getNodeInventory(): Promise<NodeInventory> { return notConnected('Inventory') }
  getNodeHealth(): Promise<NodeHealth> { return notConnected('Health') }
  rebootNode(): Promise<void> { return notConnected('Reboot') }
  setNodeDrained(): Promise<void> { return notConnected('Drain') }
  setNodeMaintenance(): Promise<void> { return notConnected('Maintenance') }
  runDiagnostics(): Promise<SparkToolEnvelope> { return notConnected('Diagnostics') }
  collectBundle(): Promise<SparkToolEnvelope> { return notConnected('Diagnostics') }
  async getFleetSummary(): Promise<FleetSummary> {
    return { online: 0, total: 0, gpuUtilAvg: 0, memUsedGB: 0, memTotalGB: 0, powerW: 0, tokensPerSec: 0, activeIncidents: 0 }
  }
  async getFleetConfig(): Promise<FleetConfig> { return { sshUser: '', sshKeyPath: '', hosts: [] } }
  async listDeployments(): Promise<Deployment[]> { return [] }
  getDeploymentHistory(): Promise<DeploymentHistory> { return notConnected('Deployments') }
  stopDeployment(): Promise<void> { return notConnected('Deployments') }
  async listDeploymentUse(): Promise<DeploymentUse[]> { return [] }
  async listLaunchers(): Promise<Launcher[]> { return [] }
  createLauncher(): Promise<Launcher> { return notConnected('Deployments') }
  updateLauncher(): Promise<Launcher> { return notConnected('Deployments') }
  deleteLauncher(): Promise<void> { return notConnected('Deployments') }
  startLauncher(): Promise<Launcher> { return notConnected('Deployments') }
  archiveLauncher(): Promise<Launcher> { return notConnected('Deployments') }
  rotateLauncherKey(): Promise<Launcher> { return notConnected('Deployments') }
  deployLauncherModel(): Promise<Launcher> { return notConnected('Deployments') }
  async listLibrary(): Promise<LibraryEntry[]> { return [] }
  getLauncherLog(): Promise<string> { return notConnected('Deployments') }
  async getGatewayInfo(): Promise<GatewayInfo> { return { baseUrl: '', defaultModel: '', models: [], keepDays: 30 } }
  async getGatewaySeries(range: TimeRange): Promise<GatewayPoint[]> {
    return times(range).map((t) => ({ t, rps: 0, p50Ms: 0, p95Ms: 0, ttftMs: 0, errorRate: 0, tokensPerSec: 0 }))
  }
  async listRoutes(): Promise<GatewayRoute[]> { return [] }
  async getUsage(range: TimeRange): Promise<UsageReport> {
    return {
      points: times(range).map((t) => ({ t, requests: 0, byModel: {}, byKey: {} })),
      tokensIn: 0, tokensCached: 0, tokensOut: 0, requests: 0, cloudCostUsd: 0, topKeys: [], models: [], modelTotals: [], keys: [],
    }
  }
  async listKeys(): Promise<ApiKey[]> { return [] }
  createKey(): Promise<{ key: ApiKey; secret: string }> { return notConnected('API keys') }
  updateKey(): Promise<ApiKey> { return notConnected('API keys') }
  setKeepDays(): Promise<void> { return notConnected('The gateway') }
  revokeKey(): Promise<void> { return notConnected('API keys') }
  async queryLogs(input: LogQueryInput): Promise<LogQueryResult> {
    const { from, to } = logQueryWindow(input, Date.now(), RANGE_MS[input.range])
    return { lines: [], histogram: [], total: 0, truncated: false, bands: [], from, to }
  }
  async queryLogFacets(input: LogQueryInput): Promise<LogFacets> {
    const { from, to } = logQueryWindow(input, Date.now(), RANGE_MS[input.range])
    return { facets: { level: [], host: [], service: [], source: [] }, from, to }
  }
  async queryLogPatterns(input: LogQueryInput): Promise<LogPatternResult> {
    const { from, to } = logQueryWindow(input, Date.now(), RANGE_MS[input.range])
    return { groups: [], total: 0, compareFrom: null, from, to }
  }
  async getLogFields(): Promise<LogFields> { return { keys: ['level', 'host', 'service', 'source', 'pattern'], values: {} } }
  async listSavedLogSearches(): Promise<SavedLogSearch[]> { return [] }
  setSavedLogSearches(): Promise<SavedLogSearch[]> { return notConnected('Saved searches') }
  async listIncidents(): Promise<Incident[]> { return [] }
  resolveIncident(): Promise<void> { return notConnected('Alerts') }
  async listAlertRules(): Promise<AlertRule[]> { return [] }
  setAlertRuleEnabled(): Promise<void> { return notConnected('Alerts') }
  setAlertRuleLimits(): Promise<void> { return notConnected('Alerts') }
  async listNodeUpdates(): Promise<NodeUpdateStatus[]> { return [] }
  async listRollouts(): Promise<Rollout[]> { return [] }
  startRollout(): Promise<Rollout> { return notConnected('Updates') }
  approveRollout(): Promise<void> { return notConnected('Updates') }
  cancelRollout(): Promise<void> { return notConnected('Updates') }
  async listBenchRuns(): Promise<BenchRun[]> { return [] }
  async getBenchRun(): Promise<BenchRun | null> { return null }
  startBench(): Promise<BenchRun> { return notConnected('Benchmarks') }
  cancelBench(): Promise<void> { return notConnected('Benchmarks') }
  deleteBenchRun(): Promise<void> { return notConnected('Benchmarks') }
  async listActivity(): Promise<ActivityEvent[]> { return [] }
  async getFailures(): Promise<FailureInjection> {
    return { nodeOffline: null, gatewayErrors: false, xidStorm: false, apiErrors: false, picoDisconnected: false, fanStalled: null }
  }
  setFailures(): Promise<void> { return notConnected('The simulator') }
  async getCooling(): Promise<CoolingState> {
    return {
      controller: { connected: false, port: '', firmware: '', lastHeartbeatAt: null, watchdogMs: 10_000, failsafe: false },
      fans: [],
      policy: structuredClone(DEFAULT_POLICY),
      maxRpm: 0,
      shelf: 1,
      rack: {
        name: 'Rack fan', supported: false, duty: null, rpm: null, maxRpm: 0, ...structuredClone(DEFAULT_RACK_POLICY), reason: { kind: 'firmware' },
        tempC: null, probeId: null, probeSeen: false, probeLost: false, stalled: false,
      },
    }
  }
  async getCoolingSeries(): Promise<CoolingPoint[]> { return [] }
  setFanOverride(): Promise<void> { return notConnected('Cooling') }
  setCoolingPolicy(): Promise<void> { return notConnected('Cooling') }
  setFanZones(): Promise<void> { return notConnected('Cooling') }
  setRackFan(): Promise<void> { return notConnected('Cooling') }
  async getNetwork(): Promise<NetworkState> { return { switches: [], nodes: [] } }
  async getStorage(): Promise<StorageState> { return { hosts: [], fullPct: 85 } }
  async getLeaderboard(): Promise<Leaderboard> {
    return { generated: null, lastMeasured: null, suite: '', method: {}, tests: [], builds: [], pairs: {}, groups: {}, groupLabels: {}, resultCount: 0, seedProblem: 'not connected' }
  }
  async listBenchResults(): Promise<BenchResultRecord[]> { return [] }
  refreshLogos(): Promise<void> { return notConnected('The leaderboard') }
  async listSuites(): Promise<SuiteRun[]> { return [] }
  async listSuiteTargets(): Promise<SuiteTarget[]> { return [] }
  startSuite(): Promise<SuiteRun> { return notConnected('Run full suite') }
  cancelSuite(): Promise<void> { return notConnected('Run full suite') }
  resumeSuite(): Promise<SuiteRun> { return notConnected('Run full suite') }
  async listJobs(): Promise<JobList> { return { running: [], finished: [], matching: 0, total: 0, projects: [], day: { done: 0, failed: 0, stopped: 0, lost: 0 }, last: null } }
  async getJob(): Promise<JobDetail | null> { return null }
  streamJob(): () => void { return () => {} }
  async listShowcases(): Promise<ShowcaseSession[]> { return [] }
  startShowcase(): Promise<ShowcaseSession> { return notConnected('Showcase') }
  cancelShowcase(): Promise<ShowcaseSession> { return notConnected('Showcase') }
  streamShowcase(): () => void { return () => {} }
  subscribe(listener: (e: ClientEvent) => void): () => void {
    const t = setInterval(() => listener({ type: 'tick', now: Date.now() }), 2000)
    return () => clearInterval(t)
  }
}
