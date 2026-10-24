import { cli, Strategy } from '@jackwener/opencli/registry';
import { fillDryRun } from './_captions.js';
export const command = cli({
  site: 'captionhub', name: 'fill', access: 'read',
  description: 'Create a private conflict-checked offline edit plan; live writes disabled',
  domain: 'ted.captionhub.com', strategy: Strategy.LOCAL, browser: false, defaultFormat: 'json',
  args: [
    { name: 'session', required: true, help: 'Capture session UUID' },
    { name: 'file', required: true, help: 'JSON with snapshotRevision and edits' },
    { name: 'dry-run', type: 'boolean', default: false, help: 'Required; never sends updates' },
  ],
  func: async kwargs => fillDryRun(kwargs.session, kwargs.file, kwargs['dry-run']),
});
