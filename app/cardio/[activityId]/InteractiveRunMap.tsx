'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  ComposedChart,
  Line,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from 'recharts';
import {
  formatHMS,
  formatPaceSecs,
  haversineMeters,
  METERS_PER_MILE,
  type RoutePoint,
} from '../../../lib/runningMath';
import {
  buildPaceElevProfile,
  computeDistanceMarkers,
} from '../../../lib/runningProgression';

type LayerId = 'street' | 'dark' | 'topo' | 'svg';
type MarkerMode = '1' | '0.5' | 'off';

const CARTO_API_KEY =
  process.env.NEXT_PUBLIC_CARTO_API_KEY || 'cb1_5wpq_1_478f893f623b18e5051f1851';

const TILE_LAYERS: Record<Exclude<LayerId, 'svg'>, { url: string; attr: string }> = {
  street: {
    url: `https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=${CARTO_API_KEY}`,
    attr: '&copy; OpenStreetMap &copy; CARTO',
  },
  dark: {
    url: `https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=${CARTO_API_KEY}`,
    attr: '&copy; OpenStreetMap &copy; CARTO',
  },
  topo: {
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attr: '&copy; OpenStreetMap &copy; OpenTopoMap',
  },
};

function OfflineSvgRoute({ route }: { route: RoutePoint[] }) {
  const lats = route.map((p) => p.lat);
  const lons = route.map((p) => p.lon);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLon = Math.min(...lons);
  const maxLon = Math.max(...lons);
  const avgLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const lonScale = Math.max(0.2, Math.cos(avgLatRad));
  const spanX = Math.max(1e-5, (maxLon - minLon) * lonScale);
  const spanY = Math.max(1e-5, maxLat - minLat);

  const width = 600;
  const height = 280;
  const pad = 26;
  const scale = Math.min((width - pad * 2) / spanX, (height - pad * 2) / spanY);
  const offsetX = (width - spanX * scale) / 2;
  const offsetY = (height - spanY * scale) / 2;

  const coords = route.map((p) => ({
    x: offsetX + (p.lon - minLon) * lonScale * scale,
    y: height - (offsetY + (p.lat - minLat) * scale),
  }));
  const pathD = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
  const start = coords[0];
  const end = coords[coords.length - 1];

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-72 sm:h-80 w-full rounded-lg border border-zinc-800 bg-zinc-950"
      role="img"
      aria-label="Offline SVG GPS route"
    >
      <path d={pathD} fill="none" stroke="#f43f5e" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={start.x} cy={start.y} r="6.5" fill="#22c55e" stroke="#09090b" strokeWidth="2" />
      <circle cx={end.x} cy={end.y} r="6.5" fill="#f43f5e" stroke="#09090b" strokeWidth="2" />
    </svg>
  );
}

