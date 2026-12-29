/**
 * The installer of the Windows connector, offered on the Tally Connector page.
 *
 * Installers are files in a private storage bucket, one per version. The page
 * offers the one with the highest version number, so a new connector is
 * released by uploading one file and no code changes. Only system
 * administrators can see the files (storage rule in
 * supabase/migrations/20261218120000_tally_connector_download.sql).
 */

export const INSTALLER_BUCKET = 'tally-connector';

/** How long a download link works. A slow connection must be able to finish, or to resume, within it. */
export const DOWNLOAD_LINK_SECONDS = 60 * 60;

/** The only file names that are offered: QuickApp-Tally-Connector-Setup-<version>.exe */
const INSTALLER_NAME = /^QuickApp-Tally-Connector-Setup-(\d+)\.(\d+)\.(\d+)\.exe$/;

export interface ConnectorInstaller {
  /** The file's name in the bucket, which is also the name it is saved under. */
  name: string;
  version: string;
  /** Null when the storage did not report a size. */
  bytes: number | null;
}

interface StoredFile {
  name: string;
  metadata?: Record<string, unknown> | null;
}

const isNewer = (candidate: number[], current: number[]) => {
  for (let index = 0; index < candidate.length; index += 1) {
    if (candidate[index] !== current[index]) return candidate[index] > current[index];
  }
  return false;
};

/** The installer with the highest version among the files of the bucket. Files with any other name are ignored. */
export function latestInstaller(files: StoredFile[]): ConnectorInstaller | null {
  let newest: { numbers: number[]; installer: ConnectorInstaller } | null = null;
  for (const file of files) {
    const match = INSTALLER_NAME.exec(file.name);
    if (!match) continue;
    const numbers = match.slice(1).map(Number);
    if (newest && !isNewer(numbers, newest.numbers)) continue;
    const size = Number(file.metadata?.size);
    newest = {
      numbers,
      installer: { name: file.name, version: numbers.join('.'), bytes: Number.isFinite(size) && size > 0 ? size : null },
    };
  }
  return newest?.installer ?? null;
}

/** "116 MB". Empty when the size is not known. */
export function sizeText(bytes: number | null): string {
  if (!bytes) return '';
  const megabytes = bytes / (1024 * 1024);
  return megabytes < 1 ? 'less than 1 MB' : `${Math.round(megabytes)} MB`;
}

/**
 * Hands a link to the browser, which saves the file itself and shows its own
 * progress. The file is never loaded into the page: an installer is over 100 MB.
 */
export function saveFromLink(url: string, fileName: string): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}
