import { cli, Strategy } from '@jackwener/opencli/registry';
import { exportCaptions } from './_captions.js';
export const command = cli({
  site: 'captionhub', name: 'captions', access: 'read',
  description: 'Export native captions from the captured editor page to private JSON',
  domain: 'ted.captionhub.com', strategy: Strategy.LOCAL, browser: false, defaultFormat: 'json',
  args: [{ name: 'session', required: true, help: 'Capture session UUID' }],
  func: async kwargs => exportCaptions(kwargs.session),
});
