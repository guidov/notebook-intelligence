// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import React, { useId, useState } from 'react';
import type { ChatDisplay } from '../api';
import { VscTriangleDown, VscTriangleRight } from '../icons';

/**
 * Whether a block starts open: by the setting, or in the default mode while
 * its content is still arriving, so progress can be watched and the finished
 * answer is not pushed down the panel.
 */
export function isOpenByDefault(display: ChatDisplay, finished: boolean) {
  if (display === 'auto') {
    return !finished;
  }
  return display === 'open';
}

/**
 * A disclosure around a model's reasoning, or a command's output.
 *
 * Once the user opens or closes it, that choice holds. The open state lives
 * here, not in a CSS class flipped on the DOM, so `aria-expanded` follows it.
 */
export function ReasoningBlock(props: {
  display: ChatDisplay;
  finished: boolean;
  title: string;
  children: React.ReactNode;
}): JSX.Element {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? isOpenByDefault(props.display, props.finished);
  const bodyId = useId();

  return (
    <div className={`expandable-content${open ? ' expanded' : ''}`}>
      <button
        type="button"
        className="expandable-content-title"
        onClick={() => setChosen(!open)}
        aria-expanded={open}
        aria-controls={bodyId}
      >
        <VscTriangleRight className="collapsed-icon" aria-hidden="true" />
        <VscTriangleDown className="expanded-icon" aria-hidden="true" />{' '}
        {props.title}
      </button>
      <div id={bodyId} className="expandable-content-text">
        {props.children}
      </div>
    </div>
  );
}
