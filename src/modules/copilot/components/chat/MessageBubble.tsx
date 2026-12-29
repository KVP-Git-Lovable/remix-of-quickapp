import { useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";
import type { CopilotMessage } from "../../types";
import { parseReportBlocks } from "../../report/parseReport";
import { ReportCard } from "./ReportCard";

// GFM (tables, strikethrough, task lists) is needed because the copilot's
// data answers use markdown tables; without it they render as raw pipes.
const REMARK_PLUGINS = [remarkGfm];

// Wide tables scroll sideways inside the bubble instead of overflowing it.
const MARKDOWN_COMPONENTS: Components = {
  table: ({ node: _node, ...props }) => (
    <div className="my-2 w-full overflow-x-auto rounded-lg border border-border">
      <table className="m-0 w-full border-collapse text-xs" {...props} />
    </div>
  ),
  th: ({ node: _node, ...props }) => (
    <th className="border-b border-border bg-muted/60 px-3 py-1.5 text-left font-semibold whitespace-nowrap" {...props} />
  ),
  ul: ({ node: _node, ...props }) => <ul className="my-2 list-disc pl-5 space-y-0.5" {...props} />,
  ol: ({ node: _node, ...props }) => <ol className="my-2 list-decimal pl-5 space-y-0.5" {...props} />,
  td: ({ node: _node, ...props }) => (
    <td className="border-b border-border/60 px-3 py-1.5 align-top" {...props} />
  ),
};

export function MessageBubble({ message }: { message: CopilotMessage }) {
  const isUser = message.role === "user";
  const parsed = useMemo(
    () => (isUser ? null : parseReportBlocks(message.content || "")),
    [isUser, message.content],
  );
  return (
    <div className={cn("flex w-full", isUser ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed",
          isUser
            ? "bg-black text-white rounded-br-sm shadow-sm"
            : "text-foreground min-w-0"
        )}
      >
        {isUser ? (
          <p className="whitespace-pre-wrap">{message.content}</p>
        ) : (
          <div className="prose prose-sm dark:prose-invert max-w-none prose-p:my-2 prose-pre:my-2">
            <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
              {parsed?.markdown || (parsed?.reports.length ? "" : "…")}
            </ReactMarkdown>
            {parsed?.reports.map((report, i) => <ReportCard key={i} report={report} />)}
          </div>
        )}
      </div>
    </div>
  );
}
