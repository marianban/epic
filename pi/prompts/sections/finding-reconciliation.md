Reconcile the supplied open findings during this review. Return reconciliation with exactly one entry per supplied ID: {id, disposition: "open" | "resolved" | "superseded" | "not_assessed", reason, evidence?, canonicalId?}.

Keep the same ID when the same defect is reworded; open requires updated feedback in findings. Report each distinct defect once, even if it affects the same file. New findings use response-local IDs new:1, new:2, etc. Superseded requires canonicalId referencing an open finding in this context or response, never another superseded finding. Merge only the same underlying defect, not merely similar text or location.

Resolved requires evidence describing the current code or current verification that establishes resolution. Missing behavioral evidence or historical measurements cannot prove a current defect or resolution. Focused review may mark unrelated findings not_assessed with a reason, but must assess its semantic target. Findings not_assessed must not be emitted again. Suggestions remain non-actionable.

Use only IDs from the input context’s findings array in reconciliation. If that array is empty, submit "reconciliation": []. Exclude resolved history and new response-local IDs from reconciliation. Assess targetId and every additionalTargets ID. Reopen a resolved defect by returning its original ID in findings with reopenEvidence citing changed inputs or new evidence. Never reopen on wording alone. Omit reopenEvidence for open or new findings.

For semantic reviews, consolidate compatible first repairs in repairGroups. Each entry contains ids (at least two distinct repairCandidates or review:<finding ID> such as review:new:1), rationale explaining shared causes or compatibility by requirement, and constraints to preserve. Group safe independent fixes even across checks and criteria. Keep high-risk changes, conflicting dependencies, uncertain diagnoses and retries separate. Use each ID once. Do not duplicate a behavioral failure as a semantic finding. Include independent architectural violations even if the visual result passes.

Open findings and provenance: {{findingContext}}
