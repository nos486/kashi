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

/**
 * A web page in an iframe. Every screen loads the page itself with the same
 * virtual size, so it lines up across monitors. Many sites forbid embedding.
 */
export interface WebScene {
  kind: 'web';
  url: string;
  /** Virtual page width in CSS px; the height follows the area's aspect ratio. */
  width: number;
  background: string;
  /** Changing this reloads the page on every screen. */
  startedAt: number;
}

/** A live tab, window or screen shared from a control browser with WebRTC. */
export interface ShareScene {
  kind: 'share';
  shareId: string;
  fit: Fit;
  background: string;
}

export type Scene =
  | BallsScene
  | TextScene
  | ImageScene
  | VideoScene
  | TestPatternScene
  | ClockScene
  | BlankScene
  | WebScene
  | ShareScene;

export type SceneKind = Scene['kind'];

/** A rectangle of the wall with its own content, drawn above the background scene. */
export interface Zone {
  id: string;
  name: string;
  /** Canvas millimetres. */
  x: number;
  y: number;
  w: number;
  h: number;
  content: Scene;
}

/** A saved arrangement of content: background scene plus zones. */
export interface Preset {
  id: string;
  name: string;
  savedAt: number;
  scene: Scene;
  zones: Zone[];
}

/** A live stream offered by a control connection. Not kept across restarts. */
export interface Share {
  id: string;
  label: string;
  /** The connection that sends the stream; viewers signal to it. `server:…` for the server's own browser. */
  connId: string;
  startedAt: number;
  /** 'browser': a page rendered by a browser on the server (self-hosted only); otherwise a capture from a control panel. */
  source?: 'tab' | 'browser';
  /** For server browser pages: the address and the page size in CSS px. */
  url?: string;
  width?: number;
  height?: number;
}

export interface WallState {
  code: string;
  name: string;
  createdAt: number;
  nodes: Record<string, WallNode>;
  displays: Record<string, Display>;
  /** Content of the whole wall, behind the zones. */
  scene: Scene;
  /** Areas with their own content, drawn in order (last on top). */
  zones: Zone[];
  /** Named, saved content arrangements. */
  presets: Preset[];
  /** Live screen shares (WebRTC), by id. */
  shares: Record<string, Share>;
  /**
   * Screen identity → saved display id. Set when a screen that the wall did
   * not know was put into an existing slot, so it lands there again next time.
   */
  aliases: Record<string, string>;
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
