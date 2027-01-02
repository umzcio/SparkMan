import type { CoolingPolicy, CurvePoint, FanReason, RackMode, RackReason } from '@/lib/cooling'
import type { TimeRange } from '@/lib/format'

export type { TimeRange }
export type { CoolingPolicy, CurvePoint, FanReason, RackMode, RackPolicy, RackReason } from '@/lib/cooling'

export type NodeModel = 'DGX Spark FE' | 'Dell Pro Max GB10' | 'ASUS GX10' | 'Lenovo ThinkStation PGX'
export type NodeStatus = 'online' | 'degraded' | 'offline' | 'rebooting'

export interface OsInfo {
  dgxOs: string
  kernel: string
  driver: string
  cuda: string
  uefi: string
}

export interface NodeLiveStats {
  gpuUtil: number
  memUsedGB: number
  gpuPowerW: number
  gpuTempC: number
  acpiTempC: number
  cpuUtil: number
  diskUsedPct: number
  throttling: boolean
}

export interface RackPosition {
  shelf: number
  slot: number
}

export interface FleetNode {
  id: string
  hostname: string
  model: NodeModel
  ip: string
  status: NodeStatus
  drained: boolean
  /** in maintenance: alerts muted, skipped by rollouts, drained from the gateway */
  maintenance: boolean
  os: OsInfo
  memoryGB: number
  cpuCores: number
  diskGB: number
  assetTag: string
  serial: string
  bootedAt: number
  lastSeen: number
  deploymentId: string | null
  /** physical position: shelf 1 is the top shelf, slots count from the left */
  rack: RackPosition
  /** id of the multi-node replica this node belongs to (null when single-node or idle) */
  groupId: string | null
  /** latest sample; null whenever the node is offline or rebooting */
  live: NodeLiveStats | null
}

export type MetricKey =
  | 'gpuUtil' | 'memUsedGB' | 'gpuPowerW' | 'gpuTempC' | 'acpiTempC' | 'cpuUser' | 'cpuSystem'
  | 'netRxBps' | 'netTxBps' | 'cx7RxBps' | 'cx7TxBps' | 'diskReadBps' | 'diskWriteBps' | 'diskUsedPct'

/** a reading, or a chart step's average with the lowest and highest reading behind it (`gpuUtilLo`, `gpuUtilHi`) where kept */
export type MetricPoint = { t: number } & Record<MetricKey, number | null> & Partial<Record<`${MetricKey}Lo` | `${MetricKey}Hi`, number | null>>

/** one node's GPU temperature over a range */
export interface NodeTemps {
  id: string
  /** each step's average °C; null where the node reported nothing */
  steps: (number | null)[]
  /** over the whole range: the average and the highest single reading (°C), and the average GPU power (W) */
  avg: number | null
  high: number | null
  powerW: number | null
}

/** every node's GPU temperature on the same steps, in rack order */
export interface FleetTemps {
  /** when each step starts, oldest first */
  t: number[]
  nodes: NodeTemps[]
}

/** inference servers; llama-swap fronts other engines and swaps models on demand */
export type Engine = 'vLLM' | 'Ollama' | 'NIM' | 'SGLang' | 'llama-swap' | 'TensorFold' | 'llama.cpp' | 'Script'
export type DeploymentStatus = 'pending' | 'loading' | 'serving' | 'degraded' | 'stopped'

export interface Replica {
  id: string
  nodeIds: string[]
}

export interface Deployment {
  id: string
  model: string
  displayName: string
  /** its launcher's title, build and version, when it has them */
  title?: string
  build?: string
  version?: string
  /** the name the gateway lists it under, when that isn't `model` */
  gatewayName?: string
  engine: Engine
  quant: string
  replicas: Replica[]
  status: DeploymentStatus
  contextLength: number
  port: number
  memoryGBPerNode: number
  createdAt: number
  /** generated tokens/s over the last minute, all requests together */
  tokensPerSec: number
  /**
   * where tokensPerSec came from: the engine's own counter, or gateway traffic only (engines without one);
   * `pending`: not known yet, because the counter hasn't been read twice
   */
  tokensPerSecFrom?: 'engine' | 'gateway' | 'pending'
  requestsPerSec: number
  /** how fast one request generates, from its recent streamed gateway requests; null before there are any */
  decodeTokensPerSec?: number | null
  /** requests its engine is working on, and holding until there is room; null when the engine doesn't say */
  running?: number | null
  waiting?: number | null
  /**
   * tasks of the engine's own beside them, running or queued (TensorFold prepares each chat's next turn while idle);
   * null when the engine doesn't tell them apart
   */
  background?: number | null
  /** share of the KV cache that requests hold, 0–100; null when the engine doesn't say */
  kvPct?: number | null
  /** set when the user's launch scripts run it */
  launcherId?: string
  /** false: started on the node itself, so SparkMan can't stop it */
  stoppable?: boolean
}

/** work SparkMan knows the start of that a deployment is up for: a job on this host, or a run of SparkMan's own */
export interface DeploymentWork {
  kind: 'job' | 'suite' | 'bench' | 'showcase'
  id: string
  name: string
  startedAt: number
  /** results in and how many there will be, for work that counts them */
  progress: JobProgress | null
  /** its page: a job's id for the Jobs page, null for work that has none */
  jobId: string | null
}

/** who asked a deployment something in the last hour: a gateway key, by its name */
export interface DeploymentCaller {
  keyId: string
  name: string
  requests: number
  /** when its latest finished request ended */
  lastAt: number
}

/** Who and what uses one deployment (GET /fleet/deployments/use). */
export interface DeploymentUse {
  deploymentId: string
  /** the oldest first */
  work: DeploymentWork[]
  /** the latest first */
  callers: DeploymentCaller[]
  /** last hour's requests that skipped the gateway, so nobody's name is on them; null when there were none */
  direct: { requests: number; lastAt: number } | null
  /** finished in the last hour, whoever sent them */
  requests: number
  /** the last time it answered anyone, as far back as 30 days; null = not in that time */
  lastUsedAt: number | null
  /** tokens per second over the last hour, a value a minute, the latest last; null where there is no reading */
  speed: (number | null)[]
}

/** what a deployment's engine reports over time */
export type EngineKey =
  | 'tokensPerSec' | 'running' | 'waiting' | 'kvPct' | 'cacheHitPct' | 'draftAcceptPct' | 'ttftSec'
  | 'failed' | 'refused' | 'clientLeft' | 'preempted'
