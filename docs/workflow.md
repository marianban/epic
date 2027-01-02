# Epic workflow

An epic runs one task at a time. You approve the overall plan, review each task before implementation, and accept its results before the extension creates a Git checkpoint.

| What you want to do | Command or dashboard action |
| --- | --- |
| Start a run in the current project | `/epic <epic>` with a description of the work |
| Check the active run and its next action | `/epic-status` |
| Revise or approve a plan or task | Edit the Markdown file, save it, then select **Continue** |
| Accept results, request fixes or extend verification | [4. Review the results](#4-review-the-results) and check the **Continue** label |
| Retry a paused operation or reopen the dashboard | [Check the recovery instructions](#resume-a-run) before using `/epic-resume` |

**Check the proposed Git commit before resuming.** If the dashboard proposes a new HEAD, `/epic-resume` accepts that specific commit.

## Workflow overview

The overview groups the workflow into five phases. In the detailed diagrams, a box with double vertical edges points to the numbered section that explains that step.

[1. Start and review the plan](#1-start-and-review-the-plan) · [2. Review each task](#2-review-each-task) · [3. Verify and repair](#3-verify-and-repair) · [3.1 Process repair queue](#31-process-repair-queue) · [4. Review the results](#4-review-the-results) · [5. Checkpoint and finish](#5-checkpoint-and-finish)

```mermaid
flowchart TD
    subgraph Planning["1. Start and review the plan"]
        Start["Start epic and scout repository"] --> Plan["Review plan and request revisions as needed"]
        Plan -->|Approve| Tasks["Create tasks and checkpoint the plan"]
    end

    subgraph TaskReview["2. Review each task"]
        Task["Review current task and request revisions as needed"]
        Task -->|Approve| Implement["Plan acceptance scenarios, then implement"]
    end

    subgraph Verification["3. Verify and repair"]
        Checks["Run required checks and collect evidence"] -->|Prerequisites pass| Independent["Review independently"]
        Independent --> Queue[["3.1 Process repair queue"]]
        Checks -->|Prerequisite fails| Queue
    end

    subgraph ResultsReview["4. Review the results"]
        Results{"Any listed failures?"} -->|Yes| Failures["Failure Review Steps"]
        Results -->|No| Manual["Manual Review Steps"]
        Failures -->|All pass and verification complete| Manual
    end

    subgraph Completion["5. Checkpoint and finish"]
        Save["Write handoff and checkpoint task"] -->|Last task| Final["Run epic-wide checks"]
        Final -->|Pass| Done["Epic complete"]
    end

    Tasks --> Task
    Implement --> Checks
    Queue --> Results
    Failures -->|Request fixes or add time| Queue
    Manual -->|Request fixes or add time| Queue
    Manual -->|All pass, approve task| Save
    Save -->|More tasks| Task
```

### Required agent submissions

The Scout, Planner, Plan Reviewer, Task Planner, Verification Planner, Verification Plan Reviewer, Implementer and Reviewer finish by calling a required `submit_*` tool. If one stops normally with empty output or prose before the tool accepts a result, Pi sends **one reminder per invocation** naming the required tool. The agent continues in the same session with its existing context and deadline. The run log records an `epic-submission-reminder` entry.

The reminder consumes no submission or repair attempt. The next submission still counts and must pass validation. A second omission follows the role’s existing failure or retry rules. Cancellation, provider errors, output limits and exhausted submissions skip the reminder. The Task Reviewer and Handoff Writer return text, and the browser Verifier records individual conclusions, so these roles keep their own completion checks.

## 1. Start and review the plan

Run `/epic <epic>` from the project root with no active epic. Use an existing Git worktree with a configured Git identity. Project settings live in `.pi/epic.config.json`. See the [configuration example](../pi/epic.config.example.json) and [optional package skills](#package-skills).

When loading configuration, the extension checks shell syntax in `checks.fast`, `checks.full`, `checks.final`, `checks.focusedTests` and `checks.fallow`. Correct the reported field or array entry before retrying.

```mermaid
flowchart TD
    Config{"Configured shell commands parse?"} -->|No| Fix["Correct the reported configuration field and retry"]
    Config -->|Yes| Start
    Start["Prepare skills and save Epic.md"] --> Scout["Scout the repository and submit_scout_report"]
    Scout --> Draft["Planner calls submit_plan"]
    Draft -->|More evidence needed within limit| Scout
    Draft -->|Ready| Render["Render plan.md"]
    Render --> Review{"Review plan"}
    Review -->|Continue with R: instructions| Revise["Plan Reviewer calls submit_plan"]
    Revise --> Render
    Review -->|Continue without revisions| Approve["Validate and hash the approved plan"]
    Approve --> Tasks["Task Planner calls submit_task_plan"]
    Tasks --> Validate{"Task plan valid?"}
    Validate -->|No, attempts remain| Correct["Resubmit in the same session"]
    Correct --> Validate
    Validate -->|No attempts left| Pause["Pause for recovery"]
    Validate -->|Yes| Git["Run Git preflight and checkpoint the plan and tasks"]
    Git -->|First task| Task[["2. Review each task"]]
```

The extension prepares configured skills, then saves the request as `Epic.md` under `.pi/epics/runs/<epic-id>/`. All artifact paths below are relative to that run folder. The Scout inspects the repository without changing it. The Scout submits evidence through `submit_scout_report`. The Planner calls `submit_plan` with a ready plan or focused questions while Scout rounds remain (`maxScoutRounds` defaults to 3). The extension renders ready plans as editable `plan.md`. This file remains the source for approval and task planning.

The Plan Reviewer also uses `submit_plan` and must supply a complete revision. Validation errors go back to the same agent for up to two corrections. These corrections do not consume Scout rounds. Only successful tool calls establish structured results. Update project-local prompts in `.pi/agents/` that still request assistant JSON or Markdown for these roles. The runtime appends the required tool instruction to local prompts.

Within a submission session, validation feedback flags an exact repeat of an earlier rejected call or fields that still have the same invalid values as the previous attempt. The agent gets the earlier attempt number and affected paths. Field examples show concrete corrections where possible. Templates require the agent’s own assessment and evidence. On a repeat with corrections left, the tool can also show a small, locally validated example of the complete submission. The agent must still submit the correction. Each rejected call counts once against the existing allowance.

**To request a revision**, put an `R:` instruction on its own line or after the text it concerns. For example, add `R: Explain how to verify the empty state.` Save the file and select **Continue**. Review the revision and repeat as needed.

**To approve**, select **Continue** with no remaining `R:` instructions. The extension validates and hashes the plan. The Task Planner creates ordered tasks with acceptance criteria and check policies. It submits the entire manifest through `submit_task_plan`. The extension records each rejection and returns validation errors within the same invocation and timeout. The shared agent timeout (`agentTimeoutMs`) defaults to 15 minutes. Plan approval and task decomposition share that time limit. With the default `maxTaskPlanRepairs` of 2, the planner can submit three times. Exhaustion pauses for recovery without saving invalid tasks.

Git preflight checks the worktree and identity, ensures diagnostic artifacts are untracked and updates managed `.gitignore` rules. The extension records the approved plan and tasks in a tagged Git checkpoint.

## 2. Review each task

Open the current task file, starting with `tasks/task-001.md`. Use the same `R:` and **Continue** process as for the plan. Task revisions preserve the acceptance criteria. Once you approve, the extension freezes those criteria.

```mermaid
flowchart TD
    Review{"Review current task"} -->|Request revisions| Revise["Revise the task and preserve its criteria"]
    Revise --> Review
    Review -->|Approve| Freeze["Freeze acceptance criteria"]
    Freeze --> Plan["Plan scenarios for every criterion"]
    Plan -->|Optional| Check["Compile with validate_verification_checks and fix errors"]
    Check --> Edit
    Plan --> Edit["Add, replace or remove one check"]
    Edit -->|Invalid edit or more checks| Edit
    Edit --> Submit["Call submit_acceptance_plan with {}"]
    Submit --> Validate{"Local validation passes?"}
    Validate -->|No, attempts remain| Correct["Correct the reported errors"]
    Correct --> Edit
    Validate -->|No attempts left| Pause["Pause for recovery"]
    Plan -->|Normal stop without submission| Remind["Remind once in the same session"]
    Remind -->|Calls tool| Submit
    Remind -->|Still no call| Retry{"Automatic retries left?"}
    Retry -->|Yes| Fresh["Start a fresh session with a submission reminder"]
    Fresh --> Plan
    Retry -->|No| Pause
    Pause -->|/epic-resume| Reset["Reset retry and repair limits"]
    Reset --> Plan
    Validate -->|Yes| Mode{"Rejected candidate saved for these criteria?"}
    Mode -->|No| FullReview["Review all obligations"]
    Mode -->|Yes| FocusedReview["Review changes and reconcile prior blockers"]
    FullReview --> Inspect{"Verification Plan Reviewer approves the checks?"}
    FocusedReview --> Inspect
    Inspect -->|Defects and attempts remain| ReviseChecks["Return plan and findings to a fresh Verification Planner session"]
    ReviseChecks --> Edit
    Inspect -->|Review failed or no attempts left| Pause
    Inspect -->|Approved| Save["Save the plan with the approved expectations unchanged"]
    Save --> Implement["Implement the task in the sandbox"]
    Implement --> Verify[["3. Verify and repair"]]
```

The Verification Planner builds a draft with one obligation for each independently decidable assertion. Call `add_obligation` with an approved `criterionId`, `method`, `expected` and the fields for that method. The tool returns the assigned ID. Use `replace_obligation` with that ID and the replacement fields. The criterion stays fixed. Use `remove_obligation` with the ID to drop a check. The extension validates each edit before applying it. Failed edits leave the draft intact and spend no submission attempts.

For a general `agent_browser` check, supply `target`, `setup`, `cases` as input descriptions, `procedure` and `evidence` as named measurements. The extension builds the specification and assigns case IDs. Write the pass rule in `expected`. Use `viewportBounds` alone for explicit containment checks with approved measurement settings. Keep automated steps for scripted assertions.

Call `submit_acceptance_plan` alone with `{}`. The extension supplies frozen criteria and versions and checks complete coverage. The parent replays successful edits independently and verifies the submitted plan. Semantic review challenges what the checks prove against approved requirements. It may identify false positives or false negatives without prescribing a representation or adding acceptance conditions.

For example, if the task requires centering within two CSS pixels after two stable frames, measure the rendered canvas center relative to the actual viewport. Cite both bounds samples, viewport size and computed offset for each requested resize. Centering alone implies no transient overflow restriction.

The extension validates the schema, criterion coverage and supported command and browser syntax locally. The planner can correct these errors in the same session.

The read-only Verification Plan Reviewer inspects each locally valid candidate against the approved task, relevant source and available dependency contracts. It challenges the proposed measurements with a broken implementation that could pass, such as a canvas centered in a shifted parent. It flags invented requirements, including a separate installation receipt when structured command evidence suffices. If approved context leaves a product decision unresolved, the planner records the alternatives in a `human_only` obligation. This review happens before implementation, without running the proposed checks. For dependency installation, the reviewer checks that the plan inspects the resulting installation and lockfile. The Implementer runs the installation command.

- **Initial review.** The Verification Plan Reviewer inspects every obligation and submits all material blockers together through `submit_acceptance_plan_review`. Each finding identifies an obligation, problem, evidence and required correction. The extension replaces response-local IDs such as `new:1` with stable finding IDs such as `F1.1`.
- **Revision review.** A fresh Verification Planner receives the rejected candidate and review. The reviewer compares the new candidate with that same history. Required inspection covers added or changed checks, prior open finding targets and remaining checks for criteria that lost an obligation. Unaffected decisions stand unless a change affects them or concrete evidence reveals a missed material defect.
- **Reconciliation.** Every previously open ID needs current evidence and an explicit open or resolved disposition. Open findings keep their IDs and updated feedback. New and reopened findings require justification on revisions. Reopened defects reuse their resolved IDs. Approval requires no outstanding blockers. Invalid submissions receive tool validation feedback.
- **History.** Each `acceptance_plan_reviewed` event records the scope, verdict, findings and reconciliation. The revision starts at 1 for each criterion version and counts reviewed candidates only. After each rejection the task ledger saves the latest reviewed candidate, open findings and resolved findings. Local validation failures and empty retries leave this history unchanged. After a local rejection or a session without submission, the ledger saves the last valid edits and diagnostics separately. Repeat detection compares the drafts submitted with `{}`. If the planner edits a rejected draft and stops before resubmitting, recovery lists the remaining coverage gaps or asks for submission when coverage is complete. This check spends no submission attempts. A malformed rejected payload is excluded from the next draft. The next completed review or a criteria change clears that draft. Resume continues the revision with the same finding IDs. Approval clears the pending review and saves the approved plan for reuse. Revising the criteria starts a new review.
- Final submission attempts and semantic revisions share `1 + maxAcceptancePlanRepairs` planner submissions per batch, including final calls Pi rejects before execution. The default allows **4 repairs** (**5 total submissions**). Review and planning use their agent timeouts and leave the verification budget untouched.
- If the planner still finishes without calling `submit_acceptance_plan` after the [same-session reminder](#required-agent-submissions), the extension can start a fresh session with the same frozen criteria and any pending review feedback. By default, `maxAcceptancePlanRetries` allows **2 retries** for empty sessions across the batch. Setting it to `0` disables these retries. Empty sessions consume no submission repairs.
- Planning pauses when the retry limit is reached or a session ends with rejected submissions and no valid plan. Invocation, timeout, tool protocol, storage and saved-criteria errors also pause planning immediately. Check the diagnostics and use `/epic-resume` to reset both allowances and retry with the approved criteria.

The planner defines the expected behavior and the evidence needed to judge it. The plan reviewer checks whether that judgment is feasible without asking the planner to invent tolerances, thresholds or other requirements. For `agent_browser`, the verifier chooses probes against the implementation and accounts for measurement uncertainty while preserving the approved pass rule. If the available evidence supports no judgment, the verifier reports the gap as inconclusive.

For browser obligations the planner and plan reviewer establish readiness, evidence sources, measurement conditions and relevant architecture before implementation. Distinguish backing and rendered dimensions, parent and page centering, and check pointer mapping after coordinate changes. For viewport containment, `agent_browser` supports `viewportBounds` with viewport sizes, readiness, stabilization, an observation window in milliseconds, pixel tolerance and an explicit temporary overflow rule. The verifier cites immediate and settled `overflowPx` observations from the same resize. The runtime checks the actual viewport dimensions at each measurement. A later pass must retain earlier measurements. Forbidden transient overflow blocks a pass even when the settled layout fits.

The extension saves the validated plan before the sandboxed Implementer makes changes. For both initial work and repairs, the Implementer finishes by calling `submit_implementation` with a summary and the checks run. Browser-smoke tasks also require a development server launch specification. The tool reports validation errors in the same session. Only a successful, locally validated submission completes this step.

## 3. Verify and repair

The initial pass builds the [repair queue](#31-process-repair-queue). Independent checks continue after failures. A missing suite result, timeout or unavailable executable pauses review after independent evidence collection.

```mermaid
flowchart TD
    Start{"Interrupted pass?"} -->|No| Fast
    Start -->|Yes| Validate{"Candidate, environment, plan and evidence still valid?"}
    Validate -->|No| Fast
    Validate -->|Yes| Resume["Resume the first unfinished stage"]
    Resume -->|Checks complete| Browser
    Resume -->|Browser and scripted checks complete| Source
    Resume -->|Evidence validated| Review
    Resume -->|Review complete| Aggregate
    Resume -->|Only fast checks complete| Full
    Fast["Run fast checks"] --> Full["Run full checks"]
    Full --> Browser{"Browser required?"}
    Browser -->|Yes| Ready["Record readiness, smoke results and errors"]
    Browser -->|No| Evidence["Collect independent evidence"]
    Ready --> Evidence
    Evidence --> RetryBrowser{"Missing or invalid browser conclusions and retry available?"}
    RetryBrowser -->|Yes| RetryScope["Revalidate inputs and artifacts, then retry unresolved obligations"]
    RetryScope --> Combined["Validate combined evidence"]
    RetryBrowser -->|No| Source["Review selected source questions in one read-only invocation when due"]
    Combined --> Source
    Source --> Complete{"Required suites executed?"}
    Complete -->|No| Results
    Complete -->|Yes| Review["Inspect implementation, change scope and each planned case against raw evidence"]
    Review --> Aggregate["Aggregate independent verdicts and evidence"]
    Aggregate --> Queue[["3.1 Process repair queue"]]
    Queue --> Results[["4. Review the results"]]
```

1. **Run required checks.** Fast checks run before full checks. A failed check remains blocking for acceptance while other checks run. Deferred checks run at the end of the epic.
2. **Check browser readiness.** When `browser-smoke` or a browser scenario requires it, the extension starts the declared development server and browser, checks readiness and runtime errors, then closes both after browser verification.
3. **Collect acceptance evidence.** The initial pass covers all planned criteria even if one fails. It collects [project changes](#project-changes) and runs typed checks, scripted browser scenarios and independent browser probes. The Reviewer then answers [source questions](#source-review) separately. Human-only obligations wait for your review.
4. **Review independently.** The Reviewer inspects the implementation and compares browser conclusions with raw evidence. The Reviewer calls `submit_review` for semantic review or `submit_browser_evidence_review` for structured cases and replacement browser evidence. Each structured case cites current probe and measurement or image IDs for its evidence keys. Independent inspection checks the actual operations, inputs, readiness, target, units and calculations. A disputed or uninspected case goes back to verification. A supported failing case enters implementation repair even when another case is blocked. The report lists each case with its expected rule, observed values, citations, inspection and gaps after recovery as well. Each invocation exposes only its own submission tool and allows two corrections. The reviewer can report incomplete inspection and limitations. The extension combines open findings, required checks and criterion results into a work queue.

### 3.1 Process repair queue

This diagram expands **Process repair queue** in the [workflow overview](#workflow-overview) and [3. Verify and repair](#3-verify-and-repair). When no eligible work remains and no full task pass is pending, you [review the results](#4-review-the-results).

```mermaid
flowchart TD
    Queue{"Next eligible item?"}
    Queue -->|Failure on an older revision| Recheck["Recheck the criterion on current code"]
    Queue -->|Retryable evidence gap| Recheck
    Recheck --> Update["Update evidence, findings and queue"]
    Queue -->|Current failure or open defect| Repair["Repair a reviewed group or a single item"]
    Repair --> Checks["Repeat required checks and applicable smoke"]
    Checks --> Target["Verify each item independently and review new evidence"]
    Target -->|Disputed command still fails and correction available| Correct["Planner corrects the command and the extension reruns it"]
    Correct --> Update
    Target -->|Other results| Update
    Update --> Queue
    Queue -->|None| Pending{"Full task pass pending?"}
    Pending -->|Yes| Full["Recheck remaining steps and repeat full review"]
    Full --> Update
    Pending -->|No| Results[["4. Review the results"]]
```

- **Grouping** uses the independent Reviewer’s `repairGroups` for compatible first attempts on the reviewed candidate. Include the IDs, rationale and constraints. The extension keeps retries, dismissed items and exhausted items out of groups. Separate conflicting changes, risky work and uncertain diagnoses. For a group, one Reviewer checks the code and browser evidence together, including original architectural constraints and regressions. Each item retains its own result. If a member is dismissed during an interruption, Continue splits the group and rechecks eligibility before assigning further work.
- **Repeated failures** carry prior changes, expected and actual results, evidence references and remaining attempts. The second attempt must explain the failure and identify new evidence. The third investigates source, contracts and runtime behavior. Unchanged failures after three attempts go to human review for independent diagnosis. Repeated disagreements require reconciliation against the approved conditions.
- **Current failures** include observed contradictions even when the cause is uncertain. Failed prerequisites take priority. The Implementer investigates the application and the probe, identifies a concrete defect before editing code and supplies evidence for any infrastructure diagnosis.
- **Suspected faulty commands** can be reported through `submit_implementation` during a criterion repair. Set `suspectedFaultyProbe` to an object with the failed command’s `obligationId` and nonempty `evidence` describing the faulty assertion, independent check and observed result. The tool offers only eligible IDs. If the command still fails on recheck, the Verification Planner receives the evidence and original expectation before another application repair is considered. The investigation counts as one repair. The report alone cannot pass the criterion.
- **Earlier failures** need fresh evidence after another repair. The extension rechecks every obligation for that criterion before charging a repair. A pass removes the item. A fresh contradiction supplies new repair feedback.
- **Missing or inconclusive evidence** gets one targeted check per round when eligible. Persistent gaps go to human review. An exhausted [command correction](#acceptance-commands) cannot trigger another planner invocation. Later verification passes can still measure the result. New browser conclusions require independent evidence review. When a targeted review also covers code, the Reviewer submits both assessments through `submit_browser_evidence_review`. Missing inspections and limitations require manual confirmation.
- **Review findings** keep stable IDs. Reviewers can update, resolve or merge duplicates and leave unrelated findings unassessed. A focused review must assess all its targets. Reopen a resolved ID only with changed inputs or new evidence in `reopenEvidence`. Only distinct open defects get repair items. Invalid reviews pause verification and preserve open findings.

Each repair makes a **full task pass** mandatory. Once eligible work runs out, that pass repeats required checks, automated acceptance steps and independent review. It skips individual acceptance steps marked **Pass** in failure review on the same task revision and plan. The report credits those steps as human passes. Other steps under the same criterion still run. A new repair, plan change or explicit revalidation requires fresh evidence. Completing it clears the requirement. A regression can trigger another repair and full pass. The final pass does not start another round of evidence-only retries. A task with no repairs can go straight from initial verification to results review.

### Limits and interruptions

| [Setting](../pi/extensions/epic/configuration.ts) | Default | Scope |
| --- | --- | --- |
| `maxRepairsPerItem` | 3 | Each criterion, required check, smoke failure or distinct review finding |
| `maxTaskInfrastructureRetries` | 1 | Entire task |
| `taskVerificationTimeoutMs` | 1,800,000 (30 minutes) | Entire task, including the final task pass |

One grouped invocation uses one attempt per included item. Verification alone costs no repair attempts. All obligations for a criterion share its allowance. Usage survives regressions, full passes and resume. Grouped human repair requests have their own tracked item.

Exhausted items remain unresolved while other eligible work continues. Independent criteria still receive their own results. A deadline, cancellation or infrastructure problem can send an incomplete report to human review.

The extension checkpoints passed check suites, smoke, scripted checks, browser observations, validated evidence, independent reviews and aggregation. Continue validates the task, plan, candidate files, runtime settings and artifact digests before reusing completed stages of the interrupted pass. Changed inputs or missing evidence start a fresh pass. A browser crash uses the shared infrastructure allowance to reopen the scope. The ledger retains diagnostics and charged attempts. Reports show fresh, reused, skipped and interrupted stages and explain differences between reviewer assessments and measured criterion results. A positive review alone cannot satisfy a missing obligation.

### Project changes

Agents use the read-only `inspect_project_changes` tool with no arguments to list application changes. It returns the Git HEAD and individual create, modify and delete entries, including staged, unstaged and untracked files. During a task it compares against the task baseline, including changes already committed since that baseline. Before a task it reports the working tree against HEAD. Both views exclude `.pi/`. Agents can still read patches and run `git diff --check`.

The Verification Planner may call `set_file_hints` to replace the plan’s optional file predictions. Each category is optional. List each safe repository-relative file path once.

```json
{
  "changed": ["src/counter.js"],
  "unchanged": ["src/layout.js"],
  "new": ["tests/counter.test.js"]
}
```

The Implementer uses these predictions to find relevant files. The Verifier and Reviewer follow the actual implementation beyond the hints. Differences from `fileHints` or `files.expectedChanges` never affect acceptance or trigger repairs by themselves.

For an approved change-set criterion, use `method: "project_changes"` without extra fields. The extension assigns `changeCheck: "scope"`. The extension saves the observed Git changes with the evidence and rejects Git listing commands in acceptance plans. The Reviewer examines the full diff, including repairs, for relevance and explicit user restrictions. A targeted scope check also runs semantic review. Missing, ambiguous or pending assessments for the exact criterion ID leave the result inconclusive.

Saved verification plans with `changed`, `unchanged` or `only` path checks are incompatible. The extension rejects those checks without converting them into hints.

### Source review

Use a separate obligation for each relationship that must hold in the implementation. A nearby mention of scene width can coexist with a hardcoded ball position. Ask the reviewer to follow the data to its use.

```json
{"id":"task-2:AC4:O1","criterionId":"task-2:AC4","method":"source_review","expected":"Both initial positions derive from active scene dimensions.","question":"Trace the Scale Manager dimensions to the initial paddle and ball positions through any helpers.","pathHints":["src/GameScene.js"]}
```

Hints can name future files. The Reviewer inspects actual files and unchanged helpers beyond those paths. Use a separate browser obligation for visible behavior and Node for deterministic facts. Reuse configured build, lint and test checks.

After prerequisites pass, one read-only Reviewer invocation handles all selected source questions without previous conclusions. It calls `submit_source_review` with exactly one result per obligation. Passes trace the relationship and failures identify a contradiction. Both cite file paths and inclusive line ranges. The runtime validates paths, symlink targets and line bounds and binds content digests to the candidate revision in one immutable artifact. The reviewer judges the reasoning. Inconclusive results explain the missing evidence. Invalid or interrupted submissions and provider failures use the infrastructure retry and evidence-gap paths. Contradictions enter criterion repair. Targeted checks and the final pass inspect the relevant sources again. Semantic review considers this evidence and reports independent defects.

### Acceptance commands

For `static` supply one `execution`. For `automated` choose either one execution or browser steps. Use `validate_verification_checks` with up to 64 unique `{id, execution}` entries in `checks`. The tool and submission validator compile Node bodies or parse shell syntax without execution. Only submissions count against the submission allowance.

```json
{"id":"task-1:AC2:O1","criterionId":"task-1:AC2","method":"static","expected":"Installed Phaser is exactly 4.3.0.","execution":{"kind":"node","source":"const pkg = JSON.parse(fs.readFileSync('node_modules/phaser/package.json','utf8')); return {passed:pkg.version === '4.3.0', observation:'Installed Phaser '+pkg.version}"}}
```

Node receives an async function body on stdin in a separate sandbox process. Its working directory is the repository root. The parameters are `fs` from `node:fs` and `path` from `node:path`. Use `await` and dynamic `import()` for built-ins. Static imports and `require` are unavailable. Return exactly a boolean `passed` and nonblank string `observation` in one object. Throw if measurement fails. To reproduce, pipe the saved source to the runner command listed in the artifact from the repository root.

Inside the sandbox, descriptor 3 carries the result through the wrapper's stdout. Both ordinary log streams go to stderr. The parent caps the result at `maxOutputBytes` and requires a single valid result and successful process exit. This isolates logs but cannot make arbitrary JavaScript trustworthy. Exceptions, early exits, timeouts and malformed or oversized results cannot establish an application failure or a pass.

Use `{"kind":"shell","command":"…","commandProtocol":"verdict-v1"}` for pipelines and other shell features.

Agents with shell validation enabled can use `validate_shell_command` to parse a single `command` or up to 64 `commands` with unique IDs. For example, `{"commands":[{"id":"AC1:O1","command":"npm run build"}]}` returns a result for that ID. The tool spends no submission or repair attempts.

The extension runs `/bin/sh -n` on every submitted acceptance command and correction, even when the agent skips the tool. A syntax error identifies the command field and rejects the edit before submission. The parser reads the command without running it. It cannot confirm executable availability, assertion behavior or the syntax of embedded programs.

The planner writes each obligation’s `expected` as a plain-language observable result independent of the command. During submission, the extension compiles simple, literal, quoted `node -e` and `node --eval` scripts without executing them. It returns regex syntax errors for correction in the same session. Dynamic patterns, other languages and valid expressions that match unintended text still need runtime verification.

Generated shell checks require `commandProtocol` set to `verdict-v1`. After evaluating the assertion, the command writes exactly one JSON object with two fields to stdout. The observation must describe what it measured.

| Result | Exit code | Example stdout |
| --- | --- | --- |
| Pass | 0 | `{"outcome":"pass","observation":"Found all 3 expected rows"}` |
| Fail | 10 | `{"outcome":"fail","observation":"Found 2 of 3 expected rows"}` |

Diagnostics go to stderr. Execution errors produce no verdict. Missing, truncated, malformed or contradictory output leaves the assertion inconclusive. The command artifact retains the exit code and bounded, redacted output. Required check suites and browser probes use separate rules.

Execution errors and disputed failures share the same limit. The Verification Planner gets **one correction per obligation for the same criterion and plan versions** within the task deadline. The extension records the attempt before invoking the planner, preserves the original plan and blocks repository writes during the corrected check. Only the Node source or shell command may change. The execution kind, IDs, method, protocol and expectation stay fixed.

The extension saves a validated replacement before execution. Later passes execute it again. If no replacement is available or it cannot produce a verdict, the original approved check can run again unless disputed. A disputed check without a usable replacement remains an explicit verification defect. The report retains earlier diagnostics separately. Correction uses no implementation repair attempts.

Generated checks report missing required files and malformed deliverables as failed assertions for the Implementer. Unexpected access errors remain measurement failures. The planner uses structured command evidence when it establishes the command, working directory and result, and requires a separate record file when the task or repository calls for one. Ambiguous requirements need a decision if approved context cannot resolve them. The verifier applies declared readiness conditions before measuring. The reviewer reconciles conflicting observations against the approved requirement.

### Browser evidence

The evidence reviewer receives the exact approved obligation and case ID pairs. It records inspected obligations separately and submits `caseInspections: []` when no structured cases exist. Probe IDs identify executions and cannot substitute for case IDs.

Each Verifier probe has up to 15 seconds for page readiness and for each individual action, subject to the remaining task deadline. A timed-out action ends the probe and records an error. If the Verifier disconnects, the bridge cancels the active probe and waits for cleanup before allowing another probe. A disconnected probe cannot supply new evidence.

When a Verifier invocation ends with missing or invalid conclusions, the extension uses the task’s shared infrastructure retry allowance and remaining time. It validates each conclusion, including those submitted before an agent error. Valid passes, failures, likely failures and inconclusive results keep their original invocation IDs and artifacts. A later probe for the same obligation revokes its earlier conclusion until the Verifier concludes again.

Within the same cycle, the retry prompt and browser tools cover only unresolved obligations. A browser crash invalidates the interrupted invocation. Changed verification inputs before the retry require a fresh browser batch. If inputs change while collecting replacement evidence, the extension rejects the combination. It checks the combined results against the complete browser plan before independent review. This retry leaves the later repair, gap review and final verification steps unchanged.

On `browser_verify`, the Verifier can name measurements on `observe` and `playwright` steps. A declaration such as `"measurement":{"caseId":"desktop","target":"panel","targetIdentity":"#panel","keys":["width","height"]}` binds the returned object's properties to approved evidence keys. A single key can also bind a scalar. Omit `caseId` for obligations without a specification. The tool reports missing keys, ambiguous mappings and collection problems across the current invocation for this obligation. Coverage alone cannot establish a pass.

`browser_verify` returns a short `probeId` and an `id` for each observation and image. Use these references verbatim for the same obligation within this Verifier invocation. Use `probeId` for frame extraction and observation or image IDs for explicit findings. The runtime resolves these references to the full IDs stored in the review record. The tools reject raw UUIDs and references from earlier invocations.

By default the Verifier submits its judgment and self-check through `browser_conclude`. This tool accepts no manual citations. The runtime cites all named samples, including repeated measurements of the same subject in one probe. An overall pass applies to every case. Other structured outcomes require a judgment per case, including gaps or suspected failures when applicable. Images, unnamed observations, or a key shared by different targets or probes require `browser_conclude_explicit`. The Verifier supplies a basis, a distinguishing target and one finding per sample. Each finding gives a short observation or image `ref`, a `key` and an observed `value`. A finding can specify a different target and list the `caseIds` it supports. Use each reference and key once per target. The measured `property` defaults to the key. For timed samples with different approved keys such as `initialX` and `finalX`, set `property` to `x` on both findings. The runtime infers a sole case or the case of a named measurement. When sharing evidence across cases the Verifier lists all supported cases, including the original case of a named measurement. An empty `caseIds` list keeps a contextual observation in the review record without satisfying any case. The runtime resolves each reference within the obligation and invocation, derives its probe and builds the observations and case citations. A pass still requires every planned key for each case. Both paths produce the same review record and require the Verifier’s self-check. The runtime checks the approved specification, conclusion, probe records and cited image content again at acceptance. Checkpoint recovery validates those artifacts and retains the case inspections with their original verification attempt.

On success, both conclusion tools return `accepted: true`, `obligationId` and `outcome`. For unknown references, the first issue of each kind lists the available probe or evidence IDs. Correct all occurrences of each invalid reference before resubmitting. If a new invocation needs evidence for an unresolved obligation, run a fresh probe.

When either conclusion tool rejects a judgment, it returns `accepted: false` and an `issues` list. Each issue includes a code, a field path and a message. The Verifier addresses all reported issues together, collecting fresh measurements where needed. A rejected judgment creates no conclusion artifact and leaves any previously accepted conclusion unchanged.

The Verifier receives the approved `expected` text unchanged and chooses selectors and Playwright operations against the running application. For each case it identifies the evidence and records the target identity, actual inputs, measured values, units, coordinate frame and calculation. For numeric layout checks the Verifier samples consecutive frames in the page when required and uses measured values without optional video frames. It challenges its conclusion in a self-check. The independent Reviewer checks the original rule against the probe steps and raw observations, including whether the probe used rendered CSS bounds or backing dimensions. Missing measurements are inconclusive. Use the existing targeted evidence retry and send persistent gaps to human review.

The extension checks Playwright step syntax during plan submission and again before opening a probe page. A syntax error identifies the step for correction in the same session. Each probe that runs records a WebM. If Playwright's bundled FFmpeg is missing, run `npx playwright-core install ffmpeg` from the extension checkout.

`browser_verify` returns the duration in milliseconds, dimensions and approximate action timings. `browser_video_frames` takes a probe ID and up to 12 distinct millisecond offsets per call. It saves timestamped PNGs alongside the probe without replaying it and returns only the requested frames with their evidence IDs and offsets from recording start. The report links to the video and identifies extracted and cited frames.

## 4. Review the results

Read the current report, including any pending final task pass and why it stopped. The report is immutable. Your decisions and observations attach to that report.

```mermaid
flowchart TD
    Read["Read the current report"] --> Interrupted{"Reviewer interrupted?"}
    Interrupted -->|Yes| Time
    Interrupted -->|No| Report{"Any listed failures?"}
    Report -->|Yes| Failures["Failure Review Steps"]
    Report -->|No| Manual["Manual Review Steps"]
    Failures -->|All pass and final pass pending| Time
    Failures -->|All pass and verification complete| Continue["Continue to manual review"]
    Continue --> Manual
    Failures -->|Request fixes| Queue[["3.1 Process repair queue"]]
    Manual -->|Record a failure and request fixes| Queue
    Manual -->|All marked Pass| Pending{"Full task pass pending?"}
    Pending -->|No| Approve["Approve task"]
    Pending -->|Yes| Time["Add 15 minutes"]
    Read -->|More time offered and selected| Time
    Time -->|Resume verification| Queue
    Queue -->|New report| Read
    Approve --> Save[["5. Checkpoint and finish"]]
```

1. **Failure Review Steps** appear only for observed application defects, failed checks and application smoke failures. Infrastructure issues, missing evidence and queue status stay in the report. Request fixes or mark every finding **Pass**. If final verification is pending, choose **Continue (+15 minutes)** to finish the remaining checks. Otherwise choose **Continue to manual review**. This saves your decisions and closes failure review for this report.
2. **Manual Review Steps** are required for every task. If there are no listed failures, start here. Confirm each step and mark it **Pass** before choosing **Continue (approve task)**. If a step fails, record an observation and request fixes. In the observation editor, Enter saves and Esc cancels, preserving the previous status. Tab moves from the checklist to Continue, then to Review history.

Press **Space** to cycle through **Unchecked → Pass → Fail → Unchecked**. On a failure, **Pass** accepts it without a fix, **Fail** requests a fix and **Unchecked** leaves it eligible for repair. Returning to **Unchecked** clears only that finding's decision on this report. Press **Enter** after choosing Pass or Fail to edit an optional observation.

### What Continue does

The dashboard selects the action based on the current report and your decisions.

| Button | Effect |
| --- | --- |
| **Resume verification (+15 minutes)** | A browser evidence or semantic review stopped before completion. Resume within existing repair limits. The checkpoint defers checklists until review finishes and preserves earlier findings in the report. |
| **Continue (request fixes)** | Requests repairs for remaining actionable failures, including likely failures, or failed manual steps. Adds one attempt per repair item and 15 minutes. |
| **Continue (+15 minutes)** | Resumes unfinished work with existing repair and infrastructure limits. Appears when time runs out with work pending and no failed manual steps, or when a final task pass is pending without actionable repairs. |
| **Continue (complete failure review)** or **Continue (complete manual review)** | Finish the indicated checklist to proceed. |
| **Continue to manual review** | Opens the mandatory manual checklist after all listed failures pass. The task remains unapproved. |
| **Continue (approve task)** | Accepts the current report and starts the handoff and checkpoint. |

A pending full task pass blocks approval. If you request fixes during manual review, findings already marked **Pass** stay out of automatic repairs. A new report starts a fresh review with its own findings and manual checklist.

## 5. Checkpoint and finish

```mermaid
flowchart TD
    Validate["Validate changes and the accepted report"] --> Write["Write the cumulative handoff"]
    Write --> Check{"Changes and report still valid?"}
    Check -->|Application changed| Verify[["3. Verify and repair"]]
    Verify --> Results[["4. Review the results"]]
    Results -->|Task approved again| Validate
    Check -->|Yes| Save["Checkpoint task and handoff in Git"]
    Save -->|More tasks| Task[["2. Review each task"]]
    Save -->|Last task| Final["Run epic-wide checks including deferred checks"]
    Final -->|Fail| Pause["Pause and report the failure"]
    Pause -->|/epic-resume| Final
    Final -->|Pass| Done["Epic complete"]
```

After approval, the extension validates the task changes and accepted report. A read-only Handoff Writer creates the [cumulative handoff](#cumulative-project-handoffs). The extension checks the changes and report again, then checkpoints the accepted changes and handoff in Git. Application changes during handoff generation require revalidation.

The run folder’s `report.md` summarizes structured submissions by agent role and tool. The extension refreshes it at task review, after agent failures and after final checks. Each task’s Markdown review includes a snapshot. The summary uses counters from `agent_finished` events, so it covers only finished invocations with recorded submissions. It excludes ordinary tool calls, free checks and sessions with no submission. Retry time sums the gaps between a rejection and the start of the next completed submission in that invocation. Example recovery measures acceptance on the next attempt after a concrete field example. Templates and retries that never occurred are excluded.

After the last checkpoint, **epic-wide verification** runs the repository checks, including checks deferred by individual tasks. This happens even when no task needed repairs. The epic completes only when these checks pass.

## Resume a run

Use `/epic-status` to identify the current stage. Read the diagnostics, address the reported issue and choose the action below.

| Where work stopped | What to do |
| --- | --- |
| Package setup before run creation | Fix configuration, dependencies or npm access and retry `/epic <epic>`. |
| Scouting, planning, revision, approval, decomposition or plan checkpoint | Use `/epic-resume` to retry the failed operation. |
| Acceptance planning | Use `/epic-resume` to reset both retry and repair allowances. The planner continues from validated edits and outstanding findings. If rejected arguments are malformed, it uses the last reviewed candidate or starts empty when none exists. Only reviewed candidates count toward the review revision. |
| Escalated task | Use `/epic-resume` to retry task execution. |
| Results review | `/epic-resume` uses the remaining allowance. It continues queued work or starts fresh full verification if the queue finished. Use the dashboard to grant more time or attempts. |
| Interrupted repair | Ordinary resume does not repeat it. An explicit extension allows a fresh attempt within the limit. A completed repair resumes at verification. |
| Handoff or Git checkpoint | Check any proposed HEAD before using `/epic-resume`. If revalidation is required, repeat verification and results review before checkpointing. |
| Epic-wide verification | Use `/epic-resume` to rerun final checks. |

## Cumulative project handoffs

Every accepted task, including the last, produces a document such as `handoffs/task-001.md`. It describes the project through that task in roughly 1,000 words. The writer merges still-relevant facts with accepted changes, evidence and human observations under **Current functionality**, **Architecture** and **Invariants**. Configure the writer with `agents.handoff-writer`.

Starting with task 2, the Implementer, Reviewer, Task Reviewer, Verification Planner, Verification Plan Reviewer and Verifier receive the immediately preceding handoff, including during repairs. The approved task takes precedence. The writer receives that same handoff as an explicit input.

The extension saves each document atomically. A metadata comment records the task, accepted report, content hash and generation input fingerprint. Agents see only the document body. Checkpoint retries reuse a valid handoff if inputs match. Changed inputs regenerate only the current handoff.

## Verification persistence

The task ledger records implementation and repair summaries, reported checks, repair charges, queue progress and deferred work. Reports show total repairs and usage per item. The extension saves each accepted review with its finding updates and replays that history on load. Resolved and merged findings remain available for audit.

Repair prompts and reviewers receive a limited history grouped by code revision. Browser verifiers receive observations and reproduction steps without earlier reviewer conclusions. They must collect fresh evidence. Older history remains in the ledger.

Targeted results after code changes stay provisional until a full task pass. On unchanged code, evidence-only retries can supplement a full pass after independent review of new browser evidence. A successful retry clears only the problems it rechecked. Reports retain the original sources of observations.

### Compatibility

Finish active format 4 runs with the prior extension before upgrading. Once a run has completed or failed, you can start a new epic without opening or converting the previous run’s ledger. Format 4 stores top-level shell strings and corrections. Format 5 requires typed executions. Loading an incompatible run stops before agents or state writes and reports the ledger path, detected version and required version. Keep the original run intact and resume it with its matching extension. There is no automatic migration. Machine snapshots retain readiness and artifact paths and do not embed the verification plans.

| Data | Requirement |
| --- | --- |
| [Epic state](../pi/extensions/epic/persistence-version.ts) | Schema 14 and machine version 15 |
| [Task verification ledger](../pi/extensions/epic/verification-store.ts) | Format 5 |
| [Saved acceptance checks](../pi/extensions/epic/verification-contract.ts) | Node source or a shell command with `verdict-v1` under `execution`. Use `project_changes` for Git change lists. |
| Later tasks | The preceding cumulative handoff must exist |
| Repair settings | Use `maxRepairsPerItem`. The extension rejects `maxTaskRepairs`, `maxFastRepairs`, `maxFullRepairs` and `maxSemanticRepairs`. |

## Package skills

To enable Phaser, copy `packageSkills` from the [configuration example](../pi/epic.config.example.json) into the project's `.pi/epic.config.json`. Omit it to disable package skills. The example gives the Planner, Plan Reviewer, Task Planner, Verification Plan Reviewer, Implementer and Reviewer the skills directory through Pi's `--skill` flag. They need the `read` tool and receive instructions to read `phaser4-core` first. Other Pi skill discovery remains enabled.

Before creating a run and before each selected agent starts, the extension looks up the package version in this order.

1. The installed `node_modules/<name>/package.json`.
2. The root `package-lock.json` entry.
3. The exact `planningVersion` for a new project.

Only enable trusted packages. The extension caches skills in `~/.pi/agent/package-skills/<name>/<version>/skills/`. On a cache miss it copies the installed package's configured `directory` or runs `npm pack <name>@<version> --ignore-scripts` and extracts that directory without installing project dependencies. Pi must discover every skill in `required`. Use an empty array for optional reading.

Projects share the first cached copy for a name and version. To refresh local edits, delete that version's cache directory. During an existing run, skill resolution errors follow the affected agent's recovery path.

## Implementation references

- [Commands](../pi/extensions/epic/commands.ts), [epic orchestration](../pi/extensions/epic/machines/epic-machine.ts) and [task execution](../pi/extensions/epic/machines/task-execution-machine.ts)
- [Acceptance planning](../pi/extensions/epic/acceptance-planning.ts), [command correction](../pi/extensions/epic/verification-command-correction.ts), [verification loop](../pi/extensions/epic/verification-runner.ts) and [queue scheduling](../pi/extensions/epic/verification-schedule.ts)
- [Dashboard actions](../pi/extensions/epic/dashboard/manual-review-submission.ts), [finding decisions](../pi/extensions/epic/failure-review.ts), [approval policy](../pi/extensions/epic/task-review-policy.ts) and [human decisions](../pi/extensions/epic/verification-decisions.ts)
