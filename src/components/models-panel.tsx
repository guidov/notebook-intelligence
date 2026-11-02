import React, { useState } from 'react';
import { IClaudeEndpoint, IModelProfile, NBIAPI } from '../api';
import { useTrans } from '../i18n';

const CLAUDE_ENDPOINT_KEYS: (keyof IClaudeEndpoint)[] = [
  'base_url',
  'api_key',
  'chat_model',
  'inline_chat_model',
  'inline_completion_model'
];

function snapshotCurrentProfile(): IModelProfile {
  const config = NBIAPI.config;
  const claude = config.claudeSettings ?? {};
  const endpoint = {} as IClaudeEndpoint;
  for (const key of CLAUDE_ENDPOINT_KEYS) {
    endpoint[key] = claude[key] ?? '';
  }
  return {
    chat_model: config.chatModel,
    inline_completion_model: config.inlineCompletionModel,
    inline_completion_debouncer_delay: config.inlineCompletionDebouncerDelay,
    claude_settings: endpoint
  };
}

// The server merges claude_settings onto the stored value, so only the
// endpoint keys change and the Claude tab's other toggles are kept.
function applyProfile(profile: IModelProfile): Promise<void> {
  return NBIAPI.setConfig({
    chat_model: profile.chat_model,
    inline_completion_model: profile.inline_completion_model,
    inline_completion_debouncer_delay:
      profile.inline_completion_debouncer_delay,
    claude_settings: profile.claude_settings
  });
}

function endpointHost(baseUrl: string): string {
  if (!baseUrl) {
    return '';
  }
  // base_url is free text typed by the user, so it may not be a valid URL.
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

export function SettingsPanelComponentModels(): JSX.Element {
  const trans = useTrans();
  const [profiles, setProfiles] = useState<Record<string, IModelProfile>>(
    NBIAPI.config.modelConfigProfiles
  );
  const [selected, setSelected] = useState('');
  const [newName, setNewName] = useState('');
  const [status, setStatus] = useState('');

  const names = Object.keys(profiles).sort();
  const selectedProfile = profiles[selected];

  const persist = async (next: Record<string, IModelProfile>) => {
    await NBIAPI.setConfig({ model_config_profiles: next });
    setProfiles(next);
  };

  const handleSave = async () => {
    const name = newName.trim();
    await persist({ ...profiles, [name]: snapshotCurrentProfile() });
    setSelected(name);
    setNewName('');
    setStatus(trans.__('Saved "%1".', name));
  };

  const handleApply = async () => {
    await applyProfile(selectedProfile);
    setStatus(trans.__('Applied "%1".', selected));
  };

  const handleDelete = async () => {
    const next = { ...profiles };
    delete next[selected];
    await persist(next);
    setStatus(trans.__('Deleted "%1".', selected));
    setSelected('');
  };

  return (
    <div className="config-dialog">
      <div className="config-dialog-body">
        <div className="model-config-section">
          <div className="model-config-section-header">
            {trans.__('Saved model setups')}
          </div>
          <div className="model-config-section-body">
            <div className="model-config-section-row">
              {trans.__(
                'A setup stores the General chat and auto-complete models and the Claude endpoint (base URL, API key and model ids). Applying one switches all of them at once.'
              )}
            </div>
            <div className="model-config-section-row">
              <div className="model-config-section-column">
                <label htmlFor="nbi-model-profile-select">
                  {trans.__('Setup')}
                </label>
                <select
                  id="nbi-model-profile-select"
                  className="jp-mod-styled"
                  value={selected}
                  onChange={event => setSelected(event.target.value)}
                >
                  <option value="">{trans._p('profile', 'None')}</option>
                  {names.map(name => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="model-config-section-column">
                <div>&nbsp;</div>
                <button
                  type="button"
                  className="jp-mod-styled jp-mod-accept"
                  disabled={!selectedProfile}
                  onClick={() => void handleApply()}
                >
                  {trans.__('Apply')}
                </button>
              </div>
              <div className="model-config-section-column">
                <div>&nbsp;</div>
                <button
                  type="button"
                  className="jp-mod-styled jp-mod-reject"
                  disabled={!selectedProfile}
                  onClick={() => void handleDelete()}
                >
                  {trans.__('Delete')}
                </button>
              </div>
            </div>
            {selectedProfile && (
              <div className="model-config-section-row">
                {trans.__(
                  'Claude: %1 on %2',
                  selectedProfile.claude_settings.chat_model ||
                    trans._p('profile', 'default model'),
                  endpointHost(selectedProfile.claude_settings.base_url) ||
                    trans._p('profile', 'default endpoint')
                )}
              </div>
            )}
            <div className="model-config-section-row">
              <div className="model-config-section-column">
                <label htmlFor="nbi-model-profile-name">
                  {trans.__('Save current settings as')}
                </label>
                <input
                  id="nbi-model-profile-name"
                  className="jp-mod-styled"
                  value={newName}
                  placeholder={trans.__('Setup name')}
                  onChange={event => setNewName(event.target.value)}
                />
              </div>
              <div className="model-config-section-column">
                <div>&nbsp;</div>
                <button
                  type="button"
                  className="jp-mod-styled jp-mod-accept"
                  disabled={!newName.trim()}
                  onClick={() => void handleSave()}
                >
                  {trans.__('Save')}
                </button>
              </div>
            </div>
            <div className="model-config-section-row" role="status">
              {status}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
