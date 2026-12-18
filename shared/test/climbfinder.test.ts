import { describe, expect, it } from 'vitest';
import {
  chainRoads,
  climbCategory,
  climbNameFrom,
  emptyOsmData,
  findClimbs,
  lineLength,
  mergeOverpass,
  overpassRoadsQuery,
  matchingClimb,
  routeClimbs,
  routeClimbStats,
  routeQueryLines,
  TerrariumDem,
  tileXY,
  type OsmData,
} from '../src/climbfinder';
import { haversine } from '../src/geo';
import { decodePng } from '../src/png';
import { buildProfile } from '../src/profile';
import type { GpxPoint } from '../src/types';

const gauss = (lat: number, lon: number, cLat: number, cLon: number, h: number, sigma: number) => {
  const d = haversine(lat, lon, cLat, cLon);
  return h * Math.exp(-(d * d) / (2 * sigma * sigma));
};

/** Relief de test : colline à (45, 5), vallée à (45,05 ; 5), colline lointaine à (45,2 ; 5). */
const relief = (lat: number, lon: number) =>
  300 + gauss(lat, lon, 45, 5, 150, 800) - gauss(lat, lon, 45.05, 5, 80, 300) + gauss(lat, lon, 45.2, 5, 150, 800);

/** Voie OSM (réponse Overpass « out tags geom ») de `from` à `to`, un nœud tous les ~200 m. */
function way(id: number, tags: Record<string, string>, from: [number, number], to: [number, number]) {
  const n = Math.max(1, Math.round(haversine(from[0], from[1], to[0], to[1]) / 200));
  const geometry = Array.from({ length: n + 1 }, (_, i) => ({
    lat: from[0] + ((to[0] - from[0]) * i) / n,
    lon: from[1] + ((to[1] - from[1]) * i) / n,
  }));
  return { type: 'way', id, tags: { highway: 'tertiary', ...tags }, geometry };
}

function osm(elements: unknown[]): OsmData {
  return mergeOverpass(emptyOsmData(), { elements });
}

/** Parcours d'ouest en est sur la route D 1, qui passe par le sommet de la colline. */
function route() {
  const pts: GpxPoint[] = [];
  for (let lon = 4.9; lon <= 5.1 + 1e-9; lon += 0.0005) pts.push({ lat: 45, lon, ele: relief(45, lon) });
  return buildProfile(pts);
}

