import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

jest.mock('../../src/handler', () => ({
  requestAPI: jest.fn()
}));

import { NBIAPI } from '../../src/api';
import { ChatDisplaySettings } from '../../src/components/settings-panel';

const select = (label: string) =>
  screen.getByLabelText(label) as HTMLSelectElement;
const options = (el: HTMLSelectElement) =>
  Array.from(el.options).map(o => o.textContent);

describe('Thinking and tool calls settings', () => {
  beforeEach(() => {
    jest.spyOn(NBIAPI, 'setConfig').mockResolvedValue(undefined);
    NBIAPI.config.capabilities = {};
    render(<ChatDisplaySettings />);
  });

  it("keeps today's behaviour unless told otherwise", () => {
    expect(select('Thinking blocks').value).toBe('auto');
    expect(select('Tool calls').value).toBe('auto');
    expect(options(select('Thinking blocks'))).toEqual([
      'Open while thinking, then close',
      'Always open',
      'Always closed'
    ]);
    expect(options(select('Tool calls'))).toEqual([
      'Open when there are 3 or fewer',
      'Always open',
      'Always closed'
    ]);
  });

  it('saves each choice straight away under its own name', () => {
    fireEvent.change(select('Thinking blocks'), {
      target: { value: 'closed' }
    });
    fireEvent.change(select('Tool calls'), { target: { value: 'open' } });

    expect(NBIAPI.setConfig).toHaveBeenCalledWith({
      thinking_display: 'closed'
    });
    expect(NBIAPI.setConfig).toHaveBeenCalledWith({
      tool_calls_display: 'open'
    });
  });
});

describe('Thinking and tool calls settings, once saved', () => {
  it('shows what was saved', () => {
    NBIAPI.config.capabilities = {
      thinking_display: 'open',
      tool_calls_display: 'closed'
    };
    render(<ChatDisplaySettings />);

    expect(select('Thinking blocks').value).toBe('open');
    expect(select('Tool calls').value).toBe('closed');
  });
});
