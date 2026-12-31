import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { toast } from 'sonner'
import { useClient, type SparkManClient } from './client'
import type { BenchRunFilter, CoolingPolicy, RackPolicy, CreateKeyInput, UpdateKeyInput, FailureInjection, JobQuery, LauncherInput, LogQueryInput, SavedLogSearch, ShowcaseInput, StartBenchInput, StartRolloutInput, StartSuiteInput, TimeRange, Topic } from './types'

const LIVE = { live: true } as const

export const qk = {
  nodes: ['nodes'] as const,
  node: (id: string) => ['nodes', id] as const,
  nodeMetrics: (id: string, range: TimeRange) => ['nodes', id, 'metrics', range] as const,
  // apart from ['nodes'] and ['cooling'], which refresh every 2 s
  temperatures: (range: TimeRange) => ['temperatures', range] as const,
  nodeProcesses: (id: string) => ['nodes', id, 'processes'] as const,
  nodeInventory: (id: string) => ['nodes', id, 'inventory'] as const,
  nodeHealth: (id: string) => ['nodes', id, 'health'] as const,
  fleet: ['fleet'] as const,
  fleetConfig: ['fleet-config'] as const,
  deployments: ['deployments'] as const,
  // under deployments so a deployments change refreshes them
  launchers: ['deployments', 'launchers'] as const,
  deploymentUse: ['deployments', 'use'] as const,
  library: ['deployments', 'library'] as const,
  // refreshed with the deployments, which change after each reading of the engines
  deploymentHistory: (id: string, range: TimeRange) => ['deployments', 'history', id, range] as const,
  launcherLog: (id: string) => ['deployments', 'launchers', id, 'log'] as const,
  gatewayInfo: ['gateway', 'info'] as const,
  gatewaySeries: (range: TimeRange) => ['gateway', 'series', range] as const,
  routes: ['gateway', 'routes'] as const,
  usage: (range: TimeRange) => ['usage', range] as const,
  keys: ['keys'] as const,
  logs: (input: LogQueryInput, live: boolean) => ['logs', input, live] as const,
  logFacets: (input: LogQueryInput, live: boolean) => ['logs', 'facets', input, live] as const,
  logPatterns: (input: LogQueryInput, live: boolean) => ['logs', 'patterns', input, live] as const,
  logFields: ['logs', 'fields'] as const,
  savedLogSearches: ['logs', 'saved'] as const,
  incidents: ['incidents'] as const,
  rules: ['rules'] as const,
  updates: ['updates'] as const,
  rollouts: ['rollouts'] as const,
  activity: (limit: number) => ['activity', limit] as const,
  failures: ['failures'] as const,
  benchRuns: (filter: BenchRunFilter) => ['benchmarks', 'list', filter] as const,
  benchRun: (id: string) => ['benchmarks', 'run', id] as const,
  cooling: ['cooling'] as const,
  coolingSeries: (range: TimeRange) => ['cooling', 'series', range] as const,
  network: ['network'] as const,
  storage: ['storage'] as const,
  jobs: (q: JobQuery) => ['jobs', 'list', q] as const,
  job: (id: string) => ['jobs', id] as const,
  leaderboard: ['leaderboard'] as const,
  benchResults: (build?: string) => ['leaderboard', 'results', build ?? null] as const,
  suites: ['benchmarks', 'suites'] as const,
  showcases: ['benchmarks', 'showcase'] as const,
  suiteTargets: ['benchmarks', 'suites', 'targets'] as const,
}

const TOPIC_KEYS: Record<Topic, readonly (readonly unknown[])[]> = {
  nodes: [qk.nodes, qk.fleet, qk.updates, qk.deployments, ['gateway'], ['cooling']],
  deployments: [qk.deployments, ['gateway'], qk.nodes, qk.fleet],
  keys: [qk.keys, ['usage']],
  rules: [qk.rules],
  incidents: [qk.incidents, qk.fleet, qk.nodes, ['logs'], ['gateway']],
  updates: [qk.updates],
  rollouts: [qk.rollouts, qk.updates, ['gateway']],
  activity: [['activity']],
  failures: [qk.failures, qk.nodes, qk.fleet, ['gateway'], ['logs']],
  benchmarks: [['benchmarks']],
  cooling: [['cooling'], ['activity']],
  network: [['network']],
  storage: [qk.storage],
  leaderboard: [['leaderboard']],
}

