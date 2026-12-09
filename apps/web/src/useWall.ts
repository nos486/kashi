import { useCallback, useEffect, useRef, useState } from 'react';
import { ClockSync, type ClientMessage, type ServerMessage, type WallState } from '@kashi/core';

export type RtcMessage = Extract<ServerMessage, { type: 'rtc' | 'share.frame' }>;
import { wsUrl } from './api';

export type ConnStatus = 'connecting' | 'open' | 'closed';

export interface WallConnection {
  state: WallState | null;
  status: ConnStatus;
  error: string | null;
  fatal: boolean;
  clock: ClockSync;
  displayId: string | null;
  /** The window key the server gave this screen (may be numbered when several windows share a monitor). */
  displayKey: string | null;
  /** This socket's id on the server (changes on every reconnect). */
  connId: string | null;
  identifyUntil: number;
  send: (msg: ClientMessage) => void;
  /** Bytes queued on the socket, to drop video frames when the network is slow. */
  buffered: () => number;
  /** Listen to WebRTC signalling and relayed share frames. */
  onRtc: (fn: (msg: RtcMessage) => void) => () => void;
}

/**
 * Keeps a WebSocket to the wall open (reconnecting with backoff), keeps the
 * clock in sync with the server and exposes the latest wall state.
 * `hello` is called on every (re)connect to build the first message.
 */
export function useWall(code: string, hello: () => ClientMessage | null, opts: { admin?: boolean } = {}): WallConnection {
  const [state, setState] = useState<WallState | null>(null);
  const [status, setStatus] = useState<ConnStatus>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [fatal, setFatal] = useState(false);
  const [displayId, setDisplayId] = useState<string | null>(null);
  const [identifyUntil, setIdentifyUntil] = useState(0);
  const [connId, setConnId] = useState<string | null>(null);
  const [displayKey, setDisplayKey] = useState<string | null>(null);
  const rtcListeners = useRef(new Set<(msg: RtcMessage) => void>()).current;
  const clock = useRef(new ClockSync()).current;
  const wsRef = useRef<WebSocket | null>(null);
  const helloRef = useRef(hello);
  helloRef.current = hello;

  useEffect(() => {
    let stopped = false;
    let retry = 0;
    let timers: number[] = [];
    let reconnectTimer = 0;

    const connect = () => {
      if (stopped) return;
      setStatus('connecting');
      const ws = new WebSocket(wsUrl(code, opts.admin));
      wsRef.current = ws;
      const ping = () => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: 'ping', t0: Date.now() }));

      ws.onopen = () => {
        retry = 0;
        const h = helloRef.current();
        if (h) ws.send(JSON.stringify(h));
        // A quick burst for a good first estimate, then a steady trickle.
        for (let i = 0; i < 8; i++) timers.push(window.setTimeout(ping, i * 120));
        timers.push(window.setInterval(ping, 2500));
      };
      ws.onmessage = (ev) => {
        const t2 = Date.now();
        const msg = JSON.parse(ev.data) as ServerMessage;
        switch (msg.type) {
          case 'pong':
            clock.add(msg.t0, msg.t1, t2);
            break;
          case 'welcome':
            if (!clock.synced) clock.add(t2, msg.serverTime, t2);
            setDisplayId(msg.displayId ?? null);
            setConnId(msg.connId ?? null);
            if (msg.displayKey) setDisplayKey(msg.displayKey);
            setState(msg.state);
            setStatus('open');
            setError(null);
            break;
          case 'state':
            setState(msg.state);
            break;
          case 'rtc':
          case 'share.frame':
            rtcListeners.forEach((fn) => fn(msg));
            break;
          case 'identify':
            setIdentifyUntil(msg.until);
            break;
          case 'error':
            setError(msg.message);
            if (msg.fatal) setState(null);
            if (msg.fatal) {
              setFatal(true);
              stopped = true;
              ws.close();
            }
            break;
        }
      };
      ws.onclose = () => {
        timers.forEach((t) => (clearTimeout(t), clearInterval(t)));
        timers = [];
        if (wsRef.current === ws) wsRef.current = null;
        setStatus('closed');
        setConnId(null);
        if (stopped) return;
        const delay = Math.min(5000, 300 * 2 ** retry++);
        reconnectTimer = window.setTimeout(connect, delay);
      };
    };

    connect();
    return () => {
      stopped = true;
      clearTimeout(reconnectTimer);
      timers.forEach((t) => (clearTimeout(t), clearInterval(t)));
      wsRef.current?.close();
    };
  }, [code, clock, opts.admin]);

  const send = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }, []);

  const onRtc = useCallback(
    (fn: (msg: RtcMessage) => void) => {
      rtcListeners.add(fn);
      return () => void rtcListeners.delete(fn);
    },
    [rtcListeners],
  );

  const buffered = useCallback(() => wsRef.current?.bufferedAmount ?? 0, []);

  return { state, status, error, fatal, clock, displayId, displayKey, connId, identifyUntil, send, onRtc, buffered };
}
