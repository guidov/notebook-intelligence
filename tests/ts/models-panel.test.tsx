import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('../../src/handler', () => ({
  requestAPI: jest.fn()
}));

import { IModelProfile, NBIAPI } from '../../src/api';
import { ModelSetups } from '../../src/components/models-panel';
import { requestAPI } from '../../src/handler';

const selection = { provider: 'openai-compatible', model: 'm', properties: [] };
const shared = {
  chat_model: selection,
  inline_completion_model: selection,
  inline_completion_debouncer_delay: 200
};

function renderWith(
  profiles: Record<string, IModelProfile>,
  onApplied = jest.fn()
) {
  NBIAPI.config.capabilities = { model_config_profiles: profiles };
  render(<ModelSetups onApplied={onApplied} />);
  return onApplied;
}

describe('ModelSetups', () => {
  beforeEach(() => {
    (requestAPI as jest.Mock).mockReset();
    (requestAPI as jest.Mock).mockResolvedValue({});
    jest.spyOn(NBIAPI, 'fetchCapabilities').mockResolvedValue(undefined);
  });

  it('selects and applies a setup saved without a Claude endpoint', async () => {
    const onApplied = renderWith({ 'Z.ai': shared });

    fireEvent.change(screen.getByLabelText('Setup'), {
      target: { value: 'Z.ai' }
    });
    expect(screen.queryByText(/^Claude:/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(onApplied).toHaveBeenCalled());

    const [route, init] = (requestAPI as jest.Mock).mock.calls[0];
    expect(route).toBe('config');
    const body = JSON.parse(init.body);
    expect(body.chat_model).toEqual(selection);
    expect(body).not.toHaveProperty('claude_settings');
  });

  it('summarizes the Claude endpoint of a setup that has one', () => {
    renderWith({
      GLM: {
        ...shared,
        claude_settings: {
          base_url: 'https://api.z.ai/api/anthropic',
          api_key: 'k',
          chat_model: 'glm-5.3',
          inline_chat_model: '',
          inline_completion_model: ''
        }
      }
    });

    fireEvent.change(screen.getByLabelText('Setup'), {
      target: { value: 'GLM' }
    });
    expect(screen.getByText('Claude: glm-5.3 on api.z.ai')).toBeInTheDocument();
  });
});
