import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { parseExpressionAt } from '@jackwener/opencli/vendor/acorn';
import { ArgumentError } from '@jackwener/opencli/errors';
import { loadCapture, STORE, writePrivate } from './_har.js';

const fail = message => { throw new ArgumentError(message); };
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export const BOOTSTRAP_MISSING = 'Expected exactly one captured editor bootstrap';

// Locate the exactly-one bootstrap literal. JSON only: captured scripts are never executed,
// even in a VM. Shared by the offline capture path and the authenticated live read so the
// snapshot and the retained bootstrap can never come from two different parses.
export function readBootstrap(html, target) {
  const matches = [];
  for (const script of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    const re = /window\.__INITIAL_PACK_DATA__\.edit_captions\s*=\s*/g;
    for (const m of script[1].matchAll(re)) {
      try {
        const start = m.index + m[0].length;
        const ast = parseExpressionAt(script[1], start, { ecmaVersion: 'latest' });
        matches.push(JSON.parse(script[1].slice(start, ast.end)));
      } catch { fail('Editor bootstrap is not literal JSON'); }
    }
  }
  if (matches.length !== 1) fail(BOOTSTRAP_MISSING);
  const data = matches[0], set = data?.caption_set;
  if (set?.slug !== target.captionSetId || set?.project_slug !== target.projectId || !Number.isSafeInteger(set.id)) fail('Editor bootstrap belongs to a different caption set');
  if (!Array.isArray(data.captions)) fail('Editor bootstrap has no captions array');
  const seen = new Set();
  for (const cue of data.captions) {
    if (!Number.isSafeInteger(cue.id) || seen.has(cue.id) || cue.caption_set_id !== set.id ||
        !Number.isSafeInteger(cue.in_frame) || !Number.isSafeInteger(cue.out_frame) || cue.in_frame < 0 || cue.out_frame < cue.in_frame ||
        typeof cue.text !== 'string' || !cue.document_json || typeof cue.document_json !== 'object') fail('Invalid or duplicate captured cue');
    seen.add(cue.id);
  }
  if (!(set.project?.ticks_per_second > 0) || !(set.project?.ticks_per_frame > 0)) fail('Missing native frame timebase');
  return data;
}

function snapshotOf(data, target) {
  const set = data.caption_set;
  const project = set.project;
  return {
    format: 'captionhub-captions-v1', target, source: 'captured_editor_page', live: false,
    captionSet: { id: set.id, slug: set.slug, projectId: set.project_id, projectSlug: set.project_slug,
      language: set.language?.code_and_territory ?? null, workflowState: set.workflow_state,
      noedit: set.noedit, editCaptions: data.policies?.edit_captions,
      latestUpdatedCaptionAt: set.latest_updated_caption_at ?? null,
      ticksPerSecond: project.ticks_per_second, ticksPerFrame: project.ticks_per_frame, framerate: project.framerate },
    // Native fields, order, text and document_json are retained without normalisation.
    captions: data.captions,
    snapshotRevision: hash({ caption_set: set, captions: data.captions, policies: data.policies }),
  };
}

// One parse, two views: the planning snapshot and the raw bootstrap kept for lock/workflow checks.
export function parseBootstrap(html, target) {
  const bootstrap = readBootstrap(html, target);
  return { snapshot: snapshotOf(bootstrap, target), bootstrap };
}

export function parseEditorPage(html, target) {
  return parseBootstrap(html, target).snapshot;
}

