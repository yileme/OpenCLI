import { ArgumentError, CommandExecutionError } from '@jackwener/opencli/errors';

export const CAPTIONHUB_DOMAIN = 'ted.captionhub.com';
export const ORIGIN = `https://${CAPTIONHUB_DOMAIN}`;

// Only the tenant and document URL shape observed during discovery are supported.
export function parseCaptionSetUrl(input) {
  let url;
  try { url = new URL(String(input)); } catch { throw new ArgumentError('Expected a TED CaptionHub caption-set HTTPS URL'); }
  const match = /^\/projects\/([a-f0-9]{12})\/caption_sets\/([a-f0-9]{12})\/?$/.exec(url.pathname);
  if (url.origin !== ORIGIN || url.username || url.password || !match || url.search || url.hash) {
    throw new ArgumentError('Expected https://ted.captionhub.com/projects/<12-hex-id>/caption_sets/<12-hex-id> without credentials, query, or fragment');
  }
  return { url: `${ORIGIN}/projects/${match[1]}/caption_sets/${match[2]}`, projectId: match[1], captionSetId: match[2] };
}

export async function probeCaptionSet(input, fetchImpl = globalThis.fetch) {
  const target = parseCaptionSetUrl(input);
  let response;
  try {
    response = await fetchImpl(target.url, {
      method: 'GET', redirect: 'manual', credentials: 'omit',
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new CommandExecutionError('CaptionHub access probe failed', 'Check network access and retry. No authentication or cue read was performed.');
  }
  // A successful page GET does not establish authentication or a cue schema.
  const status = response.status === 401 ? 'auth_required'
    : response.status === 403 ? 'forbidden'
    : response.status >= 300 && response.status < 400 ? 'redirect'
    : response.ok ? 'reachable_unverified' : 'http_error';
  return {
    ...target, status, httpStatus: response.status,
    authenticated: false, cuesRead: false,
    nextStep: 'This unauthenticated probe does not inspect your browser login. In the already signed-in browser, open this caption set and inspect authenticated read requests before extending the adapter.',
  };
}
