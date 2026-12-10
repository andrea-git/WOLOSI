import { get, head, put, BlobPreconditionFailedError } from '@vercel/blob';

const BLOB_PATH = 'workout-logbook/logbook.json';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (!isAuthorized(req)) {
    return res.status(401).json({ error: 'PIN non valido' });
  }

  try {
    if (req.method === 'GET') {
      const remote = await readRemoteStore(req.headers['x-logbook-version']);
      if (!remote) return res.status(404).json({ exists: false });
      if (remote.unchanged) return res.status(200).json({ exists: true, unchanged: true });
      return res.status(200).json({ exists: true, data: remote.data, version: remote.version });
    }

    if (req.method === 'PUT') {
      const incoming = normalizeRequestBody(req.body);
      validateStore(incoming);

      const remote = await readRemoteStore();
      const current = remote?.data || null;
      if (incoming.expectedVersion && !sameBlobVersion(incoming.expectedVersion, remote?.version)) return res.status(409).json({ error: 'SYNC_VERSION: versione locale diversa dalla versione letta dal server.' });
      if (incoming.manualSync) {
        const existing = new Map((current?.sessions || []).map(s => [s.id, s]));
        for (const session of incoming.sessions) {
          const prior = existing.get(session.id);
          const expected = incoming.expectedSessionVersions?.[session.id] ?? null;
          if ((prior?.updatedAt ?? null) !== expected ||
              (prior && Number(prior.updatedAt || 0) > Number(session.updatedAt || 0))) {
            return res.status(409).json({ error: 'Conflitto cloud per ' + session.id + ': esporta un backup prima di risolverlo' });
          }
        }
      }
      // Read authoritative metadata immediately before the conditional write.
      // Do not write if the GET representation is different from the current blob.
      const metadata = remote ? await head(BLOB_PATH) : null;
      if (remote && !sameBlobVersion(metadata.etag, remote.version)) {
        return res.status(409).json({ error: 'SYNC_METADATA: GET=' + JSON.stringify(remote.version) + ' HEAD=' + JSON.stringify(metadata.etag) + '. Scrittura annullata.' });
      }
      const merged = mergeStores(current, incoming);

      const saved = await put(BLOB_PATH, JSON.stringify(merged, null, 2), {
        access: 'private',
        allowOverwrite: !!remote,
        ...(metadata?.etag ? { ifMatch: metadata.etag } : {}),
        contentType: 'application/json',
        cacheControlMaxAge: 60,
      });

      return res.status(200).json({ ok: true, data: merged, version: saved.etag });
    }

    res.setHeader('Allow', 'GET, PUT');
    return res.status(405).json({ error: 'Metodo non consentito' });
  } catch (error) {
    if (error instanceof BlobPreconditionFailedError) return res.status(409).json({ error: 'SYNC_PRECONDITION: Vercel Blob ha rifiutato la scrittura anche dopo verifica HEAD.' });
    console.error(error);
    return res.status(500).json({ error: error?.message || 'Errore storage' });
  }
}

// GET can return a weak validator; HEAD provides the strong validator for If-Match.
function sameBlobVersion(a, b) {
  return typeof a === 'string' && typeof b === 'string' &&
    a.replace(/^W\//, '') === b.replace(/^W\//, '');
}

function isAuthorized(req) {
  const expected = process.env.LOGBOOK_PIN;
  if (!expected) return true;
  const provided = req.headers['x-logbook-pin'];
  return typeof provided === 'string' && provided === expected;
}

async function readRemoteStore(version) {
  const result = await get(BLOB_PATH, {
    access: 'private',
    useCache: false,
    ...(typeof version === 'string' && version ? { ifNoneMatch: version } : {}),
  });

  if (result?.statusCode === 304) return { unchanged: true };
  if (!result) return null;
  if (result.statusCode !== 200 || !result.stream) throw new Error('Lettura Blob non riuscita');
  const text = await new Response(result.stream).text();
  if (!text.trim()) return null;
  const parsed = JSON.parse(text);
  validateStore(parsed);
  return { data: parsed, version: result.blob.etag };
}

function normalizeRequestBody(body) {
  if (typeof body === 'string') return JSON.parse(body);
  return body;
}

function validateStore(store) {
  if (!store || store.version !== 1 || !Array.isArray(store.sessions)) {
    throw new Error('Formato logbook non valido');
  }
}

function mergeStores(current, incoming) {
  if (!current) current = { version: 1, sessions: [], exerciseOverrides: {} };

  const byId = new Map();
  for (const session of current.sessions || []) {
    if (session?.id) byId.set(session.id, session);
  }

  for (const session of incoming.sessions || []) {
    if (!session?.id) continue;
    const existing = byId.get(session.id);
    const incomingUpdated = Number(session.updatedAt || 0);
    const existingUpdated = Number(existing?.updatedAt || 0);
    if (!existing || incomingUpdated >= existingUpdated) byId.set(session.id, session);
  }

  return {
    version: 1,
    sessions: [...byId.values()].sort((a, b) => {
      const dateCmp = String(a.date || '').localeCompare(String(b.date || ''));
      if (dateCmp !== 0) return dateCmp;
      return String(a.dayId || '').localeCompare(String(b.dayId || ''));
    }),
    exerciseOverrides: mergeExerciseOverrides(
      current.exerciseOverrides || {},
      incoming.exerciseOverrides || {},
      incoming.manualSync === true
    ),
  };
}


function mergeExerciseOverrides(current, incoming, manual = false) {
  const merged = { ...current };

  for (const [slotKey, incomingSlot] of Object.entries(incoming || {})) {
    if (!incomingSlot || typeof incomingSlot !== 'object') continue;
    merged[slotKey] = { ...(current?.[slotKey] || {}), ...incomingSlot };
    if (manual) for (const [field, value] of Object.entries(incomingSlot)) {
      if (value === null) delete merged[slotKey][field];
    }
  }

  return merged;
}
