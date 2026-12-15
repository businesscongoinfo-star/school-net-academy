import { get, now, run } from './db.js';

export function clientMutationId(value) {
  const id = String(value ?? '').trim();
  return /^[a-zA-Z0-9_-]{8,100}$/.test(id) ? id : null;
}

export function findClientMutation({ schoolId, actorId, mutationId }) {
  if (!schoolId || !actorId || !mutationId) return null;
  return get(
    `SELECT school_id AS schoolId, actor_id AS actorId, mutation_id AS mutationId,
            operation, entity_id AS entityId, response_json AS responseJson,
            status, created_at AS createdAt
       FROM client_mutations WHERE school_id = ? AND actor_id = ? AND mutation_id = ?`,
    schoolId, actorId, mutationId,
  );
}

export function saveClientMutation({ schoolId, actorId, mutationId, operation, entityId, response }) {
  if (!schoolId || !actorId || !mutationId) return;
  const timestamp = now();
  run(
    `INSERT INTO client_mutations (school_id, actor_id, mutation_id, operation, entity_id,
       response_json, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'complete', ?, ?)
     ON CONFLICT(school_id, actor_id, mutation_id) DO UPDATE SET
       operation = excluded.operation, entity_id = excluded.entity_id,
       response_json = excluded.response_json, status = 'complete', updated_at = excluded.updated_at`,
    schoolId, actorId, mutationId, operation, entityId ?? null,
    response ? JSON.stringify(response).slice(0, 16000) : null, timestamp, timestamp,
  );
  // La clé de reprise doit survivre aux coupures, mais n'a pas à devenir un
  // journal permanent : 180 jours couvrent les reprises très tardives.
  run('DELETE FROM client_mutations WHERE created_at < ?', new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString());
}

export function savedMutationResponse(record) {
  if (!record?.responseJson) return null;
  try { return JSON.parse(record.responseJson); } catch { return null; }
}
