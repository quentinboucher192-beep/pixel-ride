import type { CompactTrack, TrackPoint } from './types';

/** Encode une liste de points en colonnes (deltas entiers) pour le transfert. */
export function encodeTrack(points: TrackPoint[]): CompactTrack {
  const out: CompactTrack = { t0: points[0]?.t ?? 0, dt: [], la: [], lo: [], e: [], s: [], b: [] };
  let pt = out.t0;
  let pla = 0;
  let plo = 0;
  for (const p of points) {
    const la = Math.round(p.lat * 1e5);
    const lo = Math.round(p.lon * 1e5);
    out.dt.push(p.t - pt);
    out.la.push(la - pla);
    out.lo.push(lo - plo);
    out.e.push(p.ele != null && Number.isFinite(p.ele) ? Math.round(p.ele * 10) : null);
    out.s.push(p.spd != null && Number.isFinite(p.spd) ? Math.round(p.spd * 36) : null);
    out.b.push(p.bat != null && Number.isFinite(p.bat) ? Math.round(p.bat) : null);
    pt = p.t;
    pla = la;
    plo = lo;
  }
  return out;
}

export function decodeTrack(c: CompactTrack): TrackPoint[] {
  const out: TrackPoint[] = [];
  let t = c.t0;
  let la = 0;
  let lo = 0;
  for (let i = 0; i < c.dt.length; i++) {
    t += c.dt[i];
    la += c.la[i];
    lo += c.lo[i];
    const e = c.e[i];
    const s = c.s[i];
    const b = c.b[i];
    out.push({
      t,
      lat: la / 1e5,
      lon: lo / 1e5,
      ele: e == null ? null : e / 10,
      spd: s == null ? null : s / 36,
      bat: b == null ? null : b,
    });
  }
  return out;
}
