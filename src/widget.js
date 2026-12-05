// -----------------------------------------------------------------------------
// The dashboard widget "Daily note". Pure. The open tasks of today's note as
// a status list, the rest of its text as a body, and an "Add to note" form
// (Gladys 5.2) when a note is chosen for the appends. Nothing is ever
// written by displaying it; a missing daily note is shown missing, never
// created.
// -----------------------------------------------------------------------------

import { WIDGET_COLORS } from '@gladysassistant/integration-sdk';
import { WIDGET_ACTIONS, WIDGET_ROWS } from './constants.js';
import { T } from './i18n.js';
import { cut, noteTitle, summarize } from './note.js';

const bound = (text, max) =>
  typeof text === 'string'
    ? cut(text, max)
    : Object.fromEntries(Object.entries(text).map(([lang, value]) => [lang, cut(value, max)]));

function addButton() {
  return {
    type: 'button',
    label: T.widget.add,
    icon: 'plus',
    style: 'primary',
    action: {
      key: WIDGET_ACTIONS.APPEND,
      fields: [
        {
          key: 'text',
          type: 'string',
          required: true,
          label: T.widget.text,
          placeholder: T.widget.textPlaceholder,
        },
      ],
    },
  };
}

/** A heading and one body text: the empty, missing and degraded states. */
export function messageWidget(
  text,
  { heading = T.widget.heading, ttl = 300, canAdd = false } = {},
) {
  const components = [
    { type: 'text', text: bound(heading, 40), variant: 'heading' },
    { type: 'text', text: bound(text, 300), variant: 'body' },
  ];
  if (canAdd) components.push(addButton());
  return { ttl_seconds: ttl, components };
}

/** The content of a daily note read: `note` = { path, content }. */
export function dailyWidget({ note, canAdd, ttl = 120 }) {
  const { open, done, text } = summarize(note.content);
  // Two texts at most (the core's budget): the title, then the count and the prose.
  const summary = T.widget.summary(open.length, done);
  const rest = text || (open.length === 0 ? T.widget.empty : null);
  const body = Object.fromEntries(
    Object.entries(summary).map(([lang, line]) => [
      lang,
      cut(rest ? `${line}\n\n${typeof rest === 'string' ? rest : rest[lang]}` : line, 300),
    ]),
  );
  const components = [
    { type: 'text', text: cut(noteTitle(note.path) || '…', 40), variant: 'heading' },
    { type: 'text', text: body, variant: 'body' },
  ];
  if (open.length > 0) {
    const shown = open.length > WIDGET_ROWS ? open.slice(0, WIDGET_ROWS - 1) : open;
    const items = shown.map((task) => ({
      label: cut(task, 40),
      value: T.widget.todo,
      icon: 'square',
      color: WIDGET_COLORS.PRIMARY,
    }));
    if (open.length > shown.length) {
      items.push({
        label: T.widget.more(open.length - shown.length),
        value: '…',
        color: WIDGET_COLORS.NEUTRAL,
      });
    }
    components.push({ type: 'status', items });
  }
  if (canAdd) components.push(addButton());
  return { ttl_seconds: Math.max(60, Math.min(3600, Math.round(ttl))), components };
}
