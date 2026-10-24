import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inspectHar, importHar, sessionStatus, exportResponse } from './_har.js';

const url = 'https://ted.captionhub.com/projects/aaaaaaaaaaaa/caption_sets/bbbbbbbbbbbb';
const body = JSON.stringify({ synthetic: 'example only; no cue protocol implied' });
const entry = (requestUrl = url) => ({ request: { url: requestUrl, method: 'GET', headers: [{ name: 'Cookie', value: 'synthetic-secret' }] }, response: { status: 200, content: { text: body } } });
const har = (entries = []) => ({ log: { version: '1.2', entries } });
const dirs = [];
function setup(data = har([entry()])) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'captionhub-test-'));
  dirs.push(dir);
  const file = path.join(dir, 'input.har');
  fs.writeFileSync(file, JSON.stringify(data), { mode: 0o600 });
  return { dir, file, store: path.join(dir, 'private') };
}
afterEach(() => { vi.restoreAllMocks(); for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

describe('offline CaptionHub HAR evidence', () => {
  it('distinguishes empty capture from zero cues', () => {
    expect(inspectHar(har(), url).report).toMatchObject({ status: 'empty_capture', totalEntries: 0, cueCount: null, credentialsPresent: false, authenticated: false, language: null, revision: null, timecodeFields: null });
  });
  it.each([null, {}, { log: {} }, { log: { entries: {} } }])('rejects invalid HAR shape', value => {
    expect(() => inspectHar(value, url)).toThrow('Expected HAR');
  });
  it('omits arbitrary hosts, URL credentials and tokens from reports and storage', () => {
    const data = har([entry(url + '?token=synthetic-secret'), entry('https://third.example/?token=third-secret'), entry(url.replace('https://', 'https://user:secret@'))]);
    const s = setup(data);
    const result = importHar(s.file, url, s.store);
    expect(result).toMatchObject({ tenantEntries: 1, excludedEntries: 2, credentialsPresent: true, authenticated: false });
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(fs.readFileSync(path.join(result.sessionDirectory, 'capture.har'), 'utf8')).not.toContain('third-secret');
    expect(sessionStatus(result.session, s.store)).toMatchObject({ totalEntries: 3, tenantEntries: 1, excludedEntries: 2 });
  });
  it('never calls fetch during import, status or export', () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden'));
    const s = setup(); const result = importHar(s.file, url, s.store);
    sessionStatus(result.session, s.store);
    const exported = exportResponse(result.session, '0', s.store);
    expect(fs.readFileSync(exported.output, 'utf8')).toBe(body);
    expect(fetch).not.toHaveBeenCalled();
    expect(exported.cuesRead).toBe(false);
    for (const file of ['capture.har', 'session.json', path.basename(exported.output)]) expect(fs.statSync(path.join(result.sessionDirectory, file)).mode & 0o777).toBe(0o600);
    expect(fs.statSync(result.sessionDirectory).mode & 0o777).toBe(0o700);
  });
  it('exports base64 bytes exactly', () => {
    const e = entry(); e.response.content = { text: Buffer.from('synthetic\n你好').toString('base64'), encoding: 'base64' };
    const s = setup(har([e])); const r = importHar(s.file, url, s.store);
    expect(fs.readFileSync(exportResponse(r.session, 0, s.store).output, 'utf8')).toBe('synthetic\n你好');
  });
  it.each(['../../outside', '', 'not-a-session'])('rejects session path traversal', session => {
    expect(() => sessionStatus(session)).toThrow('UUID');
  });
  it('rejects nonprivate and tampered session files', () => {
    const s = setup(); const r = importHar(s.file, url, s.store);
    const file = path.join(r.sessionDirectory, 'capture.har');
    fs.chmodSync(file, 0o644); expect(() => sessionStatus(r.session, s.store)).toThrow('mode 600');
    fs.chmodSync(file, 0o600); fs.appendFileSync(file, ' ');
    expect(() => sessionStatus(r.session, s.store)).toThrow('integrity');
  });
  it('rejects repository storage and symlinked directories', () => {
    const s = setup(); fs.mkdirSync(path.join(s.dir, '.git'));
    expect(() => importHar(s.file, url, s.store)).toThrow('outside Git');
    fs.rmdirSync(path.join(s.dir, '.git'));
    fs.symlinkSync(s.dir, s.store);
    expect(() => importHar(s.file, url, s.store)).toThrow('symlinks');
  });
  it('tolerates platform-symlinked ancestors but not a symlinked store', () => {
    // macOS resolves os.tmpdir() through /var -> /private/var; ancestors outside the private
    // store must not be rejected, or every temp store becomes unusable.
    const s = setup();
    fs.mkdirSync(path.join(s.dir, 'real'));
    fs.symlinkSync(path.join(s.dir, 'real'), path.join(s.dir, 'link'));
    const store = path.join(s.dir, 'link', 'deeper', 'private');
    const r = importHar(s.file, url, store);
    expect(fs.statSync(path.join(store, r.session)).mode & 0o777).toBe(0o700);
    expect(sessionStatus(r.session, store).tenantEntries).toBe(1);
    fs.symlinkSync(path.join(s.dir, 'real'), path.join(s.dir, 'link', 'store-link'));
    expect(() => importHar(s.file, url, path.join(s.dir, 'link', 'store-link'))).toThrow('symlinks');
    fs.mkdirSync(path.join(store, 'nested'), { recursive: true });
    fs.symlinkSync(path.join(s.dir, 'real'), path.join(store, 'nested', 'inner'));
    expect(() => importHar(s.file, url, path.join(store, 'nested', 'inner'))).toThrow('symlinks');
  });
  it('rejects symlinked session files', () => {
    const s = setup(); const r = importHar(s.file, url, s.store);
    const file = path.join(r.sessionDirectory, 'capture.har'); fs.unlinkSync(file); fs.symlinkSync(s.file, file);
    expect(() => sessionStatus(r.session, s.store)).toThrow('regular files');
  });
  it('does not overwrite earlier imports or exports', () => {
    const s = setup(); const a = importHar(s.file, url, s.store); const b = importHar(s.file, url, s.store);
    expect(a.session).not.toBe(b.session);
    expect(exportResponse(a.session, 0, s.store).output).not.toBe(exportResponse(a.session, 0, s.store).output);
  });
  it('rejects absent bodies, invalid indices and encodings', () => {
    const e = entry(); delete e.response.content.text;
    const s = setup(har([e])); const r = importHar(s.file, url, s.store);
    for (const index of ['0', '2']) expect(() => exportResponse(r.session, index, s.store)).toThrow('no captured');
    for (const index of ['-1', '0.5', '../0']) expect(() => exportResponse(r.session, index, s.store)).toThrow('non-negative');
  });
  it('does not expose malformed input text in errors', () => {
    const s = setup(); fs.writeFileSync(s.file, 'synthetic-secret');
    expect(() => importHar(s.file, url, s.store)).toThrow('Cannot read JSON');
    try { importHar(s.file, url, s.store); } catch (e) { expect(e.message).not.toContain('secret'); }
  });
});
