import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn(), detail: vi.fn(), save: vi.fn() }));
vi.mock('node:child_process', async (original) => ({ ...await original(), spawn: mocks.spawn, execFile: mocks.execFile }));
vi.mock('./_api.js', async (original) => ({ ...await original(), getTaskDetail: mocks.detail, saveSession: mocks.save }));
import { command } from './login.js';

let profile;
let page;
let taskSpace;
let scripts;
beforeEach(() => {
  vi.resetAllMocks();
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'webcat-login-test-'));
  scripts = [];
  page = {
    label: 'p1',
    url: vi.fn().mockResolvedValue('http://127.0.0.1:43210/fixture'),
    title: vi.fn().mockResolvedValue('persistent marker'),
    cdp: vi.fn().mockResolvedValue({ cookies: [{ name: 'CASID', value: 'synthetic', domain: '.iol8.com' }] }),
  };
  taskSpace = vi.fn().mockResolvedValue({ spaceId: 42, ownership: 'agent', page: (label) => {
    if (label !== 'p1') throw new Error('Unexpected page');
    return page;
  } });
  mocks.spawn.mockImplementation(() => { throw new Error('Intercepted Chrome launch'); });
  mocks.execFile.mockImplementation((binary, args, options, callback) => {
    if (binary !== 'ego-browser' || args[0] !== 'nodejs' || args[1] !== '-e') throw new Error('Unexpected executable');
    scripts.push(args[2]);
    const lines = [];
    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    new AsyncFunction('taskSpace', 'console', args[2])(taskSpace, { log: (...values) => lines.push(values.join(' ')) })
      .then(() => callback(null, `${lines.join('\n')}\n`, ''))
      .catch((error) => callback(error, '', ''));
  });
  mocks.detail.mockResolvedValue({ docId: 'synthetic-doc', taskId: 'synthetic-task' });
  mocks.save.mockImplementation((session) => session);
});
afterEach(() => {
  vi.unstubAllGlobals();
  fs.rmSync(profile, { recursive: true, force: true });
});

describe('WebCAT browser selection and scoped ego-lite connection', () => {
  it('reuses the requested ego-lite p1 on consecutive checks without launching Chrome or reading cookies', async () => {
    const first = await command.func({ space: 42, check: true, timeout: 1 });
    const second = await command.func({ space: 42, check: true, timeout: 1 });
    expect(first).toMatchObject({ status: 'browser_ready', browser: 'ego-lite', space: 42, page: 'p1', title: 'persistent marker' });
    expect(second).toEqual(first);
    expect(taskSpace.mock.calls).toEqual([[42], [42]]);
    expect(page.cdp).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('accepts the installed ego-browser result channel on stderr', async () => {
    const run = mocks.execFile.getMockImplementation();
    mocks.execFile.mockImplementation((binary, args, options, callback) =>
      run(binary, args, options, (error, stdout) => callback(error, '', stdout)));
    await expect(command.func({ space: 42, check: true })).resolves.toMatchObject({ status: 'browser_ready', title: 'persistent marker' });
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('rejects malformed output without exposing subprocess data or falling back', async () => {
    mocks.execFile.mockImplementation((binary, args, options, callback) => callback(null, 'private synthetic output', ''));
    await expect(command.func({ space: 42, check: true })).rejects.toThrow(/no usable result/);
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('stops on user ownership before accessing p1', async () => {
    const forbiddenPage = vi.fn(() => { throw new Error('must not access'); });
    taskSpace.mockResolvedValue({ spaceId: 42, ownership: 'user', page: forbiddenPage });
    await expect(command.func({ space: 42, check: true })).rejects.toThrow(/not under agent control/);
    expect(forbiddenPage).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it.each([{ close: true }, { url: 'https://example.com' }])('never navigates or closes the reused ego-lite page: %j', async (options) => {
    await expect(command.func({ space: 42, ...options })).rejects.toThrow(/ego-browser/);
    expect(mocks.execFile).not.toHaveBeenCalled();
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('requires an explicit ego-lite TaskSpace instead of inspecting existing tabs or starting Chrome', async () => {
    await expect(command.func({ timeout: 1 })).rejects.toThrow(/--space/);
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.execFile).not.toHaveBeenCalled();
  });

  it('gives an actionable ego-lite error without automatic Chrome fallback', async () => {
    mocks.execFile.mockImplementation((binary, args, options, callback) => callback(Object.assign(new Error('missing'), { code: 'ENOENT' }), '', ''));
    await expect(command.func({ space: 42, check: true })).rejects.toThrow(/ego-browser.*--browser chrome/s);
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it.each([{ browser: 'chrome' }, { chrome: '/usr/bin/true' }, { profile: 'explicit' }])('keeps explicit Chrome selection: %j', async (selection) => {
    await expect(command.func({ ...selection, profile, timeout: 1 })).rejects.toThrow('Intercepted Chrome launch');
    expect(mocks.spawn).toHaveBeenCalledOnce();
    expect(mocks.spawn.mock.calls[0][1]).toContain(`--user-data-dir=${profile}`);
    if (selection.chrome) expect(mocks.spawn.mock.calls[0][0]).toBe('/usr/bin/true');
    expect(mocks.execFile).not.toHaveBeenCalled();
  });

  it('keeps an explicit CDP endpoint without starting either browser', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('synthetic unreachable CDP')));
    await expect(command.func({ cdp: 'http://127.0.0.1:1', chrome: '/usr/bin/true' })).rejects.toThrow(/Could not reach CDP endpoint/);
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.execFile).not.toHaveBeenCalled();
  });

  it.each([{ browser: 'invalid' }, { browser: 'ego-lite', chrome: '/usr/bin/true' }, { browser: 'chrome', space: 42 }, { space: -1 }])('rejects invalid or conflicting selection before any launch: %j', async (selection) => {
    await expect(command.func(selection)).rejects.toThrow();
    expect(mocks.spawn).not.toHaveBeenCalled();
    expect(mocks.execFile).not.toHaveBeenCalled();
  });

  it('captures only the selected editor page cookies and saves the existing session format', async () => {
    page.url.mockResolvedValue('https://webcat-dl.iol8.com/?ck=synthetic-key');
    const result = await command.func({ space: 42 });
    expect(result).toMatchObject({ status: 'session_saved', ck: 'synthetic-key', docId: 'synthetic-doc' });
    expect(page.cdp).toHaveBeenCalledWith('Network.getCookies', { urls: ['https://webcat-dl.iol8.com/?ck=synthetic-key'] });
    expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ ck: 'synthetic-key', cookies: [{ name: 'CASID', value: 'synthetic', domain: '.iol8.com', path: '/' }] }));
    expect(mocks.spawn).not.toHaveBeenCalled();
  });

  it('rejects a non-editor page before reading any cookies or calling WebCAT', async () => {
    await expect(command.func({ space: 42 })).rejects.toThrow(/WebCAT.*p1/);
    expect(page.cdp).not.toHaveBeenCalled();
    expect(mocks.detail).not.toHaveBeenCalled();
  });
});
