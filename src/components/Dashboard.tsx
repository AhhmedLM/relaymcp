import React, { useEffect, useMemo, useState } from 'react';
import { User } from 'firebase/auth';
import { doc, setDoc, updateDoc } from 'firebase/firestore';
import {
  Activity,
  Bell,
  Check,
  CheckCircle2,
  Cloud,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FolderLock,
  Globe,
  KeyRound,
  Laptop,
  Lock,
  LogOut,
  Monitor,
  Plus,
  Power,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useLanguage } from '../i18n/LanguageContext';
import { authedFetch, db, handleFirestoreError, OperationType, signOutUser } from '../lib/firebase';
import {
  ApiKeyRecord,
  ApprovalRequestRecord,
  AuditLogRecord,
  ComputerControlConfig,
  DeviceRecord,
  McpServerRecord,
  PolicyMode,
} from '../types';

type TabId = 'devices' | 'colab' | 'servers' | 'control' | 'approvals' | 'keys' | 'audit' | 'download';

interface DashboardProps {
  user: User;
  devices: DeviceRecord[];
  servers: McpServerRecord[];
  apiKeys: ApiKeyRecord[];
  approvals: ApprovalRequestRecord[];
  auditLogs: AuditLogRecord[];
}

interface OAuthGrantItem {
  id: string;
  clientId: string;
  clientName: string;
  tokenType: string;
  scopes: string[];
  deviceId: string;
  createdAt: string;
  expiresAt: string;
}

const DEFAULT_CONTROL: ComputerControlConfig = {
  guiEnabled: true,
  shellEnabled: true,
  filesystemEnabled: true,
  systemEnabled: true,
  allowedDirs: ['%USERPROFILE%\\Documents', '%USERPROFILE%\\Desktop'],
  toolPolicies: {
    system_info: 'allow',
    window_list: 'allow',
    fs_list: 'allow',
    fs_read: 'allow',
    fs_search: 'allow',
    clipboard_read: 'allow',
    screen_capture: 'ask',
    mouse_move: 'ask',
    mouse_click: 'ask',
    mouse_scroll: 'ask',
    keyboard_type: 'ask',
    keyboard_hotkey: 'ask',
    window_focus: 'ask',
    shell_exec: 'ask',
    process_list: 'allow',
    process_kill: 'ask',
    fs_write: 'ask',
    clipboard_write: 'ask',
  },
};

