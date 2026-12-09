/**
 * A screen: one browser window on one monitor, showing its slice of the wall.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { calColorCss, calibrationAssignment, viewRect, type Viewport, type WallState } from '@kashi/core';
import { api, HttpError, nodeId } from '../api';
import { useWall } from '../useWall';
import { Stage } from '../stage/Stage';
import { ShareHubContext, useShareHub } from '../rtc';
import {
  displayKey,
  getScreens,
  hasWindowManagement,
  isFullscreen,
  keepAwake,
  keyForScreen,
  measureViewport,
  sameViewport,
  type ScreenDetailed,
} from '../screenInfo';

export function Screen({ code }: { code: string }) {
  const params = new URLSearchParams(location.search);
  const kiosk = params.has('kiosk');
  const [started, setStarted] = useState(kiosk || isFullscreen());
  const [size, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  const [fullscreen, setFullscreen] = useState(isFullscreen());
  const [idle, setIdle] = useState(false);
  const [screens, setScreens] = useState<ScreenDetailed[] | null>(null);
  const vpRef = useRef<Viewport>(measureViewport());
  const node = useRef(nodeId()).current;
  const keyRef = useRef(displayKey());

  const pcName = params.get('name')?.slice(0, 60) || undefined;
  const wall = useWall(code, () => ({ type: 'hello', role: 'screen', nodeId: node, displayKey: keyRef.current, viewport: vpRef.current, name: pcName }));
  const hub = useShareHub(wall);
  // Keep the key the server gave this window, so a reload or reconnect lands on the same screen.
  useEffect(() => {
    if (!wall.displayKey || wall.displayKey === keyRef.current) return;
    keyRef.current = wall.displayKey;
    sessionStorage.setItem('kashi.displayKey', wall.displayKey);
  }, [wall.displayKey]);
  const { state, send, clock, displayId, status } = wall;
  const [notFound, setNotFound] = useState(false);
  useEffect(() => {
    api.wall(code).catch((e) => e instanceof HttpError && e.status === 404 && setNotFound(true));
  }, [code, status]);

  // Report our size and position whenever it changes. Moving a window fires
  // no event, so poll as well.
  useEffect(() => {
    const check = () => {
      const vp = measureViewport();
      setSize({ w: window.innerWidth, h: window.innerHeight });
      setFullscreen(vp.fullscreen);
      if (!sameViewport(vpRef.current, vp)) {
        vpRef.current = vp;
        send({ type: 'viewport', viewport: vp });
      }
    };
    window.addEventListener('resize', check);
    document.addEventListener('fullscreenchange', check);
    const id = window.setInterval(check, 1000);
    return () => {
      window.removeEventListener('resize', check);
      document.removeEventListener('fullscreenchange', check);
      clearInterval(id);
    };
  }, [send]);

  // Hide the cursor and hints when the mouse is idle.
  useEffect(() => {
    let t = 0;
    const on = () => {
      setIdle(false);
      clearTimeout(t);
      t = window.setTimeout(() => setIdle(true), 2500);
    };
    on();
    window.addEventListener('pointermove', on);
    return () => window.removeEventListener('pointermove', on);
  }, []);

  useEffect(() => {
    if (started) void keepAwake();
  }, [started]);

  const goFullscreen = useCallback(async (screen?: ScreenDetailed) => {
    try {
      await document.documentElement.requestFullscreen(screen ? ({ screen } as FullscreenOptions) : undefined);
    } catch {
      /* the user can press F11 instead */
    }
    setStarted(true);
    void keepAwake();
  }, []);

  /** Chrome/Edge: open one window on every other monitor of this PC. */
  const openOnAllMonitors = useCallback(async () => {
    const details = await getScreens();
    if (!details) return;
    setScreens(details.screens);
    const current = details.currentScreen;
    details.screens.forEach((s, i) => {
      if (s === current || (s.left === current.left && s.top === current.top)) return;
      const url = `${location.pathname}?d=${encodeURIComponent(keyForScreen(s))}`;
      window.open(
        url,
        `kashi-${code}-${i}`,
        `popup,left=${s.availLeft},top=${s.availTop},width=${s.availWidth},height=${s.availHeight}`,
      );
    });
    await goFullscreen(current);
  }, [code, goFullscreen]);

  const display = state && displayId ? state.displays[displayId] : null;
  const node_ = display && state ? state.nodes[display.nodeId] : undefined;
  const now = clock.serverNow();
  const identifying = wall.identifyUntil > now;

  if (wall.fatal || notFound) {
    return (
      <div className="screen-msg">
        <h1>Kashi</h1>
        <p>{notFound ? `Wall ${code} does not exist (it may have been deleted).` : wall.error}</p>
      </div>
    );
  }

  if (!state || !display) {
    return (
      <div className="screen-msg">
        <h1>Kashi</h1>
        <p>{status === 'closed' ? `Connecting to wall ${code}…` : `Joining wall ${code}…`}</p>
        {wall.error && <p className="error">{wall.error}</p>}
      </div>
    );
  }

  const view = viewRect({ ...display, viewport: vpRef.current }, node_);

  return (
    <div className={`screen ${idle && started ? 'idle' : ''}`} onDoubleClick={() => (isFullscreen() ? document.exitFullscreen?.() : goFullscreen())}>
      <ShareHubContext.Provider value={hub}>
        <Stage state={state} view={view} width={size.w} height={size.h} clock={clock} displayId={displayId} />
      </ShareHubContext.Provider>

      {identifying && (
        <div className="identify" style={{ background: node_?.color }}>
          <div className="identify-label">{display.label}</div>
          <div className="identify-sub">
            {node_?.name} · {vpRef.current.screenW}×{vpRef.current.screenH}
            {vpRef.current.dpr !== 1 ? ` @${vpRef.current.dpr}x` : ''}
          </div>
          <div className="identify-id">ID {node}:{keyRef.current}</div>
        </div>
      )}

      {state.calibration && <CalibrationFill state={state} displayId={display.id} />}

      {status !== 'open' && <div className="conn-lost">Reconnecting…</div>}

      {!started && (
        <div className="start-overlay">
          <div className="start-card">
            <div className="badge" style={{ background: node_?.color }}>
              {node_?.name} · {display.label}
            </div>
            <h1>Wall {code}</h1>
            <p>This window is part of the wall. Go fullscreen so it shows exactly its own piece.</p>
            <button className="primary big" onClick={() => goFullscreen()}>
              Start fullscreen
            </button>
            {hasWindowManagement() && (
              <button className="big" onClick={openOnAllMonitors}>
                Open on all monitors of this PC
              </button>
            )}
            {screens && screens.length > 1 && (
              <p className="hint">
                If only one window opened, allow pop-ups for this site and press the button again. In each new window
                click once to go fullscreen.
              </p>
            )}
            <p className="hint">Tip: double-click toggles fullscreen. Kiosk: add <code>?kiosk</code> to the URL.</p>
          </div>
        </div>
      )}

      {started && !fullscreen && !state.calibration && (
        <button className="fs-hint" onClick={() => goFullscreen()}>
          Not fullscreen · click to fix
        </button>
      )}
    </div>
  );
}

/** Solid colour for the camera calibration photo (black if this screen is not in the current photo). */
function CalibrationFill({ state, displayId }: { state: WallState; displayId: string }) {
  const c = calibrationAssignment(state, state.calibration!.round).get(displayId);
  return <div className="cal-fill" style={{ background: c === undefined ? '#000' : calColorCss(c) }} />;
}
