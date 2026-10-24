import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { cli, Strategy } from '@jackwener/opencli/registry';
import { ArgumentError } from '@jackwener/opencli/errors';
import { Page } from '../../dist/src/browser/page.js';
import { loadCapture, writePrivate } from './_har.js';
import { readLive, editability } from './_live.js';

const args = [
  { name: 'session', required: true, help: 'Existing private capture session UUID for target and storage' },
  { name: 'browser-session', required: true, help: 'OpenCLI browser session containing the authenticated editor' },
  { name: 'context', required: true, help: 'Explicit connected browser context ID from doctor' },
  { name: 'tab', required: true, help: 'Exact editor targetId from browser open/tab list' },
];
function context(kwargs) {
  const { dir, inspected } = loadCapture(kwargs.session);
  const page = new Page(kwargs['browser-session'], undefined, kwargs.context);
  page.setActivePage(kwargs.tab);
  return { dir, page, target: inspected.target };
}
export const readCommand = cli({
  site: 'captionhub', name: 'live-read', access: 'read',
  description: 'Back up a fresh authenticated editor snapshot through an explicitly targeted browser bridge and report whether the set is editable',
  domain: 'ted.captionhub.com', strategy: Strategy.LOCAL, browser: false, defaultFormat: 'json', args,
  func: async kwargs => {
    const { dir, page, target } = context(kwargs);
    const snapshot = await readLive(page, target.url);
    const output = path.join(dir, `live-${randomUUID()}.json`);
    writePrivate(output, JSON.stringify(snapshot, null, 2));
    return { output, live: true, cueCount: snapshot.captions.length, snapshotRevision: snapshot.snapshotRevision, ...editability(snapshot) };
  },
});
// Fail closed until an authenticated save/readback/restore has been verified.
// No environment flag bypass: enabling writes requires a reviewed code change.
export const fillCommand = cli({
  site: 'captionhub', name: 'live-fill', access: 'write',
  description: 'Disabled: authenticated save/readback/restore has not been verified',
  domain: 'ted.captionhub.com', strategy: Strategy.LOCAL, browser: false, defaultFormat: 'json',
  args: [...args, { name: 'file', required: true, help: 'Reserved for future verified live edits' }],
  func: async () => {
    throw new ArgumentError('Live CaptionHub writes are disabled: authenticated save/readback/restore is unverified; use fill --dry-run');
  },
});
