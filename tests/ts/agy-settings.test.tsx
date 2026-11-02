import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('../../src/handler', () => ({
  requestAPI: jest.fn()
}));

import { IAgyChoice, NBIAPI } from '../../src/api';
import {
  _resetAgyChoicesCacheForTests,
  SETTINGS_TABS
} from '../../src/components/settings-panel';

const CHOICES: IAgyChoice[] = [
  {
    id: 'model',
    name: 'Model',
    current: 'gemini-4-argon',
    options: [
      { value: 'gemini-4-argon', name: 'Gemini 4 Argon' },
      { value: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash' }
    ]
  },
  {
    id: 'thought_level',
    name: 'Thinking Level',
    current: 'medium',
    options: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' }
    ]
  }
];

function renderAgyTab(agySettings: object = {}, cliAvailable = true) {
  NBIAPI.config.capabilities = {
    agy_settings: agySettings,
    agy_cli_available: cliAvailable
  };
  return render(SETTINGS_TABS.find(t => t.id === 'agy')!.render({}));
}

const optionNames = (select: HTMLElement) =>
  Array.from((select as HTMLSelectElement).options).map(o => o.textContent);

describe('Agy settings tab', () => {
  let getChoices: jest.SpyInstance;

  beforeEach(() => {
    _resetAgyChoicesCacheForTests();
    getChoices = jest.spyOn(NBIAPI, 'getAgyChoices').mockResolvedValue(CHOICES);
    jest.spyOn(NBIAPI, 'setConfig').mockResolvedValue(undefined);
  });

  it('lists the models and thinking levels agy offers', async () => {
    renderAgyTab();

    await waitFor(() =>
      expect(optionNames(screen.getByLabelText('Model'))).toEqual([
        'Default',
        'Gemini 4 Argon',
        'Gemini 3.8 Flash'
      ])
    );
    expect(optionNames(screen.getByLabelText('Thinking level'))).toEqual([
      'Default',
      'Low',
      'Medium',
      'High'
    ]);
  });

  it('saves what is picked', async () => {
    renderAgyTab();
    await waitFor(() => expect(getChoices).toHaveBeenCalled());
    await screen.findByRole('option', { name: 'Gemini 3.8 Flash' });

    fireEvent.change(screen.getByLabelText('Model'), {
      target: { value: 'gemini-3.8-flash' }
    });
    fireEvent.change(screen.getByLabelText('Thinking level'), {
      target: { value: 'high' }
    });

    expect(NBIAPI.setConfig).toHaveBeenLastCalledWith({
      agy_settings: expect.objectContaining({
        model: 'gemini-3.8-flash',
        thought_level: 'high'
      })
    });
  });

  it('keeps a saved model agy does not list instead of reading it as Default', async () => {
    renderAgyTab({ model: 'gemini-3-pro-old' });
    await screen.findByRole('option', { name: 'Gemini 3.8 Flash' });

    const select = screen.getByLabelText('Model') as HTMLSelectElement;
    expect(select.value).toBe('gemini-3-pro-old');
    expect(optionNames(select)).toContain('gemini-3-pro-old');
  });

  it('asks again on Refresh, and says why when agy cannot answer', async () => {
    renderAgyTab();
    await screen.findByRole('option', { name: 'Gemini 3.8 Flash' });

    getChoices.mockRejectedValueOnce(new Error('The agy CLI was not found.'));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Could not list the models: The agy CLI was not found.'
    );
    expect(getChoices).toHaveBeenCalledTimes(2);
    // The last good answer stays usable.
    expect(optionNames(screen.getByLabelText('Model'))).toContain(
      'Gemini 4 Argon'
    );
  });

  it('does not start agy when its CLI is missing', () => {
    renderAgyTab({}, false);

    expect(getChoices).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeDisabled();
  });
});

describe('settings tab list', () => {
  it('shows the Claude tab without an icon', () => {
    expect(SETTINGS_TABS.find(t => t.id === 'claude')!.icon).toBeUndefined();
  });
});

describe('settings tab order', () => {
  it('lists the agents together, with Chatbook after them', () => {
    expect(SETTINGS_TABS.map(t => t.id)).toEqual([
      'general',
      'models',
      'claude',
      'acp',
      'agy',
      'chatbook',
      'mcp-servers',
      'claude-mcp',
      'plugins',
      'skills',
      'perf'
    ]);
  });
});