/** the ones averaged over a chart step, which also carry its lowest and highest reading */
export type EngineBandKey = 'tokensPerSec' | 'running' | 'waiting' | 'kvPct'
/** a chart step; null where the deployment wasn't serving, had no traffic to take a share of, or doesn't report the value */
export type EnginePoint = { t: number } & Record<EngineKey, number | null> & Partial<Record<`${EngineBandKey}Lo` | `${EngineBandKey}Hi`, number | null>>

/** a range's sums; null where the engine doesn't report the count (or there is no history in the range) */
export interface EngineTotals {
  /** finished requests */
  requests: number | null
  /** cached ones included */
  promptTokens: number | null
  cachedTokens: number | null
  generatedTokens: number | null
  /** prompt tokens served from the prompt cache, 0–100 */
  cacheHitPct: number | null
  /** speculative decoding: tokens drafted, and the share the model kept (0–100) */
  draftedTokens: number | null
  draftAcceptPct: number | null
  /** average time to the first token, time in the queue included */
  ttftSec: number | null
  failed: number | null
  refused: number | null
  clientLeft: number | null
  /** requests that gave their place up to another and went back to waiting */
  preempted: number | null
}

export interface DeploymentHistory {
  deploymentId: string
  /** when its history starts; null when there is none */
  since: number | null
  points: EnginePoint[]
  totals: EngineTotals
}

/**
 * A model started by the user's own scripts on a head node (any engine, one node or many). SparkMan runs
 * start/stop and watches the port; the scripts own everything engine-specific, ranks included.
 */
/** model features a client can rely on (Kimi Code's tool_use / thinking / image_in) */
export type ModelCap = 'tools' | 'thinking' | 'images'

export type LauncherState = 'idle' | 'deploying' | 'starting' | 'serving' | 'down' | 'stopping' | 'failed'

/** A model folder in the shared models library that has a sha256 list (GET /fleet/library). */
export interface LibraryEntry {
  /** the folder's path in the library with "/" as "__" */
  key: string
  /** folder relative to the library root */
  path: string
  files: number
  bytes: number
  /** when its hash list was made */
  madeAt: string
  /** a Hugging Face cache snapshot, or a plain folder */
  kind: 'hf' | 'plain'
  /** HF: org/name and revision */
  repo: string | null
  revision: string | null
  /** why it can't be served (a partial download: INDEX.md says PARTIAL, or shards are missing from its list); null = usable */
  problem: string | null
}

/** The library entry a launcher serves, and where its scripts expect it on every node. */
export interface LauncherModel {
  key: string
  /** absolute, or ~/ for the SSH user's home; the same on every node */
  dir: string
}

/** A launcher's model deploy: copy from the library, then a full sha256 check on every node. */
export interface ModelDeploy {
  key: string
  dir: string
  phase: 'checking' | 'copying' | 'hashing' | 'verified' | 'failed'
  /** the node being worked on */
  host: string | null
  hosts: string[]
  /** nodes whose copy passed the check */
  verified: string[]
  /** copy to `host` */
  bytesDone: number
  bytesTotal: number
  /** bytes/s of the copy or the hash check */
  rate: number | null
  /** hash check on `host` */
  hashDone: number
  hashTotal: number
  /** why it failed, naming the file */
  error: string | null
  startedAt: number
  updatedAt: number
}

export interface LauncherInput {
  name: string
  /**
   * What people call the model, for one that is there for normal use ("Atlas 70B"): pages show it in place of the name, and the
   * gateway lists the model under it (see `publicId`). '' or absent = a test or an experiment, shown by its name.
   */
  title?: string
  /** which build of it, in a few words ("4-bit, 2 nodes"): a small line under the title */
  build?: string
  /** which version of it runs, as its author counts them ("v1.7.2", "our build, Dec 28"); '' or absent = not said */
  version?: string
  /** who made the model, as a Hugging Face organization, for its logo; '' or absent = told from the library entry or the name */
  maker?: string
  /** every node the model occupies, head first; start/stop run on the head */
  nodeIds: string[]
  /** absolute, or ~/ for the SSH user's home on the head */
  dir: string
  startScript: string
  /** run before SparkMan ends the start script's processes; null = just end them */
  stopScript: string | null
  /** where the model answers OpenAI /v1/models on the head */
  port: number
  /** run the scripts as root (sudo -n -H), for scripts written for root, like llama-swap's */
  sudo: boolean
  /** what clients may use it for; engines don't report this, so the registry passes on what you set */
  caps: ModelCap[]
  /** longest reply the scripts let the engine write (e.g. TensorFold --max-tokens); engines don't report it. null = unknown */
  maxOutput: number | null
  /** the window the scripts give the engine, for engines that don't report one (TensorFold's Zig engine); the reported one wins. null = unknown */
  contextWindow?: number | null
  notes: string
  /** what it belongs to, as jobs have it: a full suite doesn't wait for load from launchers and jobs of its own project. '' or absent = none */
  project?: string
  /** the library entry it serves: copied to every node and checked before each start; null = the scripts find their own weights */
  model?: LauncherModel | null
  /**
   * SparkMan gives the engine an API key (for engines that need one to listen beyond loopback): the start script
   * gets its file as SPARKMAN_ENGINE_KEY_FILE, and everything in SparkMan that calls the server sends it.
   * Absent on launchers saved before this existed = false.
   */
  engineKey?: boolean
}

export interface Launcher extends LauncherInput {
  id: string
  state: LauncherState
  /** why it failed or went down */
  detail: string | null
  startedAt: number | null
  /** what /v1/models reports while serving */
  models: string[]
  engine: Engine
  /** context window the engine reports while serving; 0 = not reported */
  contextLength: number
  /** when it was last started (from the activity log for launchers older than this field); null = never */
  lastStartedAt: number | null
  /** tucked into the Archived section; still startable */
  archived: boolean
  /** the last model deploy (copy and hash check) since SparkMan started; null = none */
  deploy: ModelDeploy | null
  /** whether SparkMan holds an engine key for it (the key itself is never sent to the browser) */
  engineKeySet: boolean
}

export interface CatalogModel {
  id: string
  displayName: string
  sizeGB: number
  quant: string
  contextLength: number
  engines: Engine[]
}

export interface ApiKey {
  id: string
  name: string
  prefix: string
  createdAt: number
  lastUsedAt: number | null
  /** requests per minute; null = no limit */
  rateLimitRpm: number | null
  /** the public model names this key may list and call; null = every model the gateway serves */
  models: string[] | null
  revokedAt: number | null
  requests24h: number
}

/** Fields left out stay as they are. */
export interface UpdateKeyInput {
  /** null = every model */
  models?: string[] | null
  /** null = no limit */
  rateLimitRpm?: number | null
}

export interface CreateKeyInput {
  name: string
  /** null or absent = every model */
  models?: string[] | null
  /** null or absent = no limit */
  rateLimitRpm?: number | null
}

