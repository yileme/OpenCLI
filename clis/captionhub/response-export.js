import { cli, Strategy } from '@jackwener/opencli/registry';
import { exportResponse } from './_har.js';

export const command = cli({
  site: 'captionhub', name: 'response-export', access: 'read',
  description: 'Export one captured tenant response privately (raw evidence, not parsed captions)',
  domain: 'ted.captionhub.com', strategy: Strategy.LOCAL, browser: false,
  defaultFormat: 'json',
  args: [{ name: 'session', required: true, help: 'Capture session UUID' }, { name: 'entry', required: true, help: 'Entry index from status.evidence' }],
  func: async (kwargs) => exportResponse(kwargs.session, kwargs.entry),
});
