// Small helpers for building the window's content. Text is always set as
// text, never as HTML: nothing a test result or a program printed can become
// markup.
type Child = Node | string | null | undefined | false;

export interface Props {
  class?: string;
  text?: string;
  id?: string;
  title?: string;
  attrs?: Record<string, string>;
  on?: Record<string, (event: Event) => void>;
}

export function h(tag: string, props: Props = {}, ...children: Child[]): HTMLElement {
  const element = document.createElement(tag);
  if (props.class) element.className = props.class;
  if (props.id) element.id = props.id;
  if (props.title) element.title = props.title;
  if (props.text !== undefined) element.textContent = props.text;
  for (const [name, value] of Object.entries(props.attrs ?? {})) element.setAttribute(name, value);
  for (const [name, listener] of Object.entries(props.on ?? {})) element.addEventListener(name, listener);
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child);
  }
  return element;
}

// Small line drawings, each a list of paths on a 24 by 24 grid. They are built
// as elements, never as markup, like everything else in the window.
const ICONS = {
  cases: ["M9 6h11M9 12h11M9 18h11", "M3.5 6l1.2 1.2L7 5", "M3.5 12l1.2 1.2L7 11", "M3.5 18l1.2 1.2L7 17"],
  check: ["M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z", "M10 8.5v7l5.5-3.5z"],
  fix: ["M14.5 5.5a4.5 4.5 0 0 0-5.9 5.9L3.5 16.5v4h4l5.1-5.1a4.5 4.5 0 0 0 5.9-5.9l-2.8 2.8-2.4-.6-.6-2.4z"],
  approve: ["M12 3l7.5 3v5.5c0 4.4-3.1 8-7.5 9.5-4.4-1.5-7.5-5.1-7.5-9.5V6z", "M8.8 12l2.3 2.3 4.2-4.4"],
  records: ["M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z", "M12 7.5V12l3 2"],
  settings: ["M4 7h9M17 7h3M4 17h3M11 17h9", "M15 5a2 2 0 1 0 0 4a2 2 0 0 0 0-4z", "M9 15a2 2 0 1 0 0 4a2 2 0 0 0 0-4z"],
  refresh: ["M20 12a8 8 0 1 1-2.6-5.9", "M20 4v5h-5"],
  file: ["M7 3h7l4 4v14H7z", "M14 3v4h4"],
  page: ["M4 5h16v14H4z", "M4 9h16"],
  arrow: ["M5 12h14", "M13 6l6 6-6 6"],
  chevron: ["M9 6l6 6-6 6"],
  tick: ["M5 12.5l4.5 4.5L19 7.5"],
  lock: ["M7 11h10v9H7z", "M9 11V8a3 3 0 0 1 6 0v3"],
  open: ["M7 11h10v9H7z", "M9 11V8a3 3 0 0 1 5.8-1"],
} as const;
export type IconName = keyof typeof ICONS;

export function icon(name: IconName, size = 18): SVGSVGElement {
  const space = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(space, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", `icon icon-${name}`);
  for (const d of ICONS[name]) {
    const path = document.createElementNS(space, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

/** A list of file names, one per line. */
export function pathList(paths: readonly string[], most = 12): HTMLElement {
  return h("ul", { class: "paths" },
    ...paths.slice(0, most).map((path) => h("li", {}, icon("file", 14), h("span", { class: "path selectable", text: path }))),
    paths.length > most ? h("li", { class: "muted", text: `and ${paths.length - most} more` }) : null);
}

export function button(label: string, onClick: () => void, kind = "", disabled = false): HTMLButtonElement {
  const element = h("button", { class: `btn ${kind}`.trim(), text: label, attrs: { type: "button" } }) as HTMLButtonElement;
  element.disabled = disabled;
  element.addEventListener("click", onClick);
  return element;
}

/** "3 minutes ago", "yesterday 14:05", "12 Dec 2026 09:30". */
export function when(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const minutes = Math.round((Date.now() - date.getTime()) / 60_000);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return `today ${time}`;
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (date.toDateString() === yesterday.toDateString()) return `yesterday ${time}`;
  return `${date.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })} ${time}`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Runs a redraw and puts the cursor and the scroll position back where they were. */
export function keepPlace(container: HTMLElement, draw: () => void): void {
  const active = document.activeElement as (HTMLInputElement | HTMLTextAreaElement | null);
  const activeId = active?.id ?? "";
  const start = active && "selectionStart" in active ? active.selectionStart : null;
  const end = active && "selectionEnd" in active ? active.selectionEnd : null;
  const scroll = container.scrollTop;
  // Parts of a screen that scroll by themselves name themselves with data-scroll.
  const inner = new Map<string, number>();
  for (const part of container.querySelectorAll<HTMLElement>("[data-scroll]")) inner.set(part.dataset.scroll ?? "", part.scrollTop);
  draw();
  container.scrollTop = scroll;
  for (const part of container.querySelectorAll<HTMLElement>("[data-scroll]")) {
    const top = inner.get(part.dataset.scroll ?? "");
    if (top !== undefined) part.scrollTop = top;
  }
  if (activeId) {
    const again = document.getElementById(activeId) as (HTMLInputElement | HTMLTextAreaElement | null);
    if (again) {
      again.focus();
      try {
        if (start !== null && end !== null && "setSelectionRange" in again) again.setSelectionRange(start, end);
      } catch { /* not a text field */ }
    }
  }
}
