/**
 * splitContentBlocksBySize — outbound ACP payload batching (bug fix 2026-07-20).
 * Several images in ONE prompt make a huge JSON-RPC line that can choke the
 * agent's stdin and kill the session; oversized sends are split into sequential
 * groups. Pure function — tested directly.
 */

import { describe, it, expect } from '@jest/globals';
import { splitContentBlocksBySize, MAX_PROMPT_BYTES, withoutImages } from '../../src/utils/ImageHelper.js';

const img = (n) => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'x'.repeat(n) } });
const text = (t) => ({ type: 'text', text: t });
const sizeOf = (g) => g.reduce((n, b) => n + (typeof b === 'string' ? b.length : b.type === 'image' ? b.source.data.length : b.text.length), 0);

describe('splitContentBlocksBySize', () => {
  it('returns a single group unchanged when the payload already fits', () => {
    const blocks = [text('hi'), img(100)];
    expect(splitContentBlocksBySize(blocks, 1000)).toEqual([blocks]);
  });

  it('passes a plain string through as one group', () => {
    expect(splitContentBlocksBySize('just text', 1000)).toEqual(['just text']);
  });

  it('splits an oversized multi-image payload; text rides with the first group', () => {
    const blocks = [text('analyze these'), img(600), img(600), img(600)];
    const groups = splitContentBlocksBySize(blocks, 1000);

    expect(groups.length).toBe(3);
    expect(groups[0][0]).toEqual(text('analyze these'));      // text stays first
    groups.forEach(g => expect(sizeOf(g)).toBeLessThanOrEqual(1000));
    expect(groups.flat().filter(b => b.type === 'image').length).toBe(3); // none lost
  });

  it('packs small images together up to the limit', () => {
    const groups = splitContentBlocksBySize([img(300), img(300), img(300), img(300)], 1000);
    expect(groups.map(g => g.length)).toEqual([3, 1]); // 900 then 300
  });

  it('gives an image larger than the limit its own group (cannot split an image)', () => {
    const groups = splitContentBlocksBySize([text('t'), img(5000), img(200)], 1000);
    expect(groups.length).toBe(2);
    expect(groups[0].some(b => b.type === 'image' && b.source.data.length === 5000)).toBe(true);
    expect(groups[1][0].source.data.length).toBe(200);
  });

  it('MAX_PROMPT_BYTES is a sane multi-MB default', () => {
    expect(MAX_PROMPT_BYTES).toBeGreaterThanOrEqual(1024 * 1024);
  });
});

describe('withoutImages (an agent that takes no images)', () => {
  it('drops the images and keeps the text; the same array when there are none', () => {
    expect(withoutImages([text('a'), img(10), text('b')])).toEqual([text('a'), text('b')]);
    const plain = [text('a')];
    expect(withoutImages(plain)).toBe(plain);
  });
});