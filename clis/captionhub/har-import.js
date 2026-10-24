import { cli, Strategy } from '@jackwener/opencli/registry';
import { importHar } from './_har.js';

export const command = cli({
  site: 'captionhub', name: 'har-import', access: 'read',
  description: 'Import a private offline HAR capture; report evidence without exposing credentials',
  domain: 'ted.captionhub.com', strategy: Strategy.LOCAL, browser: false,
  defaultFormat: 'json',
  args: [{ name: 'file', required: true, help: 'Path to HAR file with response content' }, { name: 'url', required: true, help: 'TED caption-set URL' }],
  func: async (kwargs) => importHar(kwargs.file, kwargs.url),
});
