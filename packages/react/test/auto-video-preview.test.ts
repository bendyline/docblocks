import { expect } from 'chai';
import {
  clockTime,
  drawFramePreview,
  PREVIEW_MAX_WIDTH,
  previewSize,
} from '../src/AutoVideo/render-preview.js';

describe('Auto-create video render preview', () => {
  it('scales a frame down to the preview width, keeping its shape', () => {
    expect(previewSize(1920, 1080)).to.deep.equal({ width: PREVIEW_MAX_WIDTH, height: 540 });
    expect(previewSize(1080, 1920)).to.deep.equal({ width: 960, height: 1707 });
  });

  it('never scales a small frame up', () => {
    expect(previewSize(640, 360)).to.deep.equal({ width: 640, height: 360 });
  });

  it('copies the frame into the canvas at the preview size', () => {
    const drawn: unknown[][] = [];
    const canvas = {
      width: 300,
      height: 150,
      getContext: () => ({ drawImage: (...args: unknown[]) => drawn.push(args) }),
    } as unknown as HTMLCanvasElement;
    const frame = { width: 1920, height: 1080 } as unknown as ImageBitmap;

    expect(drawFramePreview(canvas, frame)).to.equal(true);
    expect([canvas.width, canvas.height]).to.deep.equal([960, 540]);
    expect(drawn).to.deep.equal([[frame, 0, 0, 960, 540]]);
  });

  it('draws nothing from an empty frame or without a 2D context', () => {
    const blank = { width: 0, height: 0 } as unknown as ImageBitmap;
    const canvas = { width: 1, height: 1, getContext: () => null } as unknown as HTMLCanvasElement;
    expect(drawFramePreview(canvas, blank)).to.equal(false);
    expect(drawFramePreview(canvas, { width: 10, height: 10 } as unknown as ImageBitmap)).to.equal(
      false,
    );
  });

  it('says where the preview is as a player would', () => {
    expect(clockTime(0)).to.equal('0:00');
    expect(clockTime(42.9)).to.equal('0:42');
    expect(clockTime(201)).to.equal('3:21');
    expect(clockTime(3729)).to.equal('1:02:09');
  });
});
