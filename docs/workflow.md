# Epic workflow

An epic runs tasks sequentially, with human approval before implementation and after verification. See the [configuration example](../pi/epic.config.example.json) and [command definitions](../pi/extensions/epic/commands.ts) for the available settings and commands.

```mermaid
flowchart TD
    Start["1. Start epic"] --> Classify["2. Classify request"]
    Classify --> Scout["3. Scout repository"]
    Scout --> Plan["4. Draft plan"]
    Plan -->|More context needed; bounded loop| Scout
    Plan --> PlanReview["5. Human plan review"]
    PlanReview -->|Revise findings| PlanRevision["Revise plan"]
    PlanRevision --> PlanReview
    PlanReview -->|Approve and hash plan| Tasks["6. Decompose into tasks"]
    Tasks --> Preflight["7. Git preflight and plan checkpoint"]
    Preflight --> Prereqs{"Dependencies ready?"}
    Prereqs -->|No| Setup["Human approves prerequisite commands; runtime applies them"]
    Setup --> TaskReview
    Prereqs -->|Yes| TaskReview

    Classify -->|Error| EarlyRecovery["Pause with recovery diagnostics; /epic-approve-recovery"]
    Scout -->|Error| EarlyRecovery
    Plan -->|Error| EarlyRecovery
    PlanRevision -->|Error| EarlyRecovery
    PlanReview -->|Approval error| EarlyRecovery
    Tasks -->|Error| EarlyRecovery
    Preflight -->|Error| EarlyRecovery
    Setup -->|Preparation error| EarlyRecovery
    EarlyRecovery -->|Retry failed classification| Classify
    EarlyRecovery -->|Retry failed scouting| Scout
    EarlyRecovery -->|Retry failed planning| Plan
    EarlyRecovery -->|Retry failed plan revision| PlanRevision
    EarlyRecovery -->|Retry failed plan approval| PlanReview
    EarlyRecovery -->|Retry failed decomposition| Tasks
    EarlyRecovery -->|Retry failed prerequisite discovery or preflight| Preflight
    EarlyRecovery -->|Retry failed prerequisite preparation| Setup

    subgraph TaskLoop["Repeat for each task"]
        TaskReview["8. Human task review"] -->|Revise findings| TaskRevision["Revise task artifact"]
        TaskRevision --> TaskReview
        TaskReview -->|Approve| Scenarios["9. Plan acceptance scenarios"]
        Scenarios -->|Planning fails| PlanningPause["Pause with diagnostics"]
        PlanningPause -->|Explicit resume| Scenarios
        Scenarios -->|Valid plan persisted| Implement["10. Implement task"]
        Implement --> Checks["11a. Run required fast checks"]
        Checks -->|Pass| FullChecks["11b. Run required full checks"]
        Checks -->|Fail or error| Repairable
        FullChecks -->|Pass| Smoke["12. Browser smoke when required"]
        FullChecks -->|Fail or error| Repairable
        Smoke --> Verify["13. Initial verification: check all acceptance criteria"]
        Verify -->|More planned scenarios to check| Verify
        Verify -->|All planned scenarios processed; results may pass, fail or lack evidence| Review["14. Independent code review"]
        Verify -->|Deadline or interruption; retain incomplete work| Human
        Review --> Reconcile["Update review findings: keep open, resolve or merge duplicates by ID"]
        Reconcile --> Schedule["Update unresolved work queue from criterion evidence, required checks and open findings"]
        Schedule --> Queue
        Reconcile -->|Invalid review; preserve queued work| Human
        Repairable{"Actionable failures and item allowance?"}
        Repairable -->|Yes| Repair["Repair implementation"]
        Repair --> TargetChecks["Required checks and applicable smoke"]
        TargetChecks --> TargetVerify["Verify repaired criterion or finding"]
        TargetVerify --> Reconcile
        Queue{"Unresolved criteria, checks or findings eligible for work?"}
        Queue -->|Next observed failure, including likely failure| Repairable
        Queue -->|Next criterion with missing or inconclusive evidence; one verification-only attempt| GapCheck["Check that criterion's planned obligations; defer persistent gaps"]
        GapCheck --> Reconcile
        Queue -->|No eligible items; final pass pending| TaskFinal["Full task verification: all criteria and semantic review"]
        TaskFinal -->|Completed; clear pending final pass| Reconcile
        Queue -->|No eligible items; no final pass pending| Human
        Repairable -->|Item allowance exhausted| Exhausted["Defer unresolved item; continue other work"]
        Exhausted --> Queue
        Repairable -->|No actionable failure, deadline, or infrastructure blocker| Human["15. Human reviews immutable report"]
        Human -->|Manual failures or findings requiring fixes; grant repair and 15 minutes| Repair
        Human -->|Explicit resume with remaining allowance| Queue
        Human -->|Unfinished workflow; Continue adds 15 minutes with existing attempt limits| Queue
        Human -->|Review findings with reasons| Findings["Request fix, dismiss false positive, or accept noncritical finding"]
        Findings --> Human
        Human -->|Approve with checklist passed, findings resolved and required final pass finished| Handoff["16a. Write cumulative project handoff"]
        Handoff --> Checkpoint["16b. Create Git checkpoint"]
    end

    Checkpoint --> More{"More tasks?"}
    Checkpoint -->|Git conflict or changed HEAD| CheckpointRecovery["Pause for recovery approval"]
    Handoff -->|Writer, output, or storage failure| CheckpointRecovery
    CheckpointRecovery -->|Retry; reuse handoff when inputs match| Handoff
    CheckpointRecovery -->|Revalidation required| Checks
    More -->|Yes| TaskReview
    More -->|No| Final["17. Run final verification, including deferred checks"]
    Final -->|Pass| Done["18. Epic completed"]
    Final -->|Fail or error| Recovery["Pause with recovery diagnostics"]
    Recovery -->|/epic-approve-recovery; retry| Final
```