export function readCapturedCaptions(session, store = STORE) {
  const { dir, inspected } = loadCapture(session, store);
  const entries = inspected.entries.filter(e => e.request.method === 'GET' && e.request.url === inspected.target.url && e.response.status === 200 && e.response.content?.text);
  if (!entries.length) fail('No successful target editor page with response content in capture');
  // The last successful exact page load is the explicit snapshot used for planning.
  const content = entries.at(-1).response.content;
  if (content.encoding && content.encoding !== 'base64') fail('Unsupported editor response encoding');
  const html = Buffer.from(content.text, content.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8');
  return { dir, snapshot: parseEditorPage(html, inspected.target) };
}

export function exportCaptions(session, store = STORE) {
  const { dir, snapshot } = readCapturedCaptions(session, store);
  const output = path.join(dir, `captions-${randomUUID()}.json`);
  writePrivate(output, JSON.stringify(snapshot, null, 2));
  return { session, output, cueCount: snapshot.captions.length, language: snapshot.captionSet.language,
    snapshotRevision: snapshot.snapshotRevision, latestUpdatedCaptionAt: snapshot.captionSet.latestUpdatedCaptionAt,
    live: false, format: snapshot.format };
}

const escape = s => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
// Deliberately narrow serializer: reject unsupported marks rather than flattening them.
function render(doc) {
  if (doc?.type !== 'captionText' || !Array.isArray(doc.content)) fail('Dry-run requires a captionText document');
  return doc.content.map(node => {
    if (node.type === 'lineBreak' && Object.keys(node).length === 1) return '<br>';
    if (node.type !== 'text' || typeof node.text !== 'string' || (node.marks?.length)) fail('Dry-run cannot serialize this rich-text node safely; export preserves it');
    return escape(node.text);
  }).join('');
}
function skeleton(value) {
  if (Array.isArray(value)) return value.map(skeleton);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'text').map(([k, v]) => [k, skeleton(v)]));
}
export function planFill(snapshot, input) {
  if (input?.snapshotRevision !== snapshot.snapshotRevision) fail('Snapshot revision conflict');
  if (!Array.isArray(input.edits) || !input.edits.length) fail('Expected a nonempty edits array');
  if (Object.keys(input).some(k => !['snapshotRevision', 'edits'].includes(k))) fail('Unsupported fill input field');
  const seen = new Set(), changes = [], skipped = [];
  for (const edit of input.edits) {
    if (Object.keys(edit).some(k => !['id', 'expectedOld', 'document_json'].includes(k))) fail('Only text-document edits are supported');
    if (seen.has(edit.id)) fail('Duplicate edit ID');
    seen.add(edit.id);
    const old = snapshot.captions.find(c => c.id === edit.id);
    if (!old) fail('Unknown cue ID');
    if (typeof edit.expectedOld !== 'string' || old.text !== edit.expectedOld) fail('Expected-old text conflict');
    if (snapshot.captionSet.noedit !== false || snapshot.captionSet.editCaptions !== true || old.locked === true || old.deleted_at) {
      skipped.push({ id: old.id, reason: 'locked_or_not_editable' }); continue;
    }
    if (!isDeepStrictEqual(skeleton(old.document_json), skeleton(edit.document_json))) fail('Document structure or markup change refused');
    if (render(old.document_json) !== old.text) fail('Captured text and document serialization differ; refusing unsafe plan');
    const text = render(edit.document_json);
    if (!text.replaceAll('<br>', '').trim()) fail('Empty replacement refused');
    if (text === old.text) { skipped.push({ id: old.id, reason: 'unchanged' }); continue; }
    changes.push({ id: old.id, before: old.text, after: text, caption: { ...old, text, document_json: edit.document_json } });
  }
  return { dryRun: true, live: false, updateSupported: false, snapshotRevision: snapshot.snapshotRevision, changes, skipped };
}
export function fillDryRun(session, file, dryRun, store = STORE) {
  if (dryRun !== true) fail('Live CaptionHub writes are disabled; use --dry-run');
  let input;
  try { input = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { fail('Cannot read fill JSON file'); }
  const { dir, snapshot } = readCapturedCaptions(session, store);
  const plan = planFill(snapshot, input);
  const backup = path.join(dir, `backup-${randomUUID()}.json`);
  writePrivate(backup, JSON.stringify(snapshot, null, 2));
  const output = path.join(dir, `fill-plan-${randomUUID()}.json`);
  writePrivate(output, JSON.stringify(plan, null, 2));
  return { session, output, backup, changed: plan.changes.length, skipped: plan.skipped.length,
    dryRun: true, live: false, updateSupported: false };
}
