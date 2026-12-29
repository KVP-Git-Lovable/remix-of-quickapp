import { describe, expect, it } from 'vitest';
import { latestInstaller, sizeText } from './tallyConnectorDownload';

const file = (name: string, size?: number) => ({ name, metadata: size === undefined ? null : { size } });

describe('latestInstaller', () => {
  it('offers the highest version, compared number by number', () => {
    const newest = latestInstaller([
      file('QuickApp-Tally-Connector-Setup-0.7.0.exe', 121587018),
      file('QuickApp-Tally-Connector-Setup-0.10.0.exe', 130000000),
      file('QuickApp-Tally-Connector-Setup-0.9.12.exe', 125000000),
    ]);
    expect(newest).toEqual({ name: 'QuickApp-Tally-Connector-Setup-0.10.0.exe', version: '0.10.0', bytes: 130000000 });
  });

  it('prefers a higher first number over higher later ones', () => {
    const newest = latestInstaller([file('QuickApp-Tally-Connector-Setup-1.0.0.exe', 5), file('QuickApp-Tally-Connector-Setup-0.99.99.exe', 5)]);
    expect(newest?.version).toBe('1.0.0');
  });

  it('ignores every file that is not an installer with a version in its name', () => {
    const newest = latestInstaller([
      file('QuickApp-Tally-Connector-Setup.exe', 121587018),
      file('QuickApp-Tally-Connector-Setup-0.7.0.exe.blockmap', 127543),
      file('QuickApp-Tally-Connector-Setup-9.9.9.exe.part1of3', 40000000),
      file('quickapp-tally-connector-setup-9.9.9.exe', 1),
      file('Other-Setup-9.9.9.exe', 1),
      file('old'),
      file('QuickApp-Tally-Connector-Setup-0.6.2.exe', 121582849),
    ]);
    expect(newest?.name).toBe('QuickApp-Tally-Connector-Setup-0.6.2.exe');
  });

  it('gives nothing when the bucket holds no installer, as for someone who is not a system administrator', () => {
    expect(latestInstaller([])).toBeNull();
    expect(latestInstaller([file('readme.txt', 10)])).toBeNull();
  });

  it('leaves the size open when the storage does not report one', () => {
    expect(latestInstaller([file('QuickApp-Tally-Connector-Setup-0.7.0.exe')])?.bytes).toBeNull();
    expect(latestInstaller([{ name: 'QuickApp-Tally-Connector-Setup-0.7.0.exe', metadata: { size: 'unknown' } }])?.bytes).toBeNull();
  });
});

describe('sizeText', () => {
  it('rounds to whole megabytes', () => {
    expect(sizeText(121587018)).toBe('116 MB');
    expect(sizeText(1024 * 1024)).toBe('1 MB');
  });

  it('says nothing about an unknown size and does not show 0 MB', () => {
    expect(sizeText(null)).toBe('');
    expect(sizeText(200_000)).toBe('less than 1 MB');
  });
});