Errors before task execution pause for recovery approval. `/epic-approve-recovery` retries the failed operation. Each repair requires a final full task pass; completing that pass clears the requirement, and any subsequent repair makes it pending again. When no eligible work or final pass remains, human results review begins, including when the initial verification passes without repairs or unresolved items have been deferred.

Step 13 processes the planned scenarios for all acceptance criteria before independent review; a failed criterion does not end that initial pass. Finding reconciliation updates review findings, while queue scheduling separately combines those findings with criterion evidence and required-check results. Passed criteria need no targeted work. Criteria with missing or inconclusive evidence receive a targeted check, and failed criteria enter repair; each iteration then selects the next eligible unresolved item. Human-only obligations remain for human review. A deadline or interruption can stop a pass early and leave verification unfinished for resume.

During repair, the Implementer investigates both the application and the probe. An inconclusive result requires investigation but does not establish a code defect. Before changing application code, the Implementer must identify a concrete defect and explain how it accounts for the observed result. If no defect is established, it reports what it checked and what evidence remains missing without making speculative edits or claiming verification succeeded. Infrastructure explanations still require concrete evidence of a tool or delivery failure.

| Step | Description |
| --- | --- |
| 1. Start epic | `/epic <epic>` creates the run and saves the request in `Epic.md`. |
| 2. Classify request | Assign a complexity label: `complex` if the request contains “migration” (case-insensitive), otherwise `simple` for fewer than 140 characters or `moderate`. |
| 3. Scout repository | Gather read-only evidence about the code, constraints, and available checks. |
| 4. Draft plan | Write the run's `plan.md`; request focused scouting if evidence is missing. |
| 5. Human plan review | Resolve `R:` comments with `/plan-review`; `/plan-revise` forces a revision. `/plan-approve` requests revision when findings remain, otherwise validates and hashes the approved plan. |
| 6. Decompose into tasks | Task Planner turns the approved plan into ordered task artifacts with criteria and check policies. |
| 7. Prepare prerequisites | Require an existing Git worktree and configured identity, ensure diagnostic artifacts are untracked, prepare ignore rules, discover missing dependencies, and create the plan checkpoint. Execute proposed prerequisite commands only after `/epic-approve-prerequisites`. Git preflight failures enter recovery before prerequisite discovery. |
| 8. Human task review | Review the task artifact, refine `R:` findings with `/task-review`, and run `/task-approve` before implementation. Approval with unresolved `R:` findings requests revision instead. Task revisions preserve acceptance criteria. |
| 9. Plan acceptance scenarios | Freeze approved criteria and have an independent Verification Planner submit a complete plan through `submit_acceptance_plan`. The extension validates the shared schema and semantic rules locally; assistant prose cannot submit a plan. Useful suggested browser steps remain allowed. Invalid submissions receive combined schema and independently checkable semantic errors in the same planner session; malformed prerequisites defer dependent checks. Corrections remain in that session, with at most `1 + maxAcceptancePlanRepairs` submissions (default: 5 total, allowing 4 corrections) (including calls rejected by Pi before execution), sharing the configured agent timeout. Exhaustion or missing submission pauses for explicit `/epic-resume`, which starts a fresh session. Invocation, timeout, storage, and persisted-criteria failures pause immediately. Only the parent persists a successfully validated plan before implementation. |
| 10. Implement task | The writable, sandboxed Implementer makes the approved changes. |
| 11. Run required checks | Run task-required fast checks, then full checks. A failed suite blocks later verification stages and triggers repair when actionable and within allowance; otherwise present the human report. Every repair restarts at fast checks, then full checks and applicable browser smoke before targeted verification. A prerequisite failure gates later stages and takes priority in the repair queue. Record deferred checks for final verification. |
| 12. Browser smoke | When `browser-smoke` is required or scenarios need a browser, launch and supervise the Implementer's declared development server and the runtime browser; check readiness and runtime errors. Close both after browser verification. |
| 13. Verify acceptance | Execute planned command and scripted browser scenarios. For `agent_browser` obligations, an independent Verifier explores through a runtime browser bridge and records target-specific observations and an explicit self-check before concluding. The initial full pass collects evidence for every criterion. Repair one failing criterion at a time and recheck all obligations belonging to that criterion; keep other criteria queued. `maxRepairsPerItem` defaults to 3 attempts for each AC, required check, smoke failure, and canonical review finding. All obligations in one AC share that AC’s allowance. Stable item identities preserve usage across full passes, regressions, and resume. Exhausted items remain unresolved and are deferred while eligible items continue. When a required check exhausts its allowance, queued verification-only criteria blocked by that check are also deferred; remaining repairs continue, and the final full pass or an explicit resume rechecks the criteria when prerequisites permit. Missing evidence and inconclusive results receive one targeted verification-only attempt per round. Observed contradictions, including likely failures with uncertain causes, enter the existing repair loop immediately; investigate the application first and require concrete evidence for infrastructure explanations. New browser conclusions from targeted verification receive focused independent evidence review before acceptance; incomplete inspection remains an explicit evidence gap. Confirmed defects and observed behavioral contradictions enter the repair queue; persistent evidence gaps are deferred while other repairs continue. Human-only obligations remain for human review. After all known work is resolved or deferred, run a comprehensive final task pass only if repairs occurred, including previously passed and unresolved criteria. A final pass does not consume repair allowance, still shares the task deadline, and does not start another evidence-only retry loop. |
| 14. Independent code review | Review the implementation and independently inspect raw browser evidence against the Verifier’s claims; Both code and browser-evidence reviews reconcile supplied open findings using stable IDs: keep unresolved findings open with updated feedback, resolve findings using current evidence, supersede duplicate findings with a canonical open finding, or explicitly leave unrelated findings unassessed. Focused reviews must assess their repair target. Only canonical actionable findings become separate repair items; related findings fixed together leave the queue together. Invalid reviews pause verification with their findings preserved; resume verifies an already completed repair without invoking the Implementer again. Repeat the full review during the final task pass. Final-pass regressions start another repair round, followed by another full task pass. Verification runs do not consume repair attempts; each implementer invocation does. |
| 15. Human results review | After queued repairs and final task verification finish, inspect one consolidated immutable report. When failures are present, the dashboard shows Failure Review Steps instead of the manual checklist. Space cycles each step through Unchecked → Pass → Fail → Unchecked. Pass accepts the finding without a fix; Fail requests a fix. Unchecked records no decision and leaves the finding eligible for repair. Returning to Unchecked clears that finding’s decisions on the current report; decisions for other findings and reports remain unchanged. Enter edits an optional observation after choosing Pass or Fail. Decisions remain attached to the current report. Internal verification status, queued-work summaries, evidence-review markers, missing checks, and evidence gaps are retained in the report rather than listed as failures. The checklist contains observed application defects, failed checks, and application smoke failures; it excludes infrastructure-only failures. Pending final verification appears separately with the reason it stopped. Otherwise, record manual checklist results. Persistent evidence gaps do not interrupt other repair work. Exhausted allowance, deadline, cancellation, or blocking infrastructure may produce an incomplete report with the remaining work and pending final verification explicitly recorded. Continue requests fixes for remaining actionable failures, including likely failures, or failed manual steps; no prior human confirmation of their cause is required. Approval requires every failure review step to be Pass, or every manual step to pass when no failures are listed. Recorded failed manual steps still block approval. Incomplete automated evidence can be confirmed manually. Unreviewed likely failures block approval. Required final verification blocks approval regardless of Pass selections. When the deadline interrupts unfinished work, or final verification remains pending without actionable repairs, Continue (+15 minutes) adds fifteen minutes and resumes the normal verification and repair workflow from its persisted schedule. The extension preserves existing repair and infrastructure retry limits; eligible repairs, targeted checks, browser work, reviews, and required final verification continue normally. An explicit extension also permits an interrupted repair to resume, charging a fresh attempt within the existing limit. Findings marked Pass remain excluded from automatic repairs while other work continues. Ordinary resume also runs a pending final pass when dismissed findings prevent further repairs and time remains. Exit hides the dashboard and leaves the task awaiting review. |
| 16a. Write handoff | Validate the task delta and acceptance of the current report. The read-only Handoff Writer merges the previous cumulative handoff with the final task changes, verification evidence, and human observations. Save the new document in the run's `handoffs` folder, including after the final task. Generation, validation, or storage failures pause for recovery approval. |
| 16b. Create checkpoint | Recheck the task delta and report after handoff generation, record accepted task changes and the handoff in Git, then advance to the next task. Git conflicts or unexpected HEAD changes pause for recovery approval; when recovery requires revalidation, rerun verification and human results review before retrying the checkpoint. Application changes during handoff generation require revalidation. |
| 17. Final verification | This epic-wide stage is separate from the final full pass for a repaired task. Run repository-wide checks, including checks deferred by individual tasks; failures require recovery approval. |
| 18. Complete epic | Mark the epic completed after final verification passes. |

