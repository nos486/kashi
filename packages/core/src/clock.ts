/**
 * Clock synchronisation (NTP-style, simplified).
 *
 * The client sends `ping {t0}` with its local time, the server answers
 * `pong {t0, t1}` with its own time. When the pong arrives at local time t2,
 * the round trip is t2 - t0 and the server's clock is assumed to be
 * t1 + rtt/2 at t2. Of the recent samples, the one with the smallest round
 * trip is the most trustworthy, so its offset is used.
 */
export interface ClockSample {
  rtt: number;
  offset: number;
}

export class ClockSync {
  private samples: ClockSample[] = [];
  private _offset = 0;
  private _rtt = Infinity;

  constructor(private readonly maxSamples = 12) {}

  /** Feed one ping/pong exchange. Returns the sample. */
  add(t0: number, serverTime: number, t2: number): ClockSample {
    const rtt = Math.max(0, t2 - t0);
    const offset = serverTime + rtt / 2 - t2;
    const sample = { rtt, offset };
    this.samples.push(sample);
    if (this.samples.length > this.maxSamples) this.samples.shift();
    const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    this._offset = best.offset;
    this._rtt = best.rtt;
    return sample;
  }

  /** Server time minus local time (ms). */
  get offset(): number {
    return this._offset;
  }

  get rtt(): number {
    return this._rtt;
  }

  get synced(): boolean {
    return this.samples.length > 0;
  }

  /** Current server time estimated from a local timestamp. */
  serverNow(localNow: number = Date.now()): number {
    return localNow + this._offset;
  }
}
