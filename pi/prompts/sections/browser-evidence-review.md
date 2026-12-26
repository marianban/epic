This is focused independent review of replacement browser evidence, not another full code review. Compare the original approved expectation for each case, including its coordinate frame and pass rule, with the probe steps, observations and cited images against every new browser conclusion, using the evidence inspection instructions above. Report only related independently established code/configuration defects as repair findings. Unsupported claims or inability to inspect evidence must be recorded as limitations, not invented code defects.

Review these obligations: {{obligationIds}}.

Call submit_browser_evidence_review with { result: ReviewResult, inspectedObligationIds: string[], limitations: string[] }. List an obligation as inspected only after opening its cited evidence and independently checking its claims. Every unsupported conclusion, missing image, or incomplete inspection must appear in limitations. Do not modify files.

For a numeric layout check, inspect the raw measurements and recompute each case. When the evidence fully supports the conclusion and inspection is complete, return an empty limitations array. Optional, uncited images or video add no inspection requirement to a numeric claim. Still inspect every cited image and report every unsupported claim, missing required measurement or incomplete inspection.
