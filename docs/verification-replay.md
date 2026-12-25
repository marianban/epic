# Verification replay for ledger format 5

The replay used isolated examples based on the reported Arkanoid failures. It did not load or edit the original run. Times below are single observations on macOS with Node 24.14.0. They measure different operations and should not be used as performance targets.

| Probe | Attempts | Corrections | Elapsed | Result |
| --- | --- | --- | --- | --- |
| Proximity regex on two scene files | 1 local batch | 0 | 0.055 ms | One false pass and one false failure |
| Live Pi Reviewer on the same scenes | 1 review, 1 submission | 0 | 12.05 s | Both correct |
| Shell parsing of the malformed HTML probe | 1 local validation | 0 | 5.58 ms | Rejected before review |
| Direct Node HTML probe | 1 validation and execution | 0 | 70.74 ms | Correct pass |

The comparison regex was `/this\.scale\.width[\s\S]{0,160}ball/`. The first scene sized a background and paddle from the scene dimensions but placed the ball at (480, 490). The reviewer cited the paddle and ball calls on lines 3–4. The second passed `this.scale` into an imported helper that computed both coordinates. The reviewer cited the caller on lines 1–5 and helper on lines 1–3. The proximity check reversed both judgments.

The malformed shell sample in [the plan tool tests](../tests/acceptance-plan-tool.test.ts) broke quoting around the HTML attribute regex. Parsing stopped at the unexpected parenthesis. The equivalent async Node body read the HTML and returned the match as a boolean with a measured observation. The [runner tests](../tests/verification-command.test.ts) also exercise a missing match, noisy logs, invalid results, write denial and timeout on macOS and Linux.

No false outcomes appeared in the replacement probes in this sample. The live review covered only two small scenes. Source citations establish provenance, and reviewers still have to judge the relationship. These measurements exclude planning and implementation agent time.
