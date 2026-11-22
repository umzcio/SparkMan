# Notes for AI agents working on this fleet

- **Installing or serving a model**: follow `docs/playbooks/model-install.md` step by step, with its checks.
- **Testing or benchmarking a model** (only with the operator's go): `docs/playbooks/model-eval.md`.
- **Long jobs** (engine builds, bench runs, quality suites, anything over a few minutes): start them on the SparkMan
  host with `pnpm -s job run --name "<what>" -- <command>` (e.g. `-- ssh <node> '<cmd>'`) so the operator can watch
  them live on the Jobs page; `pnpm -s job list` / `pnpm -s job tail <id>` to check on them.
- **This site's specifics** (hosts, models library, node groups, fabric addresses, recipe folders, where credentials
  live, hardware quirks): `/etc/sparkman/site-notes.md` on the SparkMan host. Read it first. It is deliberately not
  in this repository; never copy hostnames, addresses or personal details into the repo.
- **Ground rules**: ask before installing system packages, using sudo beyond a playbook's prerequisites, rebooting,
  or stopping a model or container you didn't start. Never delete model weights or other data. Don't run test suites
  or benchmarks unless asked; type-checking and building are fine. Never print secrets.
- **Versions and the changelog**: every change an operator can see gets a line under `Unreleased` in `CHANGELOG.md`, in the same commit as the change. A release moves those lines under a new version heading and date, bumps `version` in `package.json` to match, and is tagged `v<version>`. No hostnames, addresses or personal details in the changelog either.
- **SparkMan itself**: `pnpm -s typecheck` and `pnpm -s build` after a change; restart the `sparkman` service only —
  `sparkman-gateway` carries clients' in-flight requests.