## Commands by workflow state

| Workflow state | Command or dashboard action | Purpose |
| --- | --- | --- |
| No active epic | `/epic <epic>` | Start a new epic from the request. |
| Plan review | `/plan-review` | Revise the plan using its `R:` comments. |
| Plan review | `/plan-revise` | Request another plan revision. |
| Plan review | `/plan-approve` | Approve the plan, or request revision if `R:` findings remain. |
| Prerequisite approval | `/epic-approve-prerequisites` | Apply the proposed repository setup commands. |
| Task planning review | `/task-review` | Revise the task using its `R:` findings. |
| Task planning review | `/task-approve` | Approve the task for implementation, or request revision if findings remain. |
| Acceptance planning paused | `/epic-resume` | Retry acceptance planning. |
| Results review | **Failure Review Steps** or **Manual Review Steps** | Cycle flagged behavior through Unchecked, Pass (accept without a fix), or Fail (request a fix); use the manual checklist when no failures are listed. |
| Results review | **Continue** | Request fixes for recorded failures (one additional attempt per repair item and fifteen additional minutes), continue unfinished verification and repairs (+15 minutes, existing attempt limits), or approve a completed review after required final verification finishes. |
| Results review | `/task-approve` | Approve after the displayed checklist is complete and no blocking failures remain. |
| Results review | `/epic-resume` | Resume queued verification with the remaining allowance; a finished queue starts fresh full verification. Interrupted repairs are not repeated without an explicit additional grant. |
| Recovery approval | `/epic-approve-recovery` | Approve the proposed recovery and retry the affected step, including failed handoff generation or checkpointing. |
| Escalated run | `/epic-resume` | Retry task execution after addressing the reported problem. |
| Any persisted run | `/epic-status` | Show the current state and pending action. |
| Any persisted run | `/epic-resume` | Resume the saved run and show the dashboard; behavior depends on the current state. |
| Dashboard visible | `/epic-exit` | Hide the dashboard without changing the run state. |

