import { describe, expect, it } from 'vitest';
import { panelGeometry } from './ResizablePanel';

describe('right-panel geometry', () => {
  it('opens wider while reserving a readable main surface at the split boundary', () => {
    expect(panelGeometry(1200, 480, 1440)).toMatchObject({ layout: 'split', width: 480 });
    expect(panelGeometry(760, 480, 1000)).toEqual({ layout: 'split', width: 360, min: 360, max: 360 });
    expect(panelGeometry(759, 480, 999)).toMatchObject({ layout: 'stacked', width: 759 });
  });

  it('restores the preferred width when the navigation collapses or more space returns', () => {
    const preferred = 640;
    expect(panelGeometry(940, preferred, 1180).width).toBe(540);
    expect(panelGeometry(1180, preferred, 1180).width).toBe(preferred);
    expect(panelGeometry(940, preferred, 1180).width).toBe(540);
  });

  it('never allocates less than 400px to the main surface in split mode', () => {
    for (const available of [760, 761, 800, 960, 1120, 1200, 1800]) {
      for (const preferred of [-20, 360, 480, 640, 720, 10000, Number.NaN]) {
        const result = panelGeometry(available, preferred, 2000);
        expect(result.layout).toBe('split');
        expect(available - result.width).toBeGreaterThanOrEqual(400);
        expect(result.width).toBeGreaterThanOrEqual(360);
        expect(result.width).toBeLessThanOrEqual(720);
      }
    }
  });

  it('uses the full available mobile width regardless of the desktop preference', () => {
    for (const width of [320, 390, 720, 760]) {
      expect(panelGeometry(width, 720, width)).toEqual({ layout: 'mobile', width, min: width, max: width });
    }
  });

  it('waits for layout without creating an oversized or negative panel', () => {
    expect(panelGeometry(0, 480, 1440)).toMatchObject({ layout: 'stacked', width: 0 });
    expect(panelGeometry(Number.NaN, 480, 1440)).toMatchObject({ layout: 'stacked', width: 0 });
    expect(panelGeometry(-10, 480, 1440)).toMatchObject({ layout: 'stacked', width: 0 });
  });
});
