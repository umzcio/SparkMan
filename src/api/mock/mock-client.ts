import type { ClientEvent, FleetConfig, SparkManClient } from '../client'
import type { BenchRunFilter, CoolingPolicy, RackPolicy, CreateKeyInput, UpdateKeyInput, FailureInjection, JobQuery, JobSource, JobStreamHandlers, LauncherInput, LogQueryInput, SavedLogSearch, ShowcaseInput, ShowcaseStreamHandlers, StartBenchInput, StartRolloutInput, StartSuiteInput, TimeRange } from '../types'
import { FLEET_CONFIG, NODE_SPECS } from './fixtures'
import { MockJobs } from './jobs'
import { MockShowcase } from './showcase'
import { mockLeaderboard } from './leaderboard'
import { MockSuites } from './suites'
import { mockNetwork } from './network'
import { mockStorage } from './storage'
import { SimError, type Simulator } from './simulator'
import { ownWork } from '@/lib/deployment-work'

export class MockClient implements SparkManClient {
  private sim: Simulator
  private latencyMs: number
  private jobs = new MockJobs()
  private suites: MockSuites
  private showcase: MockShowcase

  constructor(sim: Simulator, opts: { latencyMs?: number } = {}) {
    this.sim = sim
    this.latencyMs = opts.latencyMs ?? 120
    this.suites = new MockSuites(() => Date.now(), (r) => sim.addBenchResult(r))
    this.showcase = new MockShowcase(() => sim.getDeployments())
  }

  private async delay(): Promise<void> {
    if (this.latencyMs > 0) await new Promise((r) => setTimeout(r, this.latencyMs * (0.5 + Math.random())))
  }

  private async run<T>(fn: () => T): Promise<T> {
    await this.delay()
    if (this.sim.getFailures().apiErrors) throw new SimError('unavailable', 'Simulated API failure (Settings → Simulator)')
    return fn()
  }

