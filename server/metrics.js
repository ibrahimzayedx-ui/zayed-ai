// Registro das execuções dos fluxos (para as métricas). Testes do simulador não entram.
import { db } from './db.js';

const FINAL = ['completed', 'handoff', 'error', 'stopped', 'timeout'];

export function execStart(ctx) {
  if (ctx.isTest || ctx.contact?.is_test) return (ctx.execId = null);
  const { lastInsertRowid } = db
    .prepare('INSERT INTO flow_executions (user_id, flow_id, contact_id) VALUES (?, ?, ?)')
    .run(ctx.userId, ctx.flow.id, ctx.contact.id);
  ctx.execId = Number(lastInsertRowid);
  // Começou um funil de novo: ele ainda não terminou para este contato.
  db.prepare('UPDATE contacts SET funnel_done_at = NULL WHERE id = ?').run(ctx.contact.id);
  return ctx.execId;
}

export function execVisit(ctx, node) {
  if (!ctx.execId || !node) return;
  db.prepare('INSERT INTO flow_node_events (user_id, flow_id, execution_id, node_id) VALUES (?, ?, ?, ?)').run(
    ctx.userId,
    ctx.flow.id,
    ctx.execId,
    node.id
  );
  db.prepare("UPDATE flow_executions SET last_node = ?, status = 'running', updated_at = datetime('now') WHERE id = ?").run(node.id, ctx.execId);
}

/** Erro num bloco que não derruba o fluxo (ex.: webhook que falhou e seguiu pela saída "Falhou"). */
export function execNodeError(ctx, node, message) {
  if (!ctx.execId || !node) return;
  db.prepare("INSERT INTO flow_node_events (user_id, flow_id, execution_id, node_id, kind, message) VALUES (?, ?, ?, ?, 'error', ?)").run(
    ctx.userId,
    ctx.flow.id,
    ctx.execId,
    node.id,
    String(message || 'Erro').slice(0, 300)
  );
}

export function execSet(execId, status, error = null) {
  if (!execId) return;
  db.prepare(
    `UPDATE flow_executions
        SET status = ?, error = COALESCE(?, error), updated_at = datetime('now'),
            ended_at = CASE WHEN ? THEN datetime('now') ELSE NULL END
      WHERE id = ?`
  ).run(status, error, FINAL.includes(status) ? 1 : 0, execId);
  // Chegou ao fim do funil (ou foi passado para a equipe): marca no contato.
  if (status === 'completed' || status === 'handoff')
    db.prepare("UPDATE contacts SET funnel_done_at = datetime('now') WHERE id = (SELECT contact_id FROM flow_executions WHERE id = ?)").run(execId);
}

/** O fluxo parou sem terminar (pausado, recomeçou, sem resposta): só muda se ainda estava aberto. */
export function execStop(execId, status = 'stopped') {
  if (!execId) return;
  db.prepare(
    `UPDATE flow_executions SET status = ?, updated_at = datetime('now'), ended_at = datetime('now')
      WHERE id = ? AND status IN ('running', 'waiting')`
  ).run(status, execId);
}

export function execFail(ctx, node, message) {
  if (!ctx.execId) return;
  execNodeError(ctx, node, message);
  execSet(ctx.execId, 'error', String(message || 'Erro').slice(0, 300));
}
