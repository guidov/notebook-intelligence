// Copyright (c) Mehmet Bektas <mbektasgh@outlook.com>

import { IOutput } from '@jupyterlab/nbformat';
import { joinMultilineString } from './utils';

// The image types a vision model reads. SVG is a picture too, but a model takes
// pixels, so it is counted as skipped rather than converted.
const RASTER_TYPES = ['image/png', 'image/jpeg'] as const;

// One figure's base64 text, past which it is left out: it travels from the
// browser to the server and on to the model provider, and a screenshot-sized
// plot is well under this.
export const MAX_FIGURE_CHARS = 5_000_000;

export interface ICellFigure {
  // Position among the cell's figures, from zero.
  index: number;
  mimeType: string;
  data: string;
}

export interface ICellFigures {
  figures: ICellFigure[];
  // Every raster figure the cell drew, whether or not it is included.
  total: number;
  // Figures not included because they are SVG only or too large.
  skipped: number;
}

function rasterImage(
  output: IOutput
): { mimeType: string; data: string } | null {
  if (
    output.output_type !== 'display_data' &&
    output.output_type !== 'execute_result'
  ) {
    return null;
  }
  const bundle = output.data;
  if (typeof bundle !== 'object' || bundle === null) {
    return null;
  }
  for (const mimeType of RASTER_TYPES) {
    const value = (bundle as Record<string, unknown>)[mimeType];
    if (value !== undefined) {
      // nbformat stores base64 as one string or a list of lines.
      return {
        mimeType,
        data: joinMultilineString(value).replace(/\s+/g, '')
      };
    }
  }
  return null;
}

function hasSvgOnly(output: IOutput): boolean {
  const bundle = (output as { data?: Record<string, unknown> }).data;
  return (
    typeof bundle === 'object' &&
    bundle !== null &&
    bundle['image/svg+xml'] !== undefined &&
    rasterImage(output) === null
  );
}

/** How many figures a cell drew, for the outline the agent starts each turn with. */
export function countFigures(outputs: IOutput[]): number {
  return outputs.filter(output => rasterImage(output) !== null).length;
}

/**
 * The figures in a cell's outputs, in order.
 *
 * `figureIndex` picks one of them; otherwise the first `limit` are returned.
 */
export function figuresFromOutputs(
  outputs: IOutput[],
  options: { figureIndex?: number; limit: number }
): ICellFigures {
  const all: ICellFigure[] = [];
  let skipped = 0;
  for (const output of outputs) {
    const image = rasterImage(output);
    if (image === null) {
      if (hasSvgOnly(output)) {
        skipped += 1;
      }
      continue;
    }
    all.push({ index: all.length, ...image });
  }
  const wanted =
    options.figureIndex === undefined
      ? all.slice(0, options.limit)
      : all.filter(figure => figure.index === options.figureIndex);
  const figures = wanted.filter(
    figure => figure.data.length <= MAX_FIGURE_CHARS
  );
  return {
    figures,
    total: all.length,
    skipped: skipped + (wanted.length - figures.length)
  };
}
