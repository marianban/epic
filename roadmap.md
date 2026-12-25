# Epic verification roadmap

The goal is to reduce time and cost per accepted task while improving the accuracy of acceptance decisions. Start by fixing stale results and routing failures correctly. Then consolidate repairs and reuse evidence when its validity can be demonstrated.

This document proposes changes to the epic extension. It describes the observed workflow separately from the proposed changes. Keep independent review, bounded retries, explicit failures, and a final integration gate.

## Evidence from Task 1

The reference run is `20261225163708-984a4986` in the sibling Arkanoid repository. Task `task-1-project-shell` covered a runnable Vite and Phaser 4.3.0 shell, installation, startup, a placeholder scene, and responsive layout. The observations below cover acceptance planning through the report at 18:36:07 Bratislava time on 25 December 2026.

| Activity | Observed |
|---|---:|
| Verification planner | 3 plans and 1 command correction |
| Plan reviewer | 3 |
| Implementer | 1 initial implementation and 8 repairs |
| Browser verifier | 9 |
| Semantic reviewer | 12 including 1 interrupted review |
| Browser evidence reviewer | 3 |
| Total task agent invocations | 40 |
| Verification cycles | 16 |
| Acceptance planning | 7m 9s |
| Initial implementation | About 48s |
| Implementation through last report | 33m 38s |
| Total from acceptance planning | 40m 47s |

The final semantic reviewer accepted **4/4 criteria**. The aggregate report accepted **3/4** and requested manual confirmation. Only the installation record check, `AC2:O2`, remained inconclusive. Six of eight repairs concerned canvas sizing.

### What repeated and why

The first plan review requested explicit install evidence, startup error detection, exact backing canvas dimensions, and viewport containment. The second added module entry loading and page-relative centering. The third accepted the plan. The file requirement introduced during planning later became the sole outstanding check.

| Cycle | Action and result | Why another cycle ran |
|---|---|---|
| 1 | Initial build and install succeeded. Browser smoke found a missing favicon. At 900×500 the canvas center was x=487.5 instead of 450. The original and corrected install-record checks both failed to open the missing file. | Smoke and layout entered the queue. The missing record did not. |
| 2 | Added an inline favicon and passed smoke. | Layout still needed verification. |
| 3 | Browser and evidence reviewer confirmed a distorted 900×640 canvas at 900×500. | Overflow and vertical misalignment required repair. |
| 4 | Removed CSS maximum dimensions. The canvas remained 960×640. | Removing the distortion left overflow unresolved. |
| 5 | Constrained the parent to 3:2 and forced canvas width and height in CSS. Focused review accepted it. | Browser evidence was still required. |
| 6 | Browser and evidence review confirmed centered 960×640 and 750×500 layouts. | The queue cleared and triggered full verification. |
| 7 | All browser checks passed. Full review rejected CSS overrides of Phaser Scale.FIT sizing. | The focused review had missed an explicit architectural constraint. |
| 8 | Removed forced canvas dimensions. Focused review passed. | Full verification ran again. |
| 9 | Browser checks passed. Review flagged the missing install record despite successful installation. | A known gap from cycle 1 finally became actionable. |
| 10 | Added only `verification-results.txt`. Review confirmed its contents. | The evidence-only change triggered full browser verification. |
| 11 | Verifier passed after waiting for layout to settle. Reviewer flagged an earlier 960×640 canvas in a 750×500 parent. | The agents evaluated different moments in the resize transition. |
| 12 | A ResizeObserver directly changed canvas styles. | Review identified a risk of stale Phaser bounds and pointer transforms. |
| 13 | Switched to ScaleManager.refresh(). | Review found it did not recalculate parent dimensions in the installed version. |
| 14 | Called getParentBounds() before refresh(). Focused review passed. | Full verification ran again. |
| 15 | All five browser obligations passed. The deadline interrupted semantic review. | A 15-minute extension restarted full verification. |
| 16 | Browser checks passed again. Semantic review accepted all criteria. | The cycle finished, but the stale install check left acceptance at 3/4. |

