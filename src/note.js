// -----------------------------------------------------------------------------
// Markdown of a note, read and written as text. Pure: no network, no clock.
// -----------------------------------------------------------------------------

import { MAX_APPEND_CHARS } from './constants.js';

// eslint-disable-next-line no-control-regex
const CONTROL_BUT_TAB_LF = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/g;
const OPEN_TASK = /^\s*[-*+] \[ \] (.*\S)\s*$/;
const DONE_TASK = /^\s*[-*+] \[[xX]\]/;
const ANY_TASK = /^\s*[-*+] \[.\]/;

/** The text without its YAML front matter (`---` lines at the very top). */
export function stripFrontmatter(content) {
  const text = String(content ?? '').replace(/\r\n?/g, '\n');
  if (!text.startsWith('---\n')) return text;
  const end = text.indexOf('\n---', 3);
  if (end === -1) return text;
  const after = text.indexOf('\n', end + 4);
  return after === -1 ? '' : text.slice(after + 1);
}

/** What the widget and "read the daily note" show of a note. */
export function summarize(content) {
  const body = stripFrontmatter(content);
  const lines = body.split('\n');
  const open = [];
  let done = 0;
  const prose = [];
  for (const line of lines) {
    const task = OPEN_TASK.exec(line);
    if (task) open.push(task[1].trim());
    else if (DONE_TASK.test(line)) done += 1;
    if (!ANY_TASK.test(line)) prose.push(line);
  }
  const text = prose
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { body: body.trim(), open, done, text };
}

/** The file name without folder nor `.md`. */
export const noteTitle = (path) =>
  String(path ?? '')
    .split('/')
    .pop()
    .replace(/\.md$/i, '');

/** `text` cut to `max` characters, "…" when cut. */
export const cut = (text, max) => {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};

/**
 * The text an append writes, or null when nothing is left to write. Control
 * characters dropped, line ends unified; a bullet or a task stays on one line.
 * `previous` is the note as read just before: a line break is added first
 * only when the note does not already end with one.
 */
export function appendText(text, format, previous) {
  let value = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(CONTROL_BUT_TAB_LF, '');
  if (format !== 'line') value = value.replace(/\s*\n\s*/g, ' ');
  value = value.trim();
  if (!value || value.length > MAX_APPEND_CHARS) return null;
  const line = format === 'task' ? `- [ ] ${value}` : format === 'bullet' ? `- ${value}` : value;
  const before = String(previous ?? '');
  const separator = before === '' || before.endsWith('\n') ? '' : '\n';
  return `${separator}${line}\n`;
}
