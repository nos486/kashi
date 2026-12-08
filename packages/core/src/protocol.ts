/**
 * WebSocket protocol. Every message is JSON with a `type` field and is
 * validated with zod on the server. The same definitions are used by the
 * browser client, so both sides always agree.
 */
import { z } from 'zod';
import { TEST_PATTERNS, type WallState } from './types';

const num = z.number();
const str = (max = 200) => z.string().max(max);
const color = z.string().max(40);
const fit = z.enum(['contain', 'cover', 'fill']);

export const viewportSchema = z.object({
  screenW: num.positive().max(100000),
  screenH: num.positive().max(100000),
  dpr: num.positive().max(16),
  osLeft: num,
  osTop: num,
  innerW: num.positive().max(100000),
  innerH: num.positive().max(100000),
  offX: num,
  offY: num,
  fullscreen: z.boolean(),
});

/** Scene as sent by the control panel. The server fills in times and seeds. */
export const sceneInputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('balls'),
    count: num.int().min(1).max(500).default(30),
    size: num.min(0.005).max(0.3).default(0.04),
    speed: num.min(0).max(2).default(0.15),
    trails: z.boolean().default(false),
    outlines: z.boolean().default(false),
    background: color.default('#000000'),
    seed: num.int().optional(),
  }),
  z.object({
    kind: z.literal('text'),
    text: str(2000),
    color: color.default('#ffffff'),
    background: color.default('#000000'),
    size: num.min(0.01).max(1).default(0.3),
    ticker: z.boolean().default(false),
    speed: num.min(0.01).max(2).default(0.15),
  }),
  z.object({
    kind: z.literal('image'),
    src: str(2000),
    fit: fit.default('cover'),
    background: color.default('#000000'),
  }),
  z.object({
    kind: z.literal('video'),
    src: str(2000),
    fit: fit.default('cover'),
    background: color.default('#000000'),
    loop: z.boolean().default(true),
    audioDisplayId: z.string().max(200).nullable().default(null),
  }),
  z.object({ kind: z.literal('testpattern'), pattern: z.enum(TEST_PATTERNS).default('grid') }),
  z.object({
    kind: z.literal('clock'),
    color: color.default('#ffffff'),
    background: color.default('#000000'),
    utcOffsetMin: num.int().min(-900).max(900).nullable().default(null),
  }),
  z.object({ kind: z.literal('blank'), background: color.default('#000000') }),
]);
export type SceneInput = z.input<typeof sceneInputSchema>;

const helloSchema = z.discriminatedUnion('role', [
  z.object({
    type: z.literal('hello'),
    role: z.literal('screen'),
    nodeId: z.string().min(1).max(64),
    displayKey: z.string().min(1).max(64),
    viewport: viewportSchema,
  }),
  z.object({ type: z.literal('hello'), role: z.literal('control'), token: z.string().max(200).optional() }),
]);

const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping'), t0: num }),
  z.object({ type: z.literal('viewport'), viewport: viewportSchema }),
  z.object({
    type: z.literal('node.update'),
    nodeId: z.string().max(64),
    patch: z
      .object({ name: str(60), color, x: num, y: num })
      .partial(),
  }),
  z.object({
    type: z.literal('display.update'),
    displayId: z.string().max(200),
    patch: z
      .object({
        label: str(40),
        x: num,
        y: num,
        w: num.positive().max(100000),
        h: num.positive().max(100000),
        bezel: num.min(0).max(200),
        diagonalIn: num.positive().max(1000).nullable(),
        manual: z.boolean(),
      })
      .partial(),
  }),
  z.object({ type: z.literal('display.remove'), displayId: z.string().max(200) }),
  z.object({ type: z.literal('node.autoArrange'), nodeId: z.string().max(64) }),
  z.object({ type: z.literal('scene.set'), scene: sceneInputSchema }),
  z.object({
    type: z.literal('video.control'),
    action: z.enum(['play', 'pause', 'seek', 'restart']),
    position: num.min(0).optional(),
  }),
  z.object({ type: z.literal('video.audio'), displayId: z.string().max(200).nullable() }),
  z.object({ type: z.literal('identify') }),
  z.object({ type: z.literal('wall.rename'), name: str(80) }),
  z.object({ type: z.literal('calibrate'), round: num.int().min(0).max(20).nullable() }),
  z.object({
    type: z.literal('layout.apply'),
    displays: z
      .array(z.object({ id: z.string().max(200), x: num, y: num, w: num.positive().max(100000), h: num.positive().max(100000) }))
      .max(200),
  }),
]);

export const clientMessageSchema = z.union([helloSchema, commandSchema]);
export type ClientMessage = z.input<typeof clientMessageSchema>;
export type ParsedClientMessage = z.output<typeof clientMessageSchema>;

export type ServerMessage =
  | { type: 'welcome'; role: 'screen' | 'control'; displayId?: string; serverTime: number; state: WallState }
  | { type: 'state'; state: WallState }
  | { type: 'pong'; t0: number; t1: number }
  | { type: 'identify'; until: number }
  | { type: 'error'; message: string; fatal?: boolean };
