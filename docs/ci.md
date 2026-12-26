# CI timing audit, December 26, 2026

## Where the time goes

The last 20 merges through [#109](https://github.com/nickytonline/clawcut/pull/109) used **945 minutes of logged runner time** across 133 pull request runs and 467 executed jobs. Median time from first job output to last was **11m15s**. The median sum across overlapping jobs was **47.3 minutes** per PR.

Swift ran on 15 of those heads and finished last on 14. The median gap between the last other check and Swift finishing was **6m00s** across the 15. Twelve of those PRs merged before Swift finished. That gap measures the potential effect of waiting for today's required check. It would overstate historical merge delays.

| Workflow | PRs | Median runner minutes per PR when present | Total minutes |
| --- | ---: | ---: | ---: |
| App checks | 20 | 17.2 | 332.1 |
| Desktop builds | 20 | 12.0 | 241.7 |
| CodeQL Swift | 15 | 10.3 | 154.0 |
| OpenShell integration | 20 | 6.9 | 138.1 |
| CodeQL, other languages | 18 | 3.0 | 53.7 |
| Agent conversation | 20 | 0.7 | 15.2 |
| MCP helper | 20 | 0.5 | 10.1 |

### Swift

The 15 runs all used CodeQL 2.27.7 on macOS 26 arm64. The traced compiler took **8m50s median**, 86.7% of total Swift time. Finalization took 22 seconds median. The query and reporting portion up to post-job cleanup took 25 seconds median. The [#105 log](https://github.com/nickytonline/clawcut/actions/runs/52003270855/job/160788283456) shows 381,684 extracted syntax tree nodes and zero unresolved nodes for a 36-line entry point importing CoreImage, Foundation and Metal.

The traced step includes CodeQL's compiler work on imported declarations. [Upstream investigation](https://github.com/github/codeql/issues/22771) describes how importing SDK declarations can expand that work. The logs do not profile individual extractor functions. They explicitly report no Swift TRAP cache support. [Overlay analysis](https://docs.github.com/en/code-security/how-tos/find-and-fix-code-vulnerabilities/scan-from-the-command-line/incremental-analysis) excludes traced builds. [Swift analysis](https://docs.github.com/en/code-security/reference/code-scanning/codeql/build-options-for-compiled-languages#building-swift) requires macOS and a build.

Local compiler experiment on macOS arm64, Apple Swift 6.4.2, median seconds over three runs per variant, without CodeQL. Each cold or prewarm trial used a fresh `-module-cache-path`. Warm runs rebuilt the source against the same cache. Prewarming ran `swiftc -typecheck` on just the three imports before compiling the helper.

| Driver | Cold compile | Warm compile | Prewarm | Compile after prewarm | Combined prewarm and compile |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default | 25.88 | 0.38 | 24.72 | 0.39 | 25.11 |
| `-explicit-module-build` | 25.19 | 0.61 | 24.17 | 0.62 | 24.98 |

A warm cache helps the compiler. Prewarming alone moved nearly all the cost to another step. These measurements cannot establish a speedup under tracing. There is no cross-run binary module cache.

### Reuse only the extraction

- Keep [the Swift job](../.github/workflows/codeql-swift.yml), category `/language:swift`, and analysis on every PR, including forks. [#55](https://github.com/nickytonline/clawcut/pull/55) replaced autobuild. [#78](https://github.com/nickytonline/clawcut/pull/78) explains why skipping a PR scan breaks comparison with main. The former SwiftPM manifest declared no dependencies and had no remaining build caller. [Setup](../setup) still builds the Metal helper directly.
- A push touching the Swift build inputs, the weekly schedule or a dispatch on main does a full traced build. After analysis the workflow publishes a [database bundle](https://docs.github.com/en/code-security/reference/code-scanning/codeql/codeql-cli-manual/database-bundle) without previous query results, logs or generated queries. It expires after 14 days.
- For an unchanged PR to main, compile the helper on the runner and look up the latest successful main producer from this repository and workflow. The [helper](../.github/scripts/swift_codeql.py) checks the source list, merge diff, build inputs, toolchain, SDK, workspace, CodeQL version, artifact digest and archived source. A missing or incompatible bundle takes the traced path. New Swift sources fail the coverage guard until the build includes them.
- The [pinned action](https://github.com/github/codeql-action/blob/536ab0cf61cdc964bbc218ac93b5274e7c297b2c/src/analyze.ts) recognizes finalized databases. The workflow keeps the query configuration from this PR's initialization, runs fresh queries and waits for the usual upload. Analysis failures fail the check. This integration depends on the action's database layout. PRs changing the workflow or reuse logic also unbundle their fresh database and run queries against it to test compatibility.

**Estimate.** On the 13 PRs after #78 with unchanged Swift inputs, the traced step plus finalization took a median 10m08s. The other jobs finished in 5m29s median from the first log line. A hit could remove most of those ten runner minutes and move completion near that other-job time. Deduct the native compile, download and unpack costs. Measure hits and misses separately after the first successful main upload. A version change can cause misses until the next main run.

### Other jobs

The 213 standalone `npm ci` steps totaled 59.3 minutes, excluding installs inside desktop setup. The [shared action](../.github/actions/npm-downloads/action.yml) restores npm downloads by OS, architecture and exact lockfile. One app job per OS populates them on pushes to main. Every job keeps its own clean installation, lifecycle settings, and checks. Compare the combined restore and install time to the 15.1-second standalone median. App PR checkouts keep the merge commit and both parents for changed-file checks. Pushes retain history for multi-commit comparisons.

The longest non-Swift job by median duration was the Windows app shard excluding editor MCP at 4m10s. The Windows MCP shard took 3m01s. Keep the exclusive named-pipe isolation, repeat builds, native smoke tests, full OS matrices, sandbox suites and checksummed artifacts. Adding runners for another shard would duplicate setup. Measure after the download cache is warm before adding that cost.

## Measurements

The sample uses the final head of each merged PR, ordered by merge time. The GitHub CLI could not resolve the API host during this audit. The GitHub connector supplied workflow runs, latest-attempt jobs and timestamped logs. The merge order also matches local first-parent history. Excludes superseded heads, older attempts, main pushes and workflows absent from the PR run list. A dash means no Swift workflow in those runs.

Runner minutes sum first-to-last log spans, without billing multipliers, rounding per job or time outside the logs. Wall time spans the earliest and latest job output, including gaps. Swift gap measures how long Swift continued after everything else finished, floored at zero. Times are minutes and seconds. On #105 the reported job duration of 12m07s includes time outside the 11m56s of log output. The compiler step ran from 20:21:02.852 to 20:31:17.568 UTC. On #78 the Windows Whisper job first logged about 75 minutes after the first job.

| PR | Runner min | Wall | Swift | Traced swiftc | Swift gap |
| --- | ---: | ---: | ---: | ---: | ---: |
| [#109](https://github.com/nickytonline/clawcut/pull/109) | 59.1 | 14:14 | [12:23](https://github.com/nickytonline/clawcut/actions/runs/52005094117) | 10:58 | 8:45 |
| [#105](https://github.com/nickytonline/clawcut/pull/105) | 59.8 | 12:11 | [11:56](https://github.com/nickytonline/clawcut/actions/runs/52003270855) | 10:15 | 6:12 |
| [#108](https://github.com/nickytonline/clawcut/pull/108) | 43.4 | 9:09 | [8:25](https://github.com/nickytonline/clawcut/actions/runs/52002211701) | 7:12 | 4:45 |
| [#104](https://github.com/nickytonline/clawcut/pull/104) | 52.1 | 12:03 | [12:00](https://github.com/nickytonline/clawcut/actions/runs/51985014155) | 10:29 | 8:21 |
| [#98](https://github.com/nickytonline/clawcut/pull/98) | 45.1 | 9:45 | [8:59](https://github.com/nickytonline/clawcut/actions/runs/51967494066) | 7:45 | 5:18 |
| [#97](https://github.com/nickytonline/clawcut/pull/97) | 55.2 | 11:05 | [11:05](https://github.com/nickytonline/clawcut/actions/runs/51966391436) | 9:44 | 6:30 |
| [#95](https://github.com/nickytonline/clawcut/pull/95) | 53.5 | 10:00 | [9:59](https://github.com/nickytonline/clawcut/actions/runs/51962073099) | 8:50 | 4:28 |
| [#92](https://github.com/nickytonline/clawcut/pull/92) | 47.0 | 9:59 | [9:19](https://github.com/nickytonline/clawcut/actions/runs/51954470172) | 8:03 | 5:11 |
| [#86](https://github.com/nickytonline/clawcut/pull/86) | 52.8 | 11:33 | [11:31](https://github.com/nickytonline/clawcut/actions/runs/51898875474) | 9:51 | 6:00 |
| [#87](https://github.com/nickytonline/clawcut/pull/87) | 49.2 | 11:45 | [11:45](https://github.com/nickytonline/clawcut/actions/runs/51896807696) | 10:05 | 5:46 |
| [#85](https://github.com/nickytonline/clawcut/pull/85) | 49.7 | 11:25 | [11:21](https://github.com/nickytonline/clawcut/actions/runs/51895983770) | 9:58 | 4:19 |
| [#90](https://github.com/nickytonline/clawcut/pull/90) | 44.4 | 11:46 | [7:36](https://github.com/nickytonline/clawcut/actions/runs/51895340768) | 6:39 | 6:29 |
| [#89](https://github.com/nickytonline/clawcut/pull/89) | 55.1 | 12:47 | [10:18](https://github.com/nickytonline/clawcut/actions/runs/51894619446) | 8:32 | 7:04 |
| [#78](https://github.com/nickytonline/clawcut/pull/78) | 47.5 | 77:42 | [7:17](https://github.com/nickytonline/clawcut/actions/runs/51847789572) | 6:22 | 0:00 |
| [#77](https://github.com/nickytonline/clawcut/pull/77) | 40.4 | 4:07 | — | — | — |
| [#76](https://github.com/nickytonline/clawcut/pull/76) | 39.8 | 5:58 | — | — | — |
| [#26](https://github.com/nickytonline/clawcut/pull/26) | 36.5 | 4:03 | — | — | — |
| [#55](https://github.com/nickytonline/clawcut/pull/55) | 44.1 | 12:36 | [10:06](https://github.com/nickytonline/clawcut/actions/runs/51820662630) | 8:50 | 6:50 |
| [#50](https://github.com/nickytonline/clawcut/pull/50) | 37.2 | 9:36 | — | — | — |
| [#60](https://github.com/nickytonline/clawcut/pull/60) | 33.2 | 9:54 | — | — | — |

To inspect a final head with GitHub CLI, run these commands at the repository root. Repeat for each returned run ID. The jobs endpoint includes step timestamps and GitHub's full job duration.

```sh
gh pr list --state merged --search 'sort:updated-desc' --limit 100 \
  --json number,mergedAt,headRefOid --jq 'sort_by(.mergedAt) | reverse | .[:20][]'
head_sha=$(gh pr view 105 --json headRefOid --jq .headRefOid)
gh api "repos/{owner}/{repo}/actions/runs?event=pull_request&head_sha=$head_sha&per_page=100" \
  --jq '.workflow_runs[] | [.id, .name, .run_attempt]'
gh api 'repos/{owner}/{repo}/actions/runs/52003270855/jobs?filter=latest&per_page=100' \
  --jq '.jobs[] | {id, name, started_at, completed_at, steps}'
gh api repos/{owner}/{repo}/actions/jobs/160788283456/logs
```
