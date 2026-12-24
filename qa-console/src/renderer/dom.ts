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
  draw();
  container.scrollTop = scroll;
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
