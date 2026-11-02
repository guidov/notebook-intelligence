import React, { useState } from 'react';
import type { ChatDisplay } from '../api';
import { VscChevronDown, VscChevronRight } from '../icons';
import { IToolCall, ToolCallCard } from './tool-call-card';
import { useTrans } from '../i18n';

// Groups with more calls than this start collapsed so a tool-heavy turn (or a
// reloaded transcript) doesn't flood the chat. A live turn mounts the group at
// length 1, so it starts expanded and stays visible as calls stream in.
export const GROUP_COLLAPSE_THRESHOLD = 3;

/**
 * Renders a run of consecutive tool calls. A single call is shown as a bare
 * card; multiple calls are wrapped in one collapsible group with a summary
 * header, so consecutive agent activity reads as one unit instead of a wall
 * of rows.
 */
export function ToolCallGroup(props: {
  toolCalls: IToolCall[];
  // The user's setting. By default the size of the group decides.
  display?: ChatDisplay;
}): JSX.Element {
  const trans = useTrans();
  const { toolCalls } = props;
  const display = props.display ?? 'auto';
  // Hooks must run unconditionally and in a stable order: the group's length
  // grows as calls stream in, so call useState before any length branch.
  // Start collapsed only for a large group whose calls are all settled --
  // never hide a still-running or failed call (matters on transcript reload,
  // where a group can mount already large).
  const [startsExpanded] = useState(
    () =>
      toolCalls.length <= GROUP_COLLAPSE_THRESHOLD ||
      toolCalls.some(t => t.status === 'in_progress' || t.status === 'failed')
  );
  // Once the user opens or closes the group, that choice holds.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const failed = toolCalls.filter(t => t.status === 'failed').length;
  // Closed still opens for a failed call: an error is not something to hide.
  const defaultExpanded =
    display === 'auto' ? startsExpanded : display === 'open' || failed > 0;
  const expanded = chosen ?? defaultExpanded;

  if (toolCalls.length <= 1) {
    return toolCalls.length === 1 ? (
      <ToolCallCard toolCall={toolCalls[0]} />
    ) : (
      <></>
    );
  }

  // Two counts, each pluralized on its own number, then placed by a pattern
  // the translator can reorder.
  const callCount = trans._n('%1 tool call', '%1 tool calls', toolCalls.length);
  const summary = failed
    ? trans._p(
        'tool call summary: %1 is the call count, %2 the failed count',
        '%1 (%2)',
        callCount,
        trans._n('%1 failed', '%1 failed', failed)
      )
    : callCount;

  return (
    <div className="nbi-tool-call-group">
      <button
        type="button"
        className="nbi-tool-call-group-header"
        onClick={() => setChosen(!expanded)}
        aria-expanded={expanded}
      >
        {expanded ? (
          <VscChevronDown aria-hidden="true" />
        ) : (
          <VscChevronRight aria-hidden="true" />
        )}
        <span className="nbi-tool-call-group-summary">{summary}</span>
      </button>
      {expanded ? (
        <div className="nbi-tool-call-group-body">
          {toolCalls.map(toolCall => (
            <ToolCallCard key={toolCall.id} toolCall={toolCall} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
