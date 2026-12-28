'use client';

import { useState, useEffect } from 'react';
import {
  generateHealthWebhookToken,
  revokeHealthWebhookToken,
} from '../actions/health-connect';

export default function HealthConnectCard({
  initialToken,
  lastSyncAt,
  lastSyncSummary,
  syncedCount,
}: {
  initialToken: string | null;
  lastSyncAt: string | null;
  lastSyncSummary: string | null;
  syncedCount: number;
}) {
  const [token, setToken] = useState<string | null>(initialToken);
  const [origin, setOrigin] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const webhookUrl = token && origin
    ? `${origin}/api/health-connect/webhook?token=${token}`
    : token
    ? `/api/health-connect/webhook?token=${token}`
    : '';

  async function handleGenerate() {
    setBusy(true);
    setError(null);
    const res = await generateHealthWebhookToken();
    setBusy(false);
    if (res.success && res.token) {
      setToken(res.token);
    } else {
      setError(res.error ?? 'Could not generate webhook URL.');
    }
  }

  async function handleRevoke() {
    if (!confirm('Disconnect Health Connect webhook? Existing synced runs stay in your history.')) return;
    setBusy(true);
    setError(null);
    const res = await revokeHealthWebhookToken();
    setBusy(false);
    if (res.success) {
      setToken(null);
    } else {
      setError(res.error ?? 'Could not disconnect webhook.');
    }
  }

  async function handleCopy() {
    if (!webhookUrl) return;
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Could not copy automatically — select the URL and copy manually.');
    }
  }

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-white">Strava / Health Connect Sync (Pixel)</h2>
          <p className="mt-1 text-xs text-zinc-400">
            Keep using free Strava on your phone — Strava writes to Health Connect, and HC Webhook
            sends your runs straight into Calendar, History, and Wrapped.
          </p>
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
          token ? 'bg-emerald-900/40 text-emerald-400' : 'bg-zinc-800 text-zinc-500'
        }`}>
          {token ? 'Connected' : 'Off'}
        </span>
      </div>

      {error && <p className="text-xs text-red-400">{error}</p>}

      {!token ? (
        <button
          onClick={handleGenerate}
          disabled={busy}
          className="w-full rounded-md bg-emerald-600 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          {busy ? 'Generating…' : 'Generate Webhook URL'}
        </button>
      ) : (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <label className="block text-xs text-zinc-500">Your Webhook URL (paste into HC Webhook)</label>
            <div className="flex gap-2">
              <input
                type="text"
                readOnly
                value={webhookUrl}
                onFocus={(e) => e.currentTarget.select()}
                className="min-w-0 flex-1 rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs font-mono text-zinc-200 focus:border-emerald-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCopy}
                className="shrink-0 rounded-md border border-emerald-700 px-3 py-2 text-xs font-semibold text-emerald-400 hover:bg-emerald-950/40"
              >
                {copied ? 'Copied!' : 'Copy URL'}
              </button>
            </div>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 text-xs space-y-1">
            <p className="text-zinc-300">
              Synced activities: <span className="font-semibold text-white">{syncedCount}</span>
            </p>
            {lastSyncAt ? (
              <p className="text-zinc-400">
                Last sync:{' '}
                <span className="text-zinc-200">
                  {new Date(lastSyncAt).toLocaleString('en-US', {
                    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
                  })}
                </span>
              </p>
            ) : (
              <p className="text-zinc-500">Waiting for first sync from HC Webhook.</p>
            )}
            {lastSyncSummary && (
              <p className="text-zinc-500">{lastSyncSummary}</p>
            )}
          </div>

          <div className="rounded-lg bg-zinc-950/40 p-3 text-xs text-zinc-400 space-y-1">
            <p className="font-semibold text-zinc-300">Pixel Setup (3 steps)</p>
            <p>1. In Strava: Settings → Link Other Services → Health Connect (enable Write).</p>
            <p>2. In HC Webhook: paste the URL above as your webhook endpoint (POST).</p>
            <p>3. Enable Exercise Sessions, Distance, and Heart Rate, then tap Sync.</p>
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleGenerate}
              disabled={busy}
              className="rounded-md border border-zinc-700 px-3 py-1.5 text-xs font-semibold text-zinc-300 hover:border-zinc-500 hover:text-white disabled:opacity-50"
            >
              Regenerate
            </button>
            <button
              type="button"
              onClick={handleRevoke}
              disabled={busy}
              className="rounded-md border border-zinc-800 px-3 py-1.5 text-xs font-semibold text-zinc-500 hover:border-red-700 hover:text-red-400 disabled:opacity-50"
            >
              Disconnect
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
