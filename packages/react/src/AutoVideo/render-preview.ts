/**
 * The live preview Auto-create shows while its video renders: each frame the
 * export captures is copied into a canvas in the dialog as it goes by, so the
 * person watches the video being made where the finished one will play. It
 * reuses the export's own raster, so it never draws a frame twice.
 */

import type { VideoExportFramePreview } from '@bendyline/squisq-video-react';

/** Widest the preview is drawn: sharp at the dialog's size on a high-DPI screen. */
export const PREVIEW_MAX_WIDTH = 960;
/** One captured frame in this many is shown: smooth enough, and cheap beside capture. */
export const PREVIEW_EVERY_N_FRAMES = 2;

/** The preview's size for a frame of `width` × `height`: scaled down, never up. */
export function previewSize(width: number, height: number): { width: number; height: number } {
  const scale = width > PREVIEW_MAX_WIDTH ? PREVIEW_MAX_WIDTH / width : 1;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Copy a captured frame into `canvas`. It must happen now: the export reuses
 * or closes the frame as soon as its preview callback returns. False when
 * there was nothing to draw with.
 */
export function drawFramePreview(
  canvas: HTMLCanvasElement,
  source: VideoExportFramePreview['source'],
): boolean {
  if (source.width === 0 || source.height === 0) return false;
  const size = previewSize(source.width, source.height);
  if (canvas.width !== size.width) canvas.width = size.width;
  if (canvas.height !== size.height) canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) return false;
  context.drawImage(source, 0, 0, size.width, size.height);
  return true;
}

/** A position in the video as a player shows it: 0:42, 12:05, 1:02:09. */
export function clockTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = String(whole % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${secs}` : `${minutes}:${secs}`;
}
