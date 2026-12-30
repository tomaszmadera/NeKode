# Local verification resource limits

Status: Not delivered
Path: `docs/features/local-verification/spec.md`.

## Goal

Keep NeKode responsive while developers and agents verify NeKode on the same Windows account. Limit the load of one test run and prevent overlapping full checks across sessions. A run may take longer. The worker count alone cannot guarantee a particular CPU percentage or UI latency.

The scope covers local Windows runs in this repository and its linked Git worktrees. Leave CI scheduling, Linux and WSL processes, other repositories, Docker, the shared agent harness and Windows account settings unchanged. Preserve the [CI check set](../ci-pipeline/spec.md).

## Invariants and contracts

1. Apply a maximum of six concurrent Vitest workers per invocation across the node and renderer projects combined. Cover full, filtered and watch runs using the [project configuration](../../../vitest.config.ts). Respect a lower requested limit and the capacity available on smaller machines. Validate the effective limit after environment and command-line overrides. Report conflicting higher overrides and clamp or reject them before workers start.
2. Run Vitest and its workers at Windows priority class BelowNormal for the supported package test and watch commands, including the test step in full verification. Apply the priority before expensive work starts. Keep the parent shell, agent, Electron processes and unrelated Node processes at their existing priorities. Require no elevated privileges.
3. Give [pnpm run verify](../../../package.json) and [node scripts/verify.mjs verify](../../../scripts/verify.mjs) one shared queue per Windows user and canonical Git common directory. Resolve path aliases and linked worktrees to the same identity. Acquire exclusive ownership before the first check and release it after the last child exits. Nested steps reuse ownership without queuing again.
4. Start waiting requests in arrival order. Announce waiting, position, start and completion in the invoking terminal. Each request runs once in its original worktree against its files at start time. Never reuse another request's result. Standalone filtered tests and watch sessions stay outside the full queue. Their worker limits apply independently, so simultaneous standalone runs can exceed six workers in total.
5. Preserve the ordered checks, first-failure behavior and exit codes of the [package scripts](../../../package.json). Preserve [test argument forwarding](../../../scripts/test.mjs), including filters with and without the package manager separator. Keep output streaming and cancellation available throughout. Store only minimal user-local coordination metadata. Exclude command arguments, environment contents and terminal output.

## Failure and edge behavior

- Cancelling a waiter removes only that request. Cancelling the owner stops its own verification descendants before handing over. Return a nonzero result for cancellation and preserve the original failure when a check fails.
- Recover automatically after a crash once the previous run's descendants have exited. Use process identity and lifetime evidence. A reused PID or a long-running check alone cannot justify releasing ownership. Never terminate unrelated processes.
- If exclusive ownership or safe recovery cannot be established, fail visibly before starting another run. Identify the blocked operation and give a recovery action. If Windows refuses the priority change, warn once and continue with the worker limit and queue intact.

## Verification sources

Keep regression tests for the following observable behavior. Use isolated fixtures for concurrent and failing runs.

| Scenario | Evidence required for acceptance |
|---|---|
| Mixed node and renderer tests, watch rerun, smaller capacity, lower and higher overrides | Record simultaneous active worker identities. Peak concurrency stays within the applicable limit. Verify counts against the fixture manifest, including both filter variants. |
| Local Windows test launch | Sample actual process priority classes for the runner, workers, parent and UI. Simulate a denied priority change and verify the warning and remaining safeguards. |
| Three full requests across both entry points and two linked worktrees | Compare start and end events. Full checks never overlap, run in order and report their own worktree and result. An independent repository proceeds concurrently. |
| Failed check, cancelled waiter, cancelled owner, forced owner exit and stale metadata | Verify exit status, absence of orphan work, safe recovery and progress of the next valid request. Exercise PID reuse and unavailable coordination storage. |
| Compatibility | Compare expanded steps with the package scripts and run the existing runner and verification tests. Confirm CI executes the same checks without entering the local queue. |

For Windows acceptance, run one full verification while switching tabs and typing in a NeKode terminal. Repeat with a second full request queued. Record peak workers, available memory, CPU, elapsed time and the longest observed input delay. Compare with idle interaction on the same machine. Treat an unresponsive window or input stalled for a second or more as a failed responsiveness check and investigate before declaring delivery. Do not reproduce an unrestricted stress run on a working desktop.