export function Dashboard({
  user,
  devices,
  servers,
  apiKeys,
  approvals,
  auditLogs,
}: DashboardProps) {
  const { t, toggleLang } = useLanguage();
  const [tab, setTab] = useState<TabId>('devices');
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Pairing & Direct Device Creation
  const [pairCode, setPairCode] = useState(() => {
    const p = new URLSearchParams(window.location.search).get('pair');
    return p ? p.toUpperCase() : '';
  });
  const [pairName, setPairName] = useState('');
  const [pairMessage, setPairMessage] = useState<string | null>(null);
  const [createdDeviceToken, setCreatedDeviceToken] = useState<{ deviceId: string; token: string } | null>(null);

  // Manual MCP Server form
  const [manualName, setManualName] = useState('');
  const [manualSlug, setManualSlug] = useState('');
  const [manualCommand, setManualCommand] = useState('npx');
  const [manualArgs, setManualArgs] = useState('-y @modelcontextprotocol/server-filesystem C:\\Users');

  // API Keys & OAuth grants
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyDevice, setNewKeyDevice] = useState('*');
  const [newKeyServer, setNewKeyServer] = useState('*');
  const [generatedApiKey, setGeneratedApiKey] = useState<string | null>(null);
  const [oauthGrants, setOauthGrants] = useState<OAuthGrantItem[]>([]);

  // Computer Control Config editor
  const [controlDraft, setControlDraft] = useState<ComputerControlConfig>(DEFAULT_CONTROL);
  const [allowedDirsText, setAllowedDirsText] = useState(DEFAULT_CONTROL.allowedDirs.join('\n'));
  const [controlSaved, setControlSaved] = useState(false);

  // Google Colab Cloud (Zero PC Required)
  const [colabStatus, setColabStatus] = useState<{
    connected: boolean;
    deviceId?: string;
    email?: string;
    connectedAt?: string;
  }>({ connected: false });
  const [colabAuthFlow, setColabAuthFlow] = useState<{ state: string; authUrl: string } | null>(null);
  const [colabAuthCode, setColabAuthCode] = useState('');
  const [colabBusy, setColabBusy] = useState(false);
  const [colabMessage, setColabMessage] = useState<string | null>(null);
  const [colabUsageInfo, setColabUsageInfo] = useState<{
    usage?: Record<string, unknown>;
    sessions?: Array<{ endpoint: string; accelerator: string; variant: unknown; machineShape: string }>;
  } | null>(null);

  const origin = window.location.origin;

  const activeDevice = useMemo(() => {
    if (selectedDeviceId) {
      const found = devices.find((d) => d.id === selectedDeviceId);
      if (found) return found;
    }
    return devices[0] || null;
  }, [devices, selectedDeviceId]);

  useEffect(() => {
    if (activeDevice?.computerControlConfig) {
      const merged: ComputerControlConfig = {
        ...DEFAULT_CONTROL,
        ...activeDevice.computerControlConfig,
        toolPolicies: {
          ...DEFAULT_CONTROL.toolPolicies,
          ...(activeDevice.computerControlConfig.toolPolicies || {}),
        },
      };
      setControlDraft(merged);
      setAllowedDirsText((merged.allowedDirs || []).join('\n'));
    }
  }, [activeDevice?.id]);

  useEffect(() => {
    if (tab === 'keys') {
      authedFetch('/api/oauth/grants')
        .then((r) => r.json())
        .then((d) => setOauthGrants(d.grants || []))
        .catch(() => {});
    }
    if (tab === 'colab' || tab === 'devices') {
      authedFetch('/api/colab/status')
        .then((r) => r.json())
        .then((d) => {
          if (typeof d?.connected === 'boolean') setColabStatus(d);
        })
        .catch(() => {});
    }
  }, [tab]);

  const deviceServers = useMemo(
    () => (activeDevice ? servers.filter((s) => s.deviceId === activeDevice.id) : []),
    [servers, activeDevice]
  );

  const pendingApprovals = useMemo(
    () => approvals.filter((a) => a.status === 'pending'),
    [approvals]
  );

  function copyText(id: string, value: string) {
    navigator.clipboard.writeText(value);
    setCopiedKey(id);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  async function handleClaimPairing(e: React.FormEvent) {
    e.preventDefault();
    setPairMessage(null);
    try {
      const res = await authedFetch('/api/pairing/claim', {
        method: 'POST',
        body: JSON.stringify({ code: pairCode.trim(), deviceName: pairName.trim() || undefined }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Pairing failed');
      setPairCode('');
      setPairName('');
      setSelectedDeviceId(data.deviceId);
      setPairMessage(`Linked: ${data.name} (${data.deviceId})`);
    } catch (err: unknown) {
      setPairMessage(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleCreateDirectDevice() {
    setPairMessage(null);
    try {
      const res = await authedFetch('/api/devices/direct', {
        method: 'POST',
        body: JSON.stringify({ name: pairName.trim() || 'Windows Workstation', os: 'windows' }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Device creation failed');
      setSelectedDeviceId(data.deviceId);
      setCreatedDeviceToken({ deviceId: data.deviceId, token: data.deviceToken });
      setPairName('');
    } catch (err: unknown) {
      setPairMessage(err instanceof Error ? err.message : String(err));
    }
  }

  async function toggleKillSwitch(dev: DeviceRecord) {
    await authedFetch(`/api/devices/${dev.id}/kill-switch`, {
      method: 'POST',
      body: JSON.stringify({ active: !dev.killSwitchActive }),
    });
  }

  async function toggleGateway(dev: DeviceRecord) {
    try {
      await updateDoc(doc(db, 'devices', dev.id), {
        gatewayEnabled: !dev.gatewayEnabled,
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `devices/${dev.id}`);
    }
  }

  async function toggleServerEnabled(srv: McpServerRecord) {
    try {
      await updateDoc(doc(db, 'mcpServers', srv.id), {
        enabled: !srv.enabled,
        updatedAt: new Date().toISOString(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `mcpServers/${srv.id}`);
    }
  }

  async function handleAddManualServer(e: React.FormEvent) {
    e.preventDefault();
    if (!activeDevice) return;
    const slug = (manualSlug || manualName)
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    if (!slug) return;
    const docId = `${activeDevice.id}__${slug}`;
    try {
      await setDoc(
        doc(db, 'mcpServers', docId),
        {
          ownerId: user.uid,
          deviceId: activeDevice.id,
          slug,
          name: manualName.trim() || slug,
          source: 'manual',
          transport: 'stdio',
          command: manualCommand.trim(),
          args: manualArgs.trim() ? manualArgs.trim().split(/\s+/) : [],
          localUrl: '',
          encryptedEnv: '',
          encryptedEnvIv: '',
          enabled: true,
          status: 'ready',
          tools: [],
          updatedAt: new Date().toISOString(),
        },
        { merge: true }
      );
      setManualName('');
      setManualSlug('');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `mcpServers/${docId}`);
    }
  }

  async function handleSaveControlConfig() {
    if (!activeDevice) return;
    const nextConfig: ComputerControlConfig = {
      ...controlDraft,
      allowedDirs: allowedDirsText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
    };
    const res = await authedFetch(`/api/devices/${activeDevice.id}/computer-control`, {
      method: 'POST',
      body: JSON.stringify({ config: nextConfig }),
    });
    if (res.ok) {
      setControlSaved(true);
      setTimeout(() => setControlSaved(false), 2000);
    }
  }

  async function handleDecideApproval(reqId: string, approved: boolean) {
    await authedFetch(`/api/approvals/${reqId}/decide`, {
      method: 'POST',
      body: JSON.stringify({ approved }),
    });
  }

  async function handleCreateApiKey(e: React.FormEvent) {
    e.preventDefault();
    const res = await authedFetch('/api/keys', {
      method: 'POST',
      body: JSON.stringify({
        name: newKeyName.trim() || 'Remote MCP Key',
        deviceId: newKeyDevice,
        serverSlug: newKeyServer,
      }),
    });
    const data = await res.json();
    if (res.ok) {
      setGeneratedApiKey(data.apiKey);
      setNewKeyName('');
    }
  }

  async function handleRevokeKey(keyId: string) {
    await authedFetch(`/api/keys/${keyId}/revoke`, { method: 'POST' });
  }

  async function handleRevokeOAuthGrant(tokenHash: string) {
    await authedFetch(`/api/oauth/grants/${tokenHash}`, { method: 'DELETE' });
    setOauthGrants((prev) => prev.filter((g) => g.id !== tokenHash));
  }

  async function handleDeleteDevice(devId: string) {
    await authedFetch(`/api/devices/${devId}`, { method: 'DELETE' });
    if (selectedDeviceId === devId) setSelectedDeviceId('');
  }

  async function handleStartColabAuth() {
    setColabBusy(true);
    setColabMessage(null);
    try {
      const res = await authedFetch('/api/colab/auth/start', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to start Colab auth');
      setColabAuthFlow({ state: data.state, authUrl: data.authUrl });
    } catch (err: unknown) {
      setColabMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setColabBusy(false);
    }
  }

  async function handleCompleteColabAuth(e: React.FormEvent) {
    e.preventDefault();
    if (!colabAuthFlow || !colabAuthCode.trim()) return;
    setColabBusy(true);
    setColabMessage(null);
    try {
      const res = await authedFetch('/api/colab/auth/complete', {
        method: 'POST',
        body: JSON.stringify({ state: colabAuthFlow.state, code: colabAuthCode.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Colab authorization failed');
      setColabStatus({
        connected: true,
        deviceId: data.deviceId,
        email: data.email,
        connectedAt: new Date().toISOString(),
      });
      setColabAuthFlow(null);
      setColabAuthCode('');
      setSelectedDeviceId(data.deviceId);
      setColabMessage(`Connected: ${data.email || data.deviceId}`);
    } catch (err: unknown) {
      setColabMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setColabBusy(false);
    }
  }

  async function handleCheckColabUsage() {
    setColabBusy(true);
    setColabMessage(null);
    try {
      const res = await authedFetch('/api/colab/usage', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to query Colab');
      setColabUsageInfo(data);
    } catch (err: unknown) {
      setColabMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setColabBusy(false);
    }
  }

  async function handleDisconnectColab() {
    setColabBusy(true);
    setColabMessage(null);
    try {
      const res = await authedFetch('/api/colab/disconnect', { method: 'DELETE' });
      if (!res.ok) throw new Error('Disconnect failed');
      setColabStatus({ connected: false });
      setColabUsageInfo(null);
      setColabAuthFlow(null);
    } catch (err: unknown) {
      setColabMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setColabBusy(false);
    }
  }

  const navItems: { id: TabId; label: string; icon: React.ComponentType<{ className?: string }>; badge?: number }[] = [
    { id: 'devices', label: t('navDevices'), icon: Laptop, badge: devices.length },
    { id: 'colab', label: t('navColab'), icon: Cloud },
    { id: 'servers', label: t('navServers'), icon: Radio, badge: deviceServers.length },
    { id: 'control', label: t('navControl'), icon: Monitor },
    { id: 'approvals', label: t('navApprovals'), icon: Bell, badge: pendingApprovals.length },
    { id: 'keys', label: t('navKeys'), icon: KeyRound },
    { id: 'audit', label: t('navAudit'), icon: Activity },
    { id: 'download', label: t('navDownload'), icon: Download },
  ];

  return (
    <div className="min-h-screen bg-[#09090b] text-zinc-100 flex flex-col lg:flex-row">
      {/* Sidebar */}
      <aside className="w-full lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-e border-zinc-800/80 bg-zinc-950/90 flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-800/80">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-indigo-500/40 bg-indigo-500/15 text-indigo-400">
              <Cpu className="h-4 w-4" />
            </div>
            <span className="font-semibold tracking-tight text-white">{t('brand')}</span>
          </div>
          <button
            onClick={toggleLang}
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-300 hover:text-white cursor-pointer"
          >
            {t('switchLang')}
          </button>
        </div>

        {/* Active Device Switcher */}
        {devices.length > 0 && (
          <div className="p-3 border-b border-zinc-800/80">
            <select
              value={activeDevice?.id || ''}
              onChange={(e) => setSelectedDeviceId(e.target.value)}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-medium text-zinc-100 focus:border-indigo-500 focus:outline-none"
            >
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.status === 'online' ? '● ' : '○ '}
                  {d.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* Nav Links */}
        <nav className="flex-1 p-3 space-y-1 overflow-x-auto flex lg:flex-col gap-1 lg:gap-0">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-sm font-medium transition whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-indigo-500/15 text-indigo-300 border border-indigo-500/30'
                    : 'text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100 border border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 shrink-0" />
                  {item.label}
                </span>
                {typeof item.badge === 'number' && item.badge > 0 && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-mono ${
                      item.id === 'approvals'
                        ? 'bg-amber-500/20 text-amber-300'
                        : 'bg-zinc-800 text-zinc-300'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* User footer */}
        <div className="p-4 border-t border-zinc-800/80 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-zinc-200">
              {user.displayName || user.email}
            </div>
            <div className="truncate text-[11px] text-zinc-500">{user.email}</div>
          </div>
          <button
            onClick={() => signOutUser()}
            title={t('signOut')}
            className="rounded-lg border border-zinc-800 p-2 text-zinc-400 hover:border-zinc-700 hover:text-white cursor-pointer"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 p-6 lg:p-8 space-y-6 overflow-y-auto">
        {/* Global Live HITL Alert Banner */}
        {pendingApprovals.length > 0 && tab !== 'approvals' && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-5 py-3.5">
            <div className="flex items-center gap-3 text-sm text-amber-200">
              <Bell className="h-5 w-5 text-amber-400 animate-bounce" />
              <span>
                {pendingApprovals.length} — {pendingApprovals[0].toolName} ({pendingApprovals[0].serverSlug})
              </span>
            </div>
            <button
              onClick={() => setTab('approvals')}
              className="rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400 cursor-pointer"
            >
              {t('navApprovals')}
            </button>
          </div>
        )}

        {/* Active Device Kill Switch Header Bar */}
        {activeDevice && (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-zinc-800/90 bg-zinc-950/90 px-5 py-4">
            <div className="flex items-center gap-3">
              <span
                className={`h-3 w-3 rounded-full ${
                  activeDevice.status === 'online'
                    ? 'bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.7)]'
                    : 'bg-zinc-600'
                }`}
              />
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold text-white">{activeDevice.name}</h2>
                  <span className="rounded-md bg-zinc-900 border border-zinc-800 px-2 py-0.5 text-[11px] font-mono text-zinc-400 uppercase">
                    {activeDevice.os}
                  </span>
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                      activeDevice.status === 'online'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-zinc-800 text-zinc-400'
                    }`}
                  >
                    {activeDevice.status === 'online' ? t('online') : t('offline')}
                  </span>
                </div>
                <p className="text-xs font-mono text-zinc-500" dir="ltr">
                  {activeDevice.id}
                </p>
              </div>
            </div>

            <button
              onClick={() => toggleKillSwitch(activeDevice)}
              className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition cursor-pointer ${
                activeDevice.killSwitchActive
                  ? 'bg-rose-600 text-white shadow-lg shadow-rose-950/60 hover:bg-rose-500'
                  : 'border border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20'
              }`}
            >
              <Power className="h-4 w-4" />
              {activeDevice.killSwitchActive ? t('killSwitchActive') : t('killSwitch')}
            </button>
          </div>
        )}

        {/* TAB 1: DEVICES */}
        {tab === 'devices' && (
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="lg:col-span-5 rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-4">
              <h3 className="text-base font-semibold text-white flex items-center gap-2">
                <Plus className="h-4 w-4 text-indigo-400" />
                {t('pairDevice')}
              </h3>

              <form onSubmit={handleClaimPairing} className="space-y-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">{t('pairCodeLabel')}</label>
                  <input
                    value={pairCode}
                    onChange={(e) => setPairCode(e.target.value.toUpperCase())}
                    placeholder={t('pairCodePlaceholder')}
                    dir="ltr"
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-sm font-mono uppercase tracking-widest text-white focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">{t('deviceNameLabel')}</label>
                  <input
                    value={pairName}
                    onChange={(e) => setPairName(e.target.value)}
                    placeholder={t('deviceNamePlaceholder')}
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={!pairCode.trim()}
                  className="w-full rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
                >
                  {t('claimPair')}
                </button>
              </form>

              <div className="border-t border-zinc-800/80 pt-4 space-y-2.5">
                <p className="text-xs text-zinc-400">{t('orCreateDirect')}</p>
                <button
                  onClick={handleCreateDirectDevice}
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-900 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                >
                  {t('createDirectDevice')}
                </button>
              </div>

              {pairMessage && (
                <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 p-3 text-xs text-indigo-200">
                  {pairMessage}
                </div>
              )}

              {createdDeviceToken && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 space-y-2">
                  <p className="text-xs text-emerald-200">{t('deviceTokenOnce')}</p>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 truncate rounded-lg bg-zinc-950 px-2.5 py-1.5 text-xs text-emerald-300" dir="ltr">
                      {createdDeviceToken.token}
                    </code>
                    <button
                      onClick={() => copyText('devtok', createdDeviceToken.token)}
                      className="rounded-lg bg-emerald-600 px-2.5 py-1.5 text-xs font-medium text-white cursor-pointer"
                    >
                      {copiedKey === 'devtok' ? t('copied') : t('copy')}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="lg:col-span-7 space-y-4">
              {devices.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-zinc-800 p-10 text-center text-sm text-zinc-500">
                  {t('noDevices')}
                </div>
              ) : (
                devices.map((dev) => {
                  const gatewayUrl = `${origin}/mcp/${dev.id}/gateway`;
                  return (
                    <div
                      key={dev.id}
                      className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-4"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <span
                              className={`h-2.5 w-2.5 rounded-full ${
                                dev.status === 'online' ? 'bg-emerald-400' : 'bg-zinc-600'
                              }`}
                            />
                            <h4 className="font-semibold text-white">{dev.name}</h4>
                            <span className="rounded bg-zinc-900 px-2 py-0.5 text-[11px] font-mono text-zinc-400">
                              {dev.os}
                            </span>
                          </div>
                          <p className="text-xs font-mono text-zinc-500 mt-0.5" dir="ltr">
                            {dev.id}
                          </p>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => toggleGateway(dev)}
                            className={`rounded-lg px-2.5 py-1 text-xs font-medium border cursor-pointer ${
                              dev.gatewayEnabled
                                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                                : 'border-zinc-800 bg-zinc-900 text-zinc-400'
                            }`}
                          >
                            {t('gatewayEnabled')}: {dev.gatewayEnabled ? t('enabled') : t('disabled')}
                          </button>
                          <button
                            onClick={() => handleDeleteDevice(dev.id)}
                            title={t('deleteDevice')}
                            className="rounded-lg border border-zinc-800 p-1.5 text-zinc-500 hover:border-rose-500/40 hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </div>

                      <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/60 p-3 space-y-1.5">
                        <div className="text-[11px] text-zinc-400">{t('gatewayUrl')}</div>
                        <div className="flex items-center gap-2">
                          <code className="flex-1 truncate text-xs text-indigo-300" dir="ltr">
                            {gatewayUrl}
                          </code>
                          <button
                            onClick={() => copyText(`gw-${dev.id}`, gatewayUrl)}
                            className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 hover:text-white cursor-pointer"
                          >
                            {copiedKey === `gw-${dev.id}` ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                            {copiedKey === `gw-${dev.id}` ? t('copied') : t('copy')}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* TAB 2: MCP SERVERS */}
        {tab === 'servers' && (
          <div className="space-y-6">
            {activeDevice && (
              <form
                onSubmit={handleAddManualServer}
                className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 grid gap-3 md:grid-cols-12 items-end"
              >
                <div className="md:col-span-12 text-sm font-semibold text-white">
                  {t('addManualServer')}
                </div>
                <div className="md:col-span-3">
                  <label className="block text-xs text-zinc-400 mb-1">{t('serverNameLabel')}</label>
                  <input
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    placeholder="Local Filesystem"
                    required
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-xs text-zinc-400 mb-1">{t('serverSlugLabel')}</label>
                  <input
                    value={manualSlug}
                    onChange={(e) => setManualSlug(e.target.value)}
                    placeholder="filesystem"
                    dir="ltr"
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="block text-xs text-zinc-400 mb-1">{t('commandLabel')}</label>
                  <input
                    value={manualCommand}
                    onChange={(e) => setManualCommand(e.target.value)}
                    dir="ltr"
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
                <div className="md:col-span-3">
                  <label className="block text-xs text-zinc-400 mb-1">{t('argsLabel')}</label>
                  <input
                    value={manualArgs}
                    onChange={(e) => setManualArgs(e.target.value)}
                    dir="ltr"
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
                <div className="md:col-span-2">
                  <button
                    type="submit"
                    className="w-full rounded-xl bg-indigo-600 py-2 text-xs font-semibold text-white hover:bg-indigo-500 cursor-pointer"
                  >
                    {t('addServerBtn')}
                  </button>
                </div>
              </form>
            )}

            {deviceServers.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-zinc-800 p-10 text-center text-sm text-zinc-500">
                {t('noServers')}
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {deviceServers.map((srv) => {
                  const remoteUrl = `${origin}/mcp/${srv.deviceId}/${srv.slug}`;
                  const sseFallback = `${origin}/sse/${srv.deviceId}/${srv.slug}`;
                  return (
                    <div
                      key={srv.id}
                      className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <h4 className="font-semibold text-white">{srv.name}</h4>
                            <span className="rounded bg-zinc-900 border border-zinc-800 px-2 py-0.5 text-[11px] font-mono text-zinc-400">
                              {srv.source}
                            </span>
                            <span className="rounded bg-indigo-500/15 px-2 py-0.5 text-[11px] font-mono text-indigo-300">
                              {srv.transport}
                            </span>
                            {srv.encryptedEnv && (
                              <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-300">
                                <Lock className="h-3 w-3" />
                                {t('encryptedBadge')}
                              </span>
                            )}
                          </div>
                          {srv.command && (
                            <p className="text-[11px] font-mono text-zinc-500 mt-1 truncate" dir="ltr">
                              {srv.command} {(srv.args || []).join(' ')}
                            </p>
                          )}
                        </div>

                        <button
                          onClick={() => toggleServerEnabled(srv)}
                          className={`rounded-lg px-3 py-1 text-xs font-medium cursor-pointer ${
                            srv.enabled
                              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                              : 'bg-zinc-900 text-zinc-400 border border-zinc-800'
                          }`}
                        >
                          {srv.enabled ? t('enabled') : t('disabled')}
                        </button>
                      </div>

                      <div className="space-y-2">
                        <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/60 p-2.5 flex items-center gap-2">
                          <code className="flex-1 truncate text-xs text-indigo-300" dir="ltr">
                            {remoteUrl}
                          </code>
                          <button
                            onClick={() => copyText(`srv-${srv.id}`, remoteUrl)}
                            className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-300 hover:text-white cursor-pointer"
                          >
                            {copiedKey === `srv-${srv.id}` ? t('copied') : t('copy')}
                          </button>
                        </div>
                        <div className="flex items-center justify-between text-[11px] text-zinc-500 px-1">
                          <span>
                            {srv.tools?.length || 0} {t('toolsCount')}
                          </span>
                          <button
                            onClick={() => copyText(`sse-${srv.id}`, sseFallback)}
                            className="hover:text-zinc-300 font-mono cursor-pointer"
                          >
                            {copiedKey === `sse-${srv.id}` ? t('copied') : 'Copy SSE URL'}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Ready Client Snippets */}
            {activeDevice && (
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-3">
                <h3 className="text-sm font-semibold text-white flex items-center gap-2">
                  <Terminal className="h-4 w-4 text-indigo-400" />
                  {t('clientConfigTitle')}
                </h3>
                <pre
                  dir="ltr"
                  className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-900/80 p-4 text-xs font-mono text-zinc-200"
                >
{`{
  "mcpServers": {
    "relaymcp-gateway": {
      "url": "${origin}/mcp/${activeDevice.id}/gateway",
      "headers": {
        "Authorization": "Bearer YOUR_API_KEY"
      }
    }
  }
}`}
                </pre>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: COMPUTER CONTROL AGENT */}
        {tab === 'control' && activeDevice && (
          <div className="space-y-6">
            <div className="grid gap-4 md:grid-cols-2">
              {[
                { key: 'guiEnabled' as const, title: t('moduleGui'), desc: t('moduleGuiDesc') },
                { key: 'shellEnabled' as const, title: t('moduleShell'), desc: t('moduleShellDesc') },
                { key: 'filesystemEnabled' as const, title: t('moduleFs'), desc: t('moduleFsDesc') },
                { key: 'systemEnabled' as const, title: t('moduleSystem'), desc: t('moduleSystemDesc') },
              ].map((mod) => (
                <div
                  key={mod.key}
                  className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 flex items-start justify-between gap-4"
                >
                  <div>
                    <h4 className="font-semibold text-white text-sm">{mod.title}</h4>
                    <p className="text-xs text-zinc-400 mt-1">{mod.desc}</p>
                  </div>
                  <button
                    onClick={() =>
                      setControlDraft((prev) => ({ ...prev, [mod.key]: !prev[mod.key] }))
                    }
                    className={`shrink-0 rounded-full px-3.5 py-1 text-xs font-semibold cursor-pointer ${
                      controlDraft[mod.key]
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'bg-zinc-900 text-zinc-500 border border-zinc-800'
                    }`}
                  >
                    {controlDraft[mod.key] ? t('enabled') : t('disabled')}
                  </button>
                </div>
              ))}
            </div>

            {/* Allowed Directories Sandbox */}
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-white">
                <FolderLock className="h-4 w-4 text-indigo-400" />
                {t('allowedDirsTitle')}
              </div>
              <textarea
                rows={3}
                dir="ltr"
                value={allowedDirsText}
                onChange={(e) => setAllowedDirsText(e.target.value)}
                className="w-full rounded-xl border border-zinc-800 bg-zinc-900 p-3 text-xs font-mono text-zinc-200 focus:border-indigo-500 focus:outline-none"
              />
            </div>

            {/* Per-tool Policy Matrix */}
            <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-white flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  Per-Tool Security Policies (Allow / Ask HITL / Deny)
                </h4>
                <button
                  onClick={handleSaveControlConfig}
                  className="rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-500 cursor-pointer"
                >
                  {controlSaved ? t('saved') : t('saveControlConfig')}
                </button>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {Object.entries(controlDraft.toolPolicies).map(([toolName, mode]) => (
                  <div
                    key={toolName}
                    className="flex items-center justify-between gap-2 rounded-xl border border-zinc-800/80 bg-zinc-900/60 px-3 py-2"
                  >
                    <span className="font-mono text-xs text-zinc-200">{toolName}</span>
                    <select
                      value={mode}
                      onChange={(e) =>
                        setControlDraft((prev) => ({
                          ...prev,
                          toolPolicies: {
                            ...prev.toolPolicies,
                            [toolName]: e.target.value as PolicyMode,
                          },
                        }))
                      }
                      className="rounded-lg border border-zinc-700 bg-zinc-950 px-2 py-1 text-xs text-zinc-200"
                    >
                      <option value="allow">{t('policyAllow')}</option>
                      <option value="ask">{t('policyAsk')}</option>
                      <option value="deny">{t('policyDeny')}</option>
                    </select>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: LIVE HITL APPROVALS */}
        {tab === 'approvals' && (
          <div className="space-y-4">
            {approvals.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-zinc-800 p-10 text-center text-sm text-zinc-500">
                {t('noApprovals')}
              </div>
            ) : (
              approvals.map((req) => (
                <div
                  key={req.id}
                  className={`rounded-2xl border p-5 space-y-3 ${
                    req.status === 'pending'
                      ? 'border-amber-500/40 bg-amber-500/5'
                      : 'border-zinc-800 bg-zinc-950'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <ShieldAlert
                        className={`h-5 w-5 ${
                          req.status === 'pending' ? 'text-amber-400' : 'text-zinc-500'
                        }`}
                      />
                      <span className="font-mono text-sm font-semibold text-white">
                        {req.serverSlug} → {req.toolName}
                      </span>
                    </div>
                    <span className="rounded-full bg-zinc-900 border border-zinc-800 px-2.5 py-0.5 text-xs font-mono text-zinc-300">
                      {t(req.status)}
                    </span>
                  </div>

                  {req.argumentsPreview && (
                    <pre
                      dir="ltr"
                      className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-900/80 p-3 text-xs font-mono text-zinc-300"
                    >
                      {req.argumentsPreview}
                    </pre>
                  )}

                  {req.status === 'pending' && (
                    <div className="flex items-center gap-3 pt-1">
                      <button
                        onClick={() => handleDecideApproval(req.id, true)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 cursor-pointer"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        {t('approve')}
                      </button>
                      <button
                        onClick={() => handleDecideApproval(req.id, false)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 cursor-pointer"
                      >
                        <XCircle className="h-4 w-4" />
                        {t('deny')}
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {/* TAB 5: API KEYS & OAUTH 2.1 */}
        {tab === 'keys' && (
          <div className="grid gap-6 lg:grid-cols-12">
            <div className="lg:col-span-5 space-y-4">
              <form
                onSubmit={handleCreateApiKey}
                className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-3"
              >
                <h3 className="text-sm font-semibold text-white">{t('createApiKey')}</h3>
                <input
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  placeholder={t('keyNamePlaceholder')}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-sm text-white"
                />
                <select
                  value={newKeyDevice}
                  onChange={(e) => setNewKeyDevice(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-200"
                >
                  <option value="*">{t('allDevices')}</option>
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
                <input
                  value={newKeyServer}
                  onChange={(e) => setNewKeyServer(e.target.value)}
                  placeholder="* or gateway or computer-control"
                  dir="ltr"
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs font-mono text-zinc-200"
                />
                <button
                  type="submit"
                  className="w-full rounded-xl bg-indigo-600 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500 cursor-pointer"
                >
                  {t('generateKey')}
                </button>

                {generatedApiKey && (
                  <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 space-y-2">
                    <p className="text-xs text-emerald-200">{t('keyOnceNotice')}</p>
                    <div className="flex items-center gap-2">
                      <code className="flex-1 truncate text-xs text-emerald-300" dir="ltr">
                        {generatedApiKey}
                      </code>
                      <button
                        type="button"
                        onClick={() => copyText('newkey', generatedApiKey)}
                        className="rounded-lg bg-emerald-600 px-2.5 py-1 text-xs text-white cursor-pointer"
                      >
                        {copiedKey === 'newkey' ? t('copied') : t('copy')}
                      </button>
                    </div>
                  </div>
                )}
              </form>

              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-2">
                <div className="text-xs font-medium text-zinc-400">{t('oauthMetadataUrl')}</div>
                <div className="flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900 p-2.5">
                  <code className="flex-1 truncate text-xs text-indigo-300" dir="ltr">
                    {origin}/.well-known/oauth-authorization-server
                  </code>
                  <button
                    onClick={() =>
                      copyText('oauthmeta', `${origin}/.well-known/oauth-authorization-server`)
                    }
                    className="rounded-lg border border-zinc-700 px-2 py-1 text-[11px] text-zinc-300 cursor-pointer"
                  >
                    {copiedKey === 'oauthmeta' ? t('copied') : t('copy')}
                  </button>
                </div>
              </div>
            </div>

            <div className="lg:col-span-7 space-y-5">
              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-3">
                <h3 className="text-sm font-semibold text-white">API Keys</h3>
                {apiKeys.length === 0 ? (
                  <p className="text-xs text-zinc-500">—</p>
                ) : (
                  apiKeys.map((k) => (
                    <div
                      key={k.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800/80 bg-zinc-900/50 px-4 py-3"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-white">{k.name}</span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-mono ${
                              k.revoked
                                ? 'bg-rose-500/15 text-rose-300'
                                : 'bg-emerald-500/15 text-emerald-300'
                            }`}
                          >
                            {k.revoked ? t('revoked') : t('active')}
                          </span>
                        </div>
                        <div className="text-xs font-mono text-zinc-500 mt-0.5" dir="ltr">
                          {k.keyPrefix}••• · device:{k.deviceId} · server:{k.serverSlug}
                        </div>
                      </div>
                      {!k.revoked && (
                        <button
                          onClick={() => handleRevokeKey(k.id)}
                          className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1 text-xs text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                        >
                          {t('revoke')}
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>

              <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 space-y-3">
                <h3 className="text-sm font-semibold text-white">{t('oauthApps')}</h3>
                {oauthGrants.length === 0 ? (
                  <p className="text-xs text-zinc-500">{t('noOauthApps')}</p>
                ) : (
                  oauthGrants.map((g) => (
                    <div
                      key={g.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800/80 bg-zinc-900/50 px-4 py-3"
                    >
                      <div>
                        <div className="text-sm font-medium text-white">{g.clientName}</div>
                        <div className="text-xs font-mono text-zinc-500" dir="ltr">
                          {g.tokenType} · {g.scopes.join(' ')}
                        </div>
                      </div>
                      <button
                        onClick={() => handleRevokeOAuthGrant(g.id)}
                        className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-1 text-xs text-rose-300 cursor-pointer"
                      >
                        {t('revoke')}
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 6: AUDIT LOGS */}
        {tab === 'audit' && (
          <div className="rounded-2xl border border-zinc-800 bg-zinc-950 overflow-hidden">
            {auditLogs.length === 0 ? (
              <div className="p-10 text-center text-sm text-zinc-500">{t('noAuditLogs')}</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="border-b border-zinc-800 bg-zinc-900/60 text-zinc-400">
                    <tr>
                      <th className="px-4 py-3 text-start">Time</th>
                      <th className="px-4 py-3 text-start">Server / Tool</th>
                      <th className="px-4 py-3 text-start">Auth</th>
                      <th className="px-4 py-3 text-start">Decision</th>
                      <th className="px-4 py-3 text-start">Status</th>
                      <th className="px-4 py-3 text-start">Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/60 font-mono">
                    {auditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-zinc-900/40">
                        <td className="px-4 py-3 text-zinc-400" dir="ltr">
                          {new Date(log.timestamp).toLocaleString()}
                        </td>
                        <td className="px-4 py-3 text-zinc-100" dir="ltr">
                          {log.serverSlug} / {log.toolName}
                        </td>
                        <td className="px-4 py-3 text-indigo-300">{log.principalType}</td>
                        <td className="px-4 py-3 text-zinc-300">{log.decision}</td>
                        <td className="px-4 py-3">
                          <span
                            className={`rounded px-2 py-0.5 ${
                              log.status === 'ok'
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-rose-500/15 text-rose-300'
                            }`}
                          >
                            {log.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-zinc-400">{log.durationMs ?? 0}ms</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB: GOOGLE COLAB CLOUD (ZERO PC REQUIRED) */}
        {tab === 'colab' && (
          <div className="max-w-3xl space-y-6">
            <div className="rounded-2xl border border-indigo-500/30 bg-zinc-950 p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-400">
                    <Cloud className="h-5 w-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-semibold text-white flex items-center gap-2">
                      {t('colabTitle')}
                    </h3>
                    <p className="mt-1 text-xs text-zinc-400 leading-relaxed">{t('colabSubtitle')}</p>
                  </div>
                </div>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-medium ${
                    colabStatus.connected
                      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                      : 'bg-zinc-900 text-zinc-400 border border-zinc-800'
                  }`}
                >
                  {colabStatus.connected ? t('colabConnectedBadge') : t('colabDisconnectedBadge')}
                </span>
              </div>

              <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 px-4 py-3 text-xs text-zinc-300 flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-amber-400 shrink-0" />
                <span>{t('colabToolsIncluded')}</span>
              </div>

              {colabMessage && (
                <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-4 py-2.5 text-xs text-indigo-200">
                  {colabMessage}
                </div>
              )}

              {!colabStatus.connected ? (
                <div className="space-y-4">
                  <button
                    type="button"
                    disabled={colabBusy}
                    onClick={handleStartColabAuth}
                    className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50 cursor-pointer"
                  >
                    <Cloud className="h-4 w-4" />
                    {t('colabStartAuth')}
                  </button>

                  {colabAuthFlow && (
                    <form onSubmit={handleCompleteColabAuth} className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
                      <a
                        href={colabAuthFlow.authUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        {t('colabOpenAuthLink')}
                      </a>

                      <div>
                        <label className="block text-xs text-zinc-400 mb-1.5">{t('colabPasteCodeLabel')}</label>
                        <input
                          value={colabAuthCode}
                          onChange={(e) => setColabAuthCode(e.target.value)}
                          placeholder={t('colabPasteCodePlaceholder')}
                          dir="ltr"
                          required
                          className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-xs font-mono text-zinc-100 focus:border-indigo-500 focus:outline-none"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={colabBusy || !colabAuthCode.trim()}
                        className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50 cursor-pointer"
                      >
                        <CheckCircle2 className="h-4 w-4" />
                        {t('colabCompleteAuth')}
                      </button>
                    </form>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-zinc-400">Google Account</span>
                      <span className="font-mono text-zinc-100" dir="ltr">
                        {colabStatus.email || colabStatus.deviceId}
                      </span>
                    </div>

                    {colabStatus.deviceId && (
                      <>
                        <div className="space-y-1">
                          <div className="text-[11px] text-zinc-400">{t('colabMcpEndpoint')}</div>
                          <div className="flex items-center gap-2" dir="ltr">
                            <code className="flex-1 truncate rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-emerald-300">
                              {`${origin}/mcp/${colabStatus.deviceId}/colab`}
                            </code>
                            <button
                              type="button"
                              onClick={() => copyText('colab-mcp', `${origin}/mcp/${colabStatus.deviceId}/colab`)}
                              className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-200 hover:bg-zinc-800 cursor-pointer inline-flex items-center gap-1"
                            >
                              {copiedKey === 'colab-mcp' ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                              {copiedKey === 'colab-mcp' ? t('copied') : t('copy')}
                            </button>
                          </div>
                        </div>

                        <div className="space-y-1">
                          <div className="text-[11px] text-zinc-400">MCP Client JSON (Cursor / Antigravity / Claude Code)</div>
                          <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-[11px] font-mono text-indigo-200" dir="ltr">
{JSON.stringify(
  {
    mcpServers: {
      'relaymcp-colab': {
        url: `${origin}/mcp/${colabStatus.deviceId}/colab`,
        headers: { Authorization: 'Bearer <YOUR_RMCP_API_KEY>' },
      },
    },
  },
  null,
  2
)}
                          </pre>
                        </div>
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={colabBusy}
                      onClick={handleCheckColabUsage}
                      className="inline-flex items-center gap-2 rounded-xl border border-indigo-500/40 bg-indigo-500/10 px-4 py-2 text-xs font-medium text-indigo-200 hover:bg-indigo-500/20 disabled:opacity-50 cursor-pointer"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${colabBusy ? 'animate-spin' : ''}`} />
                      {t('colabCheckUsage')}
                    </button>

                    <button
                      type="button"
                      disabled={colabBusy}
                      onClick={handleDisconnectColab}
                      className="inline-flex items-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {t('colabDisconnect')}
                    </button>
                  </div>

                  {colabUsageInfo && (
                    <pre className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 text-[11px] font-mono text-zinc-200" dir="ltr">
                      {JSON.stringify(colabUsageInfo, null, 2)}
                    </pre>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 7: DESKTOP CLIENT GUIDE */}
        {tab === 'download' && (
          <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-6 space-y-5 max-w-3xl">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-400">
                <Download className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-base font-semibold text-white">{t('desktopGuideTitle')}</h3>
                <p className="text-xs text-zinc-400">{t('desktopGuideDesc')}</p>
              </div>
            </div>

            <div className="space-y-3 text-xs font-mono" dir="ltr">
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-2">
                <div className="text-zinc-400"># 1. Pair your Windows PC via CLI or Desktop GUI</div>
                <div className="text-emerald-300">
                  relaymcp-cli pair --server {origin} --name &quot;My-Windows-PC&quot;
                </div>
              </div>
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-2">
                <div className="text-zinc-400"># 2. Auto-discover local MCPs &amp; start encrypted tunnel</div>
                <div className="text-indigo-300">
                  relaymcp-cli start --server {origin} --token &lt;DEVICE_TOKEN&gt; --discover
                </div>
              </div>
              <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-4 space-y-2">
                <div className="text-zinc-400"># 3. Build Native Windows Desktop Installer (.msi / .exe)</div>
                <div className="text-zinc-200">cd desktop &amp;&amp; npm install &amp;&amp; npm run tauri build</div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