export type LogLevel = 'error' | 'warn' | 'info' | 'debug'
export type LogSource = 'gateway' | 'engine' | 'journald' | 'kernel'

export interface LogLine {
  id: string
  ts: number
  level: LogLevel
  source: LogSource
  host: string
  service: string
  message: string
  pattern: string
  attributes: Record<string, string>
}

export interface HistogramBucket {
  t: number
  error: number
  warn: number
  info: number
  debug: number
}

export interface LogQueryInput {
  query: string
  range: TimeRange
  /** when set, ignore range and show ±60 s around this timestamp */
  around?: number
  /** when set (and around isn't), ignore range and show from..to; no `to` means up to now */
  window?: { from: number; to?: number }
  limit?: number
  /** only lines older than this one (paging back through a result) */
  before?: { ts: number; id: string }
}

export type LogFacetKey = 'level' | 'host' | 'service' | 'source'
export interface LogFacetValue {
  value: string
  count: number
}
/** Line counts per value of each field. A field's counts ignore the query's own filters on that field. */
export interface LogFacets {
  facets: Record<LogFacetKey, LogFacetValue[]>
  from: number
  to: number
}

/** Field names and known values, for search suggestions. */
export interface LogFields {
  keys: string[]
  values: Record<string, string[]>
}

export interface LogPatternGroup {
  pattern: string
  level: LogLevel
  service: string
  /** the most recent line of this shape */
  sample: string
  count: number
  firstTs: number
  lastTs: number
  /** no line of this shape in the 24 h before the window (false when those 24 h aren't stored) */
  isNew: boolean
}
export interface LogPatternResult {
  groups: LogPatternGroup[]
  /** lines in the window that match the query */
  total: number
  /** the start of the 24 h compared against for "new", or null when that span isn't stored */
  compareFrom: number | null
  from: number
  to: number
}

export interface SavedLogSearch {
  id: string
  name: string
  query: string
  range: TimeRange
}

export interface LogIncidentBand {
  /** the incident's id */
  id: string
  from: number
  to: number
  label: string
}

export interface LogQueryResult {
  lines: LogLine[]
  histogram: HistogramBucket[]
  total: number
  /** more lines match than were returned; ask again with `before` for the next page */
  truncated: boolean
  bands: LogIncidentBand[]
  from: number
  to: number
  /** set when part of the window was read from the log archive */
  archive?: { from: number; to: number; files: number; skipped?: string }
}

export type IncidentSeverity = 'critical' | 'warning' | 'info'
export type IncidentStatus = 'ongoing' | 'resolved'

export interface Incident {
  id: string
  /** what it is about, when that isn't a node; the title can change while it is open */
  key?: string
  title: string
  severity: IncidentSeverity
  status: IncidentStatus
  nodeId: string | null
  ruleId: string
  startedAt: number
  resolvedAt: number | null
  timeline: { ts: number; text: string }[]
}

/** A number in an alert rule that the operator can change. */
export interface AlertLimit {
  /** where it goes in the rule's condition: `{key}` */
  key: string
  label: string
  /** temperatures are always °C here; the page shows them in the operator's unit */
  unit: '°C' | '%' | 'GB' | 's' | 'min' | 'polls' | 'errors'
  value: number
  default: number
  min: number
  max: number
  /** it must be a multiple of this (temperatures excepted) */
  step: number
}

export interface AlertRule {
  id: string
  name: string
  /** what opens an incident, with `{key}` where a limit's value goes */
  condition: string
  severity: IncidentSeverity
  enabled: boolean
  limits: AlertLimit[]
  /** what changing the limits does or doesn't affect besides the alert */
  note?: string
}

export type UpdateRing = 'canary' | 'ring1' | 'ring2'

export interface FirmwareUpdate {
  component: string
  current: string
  available: string
}

export interface SparkToolEnvelope {
  tool: string
  ts: string
  host: string
  status: 'ok' | 'warn' | 'error'
  rc: number
  duration_ms: number
  summary: Record<string, unknown>
  warnings: string[]
  artifacts: string[]
}

export interface NodeUpdateStatus {
  nodeId: string
  model: NodeModel
  ring: UpdateRing
  currentOs: string
  targetOs: string
  aptPending: string[]
  firmwarePending: FirmwareUpdate[]
  rebootRequired: boolean
  lastChecked: number
  envelope: SparkToolEnvelope
}

export type RolloutStep = 'queued' | 'stop-model' | 'precheck' | 'apply' | 'reboot' | 'postcheck' | 'start-model' | 'done' | 'failed'
export type RolloutStatus = 'awaiting-approval' | 'running' | 'completed' | 'failed'

export interface RolloutNode {
  nodeId: string
  ring: UpdateRing
  step: RolloutStep
  /** the launcher serving on this node, stopped before its nodes update and started again after the last */
  launcher?: { id: string; name: string }
  /** why the node failed */
  note?: string
}

export interface Rollout {
  id: string
  name: string
  targetOs: string
  rings: UpdateRing[]
  window: string
  status: RolloutStatus
  createdAt: number
  startedAt: number | null
  finishedAt: number | null
  nodes: RolloutNode[]
  /** stop the models on these nodes and start them again afterwards, instead of skipping their nodes */
  restartModels?: boolean
}

export interface StartRolloutInput {
  targetOs: string
  rings: UpdateRing[]
  window: string
  requireApproval: boolean
  /** stop the models on these nodes and start them again afterwards, instead of skipping their nodes */
  restartModels?: boolean
}

export type ActivityKind = 'reboot' | 'deploy' | 'update' | 'alert' | 'key' | 'drain' | 'maintenance' | 'diag' | 'bench' | 'system'

export interface ActivityEvent {
  id: string
  ts: number
  kind: ActivityKind
  text: string
  nodeId: string | null
}

export interface GatewayPoint {
  t: number
  rps: number
  p50Ms: number
  p95Ms: number
  ttftMs: number
  errorRate: number
  tokensPerSec: number
}

export interface GatewayRoute {
  model: string
  deploymentId: string
  engine: Engine
  replicas: number
  nodeIds: string[]
  healthy: boolean
}

export interface GatewayInfo {
  baseUrl: string
  defaultModel: string
  models: string[]
  /** how long its request logs are kept */
  keepDays: number
}

export const KEEP_DAYS = [7, 14, 30, 90] as const

export interface UsagePoint {
  t: number
  requests: number
  byModel: Record<string, number>
  byKey: Record<string, number>
}

export interface ModelTokenTotals {
  model: string
  requests: number
  /** prompt tokens the GPU computed */
  prefill: number
  /** prompt tokens served from the prefix cache */
  cached: number
  /** completion tokens */
  generated: number
}

