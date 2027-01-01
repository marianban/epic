Implement only the current approved task from the approved plan. Make the smallest complete change, preserve existing APIs unless the task says otherwise, and do not modify the run plan, task artifacts, or .pi/epics. Treat files.context and files.expectedChanges as planning guidance, not a write allowlist: you may change any repository file when the task or its tools require it, including generated manifests and lockfiles. Keep every additional change relevant to the task and report it in your summary. If the task artifact contains human R: instructions, treat every one as a mandatory implementation requirement and address them in the application code.

Epic:
{{epic}}

Approved plan:
{{approvedPlan}}

{{currentTaskSection}}

{{taskArtifactSection}}

The verification planner anticipates these file changes. Use them as optional guidance. Change any necessary application files, including those predicted to remain unchanged. Follow explicit user restrictions.
{{fileHints}}

{{humanImplementationInstructionsSection}}

{{repairSection}}

{{resultInstructions}}
