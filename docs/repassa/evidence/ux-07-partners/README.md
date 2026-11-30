# UX-07 · Perfil institucional e parceiros na Home

O formulário de cadastro aceita um logo ou foto opcional com prévia. Na área administrativa, o perfil da instituição permite alterar nome oficial, nome curto, endereço público, instruções de retirada e imagem. O servidor limita a edição à função ADMIN, registra a alteração na auditoria e exige o timestamp apresentado inicialmente para evitar sobrepor alterações concorrentes.

A seção “Quem são nossos parceiros?” usa as instituições aprovadas e ativas retornadas pela API. O logo aparece acima do nome curto quando informado. Endereço e instruções ficam nos fluxos de retirada. Uma instituição aparece sem controles de navegação. Com várias, o carrossel recebe toque, setas e teclado. Instituições sem imagem usam as iniciais.

## Evidência

- [Cadastro com prévia em 390 px](cadastro-390.jpg)
- [Edição administrativa em 1440 px](edicao-1440.jpg)
- [Home antes em 390 px](../ux-07/after-home-390.jpg)
- [Home depois em 390 px](home-390.jpg) e [1440 px](home-1440.jpg)
- [Integração com a API e PostgreSQL 16.16](integration.json)

As capturas usam uma instituição fictícia e imagens de teste já presentes no repositório. O backend e frontend foram verificados juntos em loopback, sem alterações em produção. A jornada real cobre cadastro com imagem privada, troca de nome e logo por ADMIN, acesso negado para STAFF, publicação após aprovação e retirada do logo público. Os testes Playwright cobrem o conflito de edição, o reaproveitamento do upload no retry, a revisão dos dados atuais, o teclado, o toque e a preferência por movimento reduzido.

Passaram 50 testes unitários, 132 testes Playwright, a checagem de tipos, o build em modo API e o agent-guard.

Para reproduzir, gere o build API do frontend e execute `node docs/repassa/evidence/ux-07-partners/journey.mjs <diretório-absoluto-do-backend-OPS-02>`. O backend precisa estar compilado e ter Prisma Client gerado. O roteiro usa o laboratório descartável do UX-07, com Chromium e PostgreSQL locais.

## Publicação

Aplicar a migração `20261129195000_institution_profile` e publicar o backend do OPS-02 antes do frontend. Registros preexistentes mantêm o nome oficial e usam iniciais até que a administração envie uma imagem. Em uma reversão, restaurar o frontend primeiro e manter as colunas aditivas durante o rollback do backend.
