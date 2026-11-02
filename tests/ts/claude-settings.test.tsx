import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('../../src/handler', () => ({
  requestAPI: jest.fn()
}));

import { IClaudeModelInfo, NBIAPI } from '../../src/api';
import {
  effortLevelsFor,
  SETTINGS_TABS
} from '../../src/components/settings-panel';

const ALL = ['low', 'medium', 'high', 'xhigh', 'max'];

function model(id: string, effortLevels: string[] | null): IClaudeModelInfo {
  return { id, name: id.toUpperCase(), contextWindow: 200000, effortLevels };
}

const OPUS = model('claude-opus-5-5', ALL);
const OPUS_46 = model('claude-opus-4-6', ['low', 'medium', 'high', 'max']);
const HAIKU = model('claude-haiku-4-5', []);
const GATEWAY = model('glm-5.3', null);
const MODELS = [OPUS, OPUS_46, HAIKU, GATEWAY];

function wire(m: IClaudeModelInfo) {
  return {
    id: m.id,
    name: m.name,
    context_window: m.contextWindow,
    effort_levels: m.effortLevels
  };
}

function renderClaudeTab(claudeSettings: object = {}, models = MODELS) {
  NBIAPI.config.capabilities = {
    claude_settings: claudeSettings,
    claude_models: models.map(wire),
    feature_policies: {},
    setting_locks: {}
  };
  return render(SETTINGS_TABS.find(t => t.id === 'claude')!.render({}));
}

const optionNames = (select: HTMLElement) =>
  Array.from((select as HTMLSelectElement).options).map(o => o.textContent);

describe('effortLevelsFor', () => {
  it('gives a model the levels it names', () => {
    expect(effortLevelsFor('claude-opus-4-6', MODELS)).toEqual([
      'low',
      'medium',
      'high',
      'max'
    ]);
  });

  it('gives a model with none, none', () => {
    expect(effortLevelsFor('claude-haiku-4-5', MODELS)).toEqual([]);
  });

  it('lets the default, an unlisted model and one the list is silent about take any', () => {
    expect(effortLevelsFor('', MODELS)).toEqual(ALL);
    expect(effortLevelsFor('unlisted', MODELS)).toEqual(ALL);
    expect(effortLevelsFor('glm-5.3', MODELS)).toEqual(ALL);
  });
});

describe('Claude settings tab', () => {
  beforeEach(() => {
    jest.spyOn(NBIAPI, 'setConfig').mockResolvedValue(undefined);
    jest.spyOn(NBIAPI, 'updateClaudeModelList').mockResolvedValue(undefined);
  });

  it('lists the models and picks one', () => {
    renderClaudeTab();

    expect(optionNames(screen.getByLabelText('Chat model'))).toEqual([
      'Default (recommended)',
      'CLAUDE-OPUS-5-5',
      'CLAUDE-OPUS-4-6',
      'CLAUDE-HAIKU-4-5',
      'GLM-5.3'
    ]);
    fireEvent.change(screen.getByLabelText('Chat model'), {
      target: { value: 'claude-opus-5-5' }
    });
    expect(NBIAPI.setConfig).toHaveBeenLastCalledWith({
      claude_settings: expect.objectContaining({
        chat_model: 'claude-opus-5-5'
      })
    });
  });

  it('offers the effort levels of the chosen model and saves the pick', () => {
    renderClaudeTab({ chat_model: 'claude-opus-5-5' });

    expect(optionNames(screen.getByLabelText('Effort'))).toEqual([
      'Default',
      'Low',
      'Medium',
      'High',
      'Extra high',
      'Max'
    ]);
    fireEvent.change(screen.getByLabelText('Effort'), {
      target: { value: 'xhigh' }
    });
    expect(NBIAPI.setConfig).toHaveBeenLastCalledWith({
      claude_settings: expect.objectContaining({ effort: 'xhigh' })
    });
  });

  it('follows the model: a model without extra high does not offer it', () => {
    renderClaudeTab({ chat_model: 'claude-opus-4-6' });

    expect(optionNames(screen.getByLabelText('Effort'))).not.toContain(
      'Extra high'
    );
    fireEvent.change(screen.getByLabelText('Chat model'), {
      target: { value: 'claude-opus-5-5' }
    });
    expect(optionNames(screen.getByLabelText('Effort'))).toContain(
      'Extra high'
    );
  });

  it('disables effort for a model that takes none', () => {
    renderClaudeTab({ chat_model: 'claude-haiku-4-5', effort: 'high' });

    const effort = screen.getByLabelText('Effort') as HTMLSelectElement;
    expect(effort).toBeDisabled();
    expect(effort.value).toBe('');
  });

  it('keeps a saved level the model no longer takes visible', () => {
    renderClaudeTab({ chat_model: 'claude-opus-4-6', effort: 'xhigh' });

    const effort = screen.getByLabelText('Effort') as HTMLSelectElement;
    expect(effort.value).toBe('xhigh');
    expect(optionNames(effort)).toContain('xhigh');
  });

  it('asks for the list when it is empty, with no API key to wait for', async () => {
    renderClaudeTab({}, []);

    await waitFor(() =>
      expect(NBIAPI.updateClaudeModelList).toHaveBeenCalledTimes(1)
    );
  });

  it('refreshes the list on request', async () => {
    renderClaudeTab();
    expect(NBIAPI.updateClaudeModelList).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() =>
      expect(NBIAPI.updateClaudeModelList).toHaveBeenCalledTimes(1)
    );
  });
});
