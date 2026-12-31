import { createContext, useContext, type ReactNode } from 'react'
import type {
  StartSuiteInput, SuiteRun, SuiteTarget, BenchResultRecord, Leaderboard, AlertRule, ApiKey, CreateKeyInput, UpdateKeyInput, ActivityEvent, BenchRun, BenchRunFilter, CoolingPoint, CoolingPolicy, CoolingState, RackPolicy, NetworkState, StorageState, Deployment, DeploymentHistory, DeploymentUse, Launcher, LauncherInput, LibraryEntry, FailureInjection, FleetNode, FleetSummary, FleetTemps,
  GatewayInfo, GatewayPoint, GatewayRoute, GpuProcess, Incident, JobDetail, JobList, JobQuery, JobSource, JobStreamHandlers, LogQueryInput, LogFacets, LogFields, LogPatternResult, SavedLogSearch, LogQueryResult, MetricPoint, NodeHealth,
  NodeInventory, NodeUpdateStatus, Rollout, SimEvent, SparkToolEnvelope, StartBenchInput, StartRolloutInput, TimeRange, UsageReport,
  ShowcaseInput, ShowcaseSession, ShowcaseStreamHandlers,
} from './types'

export type ClientEvent = SimEvent

export interface FleetConfig {
  sshUser: string
  sshKeyPath: string
  hosts: { id: string; ip: string }[]
}

