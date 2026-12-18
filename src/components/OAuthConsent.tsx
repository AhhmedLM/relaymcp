import React, { useState } from 'react';
import { User } from 'firebase/auth';
import { CheckCircle2, ShieldCheck, XCircle } from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { authedFetch, signInWithGoogle } from '../lib/firebase';
import { DeviceRecord } from '../types';

interface OAuthConsentProps {
  user: User | null;
  devices: DeviceRecord[];
}

export function OAuthConsent({ user, devices }: OAuthConsentProps) {
  const { t } = useLanguage();
  const params = new URLSearchParams(window.location.search);
  const clientId = params.get('client_id') || '';
  const clientName = params.get('client_name') || clientId;
  const redirectUri = params.get('redirect_uri') || '';
  const codeChallenge = params.get('code_challenge') || '';
  const state = params.get('state') || '';
  const scope = params.get('scope') || 'mcp:read mcp:tools';

  const [selectedDeviceId, setSelectedDeviceId] = useState('*');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submitDecision(approve: boolean) {
    setSubmitting(true);
    setError(null);
    try {
      const res = await authedFetch('/oauth/authorize/decision', {
        method: 'POST',
        body: JSON.stringify({
          approve,
          client_id: clientId,
          redirect_uri: redirectUri,
          code_challenge: codeChallenge,
          state,
          scope,
          deviceId: selectedDeviceId,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error_description || data.error || 'OAuth decision failed');
      window.location.assign(data.redirectUrl);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100 bg-obsidian-grid flex items-center justify-center p-6">
      <div className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-zinc-950 p-6 shadow-2xl space-y-5">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-400">
            <ShieldCheck className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-white">{t('oauthConsentTitle')}</h1>
            <p className="text-xs text-zinc-400">{t('brand')} OAuth 2.1 PKCE</p>
          </div>
        </div>

        <p className="text-sm text-zinc-300">{t('oauthConsentDesc')}</p>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-2 text-sm">
          <div className="flex justify-between">
            <span className="text-zinc-500">Client</span>
            <span className="font-semibold text-white">{clientName}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-zinc-500">Scopes</span>
            <span className="font-mono text-xs text-indigo-300" dir="ltr">
              {scope}
            </span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-zinc-500 shrink-0">Redirect URI</span>
            <span className="font-mono text-xs text-zinc-400 truncate" dir="ltr">
              {redirectUri}
            </span>
          </div>
        </div>

        {!user ? (
          <button
            onClick={() => signInWithGoogle()}
            className="w-full rounded-xl bg-indigo-600 py-2.5 text-sm font-medium text-white hover:bg-indigo-500 cursor-pointer"
          >
            {t('signInGoogle')}
          </button>
        ) : (
          <>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-zinc-400">
                {t('oauthSelectDevice')}
              </label>
              <select
                value={selectedDeviceId}
                onChange={(e) => setSelectedDeviceId(e.target.value)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 focus:border-indigo-500 focus:outline-none"
              >
                <option value="*">{t('allDevices')}</option>
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.os})
                  </option>
                ))}
              </select>
            </div>

            {error && (
              <div role="alert" className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200">
                {error}
              </div>
            )}

            <div className="flex gap-3 pt-2">
              <button
                disabled={submitting}
                onClick={() => submitDecision(true)}
                className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
              >
                <CheckCircle2 className="h-4 w-4" />
                {t('oauthApprove')}
              </button>
              <button
                disabled={submitting}
                onClick={() => submitDecision(false)}
                className="inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-sm font-medium text-zinc-300 hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
              >
                <XCircle className="h-4 w-4 text-rose-400" />
                {t('oauthDeny')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
