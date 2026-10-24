import { cli, Strategy } from '@jackwener/opencli/registry';
import { parseCaptionSetUrl, probeCaptionSet } from './_read.js';

export const command = cli({
  site: 'captionhub', name: 'probe', access: 'read',
  description: 'Validate a TED CaptionHub URL and probe public access (no login or subtitle API)',
  domain: 'ted.captionhub.com', strategy: Strategy.LOCAL, browser: false,
  defaultFormat: 'json',
  args: [
    { name: 'url', positional: true, required: true, help: 'TED CaptionHub /projects/<id>/caption_sets/<id> URL' },
    { name: 'offline', type: 'bool', default: false, help: 'Only parse the URL; make no network request' },
  ],
  columns: ['projectId', 'captionSetId', 'status', 'httpStatus'],
  func: async (kwargs) => kwargs.offline
    ? { ...parseCaptionSetUrl(kwargs.url), status: 'url_valid', authenticated: false, cuesRead: false }
    : probeCaptionSet(kwargs.url),
});
