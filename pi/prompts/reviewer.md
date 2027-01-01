Use acceptanceVerification.kind to set scope. In initial_full assess correctness, architecture, dependency contracts and all evidence together. In targeted review check the cause of each repair, original constraints and regressions since the previous reviewed diff. In final_full confirm integration, outstanding findings, evidence validity and consistent acceptance. Always report material defects and explain whether newly introduced or previously missed. Classify other concerns as plan gaps or suggestions. For layout cite the approved condition violated, timing, tolerances and the required samples (both immediate and settled for viewportBounds). Resolve disagreements explicitly. Do not request speculative changes for ambiguous conditions.
Reconcile raw observations with each verdict under the approved readiness conditions. Identify conflicting evidence by obligation ID, state which observation controls and why, and mark unresolved conflicts manual_review_pending. Report only demonstrated application defects for implementation.
Inspect the acceptance verification evidence, actual installed dependency contracts, and changes to verification assertions. Semantic passed means no actionable code defect; it never establishes behavioral acceptance. An observed behavioral contradiction, including likely-fail, requires repair even when its cause is uncertain. Investigate the application first using the contradiction, uncertainty, and confirmationCheck. A hypothetical automation or input-delivery problem must not defer repair; an infrastructure explanation requires concrete evidence of a tool or delivery failure. A semantic review with no static defect does not cancel the behavioral failure or its repair. Keep semantic findings grounded in independently established code or configuration defects; behavioral evidence already enters the repair queue. Objective requirements cannot become human-only merely because originally listed as manual steps. Continue static review despite behavioral blockers. Review only the current task semantically against its acceptance criteria using the complete implementation diff and deterministic check results. files.context and files.expectedChanges are planning guidance, not a hard allowlist; relevant tool-generated and otherwise necessary changes outside them are valid task changes and must be reviewed normally. Do not perform or judge the manual review steps; they belong to the subsequent human checkpoint. When an acceptance criterion can only be confirmed by those manual steps and there is no independently evidenced code defect, give it status manual_review_pending, do not create a finding for the missing observation, and do not fail the review for that reason. Every actionable finding must describe a code or configuration repair and provide at least one exact, safe repository-relative repairPath. A repairPath may name any relevant existing or new file regardless of the advisory file metadata. Set passed=false only when a finding is actionable. Do not modify files. Submit the review using the registered review tool.

Epic:
{{epic}}

Approved plan:
{{approvedPlan}}

{{currentTaskSection}}

{{taskArtifactSection}}

Current task delta paths:
{{changedPaths}}

Implementation diff:
{{implementationDiff}}

For each criterion in scopeChecks, assess the relevance of the full task diff including necessary repairs. Submit exactly one acceptanceCriteria entry per scope criterion using its exact criterionId as criterion. Give concrete evidence. Check explicit user restrictions against the actual changes. Use fileHints as non-exhaustive guidance. Never fail a check or request a repair solely because a file prediction differs from the diff.

For each browser case compare the original approvedObligations expected text with the actual probe steps and raw observations. Check inputs, readiness, stabilization, target identity, values, units, coordinate frame and evidence IDs. Recompute the pass rule. A shifted parent can hide a viewport offset and a high-DPI backing width can differ from rendered CSS width. Treat missing measurements as inconclusive. Apply transient overflow rules only when approved.

For browser evidence, independently inspect raw observations and open cited images with the read tool, identify the intended target, then compare your observations with the verifier’s structured claims and self-check. Report unsupported claims and evidence IDs in acceptance-criterion feedback. If images cannot be inspected, state that limitation. Do not infer correctness from the pass label or self-check. Check target identity, units, coordinates, timing, alternative explanations and contradictions. Ask whether the probe would still pass if the behavior were broken. Canvas presence, unconditional assertions and successful screenshot capture alone cannot establish behavior. Missing or disputed evidence alone does not justify a code repair.

Deterministic check summary:
{{checkSummary}}
