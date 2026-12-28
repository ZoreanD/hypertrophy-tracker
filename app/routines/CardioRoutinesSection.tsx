'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  createCardioRoutine,
  deleteCardioRoutine,
  seedStarterCardioRoutines,
  setCardioRoutineVisibility,
} from '../actions/cardio-goals';
import { formatSportLabel } from '../../lib/cardioFormat';

export type CardioRoutineItem = {
  id: string;
  name: string;
  sportType: string;
  intensityZone: string;
  weeklyFrequency: number;
  warmupNotes: string | null;
  cooldownNotes: string | null;
  notes: string | null;
  visibility: 'PRIVATE' | 'FOLLOWERS' | 'LINK';
  steps: Array<{ label: string; targetMiles?: number | null; targetMins?: number | null; zone?: string }>;
};

const ZONE_OPTIONS = [
  { value: 'EASY', label: 'Easy / Zone 2' },
  { value: 'RECOVERY', label: 'Recovery' },
  { value: 'MARATHON', label: 'Marathon Pace' },
  { value: 'THRESHOLD', label: 'Threshold / Tempo' },
  { value: 'INTERVAL', label: 'Interval (VO₂max)' },
  { value: 'REPETITION', label: 'Repetition / Strides' },
  { value: 'RACE', label: 'Race / Time Trial' },
];