export interface UsageReport {
  points: UsagePoint[]
  /** all prompt tokens: prefill + cached */
  tokensIn: number
  /** the part of tokensIn served from the prefix cache */
  tokensCached: number
  tokensOut: number
  requests: number
  cloudCostUsd: number
  topKeys: { keyId: string; name: string; tokens: number; requests: number }[]
  models: string[]
  /** per model, busiest first */
  modelTotals: ModelTokenTotals[]
  keys: { id: string; name: string }[]
}

export interface FleetSummary {
  online: number
  total: number
  gpuUtilAvg: number
  memUsedGB: number
  memTotalGB: number
  powerW: number
  tokensPerSec: number
  activeIncidents: number
}

export interface GpuProcess {
  pid: number
  user: string
  name: string
  engine: Engine | null
  gpuMemMiB: number
}

export interface HealthCheck {
  name: string
  status: 'pass' | 'warn' | 'fail'
  detail: string
}

export interface NodeHealth {
  checks: HealthCheck[]
  envelope: SparkToolEnvelope
}

export interface NodeInventory {
  firmware: { component: string; version: string }[]
  packages: { name: string; version: string }[]
  envelope: SparkToolEnvelope
}

export interface FailureInjection {
  nodeOffline: string | null
  gatewayErrors: boolean
  xidStorm: boolean
  /** when true, MockClient rejects every request except failure get/set (exercises UI error states) */
  apiErrors: boolean
  /** the Pico stops answering; after its watchdog it runs every fan at 100 % */
  picoDisconnected: boolean
  /** id of a fan whose tach reads 0 while it is driven */
  fanStalled: string | null
}

export type Topic =
  | 'nodes' | 'deployments' | 'keys' | 'rules' | 'incidents' | 'updates' | 'rollouts' | 'activity' | 'failures' | 'benchmarks' | 'cooling' | 'network' | 'storage' | 'leaderboard'

export type SimEvent = { type: 'tick'; now: number } | { type: 'changed'; topic: Topic }

// ---------- benchmarks ----------
// Shapes follow sparkDash's decode / prefill / quality benches and tool-eval-bench's JSON output,
// so a real node agent can return them unchanged.

export type BenchKind = 'decode' | 'prefill' | 'quality' | 'tool-eval'
/**
 * replica: one copy of the model — a single node, or a tensor-parallel group benched through its head
 * (the group's first node, which serves the API).
 * gateway: every copy of the model at once, through the gateway's load balancing (decode and prefill only).
 */
export type BenchScope = 'replica' | 'gateway'
export type BenchStatus = 'running' | 'completed' | 'cancelled' | 'failed'
export type DecodePromptType = 'structured' | 'prose' | 'code' | 'json'
export type QualityCategory = 'qa' | 'reasoning' | 'arithmetic' | 'state' | 'gsm8k' | 'mmlu-pro' | 'math500' | 'mmlu' | 'instruction' | 'long-recall' | 'tokenizer'
/** tool-eval-bench scenario categories A–O */
export type ToolEvalCategory = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J' | 'K' | 'L' | 'M' | 'N' | 'O'
export type ScenarioStatus = 'pass' | 'partial' | 'fail'

export interface DecodeBenchConfig {
  kind: 'decode'
  /** concurrent streams per level, ascending */
  concurrency: number[]
  maxTokens: number
  promptType: DecodePromptType
  /** 0–2; absent = 0, as every run was before it could be set */
  temperature?: number
  /** absent = off, as every run was before it could be set */
  thinking?: boolean
}

export interface PrefillBenchConfig {
  kind: 'prefill'
  /** prompt sizes in tokens; sizes beyond the model context are skipped */
  contextSizes: number[]
}

export interface QualityBenchConfig {
  kind: 'quality'
  categories: QualityCategory[]
}

export interface ToolEvalBenchConfig {
  kind: 'tool-eval'
  /** quick = 2 scenarios per category, full = all 69 */
  suite: 'quick' | 'full'
}

export type BenchConfig = DecodeBenchConfig | PrefillBenchConfig | QualityBenchConfig | ToolEvalBenchConfig

/** One copy's share of a gateway run. */
export interface ReplicaShare {
  /** the copy's nodes, head first */
  nodeIds: string[]
}

export interface DecodeLevelResult {
  concurrency: number
  /** total completion tokens/s across all streams */
  aggregateTokS: number
  /** mean tokens/s of a single stream */
  perStreamTokS: number
  ttftP50Ms: number
  completionTokens: number
  durationMs: number
  /** gateway runs: how the streams landed on each copy */
  replicas?: (ReplicaShare & { streams: number; aggregateTokS: number; perStreamTokS: number; ttftP50Ms: number })[]
}

export interface PrefillSizeResult {
  contextTokens: number
  /** gateway runs: the mean across copies */
  prefillTokS: number
  ttftMs: number
  /** gateway runs: the same prompt sent to each copy */
  replicas?: (ReplicaShare & { prefillTokS: number; ttftMs: number })[]
}

export interface QualityCategoryResult {
  category: QualityCategory
  items: number
  correct: number
  /** 0–100 */
  percent: number
  meanCompletionTokens: number
  /** replies cut off at max_tokens */
  hitMaxTokens: number
  /** items left out of `percent` and its denominator: request errors, disputed references, replies cut off before they committed to an answer (suite v2 runs) */
  unscored?: number
  /** per-item outcome, null when it wasn't scored (runs from before scoring v5 have false there); index i is the stable
   * item id `${category}-${i}`, so runs pair item by item */
  passed: (boolean | null)[]
}

export interface ToolEvalScenarioResult {
  /** e.g. TC-B-03 */
  id: string
  category: ToolEvalCategory
  status: ScenarioStatus
  /** 0–2 points (pass 2, partial 1, fail 0) */
  points: number
}

export interface ToolEvalCategoryResult {
  category: ToolEvalCategory
  pass: number
  partial: number
  fail: number
  /** 0–100 */
  percent: number
}

export interface DecodeBenchResult {
  kind: 'decode'
  levels: DecodeLevelResult[]
}

export interface PrefillBenchResult {
  kind: 'prefill'
  sizes: PrefillSizeResult[]
  /** requested sizes larger than the model context */
  skipped: number[]
}

export interface QualityBenchResult {
  kind: 'quality'
  categories: QualityCategoryResult[]
  /** mean of category percentages, null until the first category finishes */
  overall: number | null
  /** the quality suite that generated the items and the rules that scored the replies; runs pair item by item only when
   * both match. Absent on older runs: see qualityVersions in lib/bench */
  suiteVersion?: number
  scoringVersion?: number
}

