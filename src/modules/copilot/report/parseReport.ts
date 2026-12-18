import type { SalesReport } from "./types";

export const REPORT_FENCE = "copilot-report";

const BLOCK_RE = new RegExp("```" + REPORT_FENCE + "\\n([\\s\\S]*?)\\n```", "g");

export interface ParsedMessage {
  /** The message with every report block removed, for markdown rendering. */
  markdown: string;
  reports: SalesReport[];
}

/** Splits an assistant message into its markdown text and any embedded
 * sales reports. A block that is not valid report JSON is dropped. */
export function parseReportBlocks(content: string): ParsedMessage {
  if (!content.includes("```" + REPORT_FENCE)) return { markdown: content, reports: [] };
  const reports: SalesReport[] = [];
  const markdown = content.replace(BLOCK_RE, (_m, json: string) => {
    try {
      const parsed = JSON.parse(json);
      if (parsed?.kind === "sales_report") reports.push(parsed as SalesReport);
    } catch {
      /* ignore malformed block */
    }
    return "";
  });
  return { markdown: markdown.trim(), reports };
}
