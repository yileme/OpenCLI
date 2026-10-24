import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEditorPage, planFill, exportCaptions, fillDryRun } from './_captions.js';
import { importHar } from './_har.js';

const target = { url: 'https://ted.captionhub.com/projects/aaaaaaaaaaaa/caption_sets/bbbbbbbbbbbb', projectId: 'aaaaaaaaaaaa', captionSetId: 'bbbbbbbbbbbb' };
function data() {
  return { caption_set: { id: 2, slug: target.captionSetId, project_slug: target.projectId, project_id: 1,
    noedit: false, workflow_state: 'in_review', latest_updated_caption_at: '2026-01-01T00:00:00Z',
    language: { code_and_territory: 'ZH-HANS' }, project: { ticks_per_second: 24000, ticks_per_frame: 1001, framerate: 23.976 } },
  policies: { edit_captions: true }, captions: [{ id: 3, caption_set_id: 2, in_frame: 24, out_frame: 153,
    in_time: null, out_time: null, text: 'Old<br>line', document_json: { type: 'captionText', content: [{ type: 'text', text: 'Old' }, { type: 'lineBreak' }, { type: 'text', text: 'line' }] }, metadata: { isNewParagraph: true }, deleted_at: null }] };
}
const html = d => `<script>window.__INITIAL_PACK_DATA__.edit_captions = ${JSON.stringify(d)};</script>`;
const snapshot = d => parseEditorPage(html(d ?? data()), target);
function input(s) {
  const doc = structuredClone(s.captions[0].document_json); doc.content[0].text = 'New';
  return { snapshotRevision: s.snapshotRevision, edits: [{ id: 3, expectedOld: s.captions[0].text, document_json: doc }] };
}
describe('captured editor captions', () => {
  it('preserves every native cue field and exact rational frame timebase', () => {
    const d = data(), s = snapshot(d); expect(s.captions).toEqual(d.captions);
    expect(s.captionSet.ticksPerFrame).toBe(1001); expect(s.live).toBe(false);
  });
  it('never executes bootstrap code', () => {
    expect(() => parseEditorPage('<script>window.__INITIAL_PACK_DATA__.edit_captions = (() => { throw 1 })();</script>', target)).toThrow('literal JSON');
  });
  it('rejects missing or ambiguous bootstrap', () => {
    expect(() => parseEditorPage('', target)).toThrow('exactly one');
    expect(() => parseEditorPage(html(data()) + html(data()), target)).toThrow('exactly one');
  });
  it('rejects wrong document binding', () => {
    const d = data(); d.caption_set.slug = 'cccccccccccc'; expect(() => snapshot(d)).toThrow('different');
  });
  it.each(['duplicate', 'wrong-set', 'bad-frame', 'bad-timebase'])('rejects invalid native schema: %s', kind => {
    const d = data();
    if (kind === 'duplicate') d.captions.push(d.captions[0]);
    if (kind === 'wrong-set') d.captions[0].caption_set_id = 4;
    if (kind === 'bad-frame') d.captions[0].out_frame = -1;
    if (kind === 'bad-timebase') d.caption_set.project.ticks_per_second = 0;
    expect(() => snapshot(d)).toThrow();
  });
  it('plans diff-only text edits retaining metadata, IDs and timing', () => {
    const s = snapshot(), p = planFill(s, input(s));
    expect(p.changes[0].after).toBe('New<br>line');
    expect(p.changes[0].caption).toEqual({ ...s.captions[0], text: 'New<br>line', document_json: input(s).edits[0].document_json });
    expect(s.captions[0].text).toBe('Old<br>line'); expect(p.updateSupported).toBe(false);
  });
  it('skips identical content', () => {
    const s = snapshot(), i = input(s); i.edits[0].document_json = s.captions[0].document_json;
    expect(planFill(s, i).skipped[0].reason).toBe('unchanged');
  });
  it.each(['revision', 'old', 'duplicate', 'unknown', 'timing', 'markup', 'empty'])('refuses unsafe edit: %s', kind => {
    const s = snapshot(), i = input(s);
    if (kind === 'revision') i.snapshotRevision = 'stale';
    if (kind === 'old') i.edits[0].expectedOld = 'stale';
    if (kind === 'duplicate') i.edits.push(i.edits[0]);
    if (kind === 'unknown') i.edits[0].id = 99;
    if (kind === 'timing') i.edits[0].in_frame = 55;
    if (kind === 'markup') i.edits[0].document_json.content.pop();
    if (kind === 'empty') for (const n of i.edits[0].document_json.content) if (n.type === 'text') n.text = '';
    expect(() => planFill(s, i)).toThrow();
  });
  it.each(['noedit', 'policy', 'cue'])('skips locked content: %s', kind => {
    const d = data(); if (kind === 'noedit') d.caption_set.noedit = true;
    if (kind === 'policy') d.policies.edit_captions = false;
    if (kind === 'cue') d.captions[0].locked = true;
    const s = snapshot(d); expect(planFill(s, input(s)).skipped[0].reason).toBe('locked_or_not_editable');
  });
  it('refuses unsupported marks and inconsistent serialization', () => {
    const d = data(); d.captions[0].document_json.content[0].marks = [{ type: 'bold' }];
    const s = snapshot(d); expect(() => planFill(s, input(s))).toThrow('safely');
    const e = data(); e.captions[0].text = 'different'; const t = snapshot(e);
    expect(() => planFill(t, input(t))).toThrow('serialization');
  });
  it('exports private files and offline backup/plan with no write mode', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caption-test-'));
    try {
      const file = path.join(dir, 'in.har');
      fs.writeFileSync(file, JSON.stringify({ log: { entries: [{ request: { method: 'GET', url: target.url }, response: { status: 200, content: { text: Buffer.from(html(data())).toString('base64'), encoding: 'base64' } } }] } }));
      const session = importHar(file, target.url, path.join(dir, 'store')).session;
      const result = exportCaptions(session, path.join(dir, 'store'));
      const s = JSON.parse(fs.readFileSync(result.output, 'utf8'));
      const edits = path.join(dir, 'edits.json'); fs.writeFileSync(edits, JSON.stringify(input(s)));
      const plan = fillDryRun(session, edits, true, path.join(dir, 'store'));
      for (const p of [result.output, plan.output, plan.backup]) expect(fs.statSync(p).mode & 0o777).toBe(0o600);
      expect(plan.changed).toBe(1);
      expect(() => fillDryRun(session, edits, false, path.join(dir, 'store'))).toThrow('disabled');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