export interface ToolEvalBenchResult {
  kind: 'tool-eval'
  categories: ToolEvalCategoryResult[]
  scenarios: ToolEvalScenarioResult[]
  /** 0–100, null until the first category finishes */
  score: number | null
}

export type BenchResult = DecodeBenchResult | PrefillBenchResult | QualityBenchResult | ToolEvalBenchResult

export interface BenchRun {
  id: string
  kind: BenchKind
  scope: BenchScope
  /** the head node a replica run went through, or 'gateway' */
  nodeId: string
  /** every node the run occupied (the group, or all copies for a gateway run) */
  nodeIds: string[]
  deploymentId: string
  model: string
  engine: Engine
  quant: string
  contextLength: number
  config: BenchConfig
  status: BenchStatus
  /** 0..1 */
  progress: number
  /** what is running now, e.g. "Concurrency 4 · 3 of 6" (null once finished) */
  stage: string | null
  startedAt: number
  finishedAt: number | null
  error: string | null
  /** partial while running, kept on cancel */
  result: BenchResult
}

export interface BenchRunFilter {
  /** a head node id, or 'gateway' */
  nodeId?: string
  model?: string
  kind?: BenchKind
}

export type StartBenchInput =
  /** any node of the copy; a group is benched through its head */
  | { scope?: 'replica'; nodeId: string; deploymentId: string; config: BenchConfig }
  | { scope: 'gateway'; deploymentId: string; config: BenchConfig }

/** The node id gateway runs are filed under. */
export const GATEWAY_TARGET = 'gateway'

// ---------- cooling (front fans on the Pico) ----------

export interface Fan {
  id: string
  name: string
  /** the boxes in front of it (its zone) */
  nodeIds: string[]
  /** commanded, 0–100 */
  duty: number
  /** measured from the tach */
  rpm: number
  mode: 'auto' | 'manual'
  manualDuty: number | null
  reason: FanReason
  /** driven at ≥ 20 % but the tach has read ~0 for 5 s */
  stalled: boolean
}

export interface CoolingController {
  connected: boolean
  port: string
  firmware: string
  lastHeartbeatAt: number | null
  watchdogMs: number
  /** the Pico has lost SparkMan and runs every fan at 100 % */
  failsafe: boolean
}

/**
 * The rack fan: the fans on the rack's roof, on their own Pico channel. Not a front fan: no zone and no
 * node temperatures; it runs at a fixed speed or follows the rack-air probe.
 */
export interface RackFan {
  name: string
  /** false while the Pico's firmware predates the rack channel (it needs 0.2) */
  supported: boolean
  /** applied, 0–100; null while unsupported */
  duty: number | null
  /** from the tach (one fan's); null while unsupported */
  rpm: number | null
  maxRpm: number
  /** the operator's choice; temp only once a probe has reported */
  mode: RackMode
  fixedDuty: number
  /** rack air °C → duty */
  curve: CurvePoint[]
  reason: RackReason
  /** rack air from the probe; null with no probe */
  tempC: number | null
  /** the probe's 1-Wire ROM id: the one reporting, else the last one seen; null if none ever has */
  probeId: string | null
  /** a probe has reported at least once (temp mode is allowed from then on) */
  probeSeen: boolean
  /** a probe was seen but has stopped reporting */
  probeLost: boolean
  /** driven at ≥ 20 % but the tach has read ~0, like the front fans' rule */
  stalled: boolean
}

export interface CoolingState {
  controller: CoolingController
  fans: Fan[]
  policy: CoolingPolicy
  maxRpm: number
  /** the shelf the fans cool */
  shelf: number
  rack: RackFan
}

export interface CoolingPoint {
  t: number
  /** by fan id */
  duty: Record<string, number>
  rpm: Record<string, number>
  /** hottest GPU in each fan's zone; null when none reported */
  zoneTempC: Record<string, number | null>
  /** the box behind each zone's hottest reading */
  zoneNode?: Record<string, string | null>
  /** the rack fan, apart from the front fans; absent while unsupported */
  rack?: { duty: number; rpm: number; tempC: number | null }
}

// ---------- network (the fleet's switches, read-only) ----------

/** fleet: the 10G management/LAN switch; fabric: the ConnectX-7 (QSFP) switch */
export type SwitchRole = 'fleet' | 'fabric'
export type SwitchHealthStatus = 'ok' | 'warn' | 'bad'

export interface SwitchHealthReading {
  /** 'CPU temperature', 'Fan 1', 'PSU 2', 'Memory' */
  label: string
  value: number | null
  unit: '°C' | 'RPM' | '%' | 'W' | 'V' | ''
  /** for state sensors ('ok', 'fail') */
  state?: string
  status: SwitchHealthStatus
}

/** What is on the other end of a switch port. */
export interface SwitchPortPeer {
  /** a fleet node, or null for something else (SparkMan's host, another switch) */
  nodeId: string | null
  label: string
  /** the peer's interface, when known */
  iface: string | null
  /** matched by the switch's MAC table, or by the neighbour's LLDP name */
  via: 'mac' | 'lldp'
}

export interface SwitchPort {
  /** stable within the switch (its interface name) */
  id: string
  /** the switch's own name for it: 'ten-gigabitEthernet 1/0/3', 'qsfp56-dd-1-1' */
  name: string
  /** short label for the front panel: '3', '1', '1·2' */
  label: string
  kind: 'rj45' | 'sfp' | 'qsfp' | 'mgmt'
  /** a QSFP-DD port's lane (1–8) under its cage; null elsewhere */
  lane: number | null
  up: boolean
  speedMbps: number | null
  mtu: number | null
  rxBps: number | null
  txBps: number | null
  /** the switch's counters (since its last reset) */
  rxErrors: number | null
  txErrors: number | null
  drops: number | null
  pauseRx: number | null
  pauseTx: number | null
  fecUncorrected: number | null
  /** the plugged module or cable */
  module: { vendor: string; part: string; type: string } | null
  peer: SwitchPortPeer | null
  /** why this node's port looks wrong (down, below its expected speed), or null */
  problem: string | null
}

export interface NetworkSwitch {
  id: string
  name: string
  role: SwitchRole
  /** how SparkMan reads it */
  kind: 'snmp' | 'routeros'
  host: string
  model: string
  firmware: string
  serial: string
  uptimeS: number | null
  reachable: boolean
  /** has answered at least once; false for a switch added before it was cabled (no alerts yet) */
  everReached: boolean
  /** the last poll's failure, while unreachable */
  error: string | null
  lastPollAt: number | null
  health: SwitchHealthReading[]
  ports: SwitchPort[]
  /** its serial console as plugged into SparkMan's host; null when none is configured */
  console: { device: string; tty: string | null; jack: 'usb-c' | 'rj45'; connected: boolean; host: string } | null
}

