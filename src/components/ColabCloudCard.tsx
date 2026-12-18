import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Cloud,
  Copy,
  ExternalLink,
  Link2,
  RefreshCw,
  Terminal,
  Unlink,
} from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { authedFetch } from '../lib/firebase';

interface ColabTool {
  name: string;
  description: string;
}

interface ColabStatus {
  connected: boolean;
  email: string;
  deviceId: string;
  expiresAt: string;
  mcpUrl: string;
  tools: ColabTool[];
}

interface ColabCloudCardProps {
  onConnected?: (deviceId: string) => void;
}

export function ColabCloudCard({ onConnected }: ColabCloudCardProps) {
  const { lang } = useLanguage();
  const isAr = lang === 'ar';

  const [status, setStatus] = useState<ColabStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  // Auth flow state
  const [showAuthForm, setShowAuthForm] = useState(false);
  const [oauthState, setOauthState] = useState<string>('');
  const [authUrl, setAuthUrl] = useState<string>('');
  const [authCode, setAuthCode] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [refreshToken, setRefreshToken] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authedFetch('/api/colab/status');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load Colab status');
      setStatus(data);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const isExpired = Boolean(
    status?.connected &&
      status.expiresAt &&
      new Date(status.expiresAt).getTime() <= Date.now()
  );

  function copyUrl() {
    if (!status?.mcpUrl) return;
    navigator.clipboard.writeText(status.mcpUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  async function handleStartAuth() {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await authedFetch('/api/colab/auth/start', {
        method: 'POST',
        body: JSON.stringify({
          clientId: clientId.trim() || undefined,
          clientSecret: clientSecret.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to start Colab auth');

      setShowAuthForm(true);
      if (data.mode === 'oauth' && data.authUrl) {
        setAuthUrl(data.authUrl);
        setOauthState(data.state || '');
        setInfo(
          isAr
            ? 'افتح رابط Google أدناه، وافق على الصلاحيات، ثم الصق رمز التفويض (code).'
            : 'Open the Google link below, approve access, then paste the authorization code.'
        );
      } else {
        setAuthUrl('');
        setInfo(
          isAr
            ? 'الصق Google Access Token (أو أدخل OAuth Client ID/Secret) لإتمام الربط السحابي مع Colab.'
            : 'Paste a Google Access Token (or enter an OAuth Client ID/Secret) to complete Colab cloud linking.'
        );
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleCompleteAuth(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await authedFetch('/api/colab/auth/complete', {
        method: 'POST',
        body: JSON.stringify({
          code: authCode.trim() || undefined,
          state: oauthState || undefined,
          accessToken: accessToken.trim() || undefined,
          refreshToken: refreshToken.trim() || undefined,
          clientId: clientId.trim() || undefined,
          clientSecret: clientSecret.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to complete Colab auth');
      setShowAuthForm(false);
      setAuthCode('');
      setAccessToken('');
      setRefreshToken('');
      setInfo(
        isAr
          ? `تم ربط Google Colab بنجاح (${data.email || data.deviceId})`
          : `Google Colab connected (${data.email || data.deviceId})`
      );
      await loadStatus();
      if (data.deviceId && onConnected) onConnected(data.deviceId);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnect() {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await authedFetch('/api/colab/disconnect', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to disconnect Colab');
      setShowAuthForm(false);
      await loadStatus();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border border-amber-500/30 bg-gradient-to-br from-amber-500/5 via-zinc-950 to-zinc-950 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-amber-500/40 bg-amber-500/15 text-amber-300">
            <Cloud className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-white">
                {isAr ? 'الربط السحابي مع Google Colab' : 'Google Colab Cloud MCP'}
              </h3>
              {loading ? (
                <span className="rounded-full bg-zinc-800 px-2.5 py-0.5 text-[11px] text-zinc-400">
                  ...
                </span>
              ) : status?.connected ? (
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                    isExpired
                      ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                      : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                  }`}
                >
                  {isExpired
                    ? isAr
                      ? 'متصل (التوكن منتهي — أعد الربط)'
                      : 'Connected (Token Expired)'
                    : isAr
                      ? 'متصل سحابياً'
                      : 'Connected'}
                </span>
              ) : (
                <span className="rounded-full bg-zinc-800 px-2.5 py-0.5 text-[11px] text-zinc-400">
                  {isAr ? 'غير متصل' : 'Not connected'}
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-400 mt-1">
              {isAr
                ? 'شغّل Python وBash وارفع الصور (base64 / data URI) مباشرة إلى آلات Colab GPU/CPU دون تشغيل جهاز محلي.'
                : 'Run Python/Bash and upload images (base64 / data URI) directly to Colab GPU/CPU runtimes without a local PC.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={loadStatus}
            disabled={loading || busy}
            title={isAr ? 'تحديث الحالة' : 'Refresh status'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-300 hover:text-white disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>

          <button
            onClick={handleStartAuth}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50 cursor-pointer"
          >
            <Link2 className="h-3.5 w-3.5" />
            {status?.connected
              ? isAr
                ? 'تجديد / إعادة الربط'
                : 'Reconnect'
              : isAr
                ? 'ربط Google Colab'
                : 'Connect Google Colab'}
          </button>

          {status?.connected && (
            <button
              onClick={handleDisconnect}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
            >
              <Unlink className="h-3.5 w-3.5" />
              {isAr ? 'فصل' : 'Disconnect'}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
          {error}
        </div>
      )}
      {info && (
        <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-3.5 py-2.5 text-xs text-indigo-200">
          {info}
        </div>
      )}

      {status?.connected && (
        <div className="grid gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 space-y-1">
            <div className="text-[11px] text-zinc-400">{isAr ? 'الحساب المرتبط' : 'Linked Account'}</div>
            <div className="text-xs font-medium text-zinc-100" dir="ltr">
              {status.email || status.deviceId}
            </div>
            {status.expiresAt && (
              <div className={`text-[11px] ${isExpired ? 'text-amber-300' : 'text-zinc-500'}`} dir="ltr">
                {isAr ? 'انتهاء التوكن: ' : 'Expires: '}
                {new Date(status.expiresAt).toLocaleString()}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 space-y-1.5">
            <div className="text-[11px] text-zinc-400">
              {isAr ? 'رابط Remote MCP لـ Colab' : 'Colab Remote MCP Endpoint'}
            </div>
            <div className="flex items-center gap-2">
              <code
                className="flex-1 truncate rounded-lg bg-zinc-950 border border-zinc-800 px-2.5 py-1.5 text-[11px] text-amber-200"
                dir="ltr"
              >
                {status.mcpUrl}
              </code>
              <button
                onClick={copyUrl}
                className="shrink-0 rounded-lg border border-zinc-800 bg-zinc-950 p-1.5 text-zinc-300 hover:text-white cursor-pointer"
                title={isAr ? 'نسخ الرابط' : 'Copy URL'}
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
        </div>
      )}

      {showAuthForm && (
        <form
          onSubmit={handleCompleteAuth}
          className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-3"
        >
          {authUrl && (
            <div className="space-y-2">
              <a
                href={authUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-400"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                {isAr ? 'فتح صفحة موافقة Google' : 'Open Google Consent Page'}
              </a>
              <input
                value={authCode}
                onChange={(e) => setAuthCode(e.target.value)}
                placeholder={isAr ? 'الصق رمز التفويض (code)...' : 'Paste authorization code...'}
                dir="ltr"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
              />
            </div>
          )}

          <div className="space-y-2.5">
            <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-amber-200">
                  {isAr ? 'من أين تجلب التوكن (ya29...)؟' : 'Where do I get the Access Token (ya29...)?'}
                </span>
                <a
                  href="https://developers.google.com/oauthplayground/?scopes=openid%20https://www.googleapis.com/auth/userinfo.email%20https://www.googleapis.com/auth/colaboratory"
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-2.5 py-1 text-[11px] font-semibold text-zinc-950 hover:bg-amber-400"
                >
                  <ExternalLink className="h-3 w-3" />
                  {isAr ? 'فتح Google OAuth Playground' : 'Open Google OAuth Playground'}
                </a>
              </div>
              <ol className="list-decimal list-inside space-y-0.5 text-[11px] text-zinc-300 leading-relaxed">
                <li>
                  {isAr
                    ? 'افتح الرابط أعلاه (صلاحيات Colab مضافة تلقائياً) ثم اضغط Authorize APIs.'
                    : 'Open the link above (Colab scopes are pre-filled) and click Authorize APIs.'}
                </li>
                <li>
                  {isAr
                    ? 'اضغط Exchange authorization code for tokens.'
                    : 'Click Exchange authorization code for tokens.'}
                </li>
                <li>
                  {isAr
                    ? 'انسخ Access token (يبدأ بـ ya29.) والصقه بالأسفل، ثم اضغط حفظ وربط Colab.'
                    : 'Copy the Access token (starts with ya29.) and paste it below, then click Save & Connect Colab.'}
                </li>
              </ol>
              <div className="pt-1">
                <div className="text-[10px] text-zinc-400 mb-1">
                  {isAr ? 'أو من سطر الأوامر (gcloud):' : 'Or via CLI (gcloud):'}
                </div>
                <code
                  dir="ltr"
                  className="block overflow-x-auto rounded bg-zinc-950 border border-zinc-800 px-2 py-1 text-[10px] text-zinc-300 select-all"
                >
                  gcloud auth application-default login --scopes=openid,https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/userinfo.email,https://www.googleapis.com/auth/colaboratory
                </code>
              </div>
            </div>

            <label className="block text-[11px] text-zinc-400">
              {isAr
                ? 'الصق Google Access Token مباشرة (مع Refresh Token اختياري):'
                : 'Paste a Google Access Token directly (optional Refresh Token):'}
            </label>
            <input
              type="password"
              value={accessToken}
              onChange={(e) => setAccessToken(e.target.value)}
              placeholder="ya29...."
              dir="ltr"
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs font-mono text-zinc-100 focus:border-amber-500 focus:outline-none"
            />
            <input
              type="password"
              value={refreshToken}
              onChange={(e) => setRefreshToken(e.target.value)}
              placeholder={isAr ? 'Refresh Token (اختياري)' : 'Refresh Token (optional)'}
              dir="ltr"
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs font-mono text-zinc-100 focus:border-amber-500 focus:outline-none"
            />
          </div>

          <details className="text-xs text-zinc-400">
            <summary className="cursor-pointer hover:text-zinc-200">
              {isAr ? 'إعدادات OAuth مخصصة (اختياري)' : 'Custom OAuth Client (optional)'}
            </summary>
            <div className="mt-2 space-y-2">
              <a
                href="https://console.cloud.google.com/apis/credentials?utm_source=antigravity"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-indigo-400 hover:text-indigo-300"
              >
                <ExternalLink className="h-3 w-3" />
                {isAr ? 'إنشاء OAuth Client من Google Cloud Console' : 'Create OAuth Client in Google Cloud Console'}
              </a>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <input
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
                placeholder="Client ID"
                dir="ltr"
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
              />
              <input
                type="password"
                value={clientSecret}
                onChange={(e) => setClientSecret(e.target.value)}
                placeholder="Client Secret"
                dir="ltr"
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100 focus:border-amber-500 focus:outline-none"
              />
            </div>
            </div>
          </details>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={busy || (!authCode.trim() && !accessToken.trim())}
              className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50 cursor-pointer"
            >
              {isAr ? 'حفظ وربط Colab' : 'Save & Connect Colab'}
            </button>
            <button
              type="button"
              onClick={() => setShowAuthForm(false)}
              className="rounded-lg border border-zinc-700 px-3 py-2 text-xs text-zinc-300 hover:text-white cursor-pointer"
            >
              {isAr ? 'إلغاء' : 'Cancel'}
            </button>
          </div>
        </form>
      )}

      {status?.tools && status.tools.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-400">
            <Terminal className="h-3.5 w-3.5 text-amber-400" />
            {isAr
              ? `الأدوات المتاحة (${status.tools.length}) — colab_write_file يدعم base64 مباشرة`
              : `Available Tools (${status.tools.length}) — colab_write_file supports direct base64`}
          </div>
          <div className="flex flex-wrap gap-1.5" dir="ltr">
            {status.tools.map((tool) => (
              <span
                key={tool.name}
                title={tool.description}
                className={`rounded-md border px-2 py-0.5 text-[11px] font-mono ${
                  tool.name === 'colab_write_file'
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                    : 'border-zinc-800 bg-zinc-900 text-zinc-300'
                }`}
              >
                {tool.name}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
