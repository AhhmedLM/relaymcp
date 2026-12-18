import React, { useEffect, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { Dashboard } from './components/Dashboard';
import { LandingOverview } from './components/LandingOverview';
import { OAuthConsent } from './components/OAuthConsent';
import { LanguageProvider } from './i18n/LanguageContext';
import { auth, db, handleFirestoreError, OperationType } from './lib/firebase';
import {
  ApiKeyRecord,
  ApprovalRequestRecord,
  AuditLogRecord,
  DeviceRecord,
  McpServerRecord,
} from './types';

function AppShell() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);

  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [servers, setServers] = useState<McpServerRecord[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiKeyRecord[]>([]);
  const [approvals, setApprovals] = useState<ApprovalRequestRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);

  useEffect(() => {
    const unsubs: (() => void)[] = [];

    const unsubAuth = onAuthStateChanged(auth, (currentUser) => {
      unsubs.forEach((fn) => fn());
      unsubs.length = 0;

      setUser(currentUser);
      setAuthReady(true);

      if (!currentUser) {
        setDevices([]);
        setServers([]);
        setApiKeys([]);
        setApprovals([]);
        setAuditLogs([]);
        return;
      }

      const ownerFilter = where('ownerId', '==', currentUser.uid);

      unsubs.push(
        onSnapshot(
          query(collection(db, 'devices'), ownerFilter),
          (snap) => {
            setDevices(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<DeviceRecord, 'id'>) })));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'devices')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'mcpServers'), ownerFilter),
          (snap) => {
            setServers(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<McpServerRecord, 'id'>) })));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'mcpServers')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'apiKeys'), ownerFilter),
          (snap) => {
            setApiKeys(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ApiKeyRecord, 'id'>) })));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'apiKeys')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'approvalRequests'), ownerFilter),
          (snap) => {
            const items = snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<ApprovalRequestRecord, 'id'>),
            }));
            items.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
            setApprovals(items);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'approvalRequests')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'auditLogs'), ownerFilter),
          (snap) => {
            const items = snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<AuditLogRecord, 'id'>),
            }));
            items.sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));
            setAuditLogs(items.slice(0, 100));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'auditLogs')
        )
      );
    });

    return () => {
      unsubAuth();
      unsubs.forEach((fn) => fn());
    };
  }, []);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#09090b] flex items-center justify-center text-zinc-400 text-sm">
        Loading RelayMCP...
      </div>
    );
  }

  if (window.location.pathname === '/oauth/consent') {
    return <OAuthConsent user={user} devices={devices} />;
  }

  if (!user) {
    return <LandingOverview />;
  }

  return (
    <Dashboard
      user={user}
      devices={devices}
      servers={servers}
      apiKeys={apiKeys}
      approvals={approvals}
      auditLogs={auditLogs}
    />
  );
}

export default function App() {
  return (
    <LanguageProvider>
      <AppShell />
    </LanguageProvider>
  );
}