/** One of a node's own network links, as the node reports it. */
export interface NodeLink {
  iface: string
  role: SwitchRole
  up: boolean
  speedMbps: number | null
  mtu: number | null
  mac: string | null
  /** the switch port it lands on; null for a direct cable or one no switch has seen */
  switchId: string | null
  portName: string | null
}

/** An RDMA error counter of one ConnectX-7 port that isn't zero. */
export interface RdmaError {
  iface: string
  /** loss: packets lost or damaged on the way; pressure: the receiving software had no buffer ready */
  kind: 'loss' | 'pressure'
  label: string
  count: number
}

export interface NodeNetwork {
  nodeId: string
  links: NodeLink[]
  /** since the node booted: empty when every counter is zero, null when it reports none */
  rdmaErrors: RdmaError[] | null
}

export interface NetworkState {
  switches: NetworkSwitch[]
  nodes: NodeNetwork[]
}

// ---------- storage (the hosts models and backups live on, read-only) ----------

/** What a group of drives is for: files, the pool's metadata, … */
export type StorageRole = 'data' | 'metadata' | 'dedup' | 'log' | 'cache' | 'spare'

/** What a drive says about itself (SMART). Null where it doesn't say. */
export interface DriveHealth {
  passed: boolean | null
  tempC: number | null
  /** the highest temperature it allows while it works */
  maxTempC: number | null
  poweredOnHours: number | null
  /** sectors it replaced with spare ones, and sectors it can't read */
  reallocated: number | null
  unreadable: number | null
  /** transfers that arrived damaged since it was made (CRC errors): its cable or backplane, not the drive */
  linkErrors: number | null
  /** how much of its write life a flash drive has used, 0–100 and beyond */
  wornPct: number | null
  readAt: number
}

export interface StorageDrive {
  /** its name in /dev/disk/by-id, or whatever the pool calls it */
  id: string
  model: string
  serial: string
  kind: 'hdd' | 'ssd' | 'nvme' | null
  /** the pool's name for the drives it belongs with ('raidz2-0'); empty for a drive on its own */
  group: string
  role: StorageRole
  /** ONLINE, or ZFS's word for what it is instead; a spare is AVAIL or INUSE */
  state: string
  /** ZFS's reason, when it gives one: 'too many errors' */
  reason: string | null
  /** since the pool was imported or the counters were cleared */
  errors: { read: number; write: number; checksum: number }
  health: DriveHealth | null
  /** what its alerts would say: errors, or how hot it is; null when all is well */
  problem: string | null
  hot: boolean
}

/** The pool's last (or running) check of every block, or rebuild of a drive. */
export interface StorageScan {
  kind: 'scrub' | 'resilver'
  state: 'running' | 'paused' | 'finished' | 'canceled'
  startedAt: number
  endedAt?: number
  /** blocks it could not repair */
  errors: number
  /** while it runs: 0–100, and how long is left at its pace */
  percent?: number
  leftMs?: number
}

export interface StoragePool {
  name: string
  /** ONLINE, DEGRADED, FAULTED, …; MISSING when the host no longer lists it */
  state: string
  /** 'raidz2 of 6 drives, metadata on a mirror of 2' */
  layout: string
  /** what ZFS says is wrong, null when nothing is */
  problem: string | null
  /** files or blocks that are lost for good */
  dataErrors: number
  /** as its datasets see it, after parity */
  usedBytes: number | null
  freeBytes: number | null
  scan: StorageScan | null
  drives: StorageDrive[]
}

export interface StorageHost {
  id: string
  name: string
  /** its last reading worked */
  reachable: boolean
  /** answered at least once; false for one that was just added (no alerts yet) */
  everReached: boolean
  /** why the last reading failed */
  error: string | null
  readAt: number | null
  /** whether its NFS server answers SparkMan's host; null when that isn't checked */
  nfs: { ok: boolean; ms: number | null; error: string | null } | null
  /** why its drives' own health can't be read; null when it can */
  healthError: string | null
  pools: StoragePool[]
}

export interface StorageState {
  hosts: StorageHost[]
  /** a pool this full raises an alert, % */
  fullPct: number
}

// ---------- jobs ----------
// Long commands started on the SparkMan host with `pnpm job run` (engine builds, bench runs, quality suites),
// recorded under the jobs directory so the Jobs page can list them and stream their output.

/**
 * `stopped`: ended by Ctrl-C, SIGTERM or a hangup, so someone (or a shutdown) stopped it;
 * `lost`: the record says running but the process that would finish it is gone (killed, host rebooted)
 */
export type JobState = 'running' | 'done' | 'failed' | 'stopped' | 'lost'
export type EndedJobState = Exclude<JobState, 'running'>

/** How far a job is, counted from the result files it was started with (`--progress`, `--total`). */
export interface JobProgress {
  /** result files so far */
  done: number
  /** how many there will be, when the job said */
  total?: number
  /** when the newest one was finished */
  lastAt?: number
  /** results an hour since the first one; from 5 results on, like the two below */
  perHour?: number
  /** time left in ms, soonest and latest, from the pace so far */
  left?: [number, number]
  /** no new result for over twice the longest wait before it */
  slow?: boolean
}

export interface Job {
  id: string
  name: string
  /** what it belongs to: `--project`, else its name up to the first space, dash, slash or colon */
  project: string
  /** the nodes whose GPUs it uses (`--node`), when it says so */
  nodes?: string[]
  startedAt: number
  endedAt?: number
  state: JobState
  exitCode?: number
  /** the signal that ended the command, when one did */
  signal?: string
  /** what it is doing now (`--step`) */
  step?: string
  progress?: JobProgress
  /** while it runs: when it last wrote output, and the last line it wrote */
  lastOutputAt?: number
  lastLine?: string
  /** its result files or its log don't answer (on a network mount that went away, say): this is what they said last */
  stale?: boolean
}

/** Where a job's output is: a log the command writes itself, or what `pnpm job run` caught from it. */
export type JobSource = 'log' | 'output'

/** A job with what its own page adds. */
export interface JobInfo extends Job {
  /** argv as given to `pnpm job run`, run without a shell */
  command: string[]
  cwd?: string
  /** the command's process */
  pid: number
  /** the `pnpm job run` process that records the output and the exit; when it is gone the job is lost */
  runnerPid?: number
  /** size of output.log in bytes */
  outputBytes: number
  /** the log the command writes itself: `--log`, else a file its command line sends output to */
  log?: {
    file: string
    bytes: number
    /** null: not written yet */
    writtenAt: number | null
    /** it tells more than output.log, so it is what to show first */
    main: boolean
  }
}

