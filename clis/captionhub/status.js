import { cli, Strategy } from '@jackwener/opencli/registry';
import { sessionStatus } from './_har.js';
import { readCapturedCaptions } from './_captions.js';

export function captionStatus(session) {
  const report = sessionStatus(session);
  try {
    const { snapshot } = readCapturedCaptions(session);
    return { ...report, status: 'captured_captions_available', cueCount: snapshot.captions.length,
      language: snapshot.captionSet.language, revision: snapshot.captionSet.latestUpdatedCaptionAt,
      snapshotRevision: snapshot.snapshotRevision, timecodeFields: ['in_frame', 'out_frame', 'in_time', 'out_time'],
      capabilities: { ...report.capabilities, captions: true, fillDryRun: true },
      nextStep: 'Use captions to export native data and fill --dry-run for supported text-node edits. Offline snapshot only; live updates disabled.' };
  } catch { return report; }
}
export const command = cli({
  site: 'captionhub', name: 'status', access: 'read',
  description: 'Inspect an imported CaptionHub capture and parsed caption availability offline',
  domain: 'ted.captionhub.com', strategy: Strategy.LOCAL, browser: false,
  defaultFormat: 'json',
  args: [{ name: 'session', required: true, help: 'Capture session UUID from har-import' }],
  func: async (kwargs) => captionStatus(kwargs.session),
});
