# Status do RePassa

Base verificada em 28/11/2026: `016a026`. Meta de MVP integrado em 07/12 e apresentação em 12/12.

| ID | Status | Evidence / blocker |
|---|---|---|
| RC-07 | Aguardando revisão | Backup/DR Free-tier com ferramentas owner-operated e verificação sintética end-to-end; evidência em `evidence/rc-07/` e runbook em `BACKUP-RECOVERY.md`. |
| RC-06 | merged (PR #41) | Validação final read-only de produção e fechamento de release; evidência consolidada em `evidence/rc-06/`. |
| RC-05 | merged (PR #40, `016a026`) | Validação integrada final em `17111e6`; evidência consolidada em `evidence/rc-05/`. |
| RC-03/RC-03b | merged (PR #37, `17111e6`) | hardening de uploads privados, reset administrativo e harness controlado/descartável verificado |
| RC-04 | merged (PR #39, `30fb572`) | integridade Prisma e remediação de dependências; evidência em `evidence/rc-04/` |
| UX-06.4b | merged (PR #38, `310226e`) | Home cinematográfica oficial promovida com filme original |
| UX-07 | merged (PR #36, `56e2831`) | consistência visual de navegação da conta, formulários e feedback; [comparação visual e verificação](evidence/ux-07/HANDOFF.md) |
| UX-06.3 | merged (PR #35, `2e2b4fe`) | Históricos e comprovantes do estudante. [Comparação visual e testes](evidence/ux-06-3/HANDOFF.md). |
| SH-01 | integrated into baseline | initial kit snapshot; absorbed into main history — no dedicated PR |
| DEV-01 | merged (PR #3) | NestJS/Fastify/Prisma/PG16 foundation; CI backend-quality green |
| DEV-02 | merged (PR #8, `b17e862`) | auth register/login/refresh/logout, GET/PATCH /me, /institutions + /me/institutions; Argon2id, HS256 access JWT, refresh rotation w/ replay revocation, CSRF marker + origin allowlist, per-IP/identity rate limits; 43 unit + 55 e2e on disposable PG16, 4/4 CI checks green |
| DEV-03..06 | merged (PRs #13/#17/#19/#21 `1cb095a`) | materials/donations/reservations/admin + security & concurrency review |
| UX-01..05 | merged (PRs incl. #20, #22, #23) | catalog, donations, reservations/pickup, admin experience + axe coverage |
| SH-02 | merged (PR #25, `a2fb35d`) | journey 17/17 + security 23/23 + recovery 3/3 on disposable PG16; see `evidence/sh-02/` and `RUNBOOK.md`; open blockers: Render plan (sleep observed vs starter blueprint), rate-limit per replica |
| SH-03 | merged (PR #24, `8b0fd31`) | admin experience refinement; admin.spec + admin-a11y 25/25 incl. 16 axe checks; see `evidence/sh-03/` |
| RC-01 | merged (PR #26, `9c8e626`) | release readiness on `a2fb35d`: hosted audit, full SH-02 harness rerun on post-SH-03 main (17/17 journey, 23/23 security, 3/3 recovery); see `evidence/rc-01/` and `RUNBOOK.md` |
| UX-06.1 | merged (PR #30, `fc9eee0`) | catalog QA on `796448b` + owner-authorized fixes: mobile shelf tap-to-open (pointerup activation), bounded caption title, pickup institution line; demo 11/11, api 52/52, unit 41/41, PERF-01 zero idle rAF; see `evidence/ux-06-1/` |
| UX-06.2 | merged (PR #34, `c107eec`) | Ficha editorial, ponto de retirada e ação de reserva. [Desktop](evidence/ux-06-2/after-1440.jpg) · [Celular](evidence/ux-06-2/after-390.jpg). |
| UX-06.4 | merged (PR #32, `83d592c`) | Cinematic preview on /preview/home-cinematica, approved V2 composition and original film. |
| UX-06.4c | merged (PR #33, `e38cbcc`) | Mobile circulation record, player recovery and preview metadata. [Evidence and handoff](evidence/ux-06-4c/HANDOFF.md). |
| DEV-TOOLS-03 | merged (PR #31, `97186ff`) | agent toolchain audit + secure design-skill install on the Devin host; SkillSpector gate, cantos-apple added, installer fixed; orchestrator tests 32/32; graphify-out graph at `fc9eee0`; see `evidence/dev-tools-03/` |

Update after each merged PR or link to active PR in handoff. Avoid concurrent edits to this file; prefer PR description and update at merge/owner coordination. For each task record branch/PR, actual tests and counts, known limitations, next dependency. Never mark completed from agent summary alone; use commit/check evidence and demo verification.
