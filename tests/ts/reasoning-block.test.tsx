import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

import { ChatDisplay } from '../../src/api';
import {
  isOpenByDefault,
  ReasoningBlock
} from '../../src/components/reasoning-block';

function block(display: ChatDisplay, finished: boolean, title = 'Thinking') {
  return (
    <ReasoningBlock display={display} finished={finished} title={title}>
      the thinking
    </ReasoningBlock>
  );
}

const button = () => screen.getByRole('button');

describe('isOpenByDefault', () => {
  it.each([
    ['auto', false, true],
    ['auto', true, false],
    ['open', false, true],
    ['open', true, true],
    ['closed', false, false],
    ['closed', true, false]
  ] as const)('%s, finished=%s -> open=%s', (display, finished, open) => {
    expect(isOpenByDefault(display, finished)).toBe(open);
  });
});

describe('ReasoningBlock', () => {
  it('is open while thinking and closes itself when done', () => {
    const { rerender } = render(block('auto', false, 'Thinking (3 s)'));
    expect(button()).toHaveAttribute('aria-expanded', 'true');

    rerender(block('auto', true, 'Thought'));
    expect(button()).toHaveAttribute('aria-expanded', 'false');
    expect(button()).toHaveTextContent('Thought');
  });

  it('stays closed throughout when told to, and still shows its title', () => {
    const { container } = render(block('closed', false, 'Thinking (3 s)'));

    expect(button()).toHaveAttribute('aria-expanded', 'false');
    expect(button()).toHaveTextContent('Thinking (3 s)');
    expect(container.querySelector('.expanded')).toBeNull();
  });

  it('stays open after it finishes when told to', () => {
    const { rerender } = render(block('open', false));
    rerender(block('open', true));

    expect(button()).toHaveAttribute('aria-expanded', 'true');
  });

  it('reports the real state to assistive technology after a click', () => {
    // It used to be fixed by whether the model had finished, so a screen
    // reader kept hearing the old state once the user had toggled it.
    render(block('auto', true));
    expect(button()).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(button());
    expect(button()).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(button());
    expect(button()).toHaveAttribute('aria-expanded', 'false');
  });

  it('keeps what the user chose when the model finishes', () => {
    const { rerender } = render(block('auto', false));
    fireEvent.click(button());
    expect(button()).toHaveAttribute('aria-expanded', 'false');

    rerender(block('auto', true));
    expect(button()).toHaveAttribute('aria-expanded', 'false');
  });

  it('ties the button to the content it shows and hides', () => {
    const { container } = render(block('open', true));

    const body = container.querySelector('.expandable-content-text')!;
    expect(button()).toHaveAttribute('aria-controls', body.id);
    expect(body.id).not.toBe('');
  });
});