export default function InteractiveRunMap({ route }: { route: RoutePoint[] }) {
  const totalMiles = useMemo(() => {
    let m = 0;
    for (let i = 1; i < route.length; i++) {
      m += haversineMeters(route[i - 1].lat, route[i - 1].lon, route[i].lat, route[i].lon);
    }
    return m / METERS_PER_MILE;
  }, [route]);

  const [layer, setLayer] = useState<LayerId>('street');
  const [markerMode, setMarkerMode] = useState<MarkerMode>(() => (totalMiles < 1.5 ? '0.5' : '1'));

  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);

  const profileData = useMemo(() => buildPaceElevProfile(route), [route]);
  const hasElevation = useMemo(() => profileData.some((p) => p.elevFt != null), [profileData]);
  const hasPace = useMemo(() => profileData.some((p) => p.paceMinPerMi != null), [profileData]);

  const distanceMarkers = useMemo(() => {
    if (markerMode === 'off') return [];
    const interval: 0.5 | 1.0 = markerMode === '0.5' ? 0.5 : 1.0;
    return computeDistanceMarkers(route, interval);
  }, [route, markerMode]);

  useEffect(() => {
    if (layer === 'svg' || !containerRef.current || route.length < 2) return;

    if (mapRef.current) {
      mapRef.current.remove();
      mapRef.current = null;
    }

    const map = L.map(containerRef.current, {
      zoomControl: true,
      scrollWheelZoom: false,
    });
    mapRef.current = map;

    const tileCfg = TILE_LAYERS[layer];
    L.tileLayer(tileCfg.url, {
      attribution: tileCfg.attr,
      maxZoom: 19,
    }).addTo(map);

    const latLngs: L.LatLngExpression[] = route.map((p) => [p.lat, p.lon]);

    // Soft outer glow + crisp main GPS polyline
    L.polyline(latLngs, {
      color: '#ffffff',
      weight: 7,
      opacity: layer === 'dark' ? 0.25 : 0.65,
      lineJoin: 'round',
      lineCap: 'round',
    }).addTo(map);

    const mainLine = L.polyline(latLngs, {
      color: '#f43f5e',
      weight: 4,
      opacity: 0.95,
      lineJoin: 'round',
      lineCap: 'round',
    }).addTo(map);

    // Start (green S) & Finish (rose F) pins
    const startPt = route[0];
    const endPt = route[route.length - 1];
    const pinIcon = (label: string, bg: string) =>
      L.divIcon({
        className: 'zorean-pin',
        html: `<div style="width:24px;height:24px;border-radius:9999px;background:${bg};color:#fff;font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center;border:2px solid #09090b;box-shadow:0 2px 6px rgba(0,0,0,0.45);">${label}</div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12],
      });

    L.marker([startPt.lat, startPt.lon], { icon: pinIcon('S', '#16a34a') })
      .bindPopup('<strong>Start</strong>')
      .addTo(map);

    L.marker([endPt.lat, endPt.lon], { icon: pinIcon('F', '#e11d48') })
      .bindPopup(`<strong>Finish</strong><br/>${totalMiles.toFixed(2)} mi`)
      .addTo(map);

    // Mile / half-mile markers
    for (const m of distanceMarkers) {
      const icon = L.divIcon({
        className: 'zorean-mile-pin',
        html: `<div style="min-width:22px;height:22px;padding:0 5px;border-radius:9999px;background:#09090b;color:#f8fafc;font-size:10px;font-weight:700;display:flex;align-items:center;justify-content:center;border:2px solid #38bdf8;box-shadow:0 2px 6px rgba(0,0,0,0.5);white-space:nowrap;">${m.label}</div>`,
        iconSize: [26, 22],
        iconAnchor: [13, 11],
      });
      const paceLabel = formatPaceSecs(m.splitPaceSecsPerMi) ?? '—';
      L.marker([m.lat, m.lon], { icon })
        .bindPopup(
          `<div style="font-size:12px;line-height:1.4;"><strong>Mile ${m.label}</strong><br/>Split pace: ${paceLabel}<br/>Elapsed: ${formatHMS(m.elapsedSecs)}</div>`,
        )
        .addTo(map);
    }

    const bounds = mainLine.getBounds();
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [28, 28], maxZoom: 17 });
    }

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [layer, route, distanceMarkers, totalMiles]);

  if (route.length < 2) return null;

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {([
            ['street', 'Street'],
            ['dark', 'Dark'],
            ['topo', 'Topo'],
            ['svg', 'SVG (Offline)'],
          ] as [LayerId, string][]).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setLayer(id)}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                layer === id
                  ? 'border-sky-500 bg-sky-900/60 text-sky-100'
                  : 'border-zinc-700 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {layer !== 'svg' && (
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-zinc-500 mr-0.5">Markers:</span>
            {([
              ['1', '1 mi'],
              ['0.5', '0.5 mi'],
              ['off', 'Off'],
            ] as [MarkerMode, string][]).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setMarkerMode(id)}
                className={`rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                  markerMode === id
                    ? 'border-emerald-500 bg-emerald-950/60 text-emerald-300'
                    : 'border-zinc-700 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      {layer === 'svg' ? (
        <OfflineSvgRoute route={route} />
      ) : (
        <div
          ref={containerRef}
          className="relative z-0 h-72 sm:h-80 w-full overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950"
          aria-label="Interactive GPS route map"
        />
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500">
        <span>{route.length} GPS pts · {totalMiles.toFixed(2)} mi · S = Start / F = Finish</span>
        {distanceMarkers.length > 0 && (
          <span>{distanceMarkers.length} distance marker{distanceMarkers.length === 1 ? '' : 's'} shown — tap pin for split pace</span>
        )}
      </div>

      {profileData.length >= 3 && (hasElevation || hasPace) && (
        <div className="border-t border-zinc-800 pt-3">
          <p className="mb-2 text-xs font-medium text-zinc-400">
            {hasPace && hasElevation
              ? 'Pace & Elevation Profile'
              : hasPace
                ? 'Pace Profile (min/mi)'
                : 'Elevation Profile (ft)'}
          </p>
          <div className="h-44 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={profileData} margin={{ top: 6, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                <XAxis
                  dataKey="mile"
                  tick={{ fill: '#71717a', fontSize: 11 }}
                  tickFormatter={(v) => `${Number(v).toFixed(1)}`}
                />
                {hasElevation && (
                  <YAxis
                    yAxisId="elev"
                    orientation="right"
                    tick={{ fill: '#38bdf8', fontSize: 11 }}
                    width={42}
                    domain={['auto', 'auto']}
                  />
                )}
                {hasPace && (
                  <YAxis
                    yAxisId="pace"
                    reversed
                    tick={{ fill: '#f43f5e', fontSize: 11 }}
                    width={42}
                    domain={['auto', 'auto']}
                    tickFormatter={(v) => `${Math.floor(v)}:${String(Math.round((v % 1) * 60)).padStart(2, '0')}`}
                  />
                )}
                <Tooltip
                  contentStyle={{ backgroundColor: '#09090b', borderColor: '#27272a', fontSize: 12 }}
                  labelFormatter={(v) => `Mile ${Number(v).toFixed(2)}`}
                  formatter={(value: unknown, name: unknown) => {
                    const num = Number(value);
                    if (!Number.isFinite(num)) return ['—', String(name)];
                    if (name === 'paceMinPerMi') {
                      const secs = Math.round(num * 60);
                      return [formatPaceSecs(secs) ?? '—', 'Pace'];
                    }
                    return [`${num.toFixed(0)} ft`, 'Elevation'];
                  }}
                />
                {hasElevation && (
                  <Area
                    yAxisId="elev"
                    type="monotone"
                    dataKey="elevFt"
                    stroke="#38bdf8"
                    fill="#0284c7"
                    fillOpacity={0.18}
                    strokeWidth={1.8}
                    connectNulls
                  />
                )}
                {hasPace && (
                  <Line
                    yAxisId="pace"
                    type="monotone"
                    dataKey="paceMinPerMi"
                    stroke="#f43f5e"
                    strokeWidth={2}
                    dot={false}
                    connectNulls
                  />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}
    </div>
  );
}
