import { describe, it, expect } from 'vitest';
import { fillCommand } from './live.js';
import { assertCurrent, assertEditable, executeLiveFill, putOnce, readLive, verifyReadback } from './_live.js';
const url = 'https://ted.captionhub.com/projects/aaaaaaaaaaaa/caption_sets/bbbbbbbbbbbb';
const cue = { id: 1, caption_set_id: 2, in_frame: 1, out_frame: 9, text: 'Old', document_json: { type: 'captionText', content: [{ type: 'text', text: 'Old' }] }, word_count: 1 };
const raw = () => ({caption_set:{id:2,slug:'bbbbbbbbbbbb',project_slug:'aaaaaaaaaaaa',noedit:false,lock_timeline:false,workflow_state:'in_review',approved:false,project:{ticks_per_second:24000,ticks_per_frame:1001}},policies:{edit_captions:true},captions:[structuredClone(cue)]});
const html = r => `<script>window.__INITIAL_PACK_DATA__.edit_captions = ${JSON.stringify(r)};</script>`;
async function fixture() { const r=raw(); const p={evaluate:async()=>html(r)};return {r,p,s:await readLive(p,url)}; }
describe('authenticated CaptionHub guarded protocol (synthetic only)',()=>{
  it('reads exact HTML bootstrap and keeps native lock data',async()=>{const {s}=await fixture();expect(s.live).toBe(true);expect(s.bootstrap.caption_set.lock_timeline).toBe(false);assertEditable(s);});
  it('rejects readonly and timeline locks',async()=>{const {s}=await fixture();s.bootstrap.caption_set.lock_timeline=true;expect(()=>assertEditable(s)).toThrow();s.bootstrap.caption_set.lock_timeline=false;s.captionSet.noedit=true;expect(()=>assertEditable(s)).toThrow();});
  it('detects current text, timing and timestamp conflicts',async()=>{const {s}=await fixture();for(const field of ['text','in_frame']){const n=structuredClone(s);n.captions[0][field]='changed';expect(()=>assertCurrent(s,n)).toThrow(/conflict/);}const n=structuredClone(s);n.captionSet.latestUpdatedCaptionAt='later';expect(()=>assertCurrent(s,n)).toThrow(/conflict/);});
  it('rejects readback timing, workflow and unrelated cue changes',async()=>{const {s}=await fixture();for(const field of ['in_frame','text']){const n=structuredClone(s);n.captions[0][field]='wrong';expect(()=>verifyReadback(s,n,cue)).toThrow();}const n=structuredClone(s);n.bootstrap.caption_set.approved=true;expect(()=>verifyReadback(s,n,cue)).toThrow(/workflow/);});
  it('does not retry an uncertain PUT',async()=>{let calls=0;await expect(putOnce({evaluateOnce:async()=>{calls++;throw Error('lost');}},{url},cue)).rejects.toThrow('lost');expect(calls).toBe(1);});
  it('persists backup before save and verifies sequential readback',async()=>{const {r,p,s}=await fixture();const events=[];p.evaluateOnce=async code=>{expect(code).toContain('context=TEXT_CHANGE');expect(code).toContain('X-CSRF-Token');expect(events).toEqual(['backup','plan','attempt']);r.captions[0].text='New';r.captions[0].document_json.content[0].text='New';return {status:200,ok:true};};const result=await executeLiveFill({page:p,snapshot:s,input:{snapshotRevision:s.snapshotRevision,edits:[{id:1,expectedOld:'Old',document_json:{type:'captionText',content:[{type:'text',text:'New'}]}}]},persist:async k=>events.push(k)});expect(result.completed).toEqual([1]);expect(events).toEqual(['backup','plan','attempt','response','readback']);});
  it('does not send on conflict or failed backup',async()=>{const {r,p,s}=await fixture();let calls=0;p.evaluateOnce=async()=>{calls++;};const opts={page:p,snapshot:s,input:{snapshotRevision:s.snapshotRevision,edits:[{id:1,expectedOld:'Old',document_json:{type:'captionText',content:[{type:'text',text:'New'}]}}]},persist:async()=>{}};r.captions[0].in_frame=2;await expect(executeLiveFill(opts)).rejects.toThrow(/conflict/);await expect(executeLiveFill({...opts,persist:async()=>{throw Error('disk');}})).rejects.toThrow('disk');expect(calls).toBe(0);});
});

describe('live bridge release guards', () => {
  it('disables the public write command before input or browser access', async () => {
    const kwargs = new Proxy({}, { get() { throw Error('Input touched'); } });
    await expect(fillCommand.func(kwargs)).rejects.toThrow(/writes are disabled/);
  });
  it('rejects workflow-only bootstrap changes before saving', async () => {
    const {r, p, s} = await fixture();
    r.caption_set.approved = true;
    const fresh = await readLive(p, url);
    expect(() => assertCurrent(s, fresh)).toThrow(/conflict/);
  });
  it('rejects word-count drift on an unrelated cue', async () => {
    const {s} = await fixture();
    s.captions.push({...structuredClone(cue), id: 3});
    const after = structuredClone(s);
    after.captions[1].word_count = 99;
    expect(() => verifyReadback(s, after, cue)).toThrow(/cue mismatch/);
  });
  it('allows server-derived word count only for the edited cue', async () => {
    const {s} = await fixture();
    const after = structuredClone(s);
    after.captions[0].word_count = 2;
    expect(() => verifyReadback(s, after, cue)).not.toThrow();
  });
});