describe('côtes autour du parcours', () => {
  it('écrit la requête Overpass et découpe le parcours en morceaux courts', () => {
    const q = overpassRoadsQuery([
      [45.123456, 5.987654],
      [45.2, 6],
    ]);
    expect(q).toContain('(around:10000,45.12346,5.98765,45.2,6)');
    expect(q).toContain('out tags geom qt;');
    expect(q).toMatch(/node\[place~"\^\(city\|town\|village\|hamlet\)\$"\]\[name\]\(around:13000,/);
    // Rues des villes et villages : seulement sur demande.
    expect(q).not.toContain('residential');
    expect(overpassRoadsQuery([[45, 5], [45.1, 5]], 10000, { streets: true })).toMatch(/highway~"\^\([a-z_|]*\|residential\|living_street\)\$"/);
    const p = buildProfile(Array.from({ length: 2001 }, (_, i) => ({ lat: 45 + i * 0.0005 + 0.002 * Math.sin(i / 5), lon: 5 + 0.002 * Math.cos(i / 7), ele: 100 })));
    const lines = routeQueryLines(p, 40_000, 150);
    expect(lines.length).toBeGreaterThan(2);
    for (const l of lines) {
      expect(l.length).toBeLessThanOrEqual(150);
      expect(lineLength(l)).toBeLessThan(60_000);
    }
    // Les morceaux se suivent : chacun commence où finit le précédent.
    for (let i = 1; i < lines.length; i++) expect(lines[i][0]).toEqual(lines[i - 1][lines[i - 1].length - 1]);
    expect(lines[0][0]).toEqual([Math.round(p.lat[0] * 1e5) / 1e5, Math.round(p.lon[0] * 1e5) / 1e5]);
  });

  it('ne garde que les routes revêtues ouvertes aux vélos, une seule fois chacune', () => {
    const d = osm([
      way(1, { name: 'Route A' }, [45, 5], [45, 5.01]),
      way(2, { bicycle: 'no' }, [45, 5], [45, 5.01]),
      way(3, { surface: 'gravel' }, [45, 5], [45, 5.01]),
      way(4, { access: 'private' }, [45, 5], [45, 5.01]),
      way(5, { access: 'private', bicycle: 'yes' }, [45, 5], [45, 5.01]),
      way(6, { highway: 'track' }, [45, 5], [45, 5.01]),
      way(7, { highway: 'track', surface: 'asphalt' }, [45, 5], [45, 5.01]),
      way(8, { oneway: '-1' }, [45, 5], [45, 5.01]),
      way(9, { oneway: 'yes', 'oneway:bicycle': 'no' }, [45, 5], [45, 5.01]),
      way(10, { bridge: 'yes' }, [45, 5], [45, 5.01]),
      { type: 'node', id: 1, lat: 45, lon: 5, tags: { place: 'village', name: 'Mont-Test' } },
      { type: 'node', id: 2, lat: 45, lon: 5, tags: { mountain_pass: 'yes', name: 'Col du Test' } },
      { type: 'node', id: 3, lat: 45, lon: 5, tags: { amenity: 'bench', name: 'Banc' } },
    ]);
    mergeOverpass(d, { elements: [way(1, {}, [45, 5], [45, 5.01])] });
    expect(d.roads.map((r) => r.id)).toEqual([1, 5, 7, 8, 9, 10]);
    const w8 = d.roads.find((r) => r.id === 8)!;
    expect(w8.oneway).toBe(true);
    expect(w8.lon[0]).toBeCloseTo(5.01); // sens unique inversé : géométrie remise dans le sens autorisé
    expect(d.roads.find((r) => r.id === 9)!.oneway).toBe(false);
    expect(d.roads.find((r) => r.id === 10)!.structure).toBe(true);
    expect(d.places.map((p) => [p.name, p.kind])).toEqual([
      ['Mont-Test', 'village'],
      ['Col du Test', 'pass'],
    ]);
    expect(() => mergeOverpass(emptyOsmData(), { remark: 'erreur' })).toThrow();
  });

  it('met les voies bout à bout : nœud simple, même numéro au carrefour, sens uniques entre eux', () => {
    const d = osm([
      way(1, { ref: 'D 1' }, [45, 4.95], [45, 4.98]),
      way(2, { ref: 'D 1' }, [45, 5], [45, 4.98]), // à l'envers : la chaîne la parcourt à rebours
      way(3, { ref: 'D 1' }, [45, 5], [45, 5.05]),
      way(4, {}, [45, 5], [45.03, 5]), // route qui part du carrefour
      way(5, { oneway: 'yes' }, [45.03, 5], [45.04, 5]), // sens unique : ne se raccorde pas à une route à double sens
    ]);
    const chains = chainRoads(d.roads);
    expect(chains).toHaveLength(3);
    const main = chains.find((c) => c.way.includes(0))!;
    expect(new Set(main.way.map((w) => d.roads[w].id))).toEqual(new Set([1, 2, 3]));
    expect(main.lon[0]).toBeCloseTo(4.95);
    expect(main.lon[main.lon.length - 1]).toBeCloseTo(5.05);
    // Aucun point en double aux raccords.
    for (let i = 1; i < main.lat.length; i++) expect(haversine(main.lat[i - 1], main.lon[i - 1], main.lat[i], main.lon[i])).toBeGreaterThan(1);
  });

  it('trouve les côtes des deux versants, les nomme et les situe par rapport au parcours', async () => {
    const d = osm([
      way(1, { ref: 'D 1', name: 'Route de la Colline' }, [45, 4.95], [45, 5]),
      way(2, { ref: 'D 1', name: 'Route de la Colline' }, [45, 5], [45, 5.05]),
      way(3, { highway: 'unclassified' }, [45, 5], [45.03, 5]),
      way(4, { ref: 'D 9' }, [45.2, 4.95], [45.2, 5.05]), // colline à 22 km : trop loin
      { type: 'node', id: 1, lat: 45.0005, lon: 5.0005, tags: { place: 'village', name: 'Mont-Test' } },
      { type: 'node', id: 2, lat: 45, lon: 4.95, tags: { place: 'hamlet', name: 'Le Pied' } },
    ]);
    const ticks: number[] = [];
    const climbs = await findClimbs(d, relief, route(), { tick: (done) => void ticks.push(done) });
    expect(ticks.length).toBeGreaterThan(0);
    expect(climbs.map((c) => c.name).sort()).toEqual([
      'Côte de Mont-Test (versant est)',
      'Côte de Mont-Test (versant nord)',
      'Côte de Mont-Test (versant ouest)',
    ]);
    for (const c of climbs) {
      expect(c.kind).toBe('grosse_montee');
      expect(c.gainM).toBeGreaterThan(120);
      expect(c.gainM).toBeLessThan(155);
      expect(c.topEle - c.footEle).toBeGreaterThan(120);
      expect(c.avgGrade).toBeGreaterThan(4);
      expect(c.maxGrade).toBeGreaterThan(c.avgGrade);
      expect(c.category).not.toBeNull();
      expect(c.path.length).toBeGreaterThan(1);
      expect(c.profile.d[0]).toBe(0);
      expect(c.profile.d[c.profile.d.length - 1]).toBeCloseTo(c.lengthM, -1);
      // Le sommet est au point haut de la colline.
      const [la, lo] = c.path[c.path.length - 1];
      expect(haversine(la, lo, 45, 5)).toBeLessThan(150);
      expect(c.topPlace).toBe('Mont-Test');
      expect(c.distM).toBeLessThan(40);
    }
    const west = climbs.find((c) => c.face === 'ouest')!;
    expect(west.road).toBe('D 1 · Route de la Colline');
    expect(west.footPlace).toBe('Le Pied');
    // Le parcours va d'ouest en est : il monte le versant ouest et descend le versant est.
    expect(west.onRoute).not.toBeNull();
    expect(west.onRoute!.footM).toBeLessThan(west.onRoute!.topM);
    const east = climbs.find((c) => c.face === 'est')!;
    expect(east.onRoute!.footM).toBeGreaterThan(east.onRoute!.topM);
    const north = climbs.find((c) => c.face === 'nord')!;
    expect(north.onRoute).toBeNull();
    expect(north.road).toBe('');
    expect(north.routeAtM).toBeGreaterThan(7000);
    expect(north.routeAtM).toBeLessThan(8800);
    // Triées de la plus dure à la plus facile (longueur × pente).
    for (let i = 1; i < climbs.length; i++)
      expect(climbs[i - 1].lengthM * climbs[i - 1].avgGrade).toBeGreaterThanOrEqual(climbs[i].lengthM * climbs[i].avgGrade);
  });

  it('mesure la pente max sur 100 m là où le relief est précis, sur 200 m ailleurs', async () => {
    const d = osm([way(1, { ref: 'D 1' }, [45, 4.95], [45, 5]), way(2, { ref: 'D 1' }, [45, 5], [45, 5.05])]);
    const coarse = await findClimbs(d, relief, route());
    expect(coarse.every((c) => !c.preciseRelief && c.maxGradeWindowM === 200)).toBe(true);
    // Relief précis seulement à l'ouest du sommet : seule la côte du versant ouest en profite.
    const fine = await findClimbs(d, relief, route(), { preciseAt: (_la, lo) => lo <= 5.002 });
    const west = fine.find((c) => c.face === 'ouest')!;
    const east = fine.find((c) => c.face === 'est')!;
    expect(west.preciseRelief).toBe(true);
    expect(west.maxGradeWindowM).toBe(100);
    expect(east.preciseRelief).toBe(false);
    expect(east.maxGradeWindowM).toBe(200);
    // Sur une fenêtre plus courte, la pente max ne peut qu'augmenter.
    expect(west.maxGrade).toBeGreaterThanOrEqual(coarse.find((c) => c.face === 'ouest')!.maxGrade - 1e-9);
  });

  it('statistiques d’une côte selon les altitudes du parcours, dans le sens de la montée', () => {
    // Parcours d'ouest en est par-dessus la colline : il monte jusqu'au km ~3,9 puis redescend.
    const r = route();
    const top = r.dist[r.ele.indexOf(Math.max(...r.ele))];
    const up = routeClimbStats(r, top - 2000, top, 100);
    expect(up.lengthM).toBeCloseTo(2000, 0);
    expect(up.topEle).toBeGreaterThan(up.footEle + 80);
    expect(up.gainM).toBeCloseTo(up.topEle - up.footEle, 0);
    expect(up.avgGrade).toBeCloseTo(((up.topEle - up.footEle) / 2000) * 100, 5);
    expect(up.maxGrade).toBeGreaterThan(up.avgGrade);
    expect(up.category).not.toBeNull();
    // Versant descendu par le parcours : mesuré du pied (plus loin sur le parcours) vers le sommet.
    const down = routeClimbStats(r, top + 2000, top, 100);
    expect(down.topEle).toBeGreaterThan(down.footEle + 80);
    expect(down.avgGrade).toBeGreaterThan(3);
    expect(down.gainM).toBeGreaterThan(80);
  });

  it('montées du tracé lui-même, rapprochées de la côte trouvée qu’elles empruntent', async () => {
    const r = route();
    const rc = routeClimbs(r);
    // Le parcours ne monte que le versant ouest de la colline.
    expect(rc).toHaveLength(1);
    const [m] = rc;
    expect(m.source).toBe('route');
    expect(m.face).toBe('ouest');
    expect(m.onRoute!.footM).toBeLessThan(m.onRoute!.topM);
    expect(m.name).toMatch(/^Montée du tracé \(km \d+,\d → \d+,\d\)$/);
    expect(m.gainM).toBeGreaterThan(120);
    expect(m.maxGradeWindowM).toBe(100);
    expect(m.profile.d[0]).toBe(0);
    expect(m.profile.d.at(-1)).toBeCloseTo(m.lengthM, -1);
    expect(haversine(m.path.at(-1)![0], m.path.at(-1)![1], 45, 5)).toBeLessThan(150);
    const found = await findClimbs(osm([way(1, { ref: 'D 1' }, [45, 4.95], [45, 5]), way(2, { ref: 'D 1' }, [45, 5], [45, 5.05])]), relief, r);
    expect(matchingClimb(m, found)?.face).toBe('ouest');
    // Le versant est est descendu par le parcours : jamais rapproché d'une montée du tracé.
    expect(matchingClimb(m, found.filter((c) => c.face === 'est'))).toBeNull();
  });

  it('nomme une côte d’après le col à son sommet, sinon d’après la route', async () => {
    const d = osm([
      way(1, { ref: 'D 1' }, [45, 4.95], [45, 5]),
      { type: 'node', id: 2, lat: 45, lon: 5.001, tags: { natural: 'saddle', name: 'Col de la Pierre' } },
    ]);
    const [c] = await findClimbs(d, relief, route());
    expect(c.name).toBe('Col de la Pierre');
    const [c2] = await findClimbs(osm([way(1, { ref: 'D 1' }, [45, 4.95], [45, 5])]), relief, route());
    expect(c2.name).toBe('Côte (D 1)');
  });

  it('ne voit pas de côte sur un pont au-dessus d’une vallée ; un sens unique ne se monte que dans son sens', async () => {
    const valley = (bridge: boolean) =>
      osm([
        way(1, { ref: 'D 9' }, [45.05, 4.96], [45.05, 4.985]),
        way(2, { ref: 'D 9', ...(bridge ? { bridge: 'yes' } : {}) }, [45.05, 4.985], [45.05, 5.015]),
        way(3, { ref: 'D 9' }, [45.05, 5.015], [45.05, 5.04]),
      ]);
    expect((await findClimbs(valley(false), relief, route())).length).toBeGreaterThan(0);
    expect(await findClimbs(valley(true), relief, route())).toEqual([]);
    const oneway = await findClimbs(osm([way(1, { oneway: 'yes' }, [45, 4.95], [45, 5.05])]), relief, route());
    expect(oneway.map((c) => c.face)).toEqual(['ouest']);
  });

  it('élisions et cotation', () => {
    expect(climbNameFrom('Le Puy')).toBe('Côte du Puy');
    expect(climbNameFrom('Les Rousses')).toBe('Côte des Rousses');
    expect(climbNameFrom('La Clusaz')).toBe('Côte de la Clusaz');
    expect(climbNameFrom("L'Isle")).toBe('Côte de l’Isle');
    expect(climbNameFrom('Annecy')).toBe('Côte d’Annecy');
    expect(climbNameFrom('Saint-Jean')).toBe('Côte de Saint-Jean');
    expect(climbCategory(1000, 5)).toBeNull();
    expect(climbCategory(2000, 5)).toBe('4');
    expect(climbCategory(4000, 5)).toBe('3');
    expect(climbCategory(5000, 7)).toBe('2');
    expect(climbCategory(10000, 7)).toBe('1');
    expect(climbCategory(12000, 7)).toBe('HC');
    expect(climbCategory(20000, 2.5)).toBeNull();
  });
});

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data.slice()]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** PNG RVB 8 bits, une ligne par filtre (0 à 4, en boucle). */
async function encodeRgbPng(width: number, height: number, rgb: Uint8Array): Promise<Uint8Array> {
  const stride = width * 3;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const f = y % 5;
    raw[y * (stride + 1)] = f;
    for (let i = 0; i < stride; i++) {
      const x = rgb[y * stride + i];
      const a = i >= 3 ? rgb[y * stride + i - 3] : 0;
      const b = y > 0 ? rgb[(y - 1) * stride + i] : 0;
      const c = y > 0 && i >= 3 ? rgb[(y - 1) * stride + i - 3] : 0;
      const p = a + b - c;
      const pa = Math.abs(p - a);
      const pb = Math.abs(p - b);
      const pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
      raw[y * (stride + 1) + 1 + i] = (x - pred) & 255;
    }
  }
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    new DataView(out.buffer).setUint32(0, data.length);
    out.set([...type].map((ch) => ch.charCodeAt(0)), 4);
    out.set(data, 8);
    return out; // CRC non vérifié par le lecteur
  };
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, width);
  new DataView(ihdr.buffer).setUint32(4, height);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', await deflate(raw)), chunk('IEND', new Uint8Array())];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

