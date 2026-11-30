import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditAction, auditActions, auditFilterLabel, unknownAuditAction } from './auditActions.ts';

test('ações registradas têm rótulos distintos e filtros por tipo ou família', () => {
  assert.equal(auditAction('auth.login').label, 'Entrada na plataforma');
  assert.equal(auditAction('auth.logout').label, 'Saída da plataforma');
  assert.equal(auditAction('reservation.pickup').label, 'Retirada confirmada');
  assert.equal(auditFilterLabel('material.receive'), 'Doação recebida');
  assert.equal(auditFilterLabel('admin.'), 'Administração');
  assert.equal(new Set(auditActions.map(({ code }) => code)).size, auditActions.length);
});

test('códigos desconhecidos mantêm a identidade no filtro e um rótulo neutro no histórico', () => {
  for (const code of ['future.event', 'constructor', '__proto__']) {
    assert.equal(auditAction(code), unknownAuditAction);
    assert.equal(auditFilterLabel(code), code);
  }
});