Source: [epic orchestration](../pi/extensions/epic/machines/epic-machine.ts), [task execution](../pi/extensions/epic/machines/task-execution-machine.ts), [services](../pi/extensions/epic/services.ts), [acceptance planning](../pi/extensions/epic/acceptance-planning.ts), [verification loop](../pi/extensions/epic/verification-runner.ts), [human decisions](../pi/extensions/epic/verification-decisions.ts), [finding decisions](../pi/extensions/epic/failure-review.ts), [approval policy](../pi/extensions/epic/task-review-policy.ts), and [dashboard submission](../pi/extensions/epic/dashboard/manual-review-submission.ts).

## Cumulative project handoffs

Each accepted task produces `handoffs/task-001.md`, `handoffs/task-002.md`, and so on inside its run folder. Each document describes the current project through that task, combining still-relevant earlier facts with the accepted changes. The writer consolidates overlapping information and replaces superseded details rather than appending a changelog. Documents contain Current functionality, Architecture, and Invariants sections, plus useful decisions, caveats, and verification context. The target is approximately 1,000 words; important context is consolidated rather than mechanically truncated.

For tasks after the first, the extension prepends only the immediately preceding cumulative handoff to Implementer, Reviewer, Task Reviewer, Verification Planner, and Verifier prompts, including repairs. The current approved task remains authoritative. Task Markdown is unchanged. The writer receives the preceding handoff as an explicit generation input. Configure its model and timeout with `agents.handoff-writer`; otherwise the standard agent profile and timeout apply.