/** Mount once at the app root: ticks refresh live queries, change events refresh affected topics. */
export function useClientEvents(): void {
  const client = useClient()
  const qc = useQueryClient()
  useEffect(
    () =>
      client.subscribe((e) => {
        if (e.type === 'tick') {
          void qc.invalidateQueries({ predicate: (q) => q.meta?.live === true })
          return
        }
        if (e.topic === 'failures') {
          // outage toggled: every query (including errored/static ones) must refetch
          void qc.invalidateQueries()
          return
        }
        for (const queryKey of TOPIC_KEYS[e.topic]) void qc.invalidateQueries({ queryKey })
      }),
    [client, qc],
  )
}

// ---------- queries ----------

export function useNodes() {
  const c = useClient()
  return useQuery({ queryKey: qk.nodes, queryFn: () => c.listNodes(), meta: LIVE })
}
export function useNode(id: string) {
  const c = useClient()
  return useQuery({ queryKey: qk.node(id), queryFn: () => c.getNode(id), meta: LIVE })
}
export function useNodeMetrics(id: string, range: TimeRange, enabled = true) {
  const c = useClient()
  return useQuery({ queryKey: qk.nodeMetrics(id, range), queryFn: () => c.getNodeMetrics(id, range), meta: LIVE, enabled, placeholderData: keepPreviousData })
}
/** a step lasts 7.5 s at 15m, 30 s at 1h and minutes beyond; the readings of right now come with the nodes */
const TEMPS_EVERY_MS: Record<TimeRange, number> = { '15m': 5_000, '1h': 10_000, '6h': 60_000, '24h': 60_000, '7d': 60_000 }
export function useTemperatures(range: TimeRange) {
  const c = useClient()
  return useQuery({ queryKey: qk.temperatures(range), queryFn: () => c.getTemperatures(range), refetchInterval: TEMPS_EVERY_MS[range], placeholderData: keepPreviousData })
}
export function useNodeProcesses(id: string, enabled = true) {
  const c = useClient()
  return useQuery({ queryKey: qk.nodeProcesses(id), queryFn: () => c.getNodeProcesses(id), meta: LIVE, enabled })
}
export function useNodeInventory(id: string, enabled = true) {
  const c = useClient()
  return useQuery({ queryKey: qk.nodeInventory(id), queryFn: () => c.getNodeInventory(id), enabled })
}
export function useNodeHealth(id: string, enabled = true) {
  const c = useClient()
  return useQuery({ queryKey: qk.nodeHealth(id), queryFn: () => c.getNodeHealth(id), meta: LIVE, enabled })
}
export function useFleetSummary() {
  const c = useClient()
  return useQuery({ queryKey: qk.fleet, queryFn: () => c.getFleetSummary(), meta: LIVE })
}
export function useFleetConfig() {
  const c = useClient()
  return useQuery({ queryKey: qk.fleetConfig, queryFn: () => c.getFleetConfig(), staleTime: Infinity })
}
export function useDeployments() {
  const c = useClient()
  return useQuery({ queryKey: qk.deployments, queryFn: () => c.listDeployments(), meta: LIVE })
}
/** who and what uses each one; polled, since a finished request or a job's next result isn't announced */
export function useDeploymentUse() {
  const c = useClient()
  return useQuery({ queryKey: qk.deploymentUse, queryFn: () => c.listDeploymentUse(), refetchInterval: 5000 })
}
export function useDeploymentHistory(id: string, range: TimeRange) {
  const c = useClient()
  return useQuery({ queryKey: qk.deploymentHistory(id, range), queryFn: () => c.getDeploymentHistory(id, range), placeholderData: keepPreviousData })
}
export function useLaunchers() {
  const c = useClient()
  return useQuery({ queryKey: qk.launchers, queryFn: () => c.listLaunchers(), meta: LIVE })
}
/** entries of the models library (for the launcher form's model picker) */
export function useLibrary(enabled = true) {
  const c = useClient()
  return useQuery({ queryKey: qk.library, queryFn: () => c.listLibrary(), enabled, staleTime: 60_000 })
}

