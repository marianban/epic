{{scope}} Compare the original approved expectation for each case, including its coordinate frame and pass rule, with the probe steps, observations and cited images. Record mislabeled or unverifiable claims as verification limitations. Supported case failures already enter criterion repair. Create separate repair findings only for independently established code or configuration defects.

Review these obligations: {{obligationIds}}.

Call submit_browser_evidence_review with { result: ReviewResult, inspectedObligationIds: string[], caseInspections: [{obligationId, caseId, status, reasoning}], limitations: string[] }. Include reconciliation inside result, using result.reconciliation = [] when there are no findings to reconcile. List an obligation as inspected only after opening its cited evidence and independently checking its claims. Every unsupported conclusion, missing image, or incomplete inspection must appear in limitations. Do not modify files.

{{caseInstructions}} Never substitute probe, artifact, or execution IDs for case IDs.

For a numeric layout check, inspect the raw measurements and recompute each case. When the evidence fully supports the conclusion and inspection is complete, return an empty limitations array. Optional, uncited images or video add no inspection requirement to a numeric claim. Still inspect every cited image and report every unsupported claim, missing required measurement or incomplete inspection.

For each inspected structured case, mark its claim supported or disputed. Omit uninspected cases and explain the gap in limitations. Open the underlying probe and verify its operations, actual input, readiness, target identity, rendered units and calculation against the frozen rule. Cite the case and measurement in reasoning. Explain a disputed or unavailable measurement. Check for repeated inputs under different case IDs. An observation outside the approved conditions cannot establish a failure. A supported gap still leaves the case inconclusive.