  listNodes() { return this.run(() => this.sim.getNodes()) }
  getNode(id: string) { return this.run(() => this.sim.getNode(id)) }
  getNodeMetrics(id: string, range: TimeRange) { return this.run(() => this.sim.getMetrics(id, range)) }
  getTemperatures(range: TimeRange) { return this.run(() => this.sim.getTemperatures(range)) }
  getNodeProcesses(id: string) { return this.run(() => this.sim.getProcesses(id)) }
  getNodeInventory(id: string) { return this.run(() => this.sim.getInventory(id)) }
  getNodeHealth(id: string) { return this.run(() => this.sim.getHealth(id)) }
  rebootNode(id: string) { return this.run(() => this.sim.rebootNode(id)) }
  setNodeDrained(id: string, drained: boolean) { return this.run(() => this.sim.setDrained(id, drained)) }
  setNodeMaintenance(id: string, on: boolean) { return this.run(() => this.sim.setMaintenance(id, on)) }
  runDiagnostics(id: string) { return this.run(() => this.sim.runDiagnostics(id)) }
  collectBundle(id: string) { return this.run(() => this.sim.collectBundle(id)) }
  getFleetSummary() { return this.run(() => this.sim.getFleetSummary()) }
  getFleetConfig(): Promise<FleetConfig> {
    return this.run(() => ({ sshUser: FLEET_CONFIG.sshUser, sshKeyPath: FLEET_CONFIG.sshKeyPath, hosts: NODE_SPECS.map((n) => ({ id: n.id, ip: n.ip })) }))
  }
  listDeployments() { return this.run(() => this.sim.getDeployments()) }
  getDeploymentHistory(id: string, range: TimeRange) { return this.run(() => this.sim.getDeploymentHistory(id, range)) }
  stopDeployment(id: string) { return this.run(() => this.sim.stopDeployment(id)) }
  listDeploymentUse() { return this.run(() => this.sim.getDeploymentUse([...ownWork({ benches: this.sim.getBenchRuns(), showcases: this.showcase.list() }), ...this.jobs.work()])) }
  listLaunchers() { return this.run(() => this.sim.getLaunchers()) }
  createLauncher(input: LauncherInput) { return this.run(() => this.sim.createLauncher(input)) }
  updateLauncher(id: string, input: LauncherInput) { return this.run(() => this.sim.updateLauncher(id, input)) }
  deleteLauncher(id: string) { return this.run(() => this.sim.deleteLauncher(id)) }
  startLauncher(id: string) { return this.run(() => this.sim.startLauncher(id)) }
  archiveLauncher(id: string, archived: boolean) { return this.run(() => this.sim.archiveLauncher(id, archived)) }
  rotateLauncherKey(id: string) { return this.run(() => this.sim.rotateLauncherKey(id)) }
  deployLauncherModel(id: string) { return this.run(() => this.sim.deployLauncherModel(id)) }
  listLibrary() { return this.run(() => this.sim.listLibrary()) }
  getLauncherLog(id: string) { return this.run(() => this.sim.launcherLog(id)) }
  getGatewayInfo() { return this.run(() => this.sim.getGatewayInfo()) }
  setKeepDays(days: number) { return this.run(() => this.sim.setKeepDays(days)) }
  getGatewaySeries(range: TimeRange) { return this.run(() => this.sim.getGatewaySeries(range)) }
  listRoutes() { return this.run(() => this.sim.getRoutes()) }
  getUsage(range: TimeRange) { return this.run(() => this.sim.getUsage(range)) }
  listKeys() { return this.run(() => this.sim.getKeys()) }
  createKey(input: CreateKeyInput) { return this.run(() => this.sim.createKey(input)) }
  updateKey(id: string, input: UpdateKeyInput) { return this.run(() => this.sim.updateKey(id, input)) }
  revokeKey(id: string) { return this.run(() => this.sim.revokeKey(id)) }
  queryLogs(input: LogQueryInput) { return this.run(() => this.sim.queryLogs(input)) }
  queryLogFacets(input: LogQueryInput) { return this.run(() => this.sim.queryLogFacets(input)) }
  queryLogPatterns(input: LogQueryInput) { return this.run(() => this.sim.queryLogPatterns(input)) }
  getLogFields() { return this.run(() => this.sim.getLogFields()) }
  listSavedLogSearches() { return this.run(() => this.sim.getSavedLogSearches()) }
  setSavedLogSearches(list: SavedLogSearch[]) { return this.run(() => this.sim.setSavedLogSearches(list)) }
  listIncidents() { return this.run(() => this.sim.getIncidents()) }
  resolveIncident(id: string) { return this.run(() => this.sim.resolveIncident(id)) }
  listAlertRules() { return this.run(() => this.sim.getRules()) }
  setAlertRuleEnabled(id: string, enabled: boolean) { return this.run(() => this.sim.setRuleEnabled(id, enabled)) }
  setAlertRuleLimits(id: string, limits: Record<string, number>) { return this.run(() => this.sim.setRuleLimits(id, limits)) }
  listNodeUpdates() { return this.run(() => this.sim.getUpdates()) }
  listRollouts() { return this.run(() => this.sim.getRollouts()) }
  startRollout(input: StartRolloutInput) { return this.run(() => this.sim.startRollout(input)) }
  approveRollout(id: string) { return this.run(() => this.sim.approveRollout(id)) }
  cancelRollout(id: string) { return this.run(() => this.sim.cancelRollout(id)) }
  listBenchRuns(filter?: BenchRunFilter) { return this.run(() => this.sim.getBenchRuns(filter)) }
  getBenchRun(id: string) { return this.run(() => this.sim.getBenchRun(id)) }
  startBench(input: StartBenchInput) { return this.run(() => this.sim.startBench(input)) }
  cancelBench(id: string) { return this.run(() => this.sim.cancelBench(id)) }
  deleteBenchRun(id: string) { return this.run(() => this.sim.deleteBenchRun(id)) }
  listActivity(limit?: number) { return this.run(() => this.sim.getActivity(limit)) }
  // failure controls bypass the simulated outage so it can always be switched off
  async getFailures() { await this.delay(); return this.sim.getFailures() }
  async setFailures(patch: Partial<FailureInjection>) { await this.delay(); this.sim.setFailures(patch) }
  getCooling() { return this.run(() => this.sim.getCooling()) }
  getCoolingSeries(range: TimeRange) { return this.run(() => this.sim.getCoolingSeries(range)) }
  setFanOverride(fanId: string, duty: number | null) { return this.run(() => this.sim.setFanOverride(fanId, duty)) }
  setCoolingPolicy(patch: Partial<CoolingPolicy>) { return this.run(() => this.sim.setCoolingPolicy(patch)) }
  setFanZones(zones: Record<string, string[]>) { return this.run(() => this.sim.setFanZones(zones)) }
  setRackFan(patch: Partial<RackPolicy>) { return this.run(() => this.sim.setRackFan(patch)) }
  getNetwork() { return this.run(() => mockNetwork(this.sim.getNodes(), Date.now())) }
  getStorage() { return this.run(() => mockStorage(Date.now())) }
  listJobs(q?: JobQuery) { return this.run(() => this.jobs.query(q)) }
  getLeaderboard() { return this.run(() => mockLeaderboard(this.sim.getBenchResults())) }
  listBenchResults(buildId?: string) { return this.run(() => this.sim.getBenchResults().filter((r) => !buildId || r.build.id === buildId)) }
  refreshLogos() { return this.run(() => undefined) }
  listSuites() { return this.run(() => this.suites.list()) }
  listSuiteTargets() { return this.run(() => this.suites.targets()) }
  startSuite(input: StartSuiteInput) { return this.run(() => this.suites.start(input)) }
  cancelSuite(id: string) { return this.run(() => this.suites.cancel(id)) }
  resumeSuite(id: string) { return this.run(() => this.suites.resume(id)) }
  getJob(id: string, opts?: { tail?: number; source?: JobSource }) { return this.run(() => this.jobs.detail(id, opts)) }
  streamJob(id: string, from: number, source: JobSource, handlers: JobStreamHandlers) { return this.jobs.stream(id, from, source, handlers) }
  listShowcases() { return this.run(() => this.showcase.list()) }
  startShowcase(input: ShowcaseInput) { return this.run(() => this.showcase.start(input)) }
  cancelShowcase(id: string) { return this.run(() => this.showcase.cancel(id)) }
  streamShowcase(id: string, handlers: ShowcaseStreamHandlers) { return this.showcase.stream(id, handlers) }
  subscribe(listener: (e: ClientEvent) => void) { return this.sim.subscribe(listener) }
}