export interface JobDetail {
  job: JobInfo
  /** which of the two `output` is from */
  source: JobSource
  /** the end of the output (all of it when it is short) */
  output: string
  /** byte offset where `output` starts (0: nothing before it) */
  start: number
  /** byte offset where `output` ends: stream from here */
  offset: number
}

export interface JobStreamHandlers {
  /** output appended to the log; `offset` is the byte offset where it ends */
  onOutput: (data: string, offset: number) => void
  /** the log was started over, or the command went on to its next one: output goes on from byte `offset` of that */
  onReset?: (offset: number) => void
  /** the job's record: on every connect, and once more after its last output when it has ended (then the stream stops) */
  onState: (job: JobInfo) => void
  /** the connection dropped; the client reconnects by itself from the last offset */
  onDisconnect?: () => void
}

/** Which finished jobs to list; running ones are always listed. */
export interface JobQuery {
  /** words that must all be in the name, project, id or command */
  text?: string
  project?: string
  state?: EndedJobState
  /** how many finished jobs to return */
  limit?: number
}

export interface JobList {
  running: Job[]
  /** the newest finished jobs that match, up to the limit */
  finished: Job[]
  /** how many finished jobs match, and how many there are */
  matching: number
  total: number
  /** every project with a finished job, the latest first, `id` for the filter */
  projects: { id: string; name: string; jobs: number }[]
  /** finished in the last 24 h, by how it ended; and the newest one */
  day: Record<EndedJobState, number>
  last: Job | null
}

// ---------- leaderboard (every build we have measured, and the full suite's stored results) ----------
// Served by GET /api/fleet/leaderboard: a seed of historic builds kept in the site's state folder (never in this
// repository) merged with the results SparkMan stores itself. Host names travel only in this response.

export type LbTestId = 'gpqa' | 'mmlu_pro' | 'aime2025' | 'ifeval' | 'livebench_coding' | 'bfcl_live' | 'bfcl_multi_turn' | 'ruler'
export type LbCatId = 'overall' | 'reasoning' | 'coding' | 'tools'
/** decodeN: code at temperature 0 with N streams, what builds are ranked by. proseN: prose at temperature 1. */
export type LbSpeedId = 'decode1' | 'decode2' | 'decode4' | 'prose1' | 'prose2' | 'prose4' | 'prefill8k' | 'ttft'
export type LbQuickId = 'quality' | 'toolEval' | 'tbench'

/** Where a number comes from: a file (and line) for imported numbers, a stored result for SparkMan's own. */
export interface LbSource {
  file: string
  where?: string
}

export interface LbMeasure {
  value: number
  unit: string
  /** how it was measured, in words (streams, workload, temperature, harness) */
  settings?: string
  date?: string | null
  source: LbSource
  note?: string
  n?: number
}

export interface LbTestScore {
  mean: number
  lo: number
  hi: number
  n: number
  errored: number
  date: string | null
  label: string
  suite: string
  source: LbSource
  flags?: string[]
  started?: string | null
  completed?: string | null
  parts?: string[]
  scorer?: string | null
  judge?: string | null
  commit?: string | null
  patches?: string | null
  image?: string | null
}

export interface LbInterval {
  mean: number
  lo: number
  hi: number
  n: number
}

export interface LbHistoryEntry {
  date: string
  what: string
  result?: string
  source: LbSource
}

export interface LbOrg {
  /** Hugging Face organization id; null when the maker has no public org */
  id: string | null
  name: string
  /** URL of the cached avatar served by SparkMan, or null (the page shows initials) */
  logo: string | null
}

/** Which nodes ran a build: every host, the fleet.json groups they belong to, and per test / speed figure. */
export interface LbHosts {
  hosts: string[]
  groups: string[]
  tier2?: Partial<Record<LbTestId, { hosts: string[]; sources: string[]; complete: boolean }>>
  speed?: Partial<Record<LbSpeedId, { hosts: string[]; source: string }>>
}

export type GateId = 'exact' | 'reuse' | 'needle'
/** pass, fail, could not run, ran but unverifiable (never shown as a pass) */
export type GateStatus = 'pass' | 'fail' | 'error' | 'unverifiable'

export interface LbGate {
  status: GateStatus
  /** one line: what was checked and what came back */
  detail: string
  date: string
  source: LbSource
}

export interface LbLoad {
  /** highest concurrency that met the rule, null when none did */
  held: number | null
  rule: string
  /** total output tok/s at the held level */
  tokS: number | null
  /** GPU power summed over the build's nodes during the held level, W (SparkMan's samples) */
  powerW: number | null
  tokPerJ: number | null
  date: string
  source: LbSource
}

export interface LbBuild {
  id: string
  name: string
  baseModel: string
  family: string
  origin: 'ours' | 'community'
  recipeBy?: string | null
  quant: string
  quantDetail: string
  engine: string
  engineCommit?: string | null
  engineDetail?: string | null
  sparks: number
  streams?: number | null
  sizeGiB?: number | null
  measured: string | null
  firstMeasured: string | null
  tier2: { tests: Partial<Record<LbTestId, LbTestScore>>; categories: Partial<Record<LbCatId, LbInterval>> }
  speed: Partial<Record<LbSpeedId, LbMeasure>>
  quick: Partial<Record<LbQuickId, LbMeasure>>
  gates?: Partial<Record<GateId, LbGate>>
  load?: LbLoad | null
  extra: (LbMeasure & { label: string })[]
  history: LbHistoryEntry[]
  links: { label: string; href?: string; path?: string }[]
  notes: string[]
  org?: LbOrg | null
  builderOrg?: LbOrg | null
  tp?: { tp: number; ep?: number | null; source: LbSource } | null
  ran: { t2First: string | null; t2Last: string | null; speedFirst: string | null; speedLast: string | null }
  hosts?: LbHosts | null
  /** SparkMan results merged into this row, newest first */
  results?: string[]
}

export interface LbPairTest {
  p: number
  a_wins: number
  b_wins: number
  matched: number
}

export interface LbTestInfo {
  id: LbTestId
  label: string
  short: string
  items: string
  category: LbCatId | 'instruction' | 'long'
}

export interface Leaderboard {
  /** when the seed was made; null without a seed */
  generated: string | null
  /** the newest measurement in the data */
  lastMeasured: string | null
  suite: string
  method: Record<string, unknown>
  tests: LbTestInfo[]
  builds: LbBuild[]
  /** `${a}|${b}` → per test (and `cat:<id>`) paired sign tests */
  pairs: Record<string, Partial<Record<string, LbPairTest>>>
  /** fleet.json groups at request time (id → node ids) and their display labels */
  groups: Record<string, string[]>
  groupLabels: Record<string, string>
  /** SparkMan results on file */
  resultCount: number
  /** why the seed is missing or unreadable, null when it loaded */
  seedProblem: string | null
}

