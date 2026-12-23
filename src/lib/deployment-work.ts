import type { BenchRun, DeploymentWork, ShowcaseSession, SuiteRun } from '../api/types.ts'
import { BENCH_KIND_LABEL } from './bench.ts'

export interface WorkOn {
  deploymentId: string
  work: DeploymentWork
}

/** SparkMan's own benches, showcases and full suites going on now, by the deployment they run on. */
export function ownWork(runs: { suites?: readonly SuiteRun[]; benches?: readonly BenchRun[]; showcases?: readonly ShowcaseSession[] }): WorkOn[] {
  const on = (deploymentId: string, kind: DeploymentWork['kind'], r: { id: string; startedAt: number }, name: string, jobId: string | null = null): WorkOn => ({
    deploymentId, work: { kind, id: r.id, name, startedAt: r.startedAt, progress: null, jobId },
  })
  const running = <T extends { status: string }>(list: readonly T[] = []) => list.filter((r) => r.status === 'running')
  return [
    // a suite works on every copy it has at once
    ...running(runs.suites).flatMap((r) => r.replicas.filter((x) => x.state !== 'dropped' && x.state !== 'stopped').map((x) => on(x.launcherId, 'suite', r, `Full suite: ${r.build.name}`, r.jobId))),
    ...running(runs.benches).map((r) => on(r.deploymentId, 'bench', r, `Quick bench: ${BENCH_KIND_LABEL[r.kind]}`)),
    ...running(runs.showcases).map((r) => on(r.deploymentId, 'showcase', r, `Showcase: ${r.streams.length} prompts at once`)),
  ]
}
