// The daily copy of the record to a folder the user chose.
//
// One file per day, named after the day: a copy of an earlier day is never
// written over, so a record that was damaged today cannot replace yesterday's
// good copy. Today's copy is refreshed while the day lasts.
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export interface BackupResult { ok: boolean; file: string; message: string }

export function dayOf(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export function backupName(day: string): string {
  return `qa-console-records-${day}.jsonl`;
}

/** The days a copy exists for, newest first. */
export function listBackups(folder: string): string[] {
  if (!folder || !existsSync(folder)) return [];
  return readdirSync(folder)
    .map((name) => /^qa-console-records-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)?.[1])
    .filter((day): day is string => day !== undefined)
    .sort()
    .reverse();
}

/** Copies the record into the folder as today's copy. */
export function backUp(recordFile: string, folder: string, now: Date): BackupResult {
  if (!folder) return { ok: false, file: "", message: "No backup folder is chosen yet." };
  if (!existsSync(recordFile)) return { ok: false, file: "", message: "There is no record to copy yet." };
  const target = join(folder, backupName(dayOf(now)));
  if (resolve(folder) === resolve(recordFile, "..")) {
    return { ok: false, file: "", message: "The backup folder is the folder the record itself is in. Choose another one." };
  }
  try {
    mkdirSync(folder, { recursive: true });
    copyFileSync(recordFile, target);
    if (statSync(target).size !== statSync(recordFile).size) {
      return { ok: false, file: target, message: "The copy is not the same size as the record. It will be tried again." };
    }
    return { ok: true, file: target, message: `Copied to ${target}` };
  } catch (error) {
    return { ok: false, file: target, message: `The copy could not be written: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** True when no copy was made today yet, or the record grew since it was made. */
export function backupDue(recordFile: string, folder: string, now: Date): boolean {
  if (!folder || !existsSync(recordFile)) return false;
  const target = join(folder, backupName(dayOf(now)));
  if (!existsSync(target)) return true;
  return statSync(target).size !== statSync(recordFile).size;
}
