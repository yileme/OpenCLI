import { describe, expect, it, vi } from 'vitest';
import { parseCaptionSetUrl, probeCaptionSet } from './_read.js';
import { command } from './probe.js';

const url = 'https://ted.captionhub.com/projects/ce5348c24b88/caption_sets/8c08bcc1b2d8';
describe('CaptionHub discovery-only adapter', () => {
  it('extracts exact IDs and canonicalizes a trailing slash', () => {
    expect(parseCaptionSetUrl(`${url}/`)).toEqual({ url, projectId: 'ce5348c24b88', captionSetId: '8c08bcc1b2d8' });
  });
  it.each([
    url.replace('https:', 'http:'), url.replace('ted.captionhub.com', 'evil.example'),
    url.replace('ted.captionhub.com', 'ted.captionhub.com.evil.example'),
    url.replace('https://', 'https://user:password@'), `${url}?token=secret`, `${url}#editor`,
    url.replace('8c08bcc1b2d8', 'invalid'), 'not a url',
  ])('rejects unsupported or credential-bearing URL %s', (value) => {
    expect(() => parseCaptionSetUrl(value)).toThrow();
  });
  it('offline parsing cannot make network requests', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected network'));
    try {
      expect(await command.func({ url, offline: true })).toMatchObject({ status: 'url_valid', authenticated: false, cuesRead: false });
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });
  it.each([[401, 'auth_required'], [403, 'forbidden'], [302, 'redirect'], [200, 'reachable_unverified'], [500, 'http_error']])('classifies HTTP %s without claiming cue access', async (code, status) => {
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: code }));
    expect(await probeCaptionSet(url, fetch)).toMatchObject({ status, httpStatus: code, authenticated: false, cuesRead: false });
    expect(fetch).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({ method: 'GET', redirect: 'manual', credentials: 'omit', headers: { Accept: 'application/json' } }));
  });
  it('fails closed before fetching invalid origins', async () => {
    const fetch = vi.fn();
    await expect(probeCaptionSet('https://evil.example/', fetch)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('reports transport failure without exposing response or credentials', async () => {
    await expect(probeCaptionSet(url, vi.fn().mockRejectedValue(new Error('secret')))).rejects.toThrow('CaptionHub access probe failed');
  });
});
