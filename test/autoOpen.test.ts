import { describe, expect, it } from 'vitest';
import { isReturnVisit, shouldAutoOpenWeb } from '../src/core/autoOpen';
import { autoOpenView, autoOpenWanted, setupBadge, fileNameFromUrl, isLoadableSource, shouldAutoOpen } from '../src/core/autoOpen';

describe('shouldAutoOpen', () => {
  it.each([
    'file:///var/log/app.log',
    'file:///C:/logs/server.LOG',
    'file:///tmp/app.log.3',
    'file:///tmp/app.log.gz',
    'file:///tmp/worker.out',
    'file:///tmp/events.jsonl',
    'file:///tmp/my%20app.log',
  ])('opens %s', (url) => expect(shouldAutoOpen(url)).toBe(true));

  it.each([
    'file:///home/me/notes.txt',
    'file:///home/me/report.pdf',
    'file:///home/me/catalog.html',
    'https://example.com/app.log',
    'chrome-extension://abc/viewer.html',
    'not a url',
  ])('leaves %s alone', (url) => expect(shouldAutoOpen(url)).toBe(false));
});

describe('isLoadableSource', () => {
  it('allows file and web URLs only', () => {
    expect(isLoadableSource('file:///a.log')).toBe(true);
    expect(isLoadableSource('https://x.dev/a.log')).toBe(true);
    expect(isLoadableSource('javascript:alert(1)')).toBe(false);
    expect(isLoadableSource('data:text/plain,hi')).toBe(false);
    expect(isLoadableSource('')).toBe(false);
  });
});

describe('fileNameFromUrl', () => {
  it('takes the last path segment', () => {
    expect(fileNameFromUrl('file:///var/log/my%20app.log')).toBe('my app.log');
    expect(fileNameFromUrl('https://x.dev/logs/a.log.gz?sig=1')).toBe('a.log.gz');
    expect(fileNameFromUrl('https://x.dev/')).toBe('download.log');
  });
});

describe('autoOpenView', () => {
  const ready = { wanted: true, hasPermission: true, fileAccess: true };

  it('is on by default once Chrome lets Grepsy read local files', () => {
    expect(autoOpenView(ready)).toMatchObject({ on: true, button: 'Turn off', showStep: false });
  });

  it('shows the file access step until the user turns it on', () => {
    const v = autoOpenView({ ...ready, fileAccess: false });
    expect(v).toMatchObject({ on: false, button: 'Turn off', showStep: true });
    expect(v.status).toMatch(/One step left/);
  });

  it('stays off, with no step, when the user turned it off', () => {
    expect(autoOpenView({ ...ready, wanted: false })).toMatchObject({ on: false, button: 'Turn on', showStep: false });
    expect(autoOpenView({ ...ready, wanted: false, fileAccess: false }).showStep).toBe(false);
  });

  it('asks again if the file permission was removed', () => {
    expect(autoOpenView({ ...ready, hasPermission: false })).toMatchObject({ on: false, button: 'Allow' });
  });
});

describe('autoOpenWanted', () => {
  it('defaults to on', () => {
    expect(autoOpenWanted(undefined)).toBe(true);
    expect(autoOpenWanted(true)).toBe(true);
    expect(autoOpenWanted(false)).toBe(false);
  });
});

describe('shouldAutoOpenWeb', () => {
  it('takes log-named web links', () => {
    expect(shouldAutoOpenWeb('https://raw.githubusercontent.com/logpai/loghub/refs/heads/master/Hadoop/Hadoop_2k.log')).toBe(true);
    expect(shouldAutoOpenWeb('http://ci.local/build/42/output.out?raw=1')).toBe(true);
  });
  it('skips pages and local files', () => {
    expect(shouldAutoOpenWeb('https://github.com/logpai/loghub/blob/master/Hadoop/README.md')).toBe(false);
    expect(shouldAutoOpenWeb('https://example.com/')).toBe(false);
    expect(shouldAutoOpenWeb('file:///var/log/app.log')).toBe(false);
    expect(shouldAutoOpenWeb('not a url')).toBe(false);
  });
});

describe('isReturnVisit', () => {
  it('lets Back from the viewer land on the log', () => {
    expect(isReturnVisit('https://x.dev/a.log', 'https://x.dev/a.log')).toBe(true);
    expect(isReturnVisit('https://x.dev/b.log', 'https://x.dev/a.log')).toBe(false);
    expect(isReturnVisit('https://x.dev/a.log', undefined)).toBe(false);
  });
});

describe('setupBadge', () => {
  it('shows "!" while auto-open waits on file access', () => {
    expect(setupBadge(true, false, 'Grepsy')).toEqual({ text: '!', title: 'Grepsy: one step left to open .log files' });
  });

  it('is clear once file access is on, or when the user turned auto-open off', () => {
    expect(setupBadge(true, true, 'Grepsy')).toEqual({ text: '', title: 'Grepsy' });
    expect(setupBadge(false, false, 'Grepsy')).toEqual({ text: '', title: 'Grepsy' });
  });
});