/** the scripts' output; polled while the log is open */
export function useLauncherLog(id: string | null) {
  const c = useClient()
  return useQuery({ queryKey: qk.launcherLog(id ?? ''), queryFn: () => c.getLauncherLog(id!), enabled: id !== null, refetchInterval: 2000 })
}
export function useGatewayInfo() {
  const c = useClient()
  return useQuery({ queryKey: qk.gatewayInfo, queryFn: () => c.getGatewayInfo() })
}
export function useGatewaySeries(range: TimeRange) {
  const c = useClient()
  return useQuery({ queryKey: qk.gatewaySeries(range), queryFn: () => c.getGatewaySeries(range), meta: LIVE, placeholderData: keepPreviousData })
}
export function useRoutes() {
  const c = useClient()
  return useQuery({ queryKey: qk.routes, queryFn: () => c.listRoutes() })
}
export function useUsage(range: TimeRange) {
  const c = useClient()
  return useQuery({ queryKey: qk.usage(range), queryFn: () => c.getUsage(range), meta: LIVE, placeholderData: keepPreviousData })
}
export function useKeys() {
  const c = useClient()
  return useQuery({ queryKey: qk.keys, queryFn: () => c.listKeys() })
}
export function useLogs(input: LogQueryInput, live: boolean) {
  const c = useClient()
  return useQuery({ queryKey: qk.logs(input, live), queryFn: () => c.queryLogs(input), meta: { live }, placeholderData: keepPreviousData })
}
/** Facet counts scan the whole window, so live mode refreshes them every 15 s rather than on every tick. */
export function useLogFacets(input: LogQueryInput, live: boolean, enabled = true) {
  const c = useClient()
  return useQuery({ queryKey: qk.logFacets(input, live), queryFn: () => c.queryLogFacets(input), enabled, placeholderData: keepPreviousData, refetchInterval: live ? 15_000 : false })
}
export function useLogPatterns(input: LogQueryInput, live: boolean, enabled = true) {
  const c = useClient()
  return useQuery({ queryKey: qk.logPatterns(input, live), queryFn: () => c.queryLogPatterns(input), enabled, placeholderData: keepPreviousData, refetchInterval: live ? 15_000 : false })
}
export function useLogFields() {
  const c = useClient()
  return useQuery({ queryKey: qk.logFields, queryFn: () => c.getLogFields(), staleTime: 5 * 60_000 })
}
export function useSavedLogSearches() {
  const c = useClient()
  return useQuery({ queryKey: qk.savedLogSearches, queryFn: () => c.listSavedLogSearches() })
}
export function useSetSavedLogSearches() {
  const c = useClient()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (list: SavedLogSearch[]) => c.setSavedLogSearches(list),
    onSuccess: (list) => qc.setQueryData(qk.savedLogSearches, list),
    onError: (e) => toast.error(e instanceof Error ? e.message : String(e)),
  })
}
export function useIncidents() {
  const c = useClient()
  return useQuery({ queryKey: qk.incidents, queryFn: () => c.listIncidents() })
}
export function useAlertRules() {
  const c = useClient()
  return useQuery({ queryKey: qk.rules, queryFn: () => c.listAlertRules() })
}
export function useNodeUpdates() {
  const c = useClient()
  return useQuery({ queryKey: qk.updates, queryFn: () => c.listNodeUpdates() })
}
export function useRollouts() {
  const c = useClient()
  return useQuery({ queryKey: qk.rollouts, queryFn: () => c.listRollouts(), meta: LIVE })
}
export function useActivity(limit = 20) {
  const c = useClient()
  return useQuery({ queryKey: qk.activity(limit), queryFn: () => c.listActivity(limit) })
}
export function useFailures() {
  const c = useClient()
  return useQuery({ queryKey: qk.failures, queryFn: () => c.getFailures() })
}

export function useCooling() {
  const c = useClient()
  return useQuery({ queryKey: qk.cooling, queryFn: () => c.getCooling(), meta: LIVE })
}
export function useNetwork() {
  const c = useClient()
  return useQuery({ queryKey: qk.network, queryFn: () => c.getNetwork(), meta: LIVE })
}
export function useStorage() {
  const c = useClient()
  return useQuery({ queryKey: qk.storage, queryFn: () => c.getStorage(), meta: LIVE })
}
export function useCoolingSeries(range: TimeRange) {
  const c = useClient()
  return useQuery({ queryKey: qk.coolingSeries(range), queryFn: () => c.getCoolingSeries(range), meta: LIVE, placeholderData: keepPreviousData })
}

/** Poll fast while a run is live so its progress bar moves between simulator ticks. */
const BENCH_POLL_MS = 400

