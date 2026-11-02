import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

jest.mock('../../src/handler', () => ({
  requestAPI: jest.fn()
}));

import { NBIAPI } from '../../src/api';
import { FigureAccessSetting } from '../../src/components/settings-panel';

function renderSetting(figureAccess?: string) {
  NBIAPI.config.capabilities = figureAccess
    ? { figure_access: figureAccess }
    : {};
  return render(<FigureAccessSetting />);
}

const options = (select: HTMLElement) =>
  Array.from((select as HTMLSelectElement).options).map(o => o.textContent);

describe('Figures setting', () => {
  beforeEach(() => {
    jest.spyOn(NBIAPI, 'setConfig').mockResolvedValue(undefined);
  });

  it('asks each time unless told otherwise', () => {
    renderSetting();

    const select = screen.getByLabelText('Let agents look at plotted figures');
    expect((select as HTMLSelectElement).value).toBe('ask');
    expect(options(select)).toEqual(['Ask each time', 'Always allow', 'Never']);
  });

  it('shows what is saved', () => {
    renderSetting('never');

    expect(
      (
        screen.getByLabelText(
          'Let agents look at plotted figures'
        ) as HTMLSelectElement
      ).value
    ).toBe('never');
  });

  it('saves a change straight away', () => {
    renderSetting();

    fireEvent.change(
      screen.getByLabelText('Let agents look at plotted figures'),
      { target: { value: 'always' } }
    );

    expect(NBIAPI.setConfig).toHaveBeenCalledWith({ figure_access: 'always' });
  });

  it('says the image goes to the model provider', () => {
    renderSetting();

    expect(screen.getByText(/sent to the model provider/)).toBeInTheDocument();
  });
});
