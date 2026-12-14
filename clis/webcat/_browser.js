/** WebCAT-only browser selection; never change upstream OpenCLI browser routing. */
import { execFile } from 'node:child_process';
import { ArgumentError, CommandExecutionError } from '@jackwener/opencli/errors';

const EGO_HINT = 'Run `ego-browser skill`, make ego lite available, and use `opencli webcat login --space <TaskSpace ID>`. To explicitly launch Chrome, use `opencli webcat login --browser chrome`.';
const RESULT_PREFIX = 'OPENCLI_WEBCAT_EGO_RESULT=';

export function selectWebcatBrowser(kwargs) {
  const browser = String(kwargs.browser ?? '').trim();
  const cdp = String(kwargs.cdp ?? '').trim();
  const chrome = String(kwargs.chrome ?? '').trim();
  const profile = String(kwargs.profile ?? '').trim();
  if (browser && !['ego-lite', 'chrome'].includes(browser)) {
    throw new ArgumentError('--browser must be ego-lite or chrome');
  }
  if (browser === 'ego-lite' && (cdp || chrome || profile)) {
    throw new ArgumentError('--browser ego-lite cannot be combined with --cdp, --chrome or --profile');
  }
  const selected = cdp ? 'cdp' : browser || (chrome || profile ? 'chrome' : 'ego-lite');
  if (selected !== 'ego-lite' && (kwargs.space !== undefined || kwargs.check === true)) {
    throw new ArgumentError('--space and --check are only supported for ego-lite');
  }
  return selected;
}

/** Read only p1 in an explicitly selected, already agent-owned TaskSpace. */
export async function readEgoPage(kwargs) {
  const space = Number(kwargs.space);
  if (!Number.isSafeInteger(space) || space <= 0) {
    throw new ArgumentError(`ego-lite needs --space <TaskSpace ID> for this task. ${EGO_HINT}`);
  }
  if (kwargs.close === true || String(kwargs.url ?? '').trim()) {
    throw new ArgumentError('With ego-lite, navigate p1 using ego-browser before login; finish your TaskSpace separately. Do not use a URL argument or --close.');
  }
  // Inputs are serialized, never interpolated as executable source or shell text.
  const script = `
try {
  const task = await taskSpace(${JSON.stringify(space)});
  if (task.ownership !== "agent") throw new Error("TaskSpace is not under agent control; resume it through ego-browser after user confirmation.");
  const page = task.page("p1");
  const url = await page.url();
  let result;
  if (${kwargs.check === true}) {
    result = { status: "browser_ready", browser: "ego-lite", space: task.spaceId, page: "p1", url, title: await page.title() };
  } else {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || !(parsed.hostname === "iol8.com" || parsed.hostname.endsWith(".iol8.com")) || !parsed.searchParams.get("ck")) {
      throw new Error("Open the WebCAT editor with a task key in the selected TaskSpace p1 before login.");
    }
    const { cookies } = await page.cdp("Network.getCookies", { urls: [url] });
    result = { url, cookies };
  }
  console.log(${JSON.stringify(RESULT_PREFIX)} + JSON.stringify({ result }));
} catch (error) {
  console.log(${JSON.stringify(RESULT_PREFIX)} + JSON.stringify({ error: error.message }));
}`;
  const output = await new Promise((resolve, reject) => {
    execFile('ego-browser', ['nodejs', '-e', script], { encoding: 'utf8', timeout: 30_000, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      // Do not include subprocess output: it can contain captured cookies.
      if (error) reject(new CommandExecutionError(`ego-browser connection failed (${error.code || 'timeout or process error'}). ${EGO_HINT}`));
      else resolve(`${stdout ?? ''}\n${stderr ?? ''}`);
    });
  });
  const line = String(output).split(/\r?\n/).find((value) => value.startsWith(RESULT_PREFIX));
  let envelope;
  try {
    envelope = JSON.parse(line?.slice(RESULT_PREFIX.length) ?? '');
  } catch {
    throw new CommandExecutionError(`ego-browser returned no usable result. ${EGO_HINT}`);
  }
  if (envelope.error) throw new CommandExecutionError(`ego-browser: ${envelope.error} ${EGO_HINT}`);
  if (!envelope.result || typeof envelope.result.url !== 'string') {
    throw new CommandExecutionError(`ego-browser returned an invalid page result. ${EGO_HINT}`);
  }
  return envelope.result;
}
