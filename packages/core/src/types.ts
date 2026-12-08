/**
 * Shared data model.
 *
 * All positions and sizes on the wall canvas are in millimetres, so monitors
 * with different sizes, resolutions and pixel densities line up physically.
 */

/** What a browser window reports about the monitor it is on and its own size. */
export interface Viewport {
  /** Monitor size in CSS pixels. */
  screenW: number;
  screenH: number;
  /** devicePixelRatio of the window. */
  dpr: number;
  /** Monitor position in the operating system's desktop layout (CSS px). */
  osLeft: number;
  osTop: number;
  /** Size of the page's content area in CSS px. */
  innerW: number;
  innerH: number;
  /** Offset of the content area from the monitor's top-left corner (CSS px). */
  offX: number;
  offY: number;
  fullscreen: boolean;
}

/** A PC. All the windows of one browser profile share one node. */
export interface WallNode {
  id: string;
  name: string;
  color: string;
  /** Position of the node's origin on the canvas (mm). */
  x: number;
  y: number;
}

/** A monitor, i.e. one browser window showing its slice of the wall. */
export interface Display {
  id: string;
  nodeId: string;
  label: string;
  /** Active (pixel) area of the monitor, relative to its node origin (mm). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Frame thickness around the active area (mm). Used when snapping. */
  bezel: number;
  /** Diagonal of the active area in inches, if the owner entered it. */
  diagonalIn: number | null;
  /** True once the owner positioned this monitor by hand inside its node. */
  manual: boolean;
  viewport: Viewport | null;
  online: boolean;
}

export type Fit = 'contain' | 'cover' | 'fill';

export interface BallsScene {
  kind: 'balls';
  seed: number;
  count: number;
  /** Ball radius as a fraction of the canvas' shorter side. */
  size: number;
  /** Speed as a fraction of the canvas' longer side per second. */
  speed: number;
  trails: boolean;
  outlines: boolean;
  background: string;
  startedAt: number;
}

export interface TextScene {
  kind: 'text';
  text: string;
  color: string;
  background: string;
  /** Font size as a fraction of the canvas height. */
  size: number;
  ticker: boolean;
  /** Ticker speed as a fraction of canvas width per second. */
  speed: number;
  startedAt: number;
}

export interface ImageScene {
  kind: 'image';
  src: string;
  fit: Fit;
  background: string;
}

export interface VideoScene {
  kind: 'video';
  src: string;
  fit: Fit;
  background: string;
  loop: boolean;
  /** Server time (ms) at which playback position 0 was / would have been. */
  startedAt: number;
  paused: boolean;
  /** Position (s) while paused. */
  pausedAt: number;
  /** The single display that plays sound; null means muted everywhere. */
  audioDisplayId: string | null;
}

export const TEST_PATTERNS = ['grid', 'crosshair', 'lines', 'rulers', 'checker', 'colorbars'] as const;
export type TestPattern = (typeof TEST_PATTERNS)[number];

export interface TestPatternScene {
  kind: 'testpattern';
  pattern: TestPattern;
  startedAt: number;
}

export interface ClockScene {
  kind: 'clock';
  color: string;
  background: string;
  /** Minutes east of UTC used to show the time; null = each screen's local zone. */
  utcOffsetMin: number | null;
}

export interface BlankScene {
  kind: 'blank';
  background: string;
}

export type Scene =
  | BallsScene
  | TextScene
  | ImageScene
  | VideoScene
  | TestPatternScene
  | ClockScene
  | BlankScene;

export type SceneKind = Scene['kind'];

export interface WallState {
  code: string;
  name: string;
  createdAt: number;
  nodes: Record<string, WallNode>;
  displays: Record<string, Display>;
  scene: Scene;
  /** Set while the screens show calibration colours for a camera photo. */
  calibration?: { round: number } | null;
  /** Incremented on every change. */
  rev: number;
}

/** What the server persists for a wall. The secret never leaves the server. */
export interface StoredWall {
  state: WallState;
  ownerToken: string;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
