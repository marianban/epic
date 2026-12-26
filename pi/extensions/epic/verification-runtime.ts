import { browserActionContracts } from './verification-contract.ts'

export const nodeExample = `const file = path.resolve('record.txt')
try {
  const text = await fs.promises.readFile(file, 'utf8')
  return {passed:text === 'ok', observation:file + ' contains ' + JSON.stringify(text)}
} catch (error) {
  if (error.code !== 'ENOENT' || error.path !== file) throw error
  return {passed:false, observation:'Missing ' + file}
}`

export const shellExample = `if test -f record.txt; then
  echo '{"outcome":"pass","observation":"Found record.txt"}'
else
  echo '{"outcome":"fail","observation":"Missing record.txt"}'
  exit 10
fi`

export const executionInstructions = `Node execution {kind:"node",source} runs an async function body in the repository working directory with injected fs (node:fs) and path (node:path). Top-level await and dynamic import() for Node built-ins are available. No static imports or require. A common error is await fs.readFile(file, 'utf8'). fs.readFile requires a callback. Await fs.promises.readFile, wrap the callback in a Promise or use fs.readFileSync.
Return exactly {passed:boolean,observation:nonblankString}. Return passed:false for missing required files (catch ENOENT only for the required path), malformed deliverables or incorrect contents. Report the path and observed mismatch. Throw on unexpected measurement errors including access failures.
${nodeExample}

Shell execution {kind:"shell",command,commandProtocol:"verdict-v1"} uses /bin/sh. Emit exactly one stdout JSON object with outcome "pass" (exit 0) or "fail" (exit 10) and a nonblank observation. Extra logs on stdout invalidate the verdict. Send diagnostics to stderr. On execution errors emit no verdict.
${shellExample}

A playwright step runs an async body with injected page (the runtime-owned Playwright Page) and timeoutMs (remaining budget). Use only that page. Never create or close pages, contexts or browsers. Await all work and return JSON-serializable measurements. The result is an observation. Runner callbacks cannot read window or document. Pass data explicitly into page.evaluate and return measurements across the boundary.
${browserActionContracts.playwright.example.code}

Page expressions in inspect, observe and fixture run inside the webpage with DOM globals like window and document. They cannot access Playwright or close over runner variables. inspect must return literal true to pass. Returning a truthy element fails. For example, test existence with this expression.
${browserActionContracts.inspect.example.expression}`

export const validationInstructions =
  'Use validate_verification_checks with checks [{id,execution}] before submission. Validation checks syntax without executing or spending a submission attempt. validate_shell_command also parses shell syntax.'
