# UX-07 · Experiência institucional e administrativa

Base do frontend `686a2e1`. Integração executada contra o head `aa7a2718f9033cab1545854dedac9d1be83c02a7` do [OPS-01, PR #44](https://github.com/imlucsz/Repassa-Serasa-Experian/pull/44).

## Entrega

- A Home consulta instituições públicas aprovadas e ativas ao se aproximar do fechamento. O diretório tem estados vazio, único, múltiplo, carregando e indisponível, com navegação por setas, teclado e toque. Cada ponto leva ao acervo filtrado.
- Estoque e recebimentos exibem condição, situação, detalhes expansíveis e a foto já cadastrada. As fotos protegidas próximas da área visível são carregadas com a sessão. As demais aguardam a rolagem. O último componente que exibe uma foto libera sua URL temporária.
- A equipe edita título, descrição, categoria e condição em itens pendentes ou disponíveis. A atualização envia a versão mais recente apresentada. Em caso de conflito, o diálogo mantém o rascunho, mostra os dados atuais e exige uma nova ação para salvar.
- A auditoria apresenta rótulos em português, autor, instituição, material e reserva conforme os vínculos disponíveis. Os filtros incluem ação, autor, instituição e intervalo de datas. Os detalhes mostram identificadores e campos permitidos, incluindo antes e depois de `material.edit`. Nomes e títulos das relações refletem o cadastro atual.

## Verificação

| Comando | Resultado |
| --- | --- |
| `npm run lint` | TypeScript da aplicação e das ferramentas aprovado |
| `npm run test:ci` | 50 de 50 testes |
| `npm run test:browser -- --reporter=line` | 128 de 128 testes |
| `npm run build` em modo API | Build de produção aprovado |
| `node scripts/agent-guard.mjs staged` e `git diff --cached --check` | Aprovados antes do commit |

As capturas com dados sintéticos cobrem [Home antes](before-home-390.jpg), [Home depois](after-home-390.jpg), [estoque antes](before-estoque-390.jpg), [estoque depois](after-estoque-390.jpg), [recebimentos antes](before-recebimentos-390.jpg), [recebimentos depois](after-recebimentos-390.jpg), [auditoria antes](before-auditoria-390.jpg), [auditoria depois](after-auditoria-390.jpg) e [diálogo](after-edicao-390.jpg). Há comparativos também em 1440 px e capturas finais adicionais em 320 e 768 px. O [relatório do navegador](after.json) registra zero violações do axe e da CSP aplicada ao build local, sem rolagem horizontal da página. Algumas capturas foram roladas para deixar a área modificada visível.

A consulta ao diretório registrou zero requisições durante o carregamento inicial do hero nas quatro larguras. As amostras locais [antes](before.json) e [depois](after.json) registraram LCP de 444 → 224 ms, 160 → 148 ms, 204 → 152 ms e 180 → 140 ms em 320, 390, 768 e 1440 px, respectivamente. São medições sintéticas de uma execução por largura. O código de medição dos capítulos e a estante 3D usam a implementação do PERF-02.

## Integração real e cache

O [roteiro](integration/journey.mjs) executou o build de produção em Chromium 159 e usou o backend OPS-01 com PostgreSQL 16.16 e armazenamento local descartável. O laboratório aplicou as migrações anteriores, inseriu um livro com foto e então aplicou `20261128120000_material_optimistic_versioning`. O registro passou a ter versão 0 e manteve a referência da foto.

O [resultado da integração](integration/results.json) cobre aprovação e visibilidade na Home, foto preexistente, edições pendente e disponível, acervo público, conflito e conciliação do rascunho, encerramento e troca de sessão, reserva, desativação e auditoria filtrada. A paginação foi verificada no HTTP real e na interface com fixtures Playwright.

O primeiro carregamento da foto pública retornou `200` e transferiu 22.904 bytes de corpo. O reload normal recebeu `304` e a imagem continuou decodificada. Uma solicitação condicional direta confirmou zero bytes de corpo. Após reserva ou desativação, o servidor respondeu `404` mesmo com o ETag anterior. Com autenticação da equipe, a foto retornou `Cache-Control: no-store`. A confirmação da CSP e do comportamento do cache abrange o ambiente local. A camada de produção Vercel/Render fica para validação na publicação aprovada.

Para reproduzir localmente, use um export isolado do head de OPS-01 com suas dependências e Prisma Client gerado, backend compilado e `embedded-postgres` 16 disponível no export. Gere o build do frontend em modo API e execute `node docs/repassa/evidence/ux-07/integration/journey.mjs <caminho-absoluto-do-backend>`. O roteiro inicia PostgreSQL e HTTP em portas locais, com credenciais efêmeras.

## Ordem de publicação e reversão

1. Após aprovação, aplicar a migração de versão e publicar o backend do PR #44.
2. Confirmar que o backend entrega `ManagedMaterial.version`, o PATCH institucional e os campos enriquecidos da auditoria. Publicar o frontend UX-07 em seguida.
3. Para reverter, restaurar primeiro a revisão anterior do frontend. Se for necessário reverter o backend, manter a coluna aditiva `materials.version`. A remoção da coluna exigiria uma migração separada após a reversão do código.
