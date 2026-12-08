import type { VideoScene } from './types';

/** Lead time (ms) before a newly started video begins, so every screen can buffer. */
export const VIDEO_START_DELAY_MS = 2500;

/**
 * Where (seconds) the video should be at server time `now`.
 * Negative means "not started yet" (hold the first frame).
 */
export function videoPosition(scene: Pick<VideoScene, 'startedAt' | 'paused' | 'pausedAt' | 'loop'>, now: number, duration?: number): number {
  let pos = scene.paused ? scene.pausedAt : (now - scene.startedAt) / 1000;
  if (pos > 0 && duration && isFinite(duration) && duration > 0) {
    pos = scene.loop ? pos % duration : Math.min(pos, duration);
  }
  return pos;
}

export type VideoAction = 'play' | 'pause' | 'seek' | 'restart';

/** Apply a transport command; returns the updated timing fields. */
export function applyVideoAction(scene: VideoScene, action: VideoAction, now: number, position?: number): VideoScene {
  const raw = scene.paused ? scene.pausedAt : (now - scene.startedAt) / 1000;
  switch (action) {
    case 'play':
      if (!scene.paused) return scene;
      return { ...scene, paused: false, startedAt: now + 300 - Math.max(0, scene.pausedAt) * 1000 };
    case 'pause':
      if (scene.paused) return scene;
      return { ...scene, paused: true, pausedAt: Math.max(0, raw) };
    case 'seek': {
      const p = Math.max(0, position ?? 0);
      return scene.paused ? { ...scene, pausedAt: p } : { ...scene, startedAt: now + 300 - p * 1000 };
    }
    case 'restart':
      return { ...scene, paused: false, pausedAt: 0, startedAt: now + VIDEO_START_DELAY_MS };
  }
}
