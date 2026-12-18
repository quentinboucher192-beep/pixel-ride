import { XMLParser } from 'fast-xml-parser';
import { isValidLatLon } from './geo';
import type { GpxPoint, ParsedGpx, TrackPoint } from './types';

export class GpxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GpxError';
  }
}

const ARRAY_TAGS = new Set(['trk', 'trkseg', 'trkpt', 'rte', 'rtept']);

function asArray<T>(v: T | T[] | undefined): T[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function readName(v: unknown): string | undefined {
  if (typeof v === 'string') return v.trim() || undefined;
  if (typeof v === 'number') return String(v);
  if (v && typeof v === 'object' && '#text' in (v as Record<string, unknown>)) {
    return readName((v as Record<string, unknown>)['#text']);
  }
  return undefined;
}

function readPoint(raw: Record<string, unknown>): GpxPoint | null {
  const lat = Number(raw['@_lat']);
  const lon = Number(raw['@_lon']);
  if (!isValidLatLon(lat, lon)) return null;
  const p: GpxPoint = { lat, lon };
  const ele = raw['ele'];
  const e = typeof ele === 'object' && ele !== null ? Number((ele as Record<string, unknown>)['#text']) : Number(ele);
  if (ele !== undefined && Number.isFinite(e) && e > -500 && e < 9000) p.ele = e;
  return p;
}

/**
 * Lit un fichier GPX (traces trk/trkseg/trkpt ou routes rte/rtept).
 * Les segments sont concaténés dans l'ordre. Lève GpxError si le fichier est invalide ou vide.
 */
export function parseGpx(xml: string): ParsedGpx {
  if (typeof xml !== 'string' || xml.length === 0) throw new GpxError('Fichier vide.');
  if (/<!ENTITY/i.test(xml)) throw new GpxError('Fichier refusé : entités XML non autorisées.');
  if (!/<gpx[\s>]/i.test(xml) && !/<\w+:gpx[\s>]/i.test(xml)) {
    throw new GpxError("Ce fichier n'est pas un GPX (balise <gpx> absente).");
  }
  let doc: Record<string, unknown>;
  try {
    const parser = new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      removeNSPrefix: true,
      parseTagValue: false,
      parseAttributeValue: false,
      isArray: (name) => ARRAY_TAGS.has(name),
    });
    doc = parser.parse(xml) as Record<string, unknown>;
  } catch {
    throw new GpxError('GPX illisible (XML invalide).');
  }
  const gpx = doc['gpx'] as Record<string, unknown> | undefined;
  if (!gpx || typeof gpx !== 'object') throw new GpxError('GPX illisible (balise <gpx> introuvable).');

  const points: GpxPoint[] = [];
  let name: string | undefined;
  const meta = gpx['metadata'] as Record<string, unknown> | undefined;
  if (meta) name = readName(meta['name']);

  for (const trk of asArray(gpx['trk'] as Record<string, unknown>[])) {
    if (!trk || typeof trk !== 'object') continue;
    name ??= readName(trk['name']);
    for (const seg of asArray(trk['trkseg'] as Record<string, unknown>[])) {
      if (!seg || typeof seg !== 'object') continue;
      for (const raw of asArray(seg['trkpt'] as Record<string, unknown>[])) {
        const p = raw && typeof raw === 'object' ? readPoint(raw) : null;
        if (p) points.push(p);
      }
    }
  }
  if (points.length === 0) {
    for (const rte of asArray(gpx['rte'] as Record<string, unknown>[])) {
      if (!rte || typeof rte !== 'object') continue;
      name ??= readName(rte['name']);
      for (const raw of asArray(rte['rtept'] as Record<string, unknown>[])) {
        const p = raw && typeof raw === 'object' ? readPoint(raw) : null;
        if (p) points.push(p);
      }
    }
  }
  if (points.length < 2) throw new GpxError('Le GPX ne contient aucun tracé exploitable (au moins 2 points).');
  const withEle = points.filter((p) => p.ele !== undefined).length;
  return { name, points, hasElevation: withEle >= points.length * 0.8 };
}

function esc(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);
}

/**
 * Produit un GPX 1.1 à partir des points enregistrés. `type` : sport de la trace (« cycling »),
 * lu par Strava et Garmin Connect à l'import.
 */
export function buildGpx(name: string, points: TrackPoint[], opts: { type?: string } = {}): string {
  const type = opts.type ? `<type>${esc(opts.type)}</type>` : '';
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Que des watts" xmlns="http://www.topografix.com/GPX/1/1">',
    `  <metadata><name>${esc(name)}</name></metadata>`,
    `  <trk><name>${esc(name)}</name>${type}<trkseg>`,
  ];
  for (const p of points) {
    const ele = p.ele != null && Number.isFinite(p.ele) ? `<ele>${p.ele.toFixed(1)}</ele>` : '';
    lines.push(
      `    <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">${ele}<time>${new Date(p.t).toISOString()}</time></trkpt>`,
    );
  }
  lines.push('  </trkseg></trk>', '</gpx>', '');
  return lines.join('\n');
}