export function useBenchRuns(filter: BenchRunFilter, enabled = true) {
  const c = useClient()
  return useQuery({
    queryKey: qk.benchRuns(filter),
    queryFn: () => c.listBenchRuns(filter),
    enabled,
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.some((r) => r.status === 'running') ? BENCH_POLL_MS : false),
  })
}
export function useBenchRun(id: string | null) {
  const c = useClient()
  return useQuery({
    queryKey: qk.benchRun(id ?? ''),
    queryFn: () => c.getBenchRun(id!),
    enabled: id !== null,
    refetchInterval: (q) => (q.state.data?.status === 'running' ? BENCH_POLL_MS : false),
  })
}

export function useLeaderboard() {
  const c = useClient()
  return useQuery({ queryKey: qk.leaderboard, queryFn: () => c.getLeaderboard(), placeholderData: keepPreviousData, staleTime: 60_000 })
}

export function useBenchResults(buildId?: string) {
  const c = useClient()
  return useQuery({ queryKey: qk.benchResults(buildId), queryFn: () => c.listBenchResults(buildId), placeholderData: keepPreviousData })
}

export function useSuites() {
  const c = useClient()
  return useQuery({ queryKey: qk.suites, queryFn: () => c.listSuites(), placeholderData: keepPreviousData, refetchInterval: (q) => (q.state.data?.some((r) => r.status === 'running') ? 2000 : 15_000) })
}

export function useSuiteTargets() {
  const c = useClient()
  return useQuery({ queryKey: qk.suiteTargets, queryFn: () => c.listSuiteTargets(), placeholderData: keepPreviousData, refetchInterval: 10_000 })
}

/** Jobs started with `pnpm job run`: polled, since nothing on the server announces a new one. */
export function useJobs(q: JobQuery = {}) {
  const c = useClient()
  return useQuery({ queryKey: qk.jobs(q), queryFn: () => c.listJobs(q), refetchInterval: 5000, placeholderData: keepPreviousData })
}

/** One job without its output; null when there is no such job. */
export function useJob(id: string) {
  const c = useClient()
  return useQuery({
    queryKey: qk.job(id),
    queryFn: async () => (await c.getJob(id, { tail: 0 }))?.job ?? null,
    refetchInterval: (q) => (q.state.data?.state === 'running' ? 5000 : false),
  })
}

// ---------- mutations ----------

function useAction<V, R>(fn: (c: SparkManClient, v: V) => Promise<R>, success?: (r: R, v: V) => string | null, invalidate: readonly (readonly unknown[])[] = []) {
  const c = useClient()
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: V) => fn(c, v),
    onSuccess: (r, v) => {
      const msg = success?.(r, v)
      if (msg) toast.success(msg)
      for (const key of invalidate) void qc.invalidateQueries({ queryKey: key })
    },
    onError: (e) => {
      toast.error(e instanceof Error ? e.message : String(e))
    },
  })
}

export const useRebootNode = () => useAction((c, id: string) => c.rebootNode(id), (_r, id) => `Rebooting ${id}…`)
export const useSetMaintenance = () =>
  useAction((c, v: { id: string; on: boolean }) => c.setNodeMaintenance(v.id, v.on), (_r, v) => (v.on ? `${v.id} in maintenance` : `${v.id} out of maintenance`))

export const useSetDrained = () =>
  useAction((c, v: { id: string; drained: boolean }) => c.setNodeDrained(v.id, v.drained), (_r, v) => (v.drained ? `${v.id} drained` : `${v.id} back in service`))
export const useRunDiagnostics = () => useAction((c, id: string) => c.runDiagnostics(id), (env) => `Diagnostics ${env.status.toUpperCase()} on ${env.host}`)
export const useCollectBundle = () => useAction((c, id: string) => c.collectBundle(id), (env) => `L2 evidence bundle → ${env.artifacts[0]}`)
export const useStopDeployment = () => useAction((c, id: string) => c.stopDeployment(id), () => 'Deployment stopped')
export const useSaveLauncher = () =>
  useAction((c, v: { id: string | null; input: LauncherInput }) => (v.id ? c.updateLauncher(v.id, v.input) : c.createLauncher(v.input)), (l, v) => (v.id ? `${l.name} saved` : `${l.name} added`))
