import { isDeepStrictEqual } from 'node:util';
import { ArgumentError, AuthRequiredError, CommandExecutionError } from '@jackwener/opencli/errors';
import { CAPTIONHUB_DOMAIN, ORIGIN, parseCaptionSetUrl } from './_read.js';
import { BOOTSTRAP_MISSING, parseBootstrap, planFill } from './_captions.js';

const fail = message => { throw new ArgumentError(message); };

// In-page sentinels. The bridge surfaces only the thrown message, so the Node side maps these
// to typed errors with a next step instead of leaking a raw browser string to the user.
const TARGET_MISMATCH = 'CH_TARGET_MISMATCH';
const NETWORK_FAILURE = 'CH_NETWORK';

const signedOutHint = 'Open that caption set in the bound tab, confirm you are signed in to TED CaptionHub, then retry. Nothing was written.';
const BOOTSTRAP_MARKER = /window\.__INITIAL_PACK_DATA__\.edit_captions\s*=/g;
const markerCount = html => typeof html === 'string' ? (html.match(BOOTSTRAP_MARKER) ?? []).length : 0;

// Every live failure is classified before it reaches the user. Returns null for errors that
// are not read-path failures (the caller rethrows those unchanged).
export function classifyReadFailure(error, html) {
  const text = String(error?.message ?? error ?? '');
  if (text.includes(TARGET_MISMATCH)) {
    return new ArgumentError('The bound tab is not the requested caption set; open that editor URL in the tab and retry. No request was sent.');
  }
  const http = /CH_HTTP_(\d{3})/.exec(text);
  if (http) {
    const status = Number(http[1]);
    if (status === 401 || status === 403) {
      return new AuthRequiredError(CAPTIONHUB_DOMAIN, `CaptionHub refused the editor read (HTTP ${status}); the bound tab is not signed in`, signedOutHint);
    }
    return new CommandExecutionError(`CaptionHub editor read failed (HTTP ${status})`, `${signedOutHint} A non-2xx editor response was not parsed.`);
  }
  if (text.includes(NETWORK_FAILURE)) {
    return new CommandExecutionError('CaptionHub editor read never reached a response', `${signedOutHint} The tab may be offline or the document may have redirected.`);
  }
  if (text.includes(BOOTSTRAP_MISSING)) {
    // Zero bootstrap markers is the signature of a sign-in page or redirect. More than one is a
    // page-shape change, so keep it a validation failure instead of sending the user to re-authenticate.
    if (markerCount(html) > 0) return new ArgumentError('Editor page no longer carries exactly one caption bootstrap; refused without parsing. Re-capture the editor page and review the adapter.');
    return new AuthRequiredError(CAPTIONHUB_DOMAIN, 'The bound tab did not return the authenticated caption editor', `${signedOutHint} A sign-in page or redirect carries no editor bootstrap, so nothing was parsed.`);
  }
  return null;
}

// Browser credentials and CSRF stay in the page, never in command output.
export async function readLive(page, url) {
  const target = parseCaptionSetUrl(url);
  // parseCaptionSetUrl always returns `${ORIGIN}/projects/<id>/caption_sets/<id>`.
  const pathname = target.url.slice(ORIGIN.length);
  let response;
  try {
    response = await page.evaluate(`(async()=>{
      if(location.origin!==${JSON.stringify(ORIGIN)} || location.pathname!==${JSON.stringify(pathname)}) throw Error(${JSON.stringify(TARGET_MISMATCH)});
      let r;
      try {
        r = await fetch(${JSON.stringify(target.url)},{credentials:'same-origin',cache:'no-store',redirect:'error',headers:{Accept:'text/html'}});
      } catch { throw Error(${JSON.stringify(NETWORK_FAILURE)}); }
      if(!r.ok) throw Error(${JSON.stringify('CH_HTTP_')}+r.status);
      return await r.text();
    })()`);
    // Retain all bootstrap fields for workflow/lock checks and a complete backup. Parsed once,
    // so the planning snapshot and the retained bootstrap cannot disagree.
    const { snapshot, bootstrap } = parseBootstrap(response, target);
    return { ...snapshot, live: true, source: 'authenticated_editor_get', bootstrap };
  } catch (error) {
    throw classifyReadFailure(error, response) ?? error;
  }
}

