import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { ArgumentError, ConfigError } from '@jackwener/opencli/errors';
import { ORIGIN, parseCaptionSetUrl } from './_read.js';

export const STORE = path.join(os.homedir(), '.opencli', 'captionhub');
const MAX_BYTES = 256 * 1024 * 1024;
const HINT = 'Export a populated HAR with response content after reloading the signed-in caption editor. Capture an already authorized save separately if write support is needed. Keep the HAR private.';

function readJson(file) {
  try {
    if (fs.statSync(file).size > MAX_BYTES) throw new Error();
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch { throw new ArgumentError('Cannot read JSON capture (missing, invalid, or over 256 MiB)', HINT); }
}

// Never print captured URLs, headers, bodies, error text, or HAR metadata.
function captureStatus(total, tenant) {
  if (total === 0) return 'empty_capture';
  if (tenant === 0) return 'no_tenant_entries';
  return 'capture_imported_unverified';
}

function encodingOf(content) {
  if (!content?.encoding) return 'text';
  if (content.encoding === 'base64') return 'base64';
  return 'unsupported';
}

export function inspectHar(har, targetUrl) {
  const target = parseCaptionSetUrl(targetUrl);
  if (!har?.log || !Array.isArray(har.log.entries)) throw new ArgumentError('Expected HAR log.entries array', HINT);
  const entries = [];
  const entryUrls = [];
  let excluded = 0;
  for (const entry of har.log.entries) {
    let url;
    try { url = new URL(entry?.request?.url); } catch { excluded++; continue; }
    if (url.origin !== ORIGIN || url.username || url.password) { excluded++; continue; }
    if (!entry.request || !entry.response || typeof entry.request.method !== 'string') {
      throw new ArgumentError('Malformed tenant HAR entry', HINT);
    }
    entries.push(entry);
    entryUrls.push(url);
  }
  // parseCaptionSetUrl always returns `${ORIGIN}/projects/<id>/caption_sets/<id>`.
  const targetPath = target.url.slice(ORIGIN.length);
  const evidence = entries.map((entry, index) => {
    const req = entry.request;
    const content = entry.response.content;
    const url = entryUrls[index];
    return {
      index,
      method: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(req.method) ? req.method : 'OTHER',
      httpStatus: Number.isInteger(entry.response.status) ? entry.response.status : null,
      isTargetPage: url.pathname.replace(/\/$/, '') === targetPath,
      requestCredentialsPresent: (Array.isArray(req.cookies) && req.cookies.some(c => typeof c?.value === 'string' && c.value.length > 0)) ||
        (Array.isArray(req.headers) && req.headers.some(h => ['cookie', 'authorization'].includes(String(h?.name).toLowerCase()) && typeof h.value === 'string' && h.value.length > 0)),
      responseBodyPresent: typeof content?.text === 'string' && content.text.length > 0,
      responseEncoding: encodingOf(content),
    };
  });
  return {
    target, entries,
    report: {
      ...target, status: captureStatus(har.log.entries.length, entries.length),
      totalEntries: har.log.entries.length, tenantEntries: entries.length, excludedEntries: excluded,
      credentialsPresent: evidence.some(e => e.requestCredentialsPresent), authenticated: false,
      cueCount: null, language: null, revision: null, timecodeFields: null,
      capabilities: { offlineEvidence: true, rawResponseExport: true, liveRead: false, captions: false, fillDryRun: false, update: false },
      evidence, nextStep: HINT,
    },
  };
}

const inside = (child, parent) => child === parent || child.startsWith(parent + path.sep);

function privateDirectory(dir, boundary = dir) {
  const absolute = path.resolve(dir);
  const root = path.resolve(boundary);
  if (!inside(absolute, root)) throw new ConfigError('CaptionHub private storage boundary is inconsistent');
  // Check every existing component before mkdir. Repositories are rejected anywhere on the
  // path; symlinks only inside the private store, because platform roots such as macOS
  // `/var` and `/tmp` are themselves symlinks and rejecting those would forbid temp stores.
  let current = path.parse(absolute).root;
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (fs.existsSync(path.join(current, '.git'))) throw new ConfigError('CaptionHub private storage must be outside Git repositories');
    if (!inside(current, root)) continue;
    try {
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new ConfigError('CaptionHub private storage requires real directories, not symlinks');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  fs.mkdirSync(absolute, { recursive: true, mode: 0o700 });
  fs.chmodSync(absolute, 0o700);
  return absolute;
}

export function writePrivate(file, data) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
}

export function importHar(file, url, store = STORE) {
  const har = readJson(file);
  const { target, entries, report } = inspectHar(har, url);
  const root = privateDirectory(store);
  const session = randomUUID();
  const dir = privateDirectory(path.join(root, session), root);
  const capture = JSON.stringify({ log: { version: '1.2', entries } });
  writePrivate(path.join(dir, 'capture.har'), capture);
  writePrivate(path.join(dir, 'session.json'), JSON.stringify({ version: 1, target, report, captureSha256: createHash('sha256').update(capture).digest('hex') }, null, 2));
  return { ...report, session, sessionDirectory: dir };
}

export function loadCapture(session, store = STORE) {
  if (typeof session !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(session)) throw new ArgumentError('Expected the session UUID returned by har-import');
  const dir = privateDirectory(path.join(store, session), store);
  for (const name of ['session.json', 'capture.har']) {
    let stat;
    try { stat = fs.lstatSync(path.join(dir, name)); } catch { throw new ConfigError('CaptionHub capture session not found'); }
    if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o600) throw new ConfigError('CaptionHub session files must be regular files with mode 600');
  }
  const meta = readJson(path.join(dir, 'session.json'));
  const bytes = fs.readFileSync(path.join(dir, 'capture.har'));
  if (meta.version !== 1 || createHash('sha256').update(bytes).digest('hex') !== meta.captureSha256) throw new ConfigError('CaptionHub capture integrity check failed; import the HAR again');
  const inspected = inspectHar(readJson(path.join(dir, 'capture.har')), meta.target?.url);
  // Original totals include excluded hosts, whose contents were never saved.
  return { dir, inspected, report: { ...inspected.report, totalEntries: meta.report.totalEntries, excludedEntries: meta.report.excludedEntries, status: meta.report.status } };
}

export function sessionStatus(session, store = STORE) {
  return { ...loadCapture(session, store).report, session };
}

export function exportResponse(session, index, store = STORE) {
  if (!/^(0|[1-9][0-9]*)$/.test(String(index))) throw new ArgumentError('Entry must be a non-negative integer from status.evidence');
  const { dir, inspected } = loadCapture(session, store);
  const content = inspected.entries[Number(index)]?.response?.content;
  if (typeof content?.text !== 'string' || !content.text.length) throw new ArgumentError('This entry has no captured response body');
  if (content.encoding && content.encoding !== 'base64') throw new ArgumentError('Unsupported HAR response encoding');
  if (content.encoding === 'base64' && !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(content.text)) throw new ArgumentError('Invalid base64 response body');
  const bytes = Buffer.from(content.text, content.encoding === 'base64' ? 'base64' : 'utf8');
  const output = path.join(dir, `response-${index}-${randomUUID()}.bin`);
  writePrivate(output, bytes);
  return { session, entry: Number(index), output, bytes: bytes.length, format: 'raw_response', cuesRead: false };
}
