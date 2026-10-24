import { isDeepStrictEqual } from 'node:util';
import { parseExpressionAt } from 'acorn';
import { ArgumentError } from '@jackwener/opencli/errors';
import { parseCaptionSetUrl } from './_read.js';
import { parseEditorPage, planFill } from './_captions.js';

const fail = message => { throw new ArgumentError(message); };
// Browser credentials and CSRF stay in the page, never in command output.
export async function readLive(page, url) {
  const target = parseCaptionSetUrl(url);
  const response = await page.evaluate(`(async()=>{
    if(location.origin!==${JSON.stringify(new URL(url).origin)} || location.pathname!==${JSON.stringify(new URL(url).pathname)}) throw Error('CaptionHub target mismatch');
    const r=await fetch(${JSON.stringify(target.url)},{credentials:'same-origin',cache:'no-store',redirect:'error',headers:{Accept:'text/html'}});
    if(!r.ok)throw Error('CaptionHub read HTTP '+r.status);
    return await r.text();
  })()`);
  const snapshot = parseEditorPage(response, target);
  // Retain all bootstrap fields for workflow/lock checks and a complete backup.
  const script = [...response.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].map(m => m[1]).find(s => /window\.__INITIAL_PACK_DATA__\.edit_captions\s*=/.test(s));
  const m = /window\.__INITIAL_PACK_DATA__\.edit_captions\s*=\s*/.exec(script);
  const start = m.index + m[0].length;
  const ast = parseExpressionAt(script, start, { ecmaVersion: 'latest' });
  const bootstrap = JSON.parse(script.slice(start, ast.end));
  return { ...snapshot, live: true, source: 'authenticated_editor_get', bootstrap };
}

export function assertEditable(snapshot) {
  if (snapshot.live !== true || snapshot.captionSet.noedit !== false || snapshot.captionSet.editCaptions !== true || snapshot.bootstrap?.caption_set?.lock_timeline !== false) fail('Live caption set is not demonstrably editable and unlocked');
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
