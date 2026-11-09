// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import { NBIAPI } from '../../src/api';
import { CommandIDs } from '../../src/command-ids';

describe('Remote control configuration', () => {
  const originalCapabilities = NBIAPI.config.capabilities;

  afterEach(() => {
    NBIAPI.config.capabilities = originalCapabilities;
  });

  it('exposes the CommandIDs constant', () => {
    expect(CommandIDs.openRemoteControl).toBe(
      'notebook-intelligence:open-remote-control'
    );
  });

  it('points Claude mode to claude.ai/code', () => {
    NBIAPI.config.capabilities = {
      active_agent_mode: 'claude'
    };
    expect(NBIAPI.config.isInClaudeCodeMode).toBe(true);
    expect(NBIAPI.config.remoteControlUrl).toBe('https://claude.ai/code');
  });

  it('points Agy mode to antigravity.google.com', () => {
    NBIAPI.config.capabilities = {
      active_agent_mode: 'agy'
    };
    expect(NBIAPI.config.isInAgyMode).toBe(true);
    expect(NBIAPI.config.remoteControlUrl).toBe(
      'https://antigravity.google.com'
    );
  });

  it('returns null for ACP or native mode', () => {
    NBIAPI.config.capabilities = {
      active_agent_mode: 'acp'
    };
    expect(NBIAPI.config.remoteControlUrl).toBeNull();

    NBIAPI.config.capabilities = {
      active_agent_mode: null
    };
    expect(NBIAPI.config.remoteControlUrl).toBeNull();
  });

  it('returns null when remote control is disabled', () => {
    NBIAPI.config.capabilities = {
      active_agent_mode: 'claude',
      remote_control_enabled: false
    };
    expect(NBIAPI.config.isRemoteControlEnabled).toBe(false);
    expect(NBIAPI.config.remoteControlUrl).toBeNull();

    NBIAPI.config.capabilities = {
      active_agent_mode: 'agy',
      remote_control_enabled: false
    };
    expect(NBIAPI.config.isRemoteControlEnabled).toBe(false);
    expect(NBIAPI.config.remoteControlUrl).toBeNull();
  });

  it('respects an explicit remote_control_url capability', () => {
    NBIAPI.config.capabilities = {
      active_agent_mode: 'claude',
      remote_control_url: 'https://custom.remote.control'
    };
    expect(NBIAPI.config.remoteControlUrl).toBe(
      'https://custom.remote.control'
    );
  });
});