export type BenchResultKind = 'speed' | 'gate' | 'quality' | 'tool-eval' | 'tier2' | 'load'

/** Everything a stored number was measured with. */
export interface BenchResultSettings {
  launcherId: string | null
  launcherName: string | null
  /** library entry the launcher serves */
  modelKey: string | null
  /** served model name */
  model: string
  engine: string
  engineCommit: string | null
  image: string | null
  /** the launcher's start script and flags as text (env file contents), when readable */
  flags: string | null
  /** every node the run occupied, head first */
  hosts: string[]
  tp: number | null
  /** concurrent streams the server admits */
  streams: number | null
  /** what was sent: prompts, sizes, sampling, reps */
  workload: string
  /** the harness and its version */
  client: string
}

/** The build a result belongs to, as the run named it (a seed build id, or a new one). */
export interface BenchResultBuild {
  id: string
  name: string
  baseModel: string
  origin: 'ours' | 'community'
  quant: string
  engine: string
  sparks: number
  org?: LbOrg | null
}

export interface BenchResultRecord {
  id: string
  build: BenchResultBuild
  /** the full-suite run it came from, null for a single run */
  suiteRunId: string | null
  kind: BenchResultKind
  startedAt: number
  finishedAt: number
  settings: BenchResultSettings
  /** kind-specific: SpeedSuiteResult, GateResult, ... */
  result: Record<string, unknown>
}

// ---------- full suite (Run full suite on a launcher with a library model) ----------

export type SuiteStageId = 'prepare' | 'speed' | 'gates' | 'quality' | 'tool-eval' | 'load' | 'tier2' | 'cleanup'
export type SuiteStageStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped'
export type SuiteStatus = 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted'

export interface SuiteStage {
  id: SuiteStageId
  label: string
  status: SuiteStageStatus
  /** what it is doing now, or how it ended */
  detail: string | null
  /** 0..1 */
  progress: number
  /** nodes it runs on */
  hosts: string[]
  startedAt: number | null
  finishedAt: number | null
  /** expected length from past runs of this stage on builds of the same size (or a measured default) */
  estimateMs: number | null
  /** stored results it produced */
  resultIds: string[]
}

export interface SuiteRunOptions {
  /** stages to run; prepare and cleanup always run */
  stages: SuiteStageId[]
  /** Tier 2 tests to run (all 8 by default) */
  tests: LbTestId[]
  /** Tier 2 --quick: 5 items per test, a wiring check (results go to quick- labels, not the leaderboard) */
  tier2Quick: boolean
  /** the per-request field that switches drafting off, for the exact gate (e.g. "draft"); null = not checked */
  noDraftField: string | null
  /** build on the leaderboard the Tier 2 is paired with */
  referenceId: string | null
}

export interface SuiteReplica {
  launcherId: string
  name: string
  nodeIds: string[]
  /** greedy reply hash (sparkq's check); replicas that differ from the first take no Tier 2 work */
  hash: string | null
  state: 'waiting' | 'starting' | 'ready' | 'dropped' | 'stopped'
  detail: string | null
  /** started by this run (and so stopped by it) */
  startedByRun: boolean
}

export interface SuiteRun {
  id: string
  build: BenchResultBuild
  /** the launcher the run was started on; its model is the build's */
  launcherId: string
  modelKey: string
  replicas: SuiteReplica[]
  options: SuiteRunOptions
  stages: SuiteStage[]
  status: SuiteStatus
  startedAt: number
  finishedAt: number | null
  error: string | null
  /** the Jobs page entry that mirrors this run, when the host keeps jobs */
  jobId: string | null
}

/** A launcher a full suite can run on, with the replicas of its build and why it can't run now. */
export interface SuiteTarget {
  launcherId: string
  name: string
  nodeIds: string[]
  modelKey: string | null
  state: LauncherState
  /** launchers serving the same library model with the same scripts, the target first */
  replicas: { launcherId: string; name: string; nodeIds: string[]; state: LauncherState; idle: boolean }[]
  /** why a suite can't start on it now, null when it can */
  problem: string | null
}

export interface StartSuiteInput {
  launcherId: string
  build: BenchResultBuild
  options?: Partial<SuiteRunOptions>
}

// ---------- showcase ----------

/** Where showcase requests go: straight to the engine, or through the gateway (and its usage records). */
export type ShowcaseRoute = 'engine' | 'gateway'

export interface ShowcaseInput {
  deploymentId: string
  route: ShowcaseRoute
  /** one stream per prompt, 1–32 */
  prompts: string[]
  maxTokens: number
  temperature: number
  thinking: boolean
  /** ask the engine to keep going to maxTokens (min_tokens + ignore_eos; dropped when the engine refuses them) */
  fill: boolean
}

export type ShowcaseStreamStatus = 'pending' | 'streaming' | 'done' | 'error' | 'cancelled'

export interface ShowcaseStream {
  prompt: string
  status: ShowcaseStreamStatus
  content: string
  reasoning: string
  /** generated tokens so far (the engine's count once it ends) */
  tokens: number
  ttftMs: number | null
  /** this stream's decode rate, first token to latest */
  tokPerSec: number
  error: string | null
}

export interface ShowcaseSession {
  id: string
  deploymentId: string
  /** what the model is called where the requests go */
  model: string
  /** the deployment's display name */
  label: string
  route: ShowcaseRoute
  nodeIds: string[]
  maxTokens: number
  temperature: number
  thinking: boolean
  fill: boolean
  status: 'running' | 'done' | 'cancelled' | 'error'
  startedAt: number
  endedAt: number | null
  streams: ShowcaseStream[]
  totalTokens: number
  /** all streams together, over the last half second (0 once ended) */
  tokPerSec: number
  peakTokPerSec: number
  /** all-streams tok/s, one sample per half second since the start */
  rate: number[]
  error: string | null
}

/** What changed since the last frame: appended text, current figures, new rate samples. */
export interface ShowcaseDelta {
  status: ShowcaseSession['status']
  totalTokens: number
  tokPerSec: number
  peakTokPerSec: number
  rate: number[]
  endedAt: number | null
  streams: { i: number; content?: string; reasoning?: string; status: ShowcaseStreamStatus; tokens: number; ttftMs: number | null; tokPerSec: number; error: string | null }[]
}

export interface ShowcaseStreamHandlers {
  onState: (s: ShowcaseSession) => void
  onDelta: (d: ShowcaseDelta) => void
  onEnd: (s: ShowcaseSession) => void
  onDisconnect?: () => void
}