Handoffs are saved atomically with a runtime metadata comment identifying the task, accepted report, content hash, and generation input fingerprint. Metadata is excluded from agent context. Checkpoint retries reuse a valid document when its inputs match; revalidation that changes the accepted inputs regenerates the current task's document. Earlier completed handoffs are preserved. The existing checkpoint recovery flow handles failures; `/epic-approve-recovery` retries the operation.

Epic schema 13 and machine version 14 are unchanged. Existing runs already beyond task 1 without their required predecessor handoff are incompatible with cumulative handoffs and fail explicitly. Missing handoffs are never silently backfilled, and no compatibility migration is applied.

## Verification persistence

Task verification ledgers use format version 4 to record per-item repair charges and usage, full versus targeted cycles, queue progress, deferred evidence gaps, repair invocation links, and a stable finding registry with immutable reconciliation history. Format-3 and older ledgers are incompatible and are rejected explicitly; no automatic migration is performed. Reviewer-local new-finding references are normalized to runtime-generated IDs before accepted review results are saved. Each accepted review and its registry transition are persisted together; loading replays reconciliation history to validate the registry. Resolved and superseded findings remain audit history, while reports and Failure Review Steps show each canonical open defect individually. Completed repairs are not repeated when resuming their verification. Targeted evidence after code repairs remains provisional until a complete full task pass; reports retain the original provenance of observations and never turn historical passes into fresh evidence. Evidence-only retries can supplement a full pass on unchanged code without an extra full pass, after independently reviewing replacement browser evidence. Problems carry their stage and affected obligations; successful retries supersede only errors from the stages and obligations they actually recheck. Full semantic review, focused evidence reviews, original browser probes, and historical problems retain their provenance. Human review and explicit acceptance policies remain unchanged.

Repair accounting requires epic schema 13 (machine version 14) and ledger format 4. Older persisted states and the obsolete `maxTaskRepairs` configuration are rejected explicitly without migration. Reports show total repairs and usage/limit for every repair item. Grants increase each item’s limit; grouped human-requested repairs have their own durable item. Infrastructure retries and the verification deadline remain task-wide.