// Non-throwing editability view, so a read can report ahead of time whether a save would be refused.
export function editability(snapshot) {
  const reasons = [];
  if (snapshot?.live !== true) reasons.push('not_a_live_snapshot');
  if (snapshot?.captionSet?.noedit !== false) reasons.push('caption_set_noedit');
  if (snapshot?.captionSet?.editCaptions !== true) reasons.push('edit_captions_false');
  if (snapshot?.bootstrap?.caption_set?.lock_timeline !== false) reasons.push('timeline_locked');
  return { editable: reasons.length === 0, blockingReasons: reasons };
}

export function assertEditable(snapshot) {
  const { editable, blockingReasons } = editability(snapshot);
  if (!editable) fail(`Live caption set is not demonstrably editable and unlocked (${blockingReasons.join(', ')})`);
}

export function assertCurrent(expected, actual) {
  assertEditable(actual);
  if (expected.snapshotRevision !== actual.snapshotRevision || !isDeepStrictEqual(expected.captionSet, actual.captionSet) || !isDeepStrictEqual(expected.captions, actual.captions)) fail('Current-value conflict; no write sent');
}

// Only content-independent bookkeeping may change after a save.
export function verifyReadback(before, after, desired) {
  assertEditable(after);
  for (const field of ['id', 'slug', 'projectId', 'projectSlug', 'language', 'workflowState', 'noedit', 'editCaptions', 'ticksPerSecond', 'ticksPerFrame', 'framerate']) {
    if (!isDeepStrictEqual(before.captionSet[field], after.captionSet[field])) fail('Readback caption-set mismatch; stop');
  }
  for (const field of ['approved', 'noedit', 'lock_timeline', 'workflow_state', 'prevent_submission_of_unedited_captions']) {
    if (!isDeepStrictEqual(before.bootstrap.caption_set[field], after.bootstrap.caption_set[field])) fail('Readback workflow mismatch; stop');
  }
  if (before.captions.length !== after.captions.length) fail('Readback cue count mismatch; stop');
  before.captions.forEach((cue, i) => {
    const wanted = cue.id === desired.id ? desired : cue;
    const actual = after.captions[i];
    // word_count is server-derived from text; all other native fields must match.
    const strip = c => Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'word_count'));
    if (!isDeepStrictEqual(cue.id === desired.id ? strip(wanted) : wanted, cue.id === desired.id ? strip(actual) : actual)) fail('Readback cue mismatch; stop');
  });
}

export async function putOnce(page, target, caption) {
  const url = parseCaptionSetUrl(target.url).url;
  if (!Number.isSafeInteger(caption.id)) fail('Invalid cue ID');
  return page.evaluateOnce(`(async()=>{
    if(location.href!==${JSON.stringify(url)}) throw Error('CaptionHub target mismatch');
    const csrf=document.querySelector('meta[name="csrf-token"]')?.content;
    if(!csrf)throw Error('Missing CSRF token');
    const r=await fetch(${JSON.stringify(url + '/captions/' + caption.id + '?context=TEXT_CHANGE')},{method:'PUT',credentials:'same-origin',redirect:'error',headers:{Accept:'application/json','Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({caption:${JSON.stringify(caption)}})});
    return {status:r.status,ok:r.ok};
  })()`);
}

// Sequential writes with durable caller-owned backup/journal. Never retry PUT.
// The GET comparison is best-effort only, not a server revision precondition.
export async function executeLiveFill({ page, snapshot, input, persist }) {
  assertEditable(snapshot);
  const plan = planFill(snapshot, input);
  await persist('backup', snapshot);
  await persist('plan', plan);
  let current = snapshot;
  const completed = [];
  for (const change of plan.changes) {
    const fresh = await readLive(page, snapshot.target.url);
    assertCurrent(current, fresh);
    await persist('attempt', { id: change.id, completed });
    const response = await putOnce(page, snapshot.target, change.caption);
    await persist('response', { id: change.id, ...response });
    const after = await readLive(page, snapshot.target.url);
    await persist('readback', after);
    verifyReadback(current, after, change.caption);
    if (!response.ok) fail('Save HTTP failure; stop after readback');
    completed.push(change.id);
    current = after;
  }
  return { current, completed, skipped: plan.skipped };
}
