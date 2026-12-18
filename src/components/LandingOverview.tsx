import React, { useState } from 'react';
import {
  Cpu,
  Download,
  ExternalLink,
  Globe,
  KeyRound,
  Lock,
  MonitorSmartphone,
  Radio,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { getStandaloneUrl, signInWithGoogle } from '../lib/firebase';

export function LandingOverview() {
  const { t, toggleLang } = useLanguage();
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [needsBrowserLink, setNeedsBrowserLink] = useState(false);

  async function handleSignIn() {
    setSigningIn(true);
    setAuthError(null);
    const res = await signInWithGoogle();
    setSigningIn(false);
    if (!res.ok) {
      if (res.needsExternalBrowser) setNeedsBrowserLink(true);
      if (res.error) setAuthError(res.error);
    }
  }

  const features = [
    { icon: Radio, title: t('feature1Title'), desc: t('feature1Desc') },
    { icon: Lock, title: t('feature2Title'), desc: t('feature2Desc') },
    { icon: MonitorSmartphone, title: t('feature3Title'), desc: t('feature3Desc') },
    { icon: KeyRound, title: t('feature4Title'), desc: t('feature4Desc') },
  ];

  const origin = window.location.origin;

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100 bg-obsidian-grid">
      {/* Top Navbar */}
      <header className="sticky top-0 z-30 border-b border-zinc-800/80 bg-[#09090b]/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-indigo-500/40 bg-indigo-500/15 text-indigo-400">
              <Cpu className="h-5 w-5" />
            </div>
            <span className="text-lg font-semibold tracking-tight text-white">{t('brand')}</span>
            <span className="rounded-full border border-zinc-800 bg-zinc-900 px-2.5 py-0.5 text-xs font-mono text-zinc-400">
              v1.0
            </span>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={toggleLang}
              className="flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/70 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-white cursor-pointer"
            >
              <Globe className="h-3.5 w-3.5" />
              {t('switchLang')}
            </button>
            <button
              onClick={handleSignIn}
              disabled={signingIn}
              className="flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-lg shadow-indigo-950/50 transition hover:bg-indigo-500 disabled:opacity-60 cursor-pointer"
            >
              <ShieldCheck className="h-4 w-4" />
              {t('signInGoogle')}
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <main className="mx-auto max-w-6xl px-6 py-16">
        <div className="grid gap-12 lg:grid-cols-12 lg:items-center">
          <div className="lg:col-span-7 space-y-6">
            <div className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-medium text-emerald-300">
              <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
              Streamable HTTP · OAuth 2.1 · Rust Desktop Agent
            </div>

            <h1 className="text-4xl font-bold leading-tight tracking-tight text-white sm:text-5xl">
              {t('tagline')}
            </h1>

            <p className="text-base leading-relaxed text-zinc-400 sm:text-lg">
              {t('heroSubtitle')}
            </p>

            {authError && (
              <div
                role="alert"
                className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-200 space-y-2"
              >
                <p>{authError}</p>
                {needsBrowserLink && (
                  <a
                    href={getStandaloneUrl()}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 font-medium text-amber-300 underline hover:text-amber-100"
                  >
                    <ExternalLink className="h-4 w-4" />
                    {t('openInBrowser')}
                  </a>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                onClick={handleSignIn}
                disabled={signingIn}
                className="inline-flex items-center gap-2 rounded-xl bg-white px-6 py-3 text-sm font-semibold text-zinc-950 transition hover:bg-zinc-200 cursor-pointer"
              >
                <ShieldCheck className="h-4 w-4" />
                {t('getStarted')}
              </button>
              <a
                href="#architecture-preview"
                className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/80 px-5 py-3 text-sm font-medium text-zinc-200 transition hover:border-zinc-700 hover:bg-zinc-900"
              >
                <Download className="h-4 w-4 text-indigo-400" />
                {t('downloadDesktop')}
              </a>
            </div>
          </div>

          {/* Interactive Endpoint Preview Card */}
          <div id="architecture-preview" className="lg:col-span-5">
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950/90 p-5 shadow-2xl shadow-black/60 space-y-4">
              <div className="flex items-center justify-between border-b border-zinc-800/80 pb-3">
                <div className="flex items-center gap-2 text-xs font-mono text-zinc-400">
                  <Terminal className="h-4 w-4 text-indigo-400" />
                  <span>Remote MCP Bridge Preview</span>
                </div>
                <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-mono text-emerald-300">
                  WSS Outbound
                </span>
              </div>

              <div className="space-y-3 text-xs font-mono" dir="ltr">
                <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-3">
                  <div className="text-zinc-500 mb-1"># Unified Device Gateway</div>
                  <div className="text-indigo-300 break-all">
                    {origin}/mcp/dev_workstation/gateway
                  </div>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-3">
                  <div className="text-zinc-500 mb-1"># Built-in Computer Control MCP</div>
                  <div className="text-emerald-300 break-all">
                    {origin}/mcp/dev_workstation/computer-control
                  </div>
                </div>
                <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-3">
                  <div className="text-zinc-500 mb-1"># OAuth 2.1 Discovery (Claude / ChatGPT)</div>
                  <div className="text-zinc-300 break-all">
                    {origin}/.well-known/oauth-authorization-server
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between rounded-xl border border-rose-500/25 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="h-4 w-4 text-rose-400 shrink-0" />
                  <span>HITL Approval + Instant Kill Switch + Path Sandbox</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Features Grid */}
        <section className="mt-20 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {features.map((f, idx) => {
            const Icon = f.icon;
            return (
              <div
                key={idx}
                className="rounded-2xl border border-zinc-800/80 bg-zinc-950/70 p-5 transition hover:border-indigo-500/40"
              >
                <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 text-indigo-400">
                  <Icon className="h-5 w-5" />
                </div>
                <h3 className="text-base font-semibold text-white mb-2">{f.title}</h3>
                <p className="text-sm leading-relaxed text-zinc-400">{f.desc}</p>
              </div>
            );
          })}
        </section>
      </main>
    </div>
  );
}