export interface SparkManClient {
  listNodes(): Promise<FleetNode[]>
  getNode(id: string): Promise<FleetNode | null>
  getNodeMetrics(id: string, range: TimeRange): Promise<MetricPoint[]>
  /** every node's GPU temperature over a range, on the same steps, to compare side by side */
  getTemperatures(range: TimeRange): Promise<FleetTemps>
  getNodeProcesses(id: string): Promise<GpuProcess[]>
  getNodeInventory(id: string): Promise<NodeInventory>
  getNodeHealth(id: string): Promise<NodeHealth>
  rebootNode(id: string): Promise<void>
  setNodeDrained(id: string, drained: boolean): Promise<void>
  setNodeMaintenance(id: string, on: boolean): Promise<void>
  runDiagnostics(id: string): Promise<SparkToolEnvelope>
  /** Collect an L2 evidence bundle (spark_diagctl.py); rejects for unknown or unreachable nodes. */
  collectBundle(id: string): Promise<SparkToolEnvelope>
  getFleetSummary(): Promise<FleetSummary>
  getFleetConfig(): Promise<FleetConfig>
  listDeployments(): Promise<Deployment[]>
  /** what a deployment's engine reported over a range: queue, KV cache, speed, cache hits, failures */
  getDeploymentHistory(id: string, range: TimeRange): Promise<DeploymentHistory>
  stopDeployment(id: string): Promise<void>
  /** who and what uses each deployment, and its speed over the last hour */
  listDeploymentUse(): Promise<DeploymentUse[]>
  /** models started by the user's own scripts (Deployments → Launchers) */
  listLaunchers(): Promise<Launcher[]>
  createLauncher(input: LauncherInput): Promise<Launcher>
  updateLauncher(id: string, input: LauncherInput): Promise<Launcher>
  deleteLauncher(id: string): Promise<void>
  startLauncher(id: string): Promise<Launcher>
  archiveLauncher(id: string, archived: boolean): Promise<Launcher>
  /** a new engine key for a stopped launcher, used from its next start */
  rotateLauncherKey(id: string): Promise<Launcher>
  /** copy and check a launcher's library model on its nodes without starting it (repairs files that fail) */
  deployLauncherModel(id: string): Promise<Launcher>
  /** entries of the shared models library that have a hash list */
  listLibrary(): Promise<LibraryEntry[]>
  /** the last few hundred lines the scripts printed on the head */
  getLauncherLog(id: string): Promise<string>
  getGatewayInfo(): Promise<GatewayInfo>
  /** How long request logs are kept; what is older goes at once. */
  setKeepDays(days: number): Promise<void>
  getGatewaySeries(range: TimeRange): Promise<GatewayPoint[]>
  listRoutes(): Promise<GatewayRoute[]>
  getUsage(range: TimeRange): Promise<UsageReport>
  listKeys(): Promise<ApiKey[]>
  createKey(input: CreateKeyInput): Promise<{ key: ApiKey; secret: string }>
  /** Change a live key's models and/or rate limit; applies to its next request. */
  updateKey(id: string, input: UpdateKeyInput): Promise<ApiKey>
  revokeKey(id: string): Promise<void>
  queryLogs(input: LogQueryInput): Promise<LogQueryResult>
  /** line counts per level, host, service and source for a query's window */
  queryLogFacets(input: LogQueryInput): Promise<LogFacets>
  /** a query's lines grouped by message shape */
  queryLogPatterns(input: LogQueryInput): Promise<LogPatternResult>
  /** field names and known values, for search suggestions */
  getLogFields(): Promise<LogFields>
  listSavedLogSearches(): Promise<SavedLogSearch[]>
  /** replace the whole list of saved searches (shared by everyone who signs in) */
  setSavedLogSearches(list: SavedLogSearch[]): Promise<SavedLogSearch[]>
  listIncidents(): Promise<Incident[]>
  resolveIncident(id: string): Promise<void>
  listAlertRules(): Promise<AlertRule[]>
  setAlertRuleEnabled(id: string, enabled: boolean): Promise<void>
  /** the limits to change, by key (temperatures in °C); the others keep their value */
  setAlertRuleLimits(id: string, limits: Record<string, number>): Promise<void>
  listNodeUpdates(): Promise<NodeUpdateStatus[]>
  listRollouts(): Promise<Rollout[]>
  startRollout(input: StartRolloutInput): Promise<Rollout>
  approveRollout(id: string): Promise<void>
  /** Reject a rollout that is awaiting approval (it ends as 'failed'); conflicts for any other status. */
  cancelRollout(id: string): Promise<void>
  /** Bench runs, newest first, optionally for one node / model / kind. */
  listBenchRuns(filter?: BenchRunFilter): Promise<BenchRun[]>
  getBenchRun(id: string): Promise<BenchRun | null>
  /**
   * Start a decode / prefill / quality / tool-eval bench against the deployment serving on a node.
   * Runs asynchronously (poll, or watch `benchmarks` change events); conflicts while any node of that replica runs a bench.
   */
  startBench(input: StartBenchInput): Promise<BenchRun>
  /** Stop a running bench; finished stages are kept. Conflicts unless the run is running. */
  cancelBench(id: string): Promise<void>
  /** Remove a finished run from history; conflicts while it is running. */
  deleteBenchRun(id: string): Promise<void>
  listActivity(limit?: number): Promise<ActivityEvent[]>
  getFailures(): Promise<FailureInjection>
  setFailures(patch: Partial<FailureInjection>): Promise<void>
  /** Front fans: controller link, each fan's speed, RPM and reason, and the active policy; and the rack fan, apart. */
  getCooling(): Promise<CoolingState>
  getCoolingSeries(range: TimeRange): Promise<CoolingPoint[]>
  /** Pin a fan to `duty` (0–100); null returns it to the curve. */
  setFanOverride(fanId: string, duty: number | null): Promise<void>
  /** Rejects (invalid) when the merged policy fails validation. */
  setCoolingPolicy(patch: Partial<CoolingPolicy>): Promise<void>
  /** Every fan id → its boxes on the fan shelf; a box may sit in one zone only. */
  setFanZones(zones: Record<string, string[]>): Promise<void>
  /** The rack fan's mode, fixed speed or rack-air curve. Rejects (invalid) temp mode before a probe has reported. */
  setRackFan(patch: Partial<RackPolicy>): Promise<void>
  /** The fleet's switches (read-only): their health, every port and what is on it, and each node's own links. */
  getNetwork(): Promise<NetworkState>
  getStorage(): Promise<StorageState>
  /** Every build measured: the site's seed of historic results merged with the results SparkMan stores. */
  getLeaderboard(): Promise<Leaderboard>
  /** Stored full-suite results, oldest first (optionally one build's). */
  listBenchResults(buildId?: string): Promise<BenchResultRecord[]>
  /** Fetch every organization logo again into the server's cache. */
  refreshLogos(): Promise<void>
  /** Full-suite runs, newest first. */
  listSuites(): Promise<SuiteRun[]>
  /** Launchers a full suite can run on, their replicas and why each can't run now. */
  listSuiteTargets(): Promise<SuiteTarget[]>
  startSuite(input: StartSuiteInput): Promise<SuiteRun>
  cancelSuite(id: string): Promise<void>
  /** Carry on an interrupted, failed or cancelled run (finished stages are kept). */
  resumeSuite(id: string): Promise<SuiteRun>
  /** Background jobs started on the host with `pnpm job run`: every running one, and the finished ones that match. */
  listJobs(q?: JobQuery): Promise<JobList>
  /**
   * A job and the last `tail` bytes (default 64 KB, at most 2 MB) of its log or its output, whichever tells more unless
   * `source` says; null when there is no such job.
   */
  getJob(id: string, opts?: { tail?: number; source?: JobSource }): Promise<JobDetail | null>
  /**
   * Follow a job's log or output from byte `from` (JobDetail.offset). Reconnects by itself after a drop, from the last
   * offset; stops after the job has ended. Returns a function that stops it.
   */
  streamJob(id: string, from: number, source: JobSource, handlers: JobStreamHandlers): () => void
  /** showcase runs: running ones and the last few finished ones, newest first */
  listShowcases(): Promise<ShowcaseSession[]>
  /** stream many prompts into one model at once */
  startShowcase(input: ShowcaseInput): Promise<ShowcaseSession>
  cancelShowcase(id: string): Promise<ShowcaseSession>
  /** follow a run live: the session, then what changes, then the final session; returns a stop function */
  streamShowcase(id: string, handlers: ShowcaseStreamHandlers): () => void
  /** Live event stream (ticks + change notifications). Returns an unsubscribe function. */
  subscribe(listener: (e: ClientEvent) => void): () => void
}

const ClientContext = createContext<SparkManClient | null>(null)

export function ClientProvider({ client, children }: { client: SparkManClient; children: ReactNode }) {
  return <ClientContext.Provider value={client}>{children}</ClientContext.Provider>
}

export function useClient(): SparkManClient {
  const client = useContext(ClientContext)
  if (!client) throw new Error('useClient must be used inside <ClientProvider>')
  return client
}