Local run evidence lives under `../arkanoid/.pi/epics/runs/20261225163708-984a4986/` relative to this repository. Use `events.jsonl` for chronology, `agent-runs/` for submissions, `artifacts/` for command output, and `reviews/` for decisions. The two key reports are

- `reviews/task-1-7885ee91-19e5-4df9-bae7-39c96d08d1c4-acceptance.md` for the deadline interruption.
- `reviews/task-1-7e4213f8-990c-4f03-94e7-395ccac7b6bf-acceptance.json` for the final recorded discrepancy and cycle history.

## Priorities

| Priority | Improvement | Efficiency gain | Accuracy gain | Complexity |
|---|---|---|---|---|
| P0 | Fix persistent inconclusive results | High | Very high | Low |
| P0 | Classify failures and route them correctly | High | Very high | Medium |
| P1 | Consolidate findings and compatible repairs | Very high | High | Medium |
| P1 | Verify changes selectively | Very high | High | High |
| P1 | Preserve diagnosis and repair history | High | Very high | Medium |
| P1 | Define observable acceptance conditions | High | Very high | Medium |
| P1 | Align focused and full reviews | High | High | Medium |
| P2 | Resume interrupted stages | Medium | High | Medium |
| P2 | Detect ineffective repair loops | High | High | Medium |
| P2 | Improve first-pass acceptance planning | Medium | Medium | Low |

## Phase 1 — Correctness and recovery

### Separate command correction from command execution