export default function CardioRoutinesSection({
  routines,
}: {
  routines: CardioRoutineItem[];
}) {
  const router = useRouter();
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [sportType, setSportType] = useState('RUNNING');
  const [intensityZone, setIntensityZone] = useState('EASY');
  const [weeklyFrequency, setWeeklyFrequency] = useState('2');
  const [visibility, setVisibility] = useState<'PRIVATE' | 'FOLLOWERS'>('PRIVATE');
  const [warmupNotes, setWarmupNotes] = useState('');
  const [cooldownNotes, setCooldownNotes] = useState('');
  const [notes, setNotes] = useState('');
  const [stepLabel, setStepLabel] = useState('Easy aerobic run');
  const [stepMiles, setStepMiles] = useState('3.0');
  const [stepMins, setStepMins] = useState('30');
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  async function handleSeed() {
    setSeeding(true);
    setMsg(null);
    const res = await seedStarterCardioRoutines();
    setSeeding(false);
    if (!res.success) {
      setMsg({ kind: 'err', text: res.error });
      return;
    }
    setMsg({
      kind: 'ok',
      text: res.createdCount > 0
        ? `Added ${res.createdCount} starter cardio routine${res.createdCount === 1 ? '' : 's'}.`
        : 'All 4 starter templates are already in your routines.',
    });
    router.refresh();
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    const res = await createCardioRoutine({
      name,
      sportType,
      intensityZone,
      weeklyFrequency: Number(weeklyFrequency) || 1,
      warmupNotes: warmupNotes || undefined,
      cooldownNotes: cooldownNotes || undefined,
      notes: notes || undefined,
      visibility,
      steps: stepLabel.trim()
        ? [{
            label: stepLabel.trim(),
            targetMiles: stepMiles ? Number(stepMiles) : null,
            targetMins: stepMins ? Number(stepMins) : null,
            zone: intensityZone,
          }]
        : [],
    });
    setSaving(false);
    if (!res.success) {
      setMsg({ kind: 'err', text: res.error });
      return;
    }
    setName('');
    setWarmupNotes('');
    setCooldownNotes('');
    setNotes('');
    setShowForm(false);
    setMsg({ kind: 'ok', text: 'Cardio routine created.' });
    router.refresh();
  }

  async function handleToggleVisibility(r: CardioRoutineItem) {
    setBusyId(r.id);
    setMsg(null);
    const next: 'PRIVATE' | 'FOLLOWERS' = r.visibility === 'FOLLOWERS' ? 'PRIVATE' : 'FOLLOWERS';
    const res = await setCardioRoutineVisibility(r.id, next);
    setBusyId(null);
    if (!res.success) {
      setMsg({ kind: 'err', text: res.error });
      return;
    }
    router.refresh();
  }

  async function handleDelete(id: string) {
    if (!confirm('Delete this cardio routine?')) return;
    setBusyId(id);
    const res = await deleteCardioRoutine(id);
    setBusyId(null);
    if (!res.success) {
      setMsg({ kind: 'err', text: res.error });
      return;
    }
    router.refresh();
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500"
          >
            {showForm ? 'Cancel' : '+ New Cardio Routine'}
          </button>
          <button
            type="button"
            disabled={seeding}
            onClick={handleSeed}
            className="rounded-md border border-zinc-700 px-3.5 py-2 text-sm font-semibold text-zinc-300 hover:border-zinc-500 hover:text-white disabled:opacity-50"
          >
            {seeding ? 'Loading…' : '+ Load 4 Starter Templates'}
          </button>
        </div>
        <Link
          href="/cardio"
          className="text-sm text-sky-400 hover:text-sky-300"
        >
          Cardio Hub (Goals &amp; Metrics) →
        </Link>
      </div>

      {msg && (
        <div className={`rounded-lg border px-4 py-2.5 text-sm ${
          msg.kind === 'ok'
            ? 'border-emerald-700 bg-emerald-950/30 text-emerald-200'
            : 'border-red-700 bg-red-950/30 text-red-200'
        }`}>
          {msg.text}
        </div>
      )}

      {showForm && (
        <form onSubmit={handleCreate} className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 space-y-4">
          <h2 className="text-lg font-semibold text-white">Create Cardio Routine</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="sm:col-span-2">
              <label className="block text-xs text-zinc-400 mb-1">Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Easy Zone 2 Base"
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Sport</label>
              <select
                value={sportType}
                onChange={(e) => setSportType(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              >
                <option value="RUNNING">Running</option>
                <option value="WALKING">Walking</option>
                <option value="CYCLING">Cycling</option>
                <option value="HIKING">Hiking</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Intensity Zone</label>
              <select
                value={intensityZone}
                onChange={(e) => setIntensityZone(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              >
                {ZONE_OPTIONS.map((z) => (
                  <option key={z.value} value={z.value}>{z.label}</option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-4">
            <div className="sm:col-span-2">
              <label className="block text-xs text-zinc-400 mb-1">Main Step</label>
              <input
                type="text"
                value={stepLabel}
                onChange={(e) => setStepLabel(e.target.value)}
                placeholder="Easy conversational run"
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Target Miles</label>
              <input
                type="number"
                step="0.1"
                min="0"
                value={stepMiles}
                onChange={(e) => setStepMiles(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Target Mins</label>
              <input
                type="number"
                min="0"
                value={stepMins}
                onChange={(e) => setStepMins(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Warm-up notes</label>
              <input
                type="text"
                value={warmupNotes}
                onChange={(e) => setWarmupNotes(e.target.value)}
                placeholder="Auto-filled based on zone if left blank"
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Cool-down notes</label>
              <input
                type="text"
                value={cooldownNotes}
                onChange={(e) => setCooldownNotes(e.target.value)}
                placeholder="Auto-filled based on zone if left blank"
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Weekly Frequency</label>
              <input
                type="number"
                min="1"
                max="7"
                value={weeklyFrequency}
                onChange={(e) => setWeeklyFrequency(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Sharing</label>
              <select
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as 'PRIVATE' | 'FOLLOWERS')}
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              >
                <option value="PRIVATE">Private</option>
                <option value="FOLLOWERS">Followers (notify on completion)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs text-zinc-400 mb-1">Notes</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional"
                className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={saving}
            className="rounded-md bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save Routine'}
          </button>
        </form>
      )}

      {routines.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-700 p-10 text-center space-y-2">
          <p className="text-zinc-400">No cardio routines yet.</p>
          <p className="text-sm text-zinc-500">
            Load the 4 evidence-based starter templates or create your own above.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {routines.map((r) => (
            <div key={r.id} className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-bold text-white">{r.name}</h2>
                    <span className="rounded bg-sky-900/70 border border-sky-600/60 px-2 py-0.5 text-[10px] font-semibold text-sky-100">
                      {formatSportLabel(r.sportType)}
                    </span>
                    <span className="rounded bg-zinc-800 px-2 py-0.5 text-[10px] font-medium text-zinc-300">
                      {r.intensityZone}
                    </span>
                    <span className="text-xs text-zinc-500">{r.weeklyFrequency}× / week</span>
                  </div>
                  {r.notes && <p className="mt-1 text-xs text-zinc-400">{r.notes}</p>}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={busyId === r.id}
                    onClick={() => handleToggleVisibility(r)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition disabled:opacity-50 ${
                      r.visibility === 'FOLLOWERS'
                        ? 'border-emerald-600 bg-emerald-950/40 text-emerald-300'
                        : 'border-zinc-700 text-zinc-400 hover:border-zinc-500 hover:text-white'
                    }`}
                  >
                    {r.visibility === 'FOLLOWERS' ? 'Followers' : 'Private'}
                  </button>
                  <Link
                    href={`/cardio/live?routineId=${r.id}`}
                    className="rounded-md bg-rose-600 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-500"
                  >
                    Start Run →
                  </Link>
                  <button
                    type="button"
                    disabled={busyId === r.id}
                    onClick={() => handleDelete(r.id)}
                    className="rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-400 hover:border-red-600 hover:text-red-400 disabled:opacity-50"
                  >
                    Delete
                  </button>
                </div>
              </div>

              {(r.warmupNotes || r.steps.length > 0 || r.cooldownNotes) && (
                <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 text-xs space-y-1.5">
                  {r.warmupNotes && (
                    <p className="text-zinc-300">
                      <span className="font-semibold text-emerald-400">Warm-up:</span> {r.warmupNotes}
                    </p>
                  )}
                  {r.steps.length > 0 && (
                    <ul className="list-disc list-inside text-zinc-300 space-y-0.5">
                      {r.steps.map((st, idx) => (
                        <li key={idx}>
                          {st.label}
                          {st.targetMiles ? ` (${st.targetMiles} mi)` : ''}
                          {st.targetMins ? ` · ~${st.targetMins} min` : ''}
                        </li>
                      ))}
                    </ul>
                  )}
                  {r.cooldownNotes && (
                    <p className="text-zinc-400">
                      <span className="font-semibold text-sky-400">Cool-down:</span> {r.cooldownNotes}
                    </p>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
