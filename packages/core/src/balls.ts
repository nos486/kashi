/**
 * Bouncing balls demo.
 *
 * Every ball's position is a closed-form function of time: a straight line
 * folded back into the canvas (a triangle wave). Every screen computes the
 * exact same positions from (seed, startedAt, canvas size) and the shared
 * clock, so nothing is sent over the network per frame and a screen that
 * joins late is immediately in sync.
 */
import type { BallsScene, Rect } from './types';
import { mulberry32 } from './random';

export interface Ball {
  /** Start position as a fraction of the free space (0..1). */
  fx: number;
  fy: number;
  /** Velocity as a fraction of the canvas' longer side per second (signed). */
  vx: number;
  vy: number;
  /** Radius multiplier (0.6..1.4). */
  rm: number;
  color: string;
}

export const BALL_COLORS = ['#ff595e', '#ffca3a', '#8ac926', '#1982c4', '#6a4c93', '#ff924c', '#52a675', '#f15bb5', '#00bbf9'];

export function makeBalls(seed: number, count: number): Ball[] {
  const rnd = mulberry32(seed);
  const balls: Ball[] = [];
  for (let i = 0; i < count; i++) {
    const angle = rnd() * Math.PI * 2;
    const speed = 0.5 + rnd();
    balls.push({
      fx: rnd(),
      fy: rnd(),
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      rm: 0.6 + rnd() * 0.8,
      color: BALL_COLORS[Math.floor(rnd() * BALL_COLORS.length)],
    });
  }
  return balls;
}

/** Fold a position into [0, length] by reflecting at both ends. */
export function reflect(p: number, length: number): number {
  if (length <= 0) return 0;
  const period = 2 * length;
  const m = ((p % period) + period) % period;
  return m <= length ? m : period - m;
}

/** Ball centre (absolute canvas mm) and radius at time `t` seconds after start. */
export function ballAt(ball: Ball, scene: Pick<BallsScene, 'size' | 'speed'>, bounds: Rect, t: number) {
  const r = scene.size * Math.min(bounds.w, bounds.h) * ball.rm;
  const v = scene.speed * Math.max(bounds.w, bounds.h);
  const lx = Math.max(0, bounds.w - 2 * r);
  const ly = Math.max(0, bounds.h - 2 * r);
  const x = bounds.x + r + reflect(ball.fx * lx + ball.vx * v * t, lx);
  const y = bounds.y + r + reflect(ball.fy * ly + ball.vy * v * t, ly);
  return { x, y, r };
}
