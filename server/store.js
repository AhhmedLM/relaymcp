import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { initializeApp, getApps, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

export function sha256(input) {
  return crypto.createHash('sha256').update(String(input)).digest('hex');
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function randomId(prefix = '') {
  const raw = crypto.randomBytes(12).toString('hex');
  return prefix ? `${prefix}_${raw}` : raw;
}

export function loadFirebaseAppletConfig() {
  const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (!fs.existsSync(cfgPath)) {
    throw new Error('firebase-applet-config.json is missing in workspace root');
  }
  return JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
}

/**
 * Production Firestore + Firebase Auth store backed by firebase-admin.
 */
export class FirestoreStore {
  constructor() {
    const cfg = loadFirebaseAppletConfig();
    const app =
      getApps().length > 0
        ? getApps()[0]
        : initializeApp({
            projectId: cfg.projectId,
            credential: applicationDefault(),
          });
    this.projectId = cfg.projectId;
    this.databaseId = cfg.firestoreDatabaseId;
    this.db = this.databaseId ? getFirestore(app, this.databaseId) : getFirestore(app);
    this.auth = getAuth(app);
  }

  async verifyIdToken(idToken) {
    return this.auth.verifyIdToken(idToken);
  }

  async getDoc(col, id) {
    const snap = await this.db.collection(col).doc(String(id)).get();
    if (!snap.exists) return null;
    return { id: snap.id, ...snap.data() };
  }

  async setDoc(col, id, data, { merge = false } = {}) {
    await this.db.collection(col).doc(String(id)).set(data, { merge });
    return { id: String(id), ...data };
  }

  async updateDoc(col, id, patch) {
    await this.db.collection(col).doc(String(id)).set(patch, { merge: true });
    return this.getDoc(col, id);
  }

  async deleteDoc(col, id) {
    await this.db.collection(col).doc(String(id)).delete();
  }

  async queryDocs(col, filters = [], { orderBy = null, limit = 100 } = {}) {
    let ref = this.db.collection(col);
    for (const [field, op, value] of filters) {
      ref = ref.where(field, op, value);
    }
    if (orderBy) {
      ref = ref.orderBy(orderBy.field, orderBy.direction || 'desc');
    }
    if (limit) {
      ref = ref.limit(limit);
    }
    const snap = await ref.get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }
}

/**
 * In-memory store strictly for automated tests (never used by default in server.js).
 */
export class MemoryTestStore {
  constructor() {
    this.collections = new Map();
    this.tokens = new Map();
  }

  registerTestUser(token, decoded) {
    this.tokens.set(token, decoded);
  }

  async verifyIdToken(idToken) {
    const u = this.tokens.get(idToken);
    if (!u) {
      const err = new Error('Invalid Firebase ID token');
      err.code = 'auth/invalid-id-token';
      throw err;
    }
    return u;
  }

  _col(name) {
    if (!this.collections.has(name)) this.collections.set(name, new Map());
    return this.collections.get(name);
  }

  async getDoc(col, id) {
    const val = this._col(col).get(String(id));
    return val ? structuredClone({ id: String(id), ...val }) : null;
  }

  async setDoc(col, id, data, { merge = false } = {}) {
    const map = this._col(col);
    const prev = merge ? map.get(String(id)) || {} : {};
    const next = { ...prev, ...structuredClone(data) };
    map.set(String(id), next);
    return structuredClone({ id: String(id), ...next });
  }

  async updateDoc(col, id, patch) {
    return this.setDoc(col, id, patch, { merge: true });
  }

  async deleteDoc(col, id) {
    this._col(col).delete(String(id));
  }

  async queryDocs(col, filters = [], { orderBy = null, limit = 100 } = {}) {
    const items = [];
    for (const [id, doc] of this._col(col).entries()) {
      let match = true;
      for (const [field, op, value] of filters) {
        const cur = doc[field];
        if (op === '==' && cur !== value) match = false;
        else if (op === '!=' && cur === value) match = false;
        else if (op === 'in' && (!Array.isArray(value) || !value.includes(cur))) match = false;
      }
      if (match) items.push(structuredClone({ id, ...doc }));
    }
    if (orderBy) {
      const dir = orderBy.direction === 'asc' ? 1 : -1;
      items.sort((a, b) => {
        const av = a[orderBy.field] ?? '';
        const bv = b[orderBy.field] ?? '';
        return av > bv ? dir : av < bv ? -dir : 0;
      });
    }
    return limit ? items.slice(0, limit) : items;
  }
}