[priorCorrection](pi/extensions/epic/probe-report.ts#L9) matches earlier corrections by plan version, criterion version, and obligation ID. [Command verification](pi/extensions/epic/verification-command-correction.ts#L119) returns the prior diagnostic immediately when the prior correction has no saved execution. That branch produces an inconclusive result with empty artifacts and skips execution even after the implementation changes.

In the reference run both initial commands raised `ENOENT`. The correction allowance was exhausted. Cycles 7, 9, 11, 15, and 16 retained the inconclusive outcome. From cycle 10 onward the file contained the required line.

```text
fresh install command: npm install; exit status: 0
```

Keep the planner's correction budget separate from execution eligibility. When relevant inputs change, execute the valid saved correction or the original approved check if it remains valid. Preserve the correction budget across interruptions. If no valid check is available, expose the verification defect explicitly. Never present an old diagnostic as a fresh measurement.

**Regression test.** Begin with a missing file, exhaust the correction allowance, create the file in a later candidate, then verify again. Assert a fresh execution and artifact, a passing obligation, and agreement between semantic and aggregate acceptance. Repeat with malformed contents and require a failure. Confirm that neither case grants another planner correction.

### Route failures to the right owner

| Observation | Classification | Response |
|---|---|---|
| Required deliverable missing or incorrect | Deliverable failure | Queue an implementer repair. |
| Canvas exceeds defined bounds | Application defect | Supply measurements to the implementer. |
| Invalid generated assertion | Verification defect | Request a bounded planner correction. |
| Probe runs before declared readiness | Timing issue | Have the verifier apply the approved readiness condition. |
| Browser process crashes | Infrastructure failure | Runner performs bounded recovery and preserves diagnostics. |
| Requirement has multiple interpretations | Specification ambiguity | Planner resolves from task context or requests a decision. |
| Raw observations contradict the verdict | Evidence conflict | Reviewer reconciles observations against the contract. |
| Deadline interrupts work | Interrupted execution | Orchestrator checkpoints completed stages. |

Generated checks should return a normal failed assertion for expected negative conditions such as a missing required file. Surface unexpected errors, including access failures, separately. Prefer structured command evidence when it establishes the required command, result, and execution context. Require a separate file when the task or repository calls for one. Do not silently relax an approved requirement.

### Resume interrupted verification

Checkpoint completed checks, browser evidence, review, and aggregation separately. On continuation, validate candidate identity, environment, plan, and evidence. Resume the first unfinished stage and rerun any invalidated prerequisites. In cycle 15 this would have allowed semantic review to resume without repeating an unchanged browser session.

**Exit criteria.** Tests cover missing and malformed evidence, invalid checks, exhausted correction budgets, interrupted review, and changed inputs during a pause. Reports distinguish fresh, reused, skipped, and interrupted work and explain any disagreement between reviewer and aggregate verdicts.

## Phase 2 — Reduce avoidable repair cycles

### Plan once and consolidate findings

Review the initial acceptance plan for coverage, feasibility, evidence sources, runtime errors, module loading, dimensions, viewport bounds, centering, timing, and relevant architectural constraints. During revisions, reconcile previous blockers and explain newly discovered gaps.

Collect independent checks before scheduling repairs. Continue unaffected checks when a prerequisite fails elsewhere. Deduplicate findings by cause and requirement, retaining all evidence. Group compatible fixes in one implementer invocation. Separate high-risk changes, conflicting dependencies, and issues that need independent diagnosis.

For Task 1, the first repair package could have included the favicon, narrow layout, and missing installation record, with explicit constraints to preserve Phaser sizing ownership, 960×640 logical resolution, and pointer transforms. Verify each finding independently even when repaired together.

### Define what a browser pass means

Agree on readiness and measurement conditions before implementation. For the reference task, distinguish backing dimensions from rendered dimensions, parent centering from page centering, and settled layout from resize transitions. Specify the viewport sizes, tolerances, stabilization condition, observation window, and whether temporary overflow is prohibited. Check pointer mapping when coordinate transforms change.

Preserve immediate and stabilized measurements when relevant. A delayed pass must retain earlier contradictory evidence. Reviewers should identify the approved condition that the observation violates. Classify additional concerns as regressions, material correctness defects, plan gaps, or suggestions. Resolve ambiguity explicitly before requesting repeated repairs.

### Preserve diagnosis across invocations

Maintain a stable finding ID with the requirement, observed versus expected behavior, evidence references, constraints, suspected cause, prior changes and outcomes, rejected approaches, and next investigation. Supply the relevant history to each implementer and reviewer.

For the canvas defect, record that removing maximum dimensions left overflow, forced CSS violated Phaser ownership, and direct canvas mutation risked stale pointer transforms. Inspect the installed ScaleManager implementation before attempting another framework-specific fix.

| Attempt | Proposed response |
|---|---|
| First | Perform a focused repair with explicit success conditions. |
| Second | Explain why the prior change failed and identify new evidence. |
| Third | Investigate root cause using installed source, runtime measurements, and contracts. |
| Fourth or later | Seek independent diagnosis or escalate when progress stalls. Continue within budget when new evidence materially changes the diagnosis. |

Track repeated finding IDs, unchanged failed observations, rejected solutions, contradictory verdicts, candidate changes, and remaining budget. A repeated inconclusive result without execution calls for verification recovery. Repeated verifier and reviewer disagreement calls for contract reconciliation. Multiple cycles without progress should produce a structured diagnosis instead of another identical assignment.

### Align reviewer responsibilities

| Stage | Responsibility |
|---|---|
| Plan review | Establish complete, feasible, unambiguous coverage. |
| Initial review | Assess correctness, architecture, dependency contracts, and collected evidence together. |
| Repair review | Check the cause, relevant original constraints, and regressions introduced by the diff. |
| Final review | Confirm integration, outstanding findings, evidence validity, and acceptance consistency. |

Give reviewers the approved task, prior decisions, open and resolved findings, failed repairs, current diff since the last reviewed candidate, and relevant raw evidence. Reopening a finding requires changed inputs or new evidence. Always allow material defects and explain whether they were introduced or previously missed.

Use one independent reviewer for code and browser evidence when the scopes overlap. Retain specialist review for uncertainty, conflicts, or elevated risk.

**Exit criteria.** Exercise a multi-finding first pass, a visually correct fix that violates an architectural constraint, a repeated rejected fix, and transient versus settled layout. Confirm that evidence survives handoffs and that genuine regressions can reopen findings.

## Phase 3 — Change-aware verification

[Verification scheduling](pi/extensions/epic/verification-schedule.ts#L137) returns to `final_full` when the targeted queue empties and final verification is required. Retain the final gate while allowing it to combine fresh measurements with demonstrably valid existing evidence.

| Obligation | Relevant inputs |
|---|---|
| Exact Phaser version | Package manifest and lockfile |
| Fresh installation | Dependency manifests, package manager, environment, clean starting state |
| Installation record | Required record and associated execution evidence |
| Module startup | Entry HTML, main module, imports, dependencies |
| Canvas dimensions | Game configuration and Phaser version |
| Responsive layout | CSS, parent HTML, game configuration, Phaser version, browser and viewport |
| Placeholder rendering | Scene, assets, configuration, runtime |
| Production build | Application source, configuration, dependencies, toolchain |

Record obligation and plan versions, relevant input fingerprints, candidate revision, environment, command or probe version, result, and artifact references. Trace reuse back to the original execution. Invalidate affected evidence on input changes, missing artifacts, incompatible environments, or revised expectations. Use full verification when impact is uncertain.

| Example change | Suggested verification |
|---|---|
| Only the installation record | Recheck the record and its consistency with the installation evidence. |
| Only the favicon | Browser smoke and startup. |
| CSS | Layout, rendering, browser smoke, and affected build checks. |
| Phaser configuration | Startup, layout, rendering, and affected integration checks. |
| Dependency version | All affected dependency, build, and runtime checks. |
| Unknown impact | Full verification. |

Run independent checks concurrently only when they cannot interfere with shared files, dependency installation, ports, or browser state. Keep final acceptance blocked when required evidence is unresolved.

**Exit criteria.** Test dependency invalidation, environment and probe changes, missing artifacts, and unknown impact. Compare selective decisions with clean full runs before enabling reuse broadly. Investigate every discrepancy, especially a selective pass paired with a full-run failure.

## Proposed workflow

```mermaid
flowchart TD
    A[Task and acceptance plan] --> B[Plan review and consolidation]
    B --> C[Implementation]
    C --> D[Collect independent checks and browser evidence]
    D --> E[Independent comprehensive review]
    E --> F[Classify and consolidate findings]
    F -->|Application defects| G[Compatible repairs]
    F -->|Verification defects| H[Correct checks]
    F -->|Infrastructure failures| I[Bounded recovery]
    F -->|Ambiguity or conflict| J[Reconcile contract and evidence]
    G --> K[Determine affected obligations]
    H --> K
    I --> K
    J --> K
    K --> L[Incremental verification and focused review]
    L -->|New actionable findings| F
    L -->|Repeated failure| M[Root cause investigation]
    M --> F
    L -->|Resolved| N[Final integration gate]
    F -->|No outstanding findings| N
    N -->|All required evidence valid| O[Accept task]
    N -->|Missing or contradictory evidence| F
```

## Phase 4 — Measure effectiveness

The following targets are estimates for tasks comparable to this run. They are hypotheses to validate across multiple tasks, including genuine regressions, broken checks, and interruptions. They are not hard limits on review or repair.

| Metric | Reference run | Initial target |
|---|---:|---:|
| Acceptance plan attempts | 3 | 1–2 |
| Implementer invocations | 9 | 3–5 |
| Browser verifier invocations | 9 | 3–5 |
| Reviewer invocations excluding plan review | 15 | 4–7 |
| Verification cycles | 16 | 4–7 |
| Total task agent invocations | 40 | 12–21 |
| Duration from acceptance planning | About 41 min | 12–22 min |
| Manual confirmations due to stale evidence | 1 | 0 |

Track time and cost per accepted task, agent invocations, first-pass acceptance, repairs per finding, reopened findings, infrastructure failures, evidence reuse, post-acceptance defects, and workflow-induced manual confirmations. Compare similar task types and report median and tail latency. Treat increased missed defects or incorrect acceptance as grounds to revisit an optimization.

Implement phases 1 and 2 first. Measure each change independently before introducing broader evidence reuse. When implementation changes workflow decisions, commands, reviews, or recovery, update the corresponding descriptions and diagrams in `docs/workflow.md` in the same change.