export const useDeleteLauncher = () => useAction((c, id: string) => c.deleteLauncher(id), () => 'Launcher removed')
export const useArchiveLauncher = () => useAction((c, v: { id: string; archived: boolean }) => c.archiveLauncher(v.id, v.archived), (l) => `${l.archived ? 'Archived' : 'Unarchived'} ${l.name}`)
export const useRotateLauncherKey = () => useAction((c, id: string) => c.rotateLauncherKey(id), (l) => `New engine key for ${l.name}; it takes effect at the next start`)
export const useDeployLauncherModel = () => useAction((c, id: string) => c.deployLauncherModel(id), (l) => `Copying the model of ${l.name} to its nodes`)
export const useStartLauncher = () => useAction((c, id: string) => c.startLauncher(id))
export const useStopLauncher = () => useAction((c, id: string) => c.stopDeployment(id), () => 'Stopping')
export const useCreateKey = () => useAction((c, v: CreateKeyInput) => c.createKey(v))
export const useUpdateKey = () => useAction((c, v: { id: string; input: UpdateKeyInput }) => c.updateKey(v.id, v.input), (k) => `${k.name} updated`)
export const useSetKeepDays = () => useAction((c, days: number) => c.setKeepDays(days), (_r, days) => `Request logs are kept for ${days} days`, [qk.gatewayInfo])
export const useRevokeKey = () => useAction((c, id: string) => c.revokeKey(id), () => 'API key revoked')
export const useResolveIncident = () => useAction((c, id: string) => c.resolveIncident(id), () => 'Incident resolved')
export const useSetRuleEnabled = () =>
  useAction((c, v: { id: string; enabled: boolean }) => c.setAlertRuleEnabled(v.id, v.enabled), (_r, v) => (v.enabled ? 'Rule enabled' : 'Rule disabled'))
export const useSetRuleLimits = () => useAction((c, v: { id: string; limits: Record<string, number> }) => c.setAlertRuleLimits(v.id, v.limits), () => 'Limits saved')
export const useStartSuite = () => useAction((c, v: StartSuiteInput) => c.startSuite(v), (r) => `Full suite started on ${r.build.name}`, [qk.suites])
export const useCancelSuite = () => useAction((c, id: string) => c.cancelSuite(id), () => 'Stopping the run; it will stop what it started', [qk.suites])
export const useResumeSuite = () => useAction((c, id: string) => c.resumeSuite(id), (r) => `Resuming the full suite on ${r.build.name}`, [qk.suites])
export const useStartRollout = () => useAction((c, v: StartRolloutInput) => c.startRollout(v), (r) => `${r.name} planned`)
export const useApproveRollout = () => useAction((c, id: string) => c.approveRollout(id), () => 'Rollout approved')
export const useCancelRollout = () => useAction((c, id: string) => c.cancelRollout(id), () => 'Rollout rejected')
export const useSetFailures = () => useAction((c, v: Partial<FailureInjection>) => c.setFailures(v), () => 'Simulator updated')
export const useStartBench = () => useAction((c, v: StartBenchInput) => c.startBench(v))
export function useShowcases() {
  const c = useClient()
  return useQuery({ queryKey: qk.showcases, queryFn: () => c.listShowcases(), placeholderData: keepPreviousData })
}
export const useStartShowcase = () => useAction((c, v: ShowcaseInput) => c.startShowcase(v), undefined, [qk.showcases])
export const useCancelShowcase = () => useAction((c, id: string) => c.cancelShowcase(id), () => 'Showcase stopped')
export const useCancelBench = () => useAction((c, id: string) => c.cancelBench(id), () => 'Bench cancelled')
export const useDeleteBenchRun = () => useAction((c, id: string) => c.deleteBenchRun(id), () => 'Run deleted')
export const useSetFanOverride = () =>
  useAction((c, v: { fanId: string; duty: number | null }) => c.setFanOverride(v.fanId, v.duty), (_, v) => (v.duty === null ? 'Back to auto' : null))
export const useSetCoolingPolicy = () => useAction((c, v: Partial<CoolingPolicy>) => c.setCoolingPolicy(v), () => 'Fan curve saved')
export const useSetFanZones = () => useAction((c, v: Record<string, string[]>) => c.setFanZones(v), () => 'Zones saved')
export const useSetRackFan = () =>
  useAction((c, v: Partial<RackPolicy>) => c.setRackFan(v), (_, v) => (v.curve ? 'Rack fan curve saved' : v.mode === 'temp' ? 'Rack fan follows rack air' : v.mode === 'fixed' ? 'Rack fan on its fixed speed' : null))
