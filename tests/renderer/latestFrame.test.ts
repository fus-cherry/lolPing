import { describe, expect, it } from 'vitest';
import { latestFrame } from '../../src/renderer/overlay/latestFrame';

describe('latestFrame', () => {
  it('paints only the last sample in a frame and drops callbacks from an ended gesture', () => {
    const frames: Array<() => void> = [];
    const draws: number[] = [];
    const frame = latestFrame<number>((fn) => frames.push(fn), () => {}, (sample) => draws.push(sample));
    frame.move(1);
    frame.move(2);
    expect(frames).toHaveLength(1);
    frames[0]();
    expect(draws).toEqual([2]);
    frame.move(3);
    frame.reset();
    frame.move(4);
    frames[1]();
    expect(draws).toEqual([2]);
    frames[2]();
    expect(draws).toEqual([2, 4]);
  });
});
