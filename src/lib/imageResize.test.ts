import { describe, expect, it } from 'vitest';
import { MAX_PHOTO_SIDE, fitWithin } from './imageResize';

describe('imageResize: fitWithin', () => {
  it('reduz pelo maior lado mantendo a proporção', () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: MAX_PHOTO_SIDE, height: 1050 });
    expect(fitWithin(3000, 4000)).toEqual({ width: 1050, height: MAX_PHOTO_SIDE });
    expect(fitWithin(2800, 2800, 700)).toEqual({ width: 700, height: 700 });
  });

  it('nunca aumenta uma foto pequena', () => {
    expect(fitWithin(800, 520)).toEqual({ width: 800, height: 520 });
    expect(fitWithin(MAX_PHOTO_SIDE, 10)).toEqual({ width: MAX_PHOTO_SIDE, height: 10 });
  });

  it('não quebra com medidas inválidas e nunca devolve 0 numa foto válida', () => {
    expect(fitWithin(0, 100)).toEqual({ width: 0, height: 0 });
    expect(fitWithin(NaN, 100)).toEqual({ width: 0, height: 0 });
    expect(fitWithin(100000, 1)).toEqual({ width: MAX_PHOTO_SIDE, height: 1 });
  });
});
