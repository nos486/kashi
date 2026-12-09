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
const id = z.string().min(1).max(64);
const displayRef = z.string().max(200);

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
  z.object({
    kind: z.literal('web'),
    url: z.url({ protocol: /^https?$/ }).max(2000),
    width: num.int().min(320).max(7680).default(1920),
    background: color.default('#ffffff'),
  }),
  z.object({
    kind: z.literal('share'),
    shareId: id,
    fit: fit.default('contain'),
    background: color.default('#000000'),
  }),
]);
export type SceneInput = z.input<typeof sceneInputSchema>;

const rectSchema = z.object({
  x: num.min(-1e6).max(1e6),
  y: num.min(-1e6).max(1e6),
  w: num.positive().max(1e6),
  h: num.positive().max(1e6),
});

const webUrl = z.url({ protocol: /^https?$/ }).max(2000);

/** Mouse and keyboard input for a page in the server's browser, in page CSS pixels. */
export const browserInputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('mouse'),
    action: z.enum(['move', 'down', 'up']),
    x: num,
    y: num,
    button: z.enum(['left', 'right', 'middle']).default('left'),
  }),
  z.object({ kind: z.literal('wheel'), x: num, y: num, dx: num, dy: num }),
  z.object({ kind: z.literal('key'), action: z.enum(['down', 'up']), key: z.string().min(1).max(40) }),
  z.object({ kind: z.literal('text'), text: z.string().max(2000) }),
]);
export type BrowserInput = z.infer<typeof browserInputSchema>;

export const rtcDataSchema = z.object({
  kind: z.enum(['want', 'offer', 'answer', 'bye', 'relay']),
  sdp: z.string().max(200000).optional(),
});
export type RtcData = z.infer<typeof rtcDataSchema>;

const helloSchema = z.discriminatedUnion('role', [
  z.object({
    type: z.literal('hello'),
    role: z.literal('screen'),
    nodeId: z.string().min(1).max(64),
    displayKey: z.string().min(1).max(64),
    viewport: viewportSchema,
    /** Optional friendly name for a PC that joins for the first time (`?name=`). */
    name: str(60).optional(),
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
  /** Without zoneId: the whole-wall background. */
  z.object({ type: z.literal('scene.set'), scene: sceneInputSchema, zoneId: id.optional() }),
  z.object({
    type: z.literal('video.control'),
    action: z.enum(['play', 'pause', 'seek', 'restart']),
    position: num.min(0).optional(),
    zoneId: id.optional(),
  }),
  z.object({ type: z.literal('video.audio'), displayId: displayRef.nullable(), zoneId: id.optional() }),
  z.object({ type: z.literal('web.reload'), zoneId: id.optional() }),
  z.object({ type: z.literal('zone.add'), rect: rectSchema, name: str(60).optional() }),
  z.object({
    type: z.literal('zone.update'),
    zoneId: id,
    patch: rectSchema.extend({ name: str(60) }).partial(),
  }),
  z.object({ type: z.literal('zone.remove'), zoneId: id }),
  z.object({ type: z.literal('zone.order'), zoneId: id, to: z.enum(['front', 'back']) }),
  z.object({ type: z.literal('zone.clear') }),
  z.object({ type: z.literal('preset.save'), name: str(60), presetId: id.optional() }),
  z.object({ type: z.literal('preset.load'), presetId: id }),
  z.object({ type: z.literal('preset.remove'), presetId: id }),
  z.object({ type: z.literal('share.start'), shareId: id, label: str(80) }),
  z.object({ type: z.literal('share.stop'), shareId: id }),
  /** WebRTC signalling, relayed to one connection. */
  z.object({ type: z.literal('rtc'), to: id, shareId: id, data: rtcDataSchema }),
  /** Fallback when WebRTC cannot connect: the sharer sends JPEG frames through the server. */
  z.object({ type: z.literal('share.frame'), shareId: id, to: z.array(id).max(64), jpeg: z.string().max(1_400_000) }),
  /** Open a page in the server's own browser (self-hosted server only) and offer it as a share. */
  z.object({
    type: z.literal('browser.open'),
    shareId: id,
    url: webUrl,
    label: str(80).optional(),
    width: num.int().min(320).max(3840).default(1920),
    height: num.int().min(240).max(2160).default(1080),
  }),
  z.object({
    type: z.literal('browser.navigate'),
    shareId: id,
    url: webUrl.optional(),
    action: z.enum(['back', 'forward', 'reload']).optional(),
  }),
  z.object({ type: z.literal('browser.input'), shareId: id, input: browserInputSchema }),
  /** Put the screen now shown in `displayId` into the saved slot `toId` (null: make it a new screen). */
  z.object({ type: z.literal('display.reassign'), displayId: displayRef, toId: displayRef.nullable() }),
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
  | { type: 'welcome'; role: 'screen' | 'control'; displayId?: string; displayKey?: string; connId: string; serverTime: number; state: WallState }
  | { type: 'state'; state: WallState }
  | { type: 'pong'; t0: number; t1: number }
  | { type: 'identify'; until: number }
  | { type: 'rtc'; from: string; shareId: string; data: RtcData }
  | { type: 'share.frame'; shareId: string; jpeg: string }
  | { type: 'error'; message: string; fatal?: boolean };
