Reconcile the supplied open findings during this review. Return reconciliation with exactly one entry per supplied ID: {id, disposition: "open" | "resolved" | "superseded" | "not_assessed", reason, evidence?, canonicalId?}.

Keep the same ID when the same defect is reworded; open requires updated feedback in findings. Report each distinct defect once, even if it affects the same file. New findings use response-local IDs new:1, new:2, etc. Superseded requires canonicalId referencing an open finding in this context or response, never another superseded finding. Merge only the same underlying defect, not merely similar text or location.

Resolved requires evidence describing the current code or current verification that establishes resolution. Missing behavioral evidence or historical measurements cannot prove a current defect or resolution. Focused review may mark unrelated findings not_assessed with a reason, but must assess its semantic target. Findings not_assessed must not be emitted again. Suggestions remain non-actionable.

Open findings and provenance: {{findingContext}}
