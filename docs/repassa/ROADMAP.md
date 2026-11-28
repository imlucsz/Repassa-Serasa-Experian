'
# Roadmap to 12/12/2026 (targets, not promises)
19–20 Nov: foundation docs/contract/guard approval and baseline (`SH-01`). 21–24 Nov: backend boot/auth, frontend routes/design and shelf extraction. 25 Nov–1 Dec: donations, stock, reservation flows. 29 Nov–4 Dec: staff UI/pickup and integration. 2–7 Dec: end-to-end integration and test/deploy. 8–10 Dec: fix bugs, visual polish, accessibility, rehearsal. 11 Dec freeze; 12 Dec presentation. If schedule slips, cut P1 and elaborate animation, never data integrity or cross-tenant checks.

| ID | Agent | Task | Dependencies / acceptance |
|---|---|---|---|
| SH-01 | Owner/both | merge docs/contract/guard | agree defaults, check CI baseline, protect main |
| DEV-01 | Devin | Nest bootstrap and Prisma migration | SH-01; health, DB migration, test scripts and CI pass |
| UX-01 | Codex | routes, layouts, tokens, scoped shelf | SH-01; preserve shelf behavior, responsive baseline, isolate TS config, tests |
| DEV-02 | Devin | auth, user, institution membership | DEV-01; role/ownership tests, auth cookies and session refresh |
| UX-02 | Codex | home, login/register, catalog/detail | UX-01; typed mock adapter explicit; accessible mobile/desktop; auth integration when ready |
| DEV-03 | Devin | donations/upload/receipt/stock | DEV-02; pending invisible, wrong tenant rejected, data persisted |
| UX-03 | Codex | donate, history, profile, staff receipt/stock | UX-01, API contract; integrate DEV-02/03 endpoints |
| DEV-04 | Devin | reserve/cancel/expiry/pickup/dashboard | DEV-03; real Postgres concurrency/security tests |
| UX-04 | Codex | reservations, pickup and staff dashboard | UX-03; integrate DEV-04, no fake state |
| SH-02 | both | integrated E2E + deployment | DEV-04/UX-04; full demo flow, smoke test and error handling — **verified 25/11**: journey 17/17, security 23/23, recovery 3/3 (`tests/live/`, `RUNBOOK.md`, `evidence/sh-02/`); merged PR #25; deploy blockers list owner actions |
| UX-06.3 | Codex | Históricos, retirada e comprovantes do estudante | Integrada no PR #35. [Evidência](evidence/ux-06-3/HANDOFF.md). |
| UX-07 | Codex / owner | Revisão visual das interfaces restantes | Aprovar o refinamento e decidir sobre a promoção da prévia cinematográfica. |
| SH-03 | owner/both | polish, freeze, rehearsal | SH-02; admin refinement merged PR #24 — freeze + rehearsal + backup video remain owner steps |
| RC-01 | Devin | release candidate + ops readiness | SH-02/SH-03 merged; hosted audit vs main, harness rerun on integrated rev, demo provisioning path, GO/NO-GO — `evidence/rc-01/` |
| RC-05 | Devin | validação integrada final do release candidate | PRs #35–#39 integrados em `17111e6`; regressões, jornada real, segurança/recuperação, uploads privados e browser QA documentados em `evidence/rc-05/`; decisão GO/NO-GO do responsável |
| RC-06 | Devin / owner | production readiness e fechamento de release | validação read-only da produção, reconciliação RC-05/infraestrutura, checklist owner-only e decisão final em `evidence/rc-06/`; sem mutações ou deploys |
| RC-07 | Devin / owner | backup, recuperação de desastre e fechamento operacional Free-tier | ferramentas owner-operated de backup/restore PostgreSQL e Storage privado, verificação sintética end-to-end e runbook em `BACKUP-RECOVERY.md`; uso real em produção exige aprovação e ensaio do responsável |

## Próximas decisões

1. Revisar a evidência RC-06 e registrar a decisão final GO, CONDITIONAL GO ou NO-GO do responsável.
2. Resolver as condições owner-only de RC-06: verificação interna de variáveis/migrações, confirmação documentada de proveniência/autorização do conteúdo demo e decisão explícita sobre plano Free/cold start.
3. Revisar RC-07, aprovar uma execução real de backup somente leitura e um ensaio de restauração fora da produção antes de depender do fluxo para a apresentação.
4. Confirmar a versão de apresentação, ensaiar com os perfis de demonstração e preparar o vídeo de contingência antes de 12/12.
