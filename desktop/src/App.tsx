import React, { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
  Bell,
  CheckCircle2,
  Cpu,
  FolderLock,
  Globe,
  KeyRound,
  Lock,
  Monitor,
  PlugZap,
  Plus,
  Power,
  Radar,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';

type Lang = 'ar' | 'en';
type PolicyMode = 'allow' | 'ask' | 'deny';

interface LocalMcpServer {
  slug: string;
  name: string;
  source: string;
  transport: string;
  command: string;
  args: string[];
  localUrl: string;
  enabled: boolean;
  status: string;
}

interface ComputerControlConfig {
  guiEnabled: boolean;
  shellEnabled: boolean;
  filesystemEnabled: boolean;
  systemEnabled: boolean;
  allowedDirs: string[];
  toolPolicies: Record<string, PolicyMode>;
}

interface PendingApproval {
  requestId: string;
  serverSlug: string;
  toolName: string;
  argumentsPreview: string;
}

const copy = {
  ar: {
    title: 'RelayMCP — تطبيق سطح المكتب',
    langBtn: 'English',
    tabConnect: 'الربط والنفق',
    tabMcps: 'خوادم MCP المحلية',
    tabControl: 'التحكم بالكمبيوتر',
    tabApprovals: 'الموافقات الفورية',
    connected: 'متصل بالسحابة',
    disconnected: 'غير متصل',
    killSwitch: 'إيقاف طارئ (Kill Switch)',
    killActive: 'الإيقاف الطارئ مفعّل',
    serverUrl: 'رابط منصة RelayMCP',
    deviceName: 'اسم هذا الكمبيوتر',
    startPair: 'بدء الاقتران برمز (Device Code)',
    orToken: 'أو اتصل مباشرة برمز الجهاز (Device Token)',
    connect: 'اتصال بالنفق المشفّر',
    disconnect: 'قطع الاتصال',
    vaultTitle: 'خزنة التشفير الطرفي (E2EE AES-256-GCM)',
    vaultDesc: 'أدخل عبارة المرور لتشفير متغيرات البيئة محلياً قبل المزامنة.',
    unlockVault: 'تفعيل التشفير الطرفي',
    vaultUnlocked: 'الخزنة مفعّلة',
    scanBtn: 'سحب تلقائي لـ MCPs من الجهاز',
    addManual: 'إضافة MCP يدوياً',
    importJson: 'استيراد JSON (mcpServers)',
    approve: 'موافقة',
    deny: 'رفض',
    saveControl: 'حفظ إعدادات التحكم',
  },
  en: {
    title: 'RelayMCP — Desktop Client',
    langBtn: 'العربية',
    tabConnect: 'Tunnel & Pairing',
    tabMcps: 'Local MCPs',
    tabControl: 'Computer Control',
    tabApprovals: 'Live Approvals',
    connected: 'Connected',
    disconnected: 'Disconnected',
    killSwitch: 'Emergency Kill Switch',
    killActive: 'Kill Switch ACTIVE',
    serverUrl: 'RelayMCP Server URL',
    deviceName: 'This Computer Name',
    startPair: 'Start Pairing (Device Code)',
    orToken: 'Or connect directly with a Device Token',
    connect: 'Connect Encrypted Tunnel',
    disconnect: 'Disconnect',
    vaultTitle: 'End-to-End Encryption Vault (AES-256-GCM)',
    vaultDesc: 'Enter your recovery passphrase to encrypt local MCP env secrets before cloud sync.',
    unlockVault: 'Unlock E2EE Vault',
    vaultUnlocked: 'Vault Unlocked',
    scanBtn: 'Auto-Discover Local MCPs',
    addManual: 'Add MCP Manually',
    importJson: 'Import JSON (mcpServers)',
    approve: 'Approve',
    deny: 'Deny',
    saveControl: 'Save Control Policy',
  },
};

export default function App() {
  const [lang, setLang] = useState<Lang>('ar');
  const [tab, setTab] = useState<'connect' | 'mcps' | 'control' | 'approvals'>('connect');
  const t = copy[lang];

  const [serverUrl, setServerUrl] = useState('https://relaymcp-1011572866179.europe-west2.run.app');
  const [deviceName, setDeviceName] = useState('Windows-Workstation');
  const [deviceToken, setDeviceToken] = useState('');
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [killSwitch, setKillSwitch] = useState(false);

  const [passphrase, setPassphrase] = useState('');
  const [vaultReady, setVaultReady] = useState(false);

  const [mcps, setMcps] = useState<LocalMcpServer[]>([]);
  const [manualName, setManualName] = useState('');
  const [manualTransport, setManualTransport] = useState<'stdio' | 'http'>('stdio');
  const [manualCmd, setManualCmd] = useState('npx');
  const [manualArgs, setManualArgs] = useState('');
  const [manualUrl, setManualUrl] = useState('');
  const [jsonPaste, setJsonPaste] = useState('');

  const [control, setControl] = useState<ComputerControlConfig | null>(null);
  const [approvals, setApprovals] = useState<PendingApproval[]>([]);
  const [logs, setLogs] = useState<string[]>([]);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  useEffect(() => {
    invoke<LocalMcpServer[]>('list_local_mcps').then(setMcps).catch(() => {});
    invoke<ComputerControlConfig>('get_control_config').then(setControl).catch(() => {});
    invoke<PendingApproval[]>('list_pending_approvals').then(setApprovals).catch(() => {});

    const unsubs: (() => void)[] = [];
    listen<{ connected: boolean; deviceId?: string; reason?: string }>('tunnel-status', (e) => {
      setConnected(e.payload.connected);
      setLogs((prev) => [
        `${new Date().toLocaleTimeString()} Tunnel ${e.payload.connected ? 'connected' : 'disconnected'} ${e.payload.deviceId || e.payload.reason || ''}`,
        ...prev.slice(0, 40),
      ]);
    }).then((u) => unsubs.push(u));

    listen<PendingApproval>('approval-requested', (e) => {
      setApprovals((prev) => [e.payload, ...prev]);
      setTab('approvals');
    }).then((u) => unsubs.push(u));

    listen<{ requestId: string }>('approval-finished', (e) => {
      setApprovals((prev) => prev.filter((a) => a.requestId !== e.payload.requestId));
    }).then((u) => unsubs.push(u));

    listen<{ active: boolean }>('kill-switch', (e) => {
      setKillSwitch(e.payload.active);
    }).then((u) => unsubs.push(u));

    listen<{ serverSlug: string; toolName: string; decision: string }>('tool-executed', (e) => {
      setLogs((prev) => [
        `${new Date().toLocaleTimeString()} [${e.payload.decision}] ${e.payload.serverSlug}/${e.payload.toolName}`,
        ...prev.slice(0, 40),
      ]);
    }).then((u) => unsubs.push(u));

    return () => unsubs.forEach((u) => u());
  }, []);

  async function handleStartPairing() {
    const res = await invoke<{ code: string; verifyUrl: string }>('start_pairing', {
      serverUrl,
      deviceName,
    });
    setPairingCode(res.code);
    const interval = setInterval(async () => {
      try {
        const poll = await invoke<{ claimed: boolean; deviceToken?: string }>('poll_pairing', {
          serverUrl,
          code: res.code,
        });
        if (poll.claimed && poll.deviceToken) {
          clearInterval(interval);
          setDeviceToken(poll.deviceToken);
          setPairingCode(null);
          await invoke('connect_tunnel', { serverUrl, deviceToken: poll.deviceToken });
        }
      } catch {
        clearInterval(interval);
      }
    }, 2500);
  }

  async function handleConnect() {
    await invoke('connect_tunnel', { serverUrl, deviceToken });
  }

  async function handleDisconnect() {
    await invoke('disconnect_tunnel');
    setConnected(false);
  }

  async function handleToggleKillSwitch() {
    const next = !killSwitch;
    await invoke('set_kill_switch', { active: next });
    setKillSwitch(next);
  }

  async function handleUnlockVault() {
    if (!passphrase.trim()) return;
    await invoke('unlock_vault', { passphrase });
    setVaultReady(true);
  }

  async function handleScanMcps() {
    const list = await invoke<LocalMcpServer[]>('scan_local_mcps');
    setMcps(list);
  }

  async function handleAddManual(e: React.FormEvent) {
    e.preventDefault();
    const list = await invoke<LocalMcpServer[]>('add_manual_mcp', {
      name: manualName,
      transport: manualTransport,
      command: manualCmd,
      args: manualArgs.trim() ? manualArgs.trim().split(/\s+/) : [],
      localUrl: manualUrl,
      env: {},
    });
    setMcps(list);
    setManualName('');
  }

  async function handleImportJson() {
    if (!jsonPaste.trim()) return;
    const list = await invoke<LocalMcpServer[]>('import_mcp_json', { rawJson: jsonPaste });
    setMcps(list);
    setJsonPaste('');
  }

  async function handleRespondApproval(requestId: string, approved: boolean) {
    await invoke('respond_approval', { requestId, approved });
    setApprovals((prev) => prev.filter((a) => a.requestId !== requestId));
  }

  async function handleSaveControl() {
    if (!control) return;
    await invoke('update_control_config', { config: control });
  }

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100 flex flex-col">
      {/* Top Bar */}
      <header className="flex items-center justify-between border-b border-zinc-800 bg-zinc-950 px-5 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-indigo-500/40 bg-indigo-500/15 text-indigo-400">
            <Cpu className="h-4 w-4" />
          </div>
          <span className="font-semibold text-sm text-white">{t.title}</span>
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
              connected
                ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                : 'bg-zinc-900 text-zinc-400 border border-zinc-800'
            }`}
          >
            {connected ? t.connected : t.disconnected}
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            onClick={handleToggleKillSwitch}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold cursor-pointer ${
              killSwitch
                ? 'bg-rose-600 text-white'
                : 'border border-rose-500/40 bg-rose-500/10 text-rose-300'
            }`}
          >
            <Power className="h-3.5 w-3.5" />
            {killSwitch ? t.killActive : t.killSwitch}
          </button>
          <button
            onClick={() => setLang((l) => (l === 'ar' ? 'en' : 'ar'))}
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 cursor-pointer"
          >
            <Globe className="h-3.5 w-3.5" />
            {t.langBtn}
          </button>
        </div>
      </header>

      {/* Tabs */}
      <div className="flex gap-1 border-b border-zinc-800 bg-zinc-950/60 px-5 py-2">
        {[
          { id: 'connect' as const, label: t.tabConnect, icon: PlugZap },
          { id: 'mcps' as const, label: `${t.tabMcps} (${mcps.length})`, icon: Radar },
          { id: 'control' as const, label: t.tabControl, icon: Monitor },
          { id: 'approvals' as const, label: `${t.tabApprovals} (${approvals.length})`, icon: Bell },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={`inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium cursor-pointer ${
                tab === item.id
                  ? 'bg-indigo-500/15 text-indigo-300 border border-indigo-500/30'
                  : 'text-zinc-400 hover:bg-zinc-900 hover:text-white border border-transparent'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* Body */}
      <main className="flex-1 p-5 space-y-5 overflow-y-auto">
        {tab === 'connect' && (
          <div className="grid gap-5 md:grid-cols-2">
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-3">
              <label className="block text-xs text-zinc-400">{t.serverUrl}</label>
              <input
                value={serverUrl}
                onChange={(e) => setServerUrl(e.target.value)}
                dir="ltr"
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-mono text-white"
              />
              <label className="block text-xs text-zinc-400">{t.deviceName}</label>
              <input
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white"
              />
              <button
                onClick={handleStartPairing}
                className="w-full rounded-xl bg-indigo-600 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500 cursor-pointer"
              >
                {t.startPair}
              </button>

              {pairingCode && (
                <div className="rounded-xl border border-indigo-500/40 bg-indigo-500/10 p-4 text-center space-y-1">
                  <div className="text-2xl font-mono font-bold tracking-widest text-indigo-300" dir="ltr">
                    {pairingCode}
                  </div>
                </div>
              )}

              <div className="border-t border-zinc-800 pt-3 space-y-2">
                <div className="text-xs text-zinc-400">{t.orToken}</div>
                <input
                  value={deviceToken}
                  onChange={(e) => setDeviceToken(e.target.value)}
                  placeholder="rmcp_dev_..."
                  dir="ltr"
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-mono text-white"
                />
                <div className="flex gap-2">
                  <button
                    onClick={handleConnect}
                    className="flex-1 rounded-xl bg-emerald-600 py-2 text-xs font-semibold text-white cursor-pointer"
                  >
                    {t.connect}
                  </button>
                  {connected && (
                    <button
                      onClick={handleDisconnect}
                      className="rounded-xl border border-zinc-700 px-3 py-2 text-xs text-zinc-300 cursor-pointer"
                    >
                      {t.disconnect}
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="space-y-4">
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                    <Lock className="h-4 w-4 text-emerald-400" />
                    {t.vaultTitle}
                  </h3>
                  {vaultReady && (
                    <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-300">
                      {t.vaultUnlocked}
                    </span>
                  )}
                </div>
                <p className="text-xs text-zinc-400">{t.vaultDesc}</p>
                <div className="flex gap-2">
                  <input
                    type="password"
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder="••••••••••••"
                    className="flex-1 rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white"
                  />
                  <button
                    onClick={handleUnlockVault}
                    className="rounded-xl bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-950 cursor-pointer"
                  >
                    {t.unlockVault}
                  </button>
                </div>
              </div>

              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-4 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-zinc-400">
                  <Terminal className="h-3.5 w-3.5" />
                  Live Engine Log
                </div>
                <div className="h-36 overflow-y-auto rounded-xl bg-zinc-900/70 p-3 font-mono text-[11px] text-zinc-300 space-y-1" dir="ltr">
                  {logs.length === 0 ? 'Waiting for tunnel events...' : logs.map((l, i) => <div key={i}>{l}</div>)}
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'mcps' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                onClick={handleScanMcps}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500 cursor-pointer"
              >
                <Radar className="h-4 w-4" />
                {t.scanBtn}
              </button>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <form
                onSubmit={handleAddManual}
                className="rounded-2xl border border-zinc-800 bg-zinc-950 p-4 space-y-2.5"
              >
                <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <Plus className="h-3.5 w-3.5 text-indigo-400" />
                  {t.addManual}
                </div>
                <input
                  value={manualName}
                  onChange={(e) => setManualName(e.target.value)}
                  placeholder="Server Name"
                  required
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-white"
                />
                <select
                  value={manualTransport}
                  onChange={(e) => setManualTransport(e.target.value as 'stdio' | 'http')}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-white"
                >
                  <option value="stdio">stdio (local process)</option>
                  <option value="http">local HTTP / SSE</option>
                </select>
                {manualTransport === 'stdio' ? (
                  <div className="grid grid-cols-3 gap-2" dir="ltr">
                    <input
                      value={manualCmd}
                      onChange={(e) => setManualCmd(e.target.value)}
                      placeholder="npx"
                      className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-mono text-white"
                    />
                    <input
                      value={manualArgs}
                      onChange={(e) => setManualArgs(e.target.value)}
                      placeholder="-y @modelcontextprotocol/..."
                      className="col-span-2 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs font-mono text-white"
                    />
                  </div>
                ) : (
                  <input
                    value={manualUrl}
                    onChange={(e) => setManualUrl(e.target.value)}
                    placeholder="http://127.0.0.1:4100/mcp"
                    dir="ltr"
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-mono text-white"
                  />
                )}
                <button
                  type="submit"
                  className="w-full rounded-lg bg-zinc-100 py-1.5 text-xs font-semibold text-zinc-950 cursor-pointer"
                >
                  {t.addManual}
                </button>
              </form>

              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-4 space-y-2.5">
                <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                  <KeyRound className="h-3.5 w-3.5 text-emerald-400" />
                  {t.importJson}
                </div>
                <textarea
                  rows={4}
                  value={jsonPaste}
                  onChange={(e) => setJsonPaste(e.target.value)}
                  dir="ltr"
                  placeholder='{"mcpServers": { "my-mcp": { "command": "npx", "args": [...] } }}'
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 p-2.5 text-xs font-mono text-zinc-200"
                />
                <button
                  onClick={handleImportJson}
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-900 py-1.5 text-xs font-medium text-zinc-200 cursor-pointer"
                >
                  {t.importJson}
                </button>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              {mcps.map((m) => (
                <div
                  key={m.slug}
                  className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-white truncate">{m.name}</div>
                    <div className="text-[11px] font-mono text-zinc-500 truncate" dir="ltr">
                      {m.source} · {m.transport} · {m.command || m.localUrl}
                    </div>
                  </div>
                  <button
                    onClick={async () => {
                      const next = await invoke<LocalMcpServer[]>('toggle_local_mcp', {
                        slug: m.slug,
                        enabled: !m.enabled,
                      });
                      setMcps(next);
                    }}
                    className={`rounded-lg px-2.5 py-1 text-xs font-medium cursor-pointer ${
                      m.enabled
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        : 'bg-zinc-900 text-zinc-500 border border-zinc-800'
                    }`}
                  >
                    {m.enabled ? 'ON' : 'OFF'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === 'control' && control && (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              {[
                { key: 'guiEnabled' as const, label: 'GUI / Screen / Mouse / Keyboard' },
                { key: 'shellEnabled' as const, label: 'Shell (PowerShell/CMD) & Processes' },
                { key: 'filesystemEnabled' as const, label: 'Filesystem & Clipboard' },
                { key: 'systemEnabled' as const, label: 'System Info' },
              ].map((m) => (
                <div
                  key={m.key}
                  className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 flex items-center justify-between"
                >
                  <span className="text-xs font-medium text-zinc-200">{m.label}</span>
                  <button
                    onClick={() => setControl({ ...control, [m.key]: !control[m.key] })}
                    className={`rounded-full px-3 py-1 text-xs font-semibold cursor-pointer ${
                      control[m.key] ? 'bg-emerald-500/20 text-emerald-300' : 'bg-zinc-900 text-zinc-500'
                    }`}
                  >
                    {control[m.key] ? 'ON' : 'OFF'}
                  </button>
                </div>
              ))}
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 space-y-2">
              <div className="text-xs font-semibold text-white flex items-center gap-2">
                <FolderLock className="h-4 w-4 text-indigo-400" />
                Allowed Sandbox Directories
              </div>
              <textarea
                rows={3}
                dir="ltr"
                value={control.allowedDirs.join('\n')}
                onChange={(e) =>
                  setControl({
                    ...control,
                    allowedDirs: e.target.value
                      .split('\n')
                      .map((s) => s.trim())
                      .filter(Boolean),
                  })
                }
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 p-2.5 text-xs font-mono text-zinc-200"
              />
              <button
                onClick={handleSaveControl}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                <ShieldCheck className="h-4 w-4" />
                {t.saveControl}
              </button>
            </div>
          </div>
        )}

        {tab === 'approvals' && (
          <div className="space-y-3">
            {approvals.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-zinc-800 p-10 text-center text-xs text-zinc-500">
                No pending tool approvals.
              </div>
            ) : (
              approvals.map((a) => (
                <div
                  key={a.requestId}
                  className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 space-y-3"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-white font-mono">
                    <ShieldAlert className="h-5 w-5 text-amber-400" />
                    {a.serverSlug} → {a.toolName}
                  </div>
                  <pre
                    dir="ltr"
                    className="rounded-xl bg-zinc-950 p-3 text-xs font-mono text-zinc-300 overflow-x-auto"
                  >
                    {a.argumentsPreview}
                  </pre>
                  <div className="flex gap-2">
                    <button
                      onClick={() => handleRespondApproval(a.requestId, true)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      {t.approve}
                    </button>
                    <button
                      onClick={() => handleRespondApproval(a.requestId, false)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                    >
                      <XCircle className="h-4 w-4" />
                      {t.deny}
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </main>
    </div>
  );
}