describe('tuiles d’altitude', () => {
  it('lit un PNG (tous les filtres) et interpole les altitudes d’une tuile à l’autre', async () => {
    const z = 12;
    const t = tileXY(45, 5, z);
    // Altitude = 100 + colonne globale (en m), codée en Terrarium.
    const tile = (tx: number) => {
      const rgb = new Uint8Array(256 * 256 * 3);
      for (let y = 0; y < 256; y++)
        for (let x = 0; x < 256; x++) {
          const v = 100 + (tx * 256 + x - t.x * 256) + 32768;
          const i = (y * 256 + x) * 3;
          rgb[i] = Math.floor(v / 256);
          rgb[i + 1] = Math.floor(v) % 256;
          rgb[i + 2] = Math.round((v % 1) * 256);
        }
      return encodeRgbPng(256, 256, rgb);
    };
    const png = await decodePng(await tile(t.x));
    expect(png.width).toBe(256);
    const dem = new TerrariumDem(z);
    dem.set(t.x, t.y, png);
    dem.set(t.x + 1, t.y, await decodePng(await tile(t.x + 1)));
    // Centre du pixel 10 de la tuile : 110 m ; à mi-chemin des pixels 255 et 256 (tuile suivante) : 355,5 m.
    const lonAt = (gx: number) => (gx / (2 ** z * 256)) * 360 - 180;
    const latMid = 45;
    expect(dem.at(latMid, lonAt(t.x * 256 + 10.5))).toBeCloseTo(110, 3);
    expect(dem.at(latMid, lonAt(t.x * 256 + 256))).toBeCloseTo(355.5, 3);
    // Tuile manquante : pas d'altitude.
    expect(dem.at(latMid, lonAt(t.x * 256 - 20))).toBeNaN();
    await expect(decodePng(new Uint8Array([1, 2, 3]))).rejects.toThrow();
  });
});
