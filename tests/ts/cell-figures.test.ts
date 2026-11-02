import { IOutput } from '@jupyterlab/nbformat';

import {
  countFigures,
  figuresFromOutputs,
  MAX_FIGURE_CHARS
} from '../../src/cell-figures';
import { CommandIDs, RUN_UI_COMMAND_ALLOWLIST } from '../../src/command-ids';
import { NOTEBOOK_TARGETED_COMMAND_IDS } from '../../src/task-target-notebook';

function figure(data: string, mime = 'image/png'): IOutput {
  return {
    output_type: 'display_data',
    data: { [mime]: data, 'text/plain': '<Figure size 640x480>' },
    metadata: {}
  };
}

const STREAM: IOutput = { output_type: 'stream', name: 'stdout', text: 'hi\n' };

describe('figuresFromOutputs', () => {
  it('returns the figures of a cell in order, with their types', () => {
    const outputs = [figure('AAAA'), STREAM, figure('BBBB', 'image/jpeg')];

    expect(figuresFromOutputs(outputs, { limit: 4 })).toEqual({
      figures: [
        { index: 0, mimeType: 'image/png', data: 'AAAA' },
        { index: 1, mimeType: 'image/jpeg', data: 'BBBB' }
      ],
      total: 2,
      skipped: 0
    });
  });

  it('reads an execute_result image as well as display_data', () => {
    const outputs: IOutput[] = [
      {
        output_type: 'execute_result',
        execution_count: 3,
        data: { 'image/png': 'AAAA' },
        metadata: {}
      }
    ];
    expect(figuresFromOutputs(outputs, { limit: 4 }).figures).toHaveLength(1);
  });

  it('joins base64 stored as a list of lines and drops its whitespace', () => {
    const outputs = [figure(['AAAA\n', 'BBBB\n'] as unknown as string)];
    expect(figuresFromOutputs(outputs, { limit: 4 }).figures[0].data).toBe(
      'AAAABBBB'
    );
  });

  it('stops at the limit but still counts them all', () => {
    const outputs = [figure('A'), figure('B'), figure('C')];

    const result = figuresFromOutputs(outputs, { limit: 2 });

    expect(result.figures.map(f => f.index)).toEqual([0, 1]);
    expect(result.total).toBe(3);
  });

  it('returns the one figure asked for', () => {
    const outputs = [figure('A'), figure('B'), figure('C')];

    const result = figuresFromOutputs(outputs, { figureIndex: 1, limit: 4 });

    expect(result.figures).toEqual([
      { index: 1, mimeType: 'image/png', data: 'B' }
    ]);
  });

  it('returns nothing for a figure that is not there', () => {
    const result = figuresFromOutputs([figure('A')], {
      figureIndex: 5,
      limit: 4
    });
    expect(result).toEqual({ figures: [], total: 1, skipped: 0 });
  });

  it('counts an SVG-only output as skipped, since a model reads pixels', () => {
    const svg: IOutput = {
      output_type: 'display_data',
      data: { 'image/svg+xml': '<svg/>' },
      metadata: {}
    };

    expect(figuresFromOutputs([svg, figure('A')], { limit: 4 })).toEqual({
      figures: [{ index: 0, mimeType: 'image/png', data: 'A' }],
      total: 1,
      skipped: 1
    });
  });

  it('leaves out a figure too large to send, and says so', () => {
    const huge = 'A'.repeat(MAX_FIGURE_CHARS + 1);

    const result = figuresFromOutputs([figure(huge), figure('B')], {
      limit: 4
    });

    expect(result.figures.map(f => f.data)).toEqual(['B']);
    expect(result.skipped).toBe(1);
  });

  it('finds nothing in text output', () => {
    expect(figuresFromOutputs([STREAM], { limit: 4 })).toEqual({
      figures: [],
      total: 0,
      skipped: 0
    });
  });
});

describe('countFigures', () => {
  it('counts what the outline reports', () => {
    expect(countFigures([figure('A'), STREAM, figure('B')])).toBe(2);
    expect(countFigures([STREAM])).toBe(0);
  });
});

describe('the figures command', () => {
  it('is one the backend may run, against the notebook it was told to use', () => {
    expect(RUN_UI_COMMAND_ALLOWLIST.has(CommandIDs.getCellFigures)).toBe(true);
    expect(NOTEBOOK_TARGETED_COMMAND_IDS.has(CommandIDs.getCellFigures)).toBe(
      true
    );
  });
});
