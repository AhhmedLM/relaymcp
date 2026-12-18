export type PolicyMode = 'allow' | 'ask' | 'deny';

export interface ComputerControlConfig {
  guiEnabled: boolean;
  shellEnabled: boolean;
  filesystemEnabled: boolean;
  systemEnabled: boolean;
  allowedDirs: string[];
  toolPolicies: Record<string, PolicyMode>;
}

export interface DeviceRecord {
  id: string;
  ownerId: string;
  name: string;
  os: 'windows' | 'macos' | 'linux';
  status: 'online' | 'offline';
  gatewayEnabled: boolean;
  killSwitchActive: boolean;
  e2eeSalt?: string;
  computerControlConfig?: ComputerControlConfig;
  lastSeenAt?: string;
  createdAt?: string;
}

export interface McpToolSummary {
  name: string;
  description?: string;
}

export interface McpServerRecord {
  id: string;
  ownerId: string;
  deviceId: string;
  slug: string;
  name: string;
  source: string;
  transport: 'stdio' | 'http' | 'sse' | 'builtin';
  command?: string;
  args?: string[];
  localUrl?: string;
  encryptedEnv?: string;
  encryptedEnvIv?: string;
  enabled: boolean;
  status: 'running' | 'stopped' | 'error' | 'ready';
  tools?: McpToolSummary[];
  updatedAt?: string;
}

export interface ApiKeyRecord {
  id: string;
  ownerId: string;
  name: string;
  keyPrefix: string;
  deviceId: string;
  serverSlug: string;
  scopes?: string[];
  revoked: boolean;
  createdAt?: string;
  lastUsedAt?: string;
}

export interface ApprovalRequestRecord {
  id: string;
  ownerId: string;
  deviceId: string;
  serverSlug: string;
  toolName: string;
  argumentsPreview?: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  decidedVia?: string;
  createdAt?: string;
  decidedAt?: string;
}

export interface AuditLogRecord {
  id: string;
  ownerId: string;
  deviceId: string;
  serverSlug: string;
  toolName: string;
  principalType: 'oauth' | 'apikey' | 'system';
  decision: string;
  status: 'ok' | 'error';
  durationMs?: number;
  timestamp: string;
}
