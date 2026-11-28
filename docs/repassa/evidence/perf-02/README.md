# PERF-02 · Desempenho e segurança do frontend

**CONDITIONAL GO para aprovação do responsável.** Em Chromium móvel, abrir a grade passou de 11 para 5 pedidos de foto e abrir a estante explícita passou de 11 para 6. A Home fez metade dos commits React durante o percurso de rolagem. O Lighthouse móvel manteve 76 pontos e o LCP mediano subiu de 4,58 s para 4,73 s. A recomendação depende da revisão da PR e da confirmação dos cabeçalhos e do cache na borda Vercel antes da liberação. A decisão de proveniência das imagens de produção segue com o responsável pelo RC-06.

| Revisão | Commit |
| --- | --- |
| Base medida, obtida de `origin/main` no início | `1c650ffbf694a689c3d1a6bf46e8775b6b22574a` |
| Base da PR após integração por fast-forward da #42 | `db19fc74ba8eb81373cd5351b9dd3d7a1edaab08` |
| Código final medido | `22c4e8940a426fe2a6e24793d7bd4c65d33c38aa` |

A #42 entrou durante a medição e preservou os arquivos do build do frontend. O commit seguinte ao código final adiciona as evidências. A descrição da PR registra o SHA da entrega completa.

## Resultados de laboratório

Windows, Node 24.14.0, Vite 8.3.7, Playwright 1.65.1 e Chromium 159.0.8154.6. Build de produção em modo API, servido em loopback. A API sintética entrega 12 registros, 11 URLs distintas de PNG com `no-store` e um registro sem foto. Cinco imagens de 3024 × 4032 têm 178.179 bytes cada. As seis de 768 × 1024 têm 14.127 bytes cada. Os padrões em tons de cinza são gerados localmente. A ordem concentra as fotos grandes no início da lista. Os 10.433.414 bytes de JPEG observados pelo RC-06 são contexto histórico. A economia em produção depende do conteúdo, da ordem e do dispositivo.

As tabelas mostram medianas de três execuções. Colchetes indicam mínimo e máximo. As contagens de fotos, bytes, leituras e commits foram idênticas nas três repetições de cada cenário.

| Catálogo ao abrir | Antes | Depois | Diferença |
| --- | ---: | ---: | ---: |
| Grade móvel padrão, pedidos de foto | 11 | 5 | −6 |
| Grade móvel, corpo das respostas | 975.657 B | 890.895 B | −84.762 B (8,7%) |
| Estante móvel explícita, pedidos de foto | 11 | 6 | −5 |
| Estante móvel, corpo das respostas | 975.657 B | 740.970 B | −234.687 B (24,1%) |
| Estante móvel, `transferSize` do navegador | 978.957 B | 742.770 B | −236.187 B |
| Estante desktop, pedidos / corpo das respostas | 11 / 975.657 B | 11 / 975.657 B | 0 |

A grade antecipa as fotos em 320 px, mantendo espaço, texto e arte de capa. Ao saltar ao fim desta coleção o navegador completou os 11 downloads. Na estante, a largura do palco e a posição que o motor 3D já calcula liberam a frente e a lombada juntas, com margem de uma lombada. A primeira seta no celular levou o total de 6 a 7 fotos. As cópias usam a mesma URL. A estante tinha 46 elementos de imagem no DOM e o navegador agrupou os pedidos pela URL. Nenhum cache adicional guarda imagens privadas.

| Home, Lighthouse 12.8.2, perfil móvel simulado | Antes | Depois |
| --- | ---: | ---: |
| Performance | 76 [75–76] | 76 [76–76] |
| LCP | 4.583 ms [4.583–4.814] | 4.731 ms [4.731–4.732] |
| CLS | 0,0082 [0,0034–0,0082] | 0,0082 [0,0082–0,0083] |
| Total Blocking Time | 0 ms [0–51] | 0 ms [0–0] |
| Trabalho da thread principal, auditoria Lighthouse | 597 ms [573–2.434] | 743 ms [636–782] |

A pontuação de carregamento ficou estável e os tempos de thread principal variaram. O benefício da Home aparece na interação após carregar. Em 96 eventos de rolagem, a página usa as posições dos capítulos medidas no carregamento e atualizadas no redimensionamento. O teste percorre o documento nos dois sentidos, inclusive os quatro carimbos.

| Durante a interação | Antes | Depois |
| --- | ---: | ---: |
| Leituras de `getBoundingClientRect` dos capítulos, ambas as larguras | 384 | 0 |
| Commits da raiz React durante o percurso, ambas as larguras | 16 | 8 |
| Tempo acumulado de eventos CDP `FunctionCall`, desktop | 32,4 ms [30,9–43,6] | 29,8 ms [26,7–31,5] |
| Mesmo percurso móvel | 145,8 ms [139,9–153,6] | 123,9 ms [122,9–125,5] |
| Eventos de layout no trace, desktop / móvel | 0 / 8 | 0 / 8 |
| Maior duração Event Timing da primeira seta, desktop | 40 ms [24–40] | 24 ms [24–48] |
| Mesma interação móvel | 32 ms [32–368] | 32 ms [24–256] |
| rAF em 600 ms em repouso, e em 600 ms após desmontar a estante | 0 / 0 | 0 / 0 |

Os tempos de interação são amostras de teclado com limiar de 16 ms e resolução do navegador. O Lighthouse usa simulação móvel com RTT de 150 ms, 1.638,4 kb/s e CPU 4×. Os traces usam 1440 × 900 sem limitação e 390 × 844 com CPU 4×, 100 ms de latência e 400.000 B/s de download. Os dados de campo de LCP, CLS e INP, assim como o comportamento em aparelho físico, estão fora da evidência disponível.

| Todos os chunks emitidos | Antes, bruto / gzip | Depois, bruto / gzip |
| --- | ---: | ---: |
| JS, 33 arquivos | 492.184 / 162.687 B | 492.799 / 162.942 B |
| CSS, 10 arquivos | 77.833 / 24.001 B | 77.989 / 24.070 B |

Cada chunk foi comprimido individualmente. Esses totais incluem rotas carregadas sob demanda. O MP4 teve **zero pedidos antes da ativação**, inclusive ao rolar sobre o cartaz. O filme aprovado tem 22 s e a faixa pt-BR tem sete cues.

## Estante, memória e imagens

A estante usa elementos DOM, transformações CSS e rAF até convergir. O trace suplementar reproduz uma seta e a saída da estante durante o movimento. Uma animação já iniciada continua por uma fração de segundo fora da tela e então chega a zero callbacks em repouso. Trocar para a grade remove a estante. O efeito cancela o frame e o temporizador pendentes, desconecta o observador e remove seus listeners. O teste original exercita arrasto, toque, roda, teclado, retorno do detalhe e movimento reduzido.

O heap JS móvel observado na estante variou de 7,38 a 7,53 MB antes e de 7,38 a 7,68 MB depois. Esse intervalo e os contadores do DOM após GC não permitem concluir economia de memória nem estimar a memória de imagens decodificadas. O CDP enumerou AMD Radeon Graphics e Microsoft Basic Render Driver. Uso de VRAM por página e tempos da GPU não foram isolados. A implementação da estante não cria contextos WebGL nem texturas da aplicação.

**Proposta separada para miniaturas persistentes.** Gerar uma variante limitada na ingestão de um novo upload, depois de validar tipo detectado, bytes e pixels. Medir primeiro CPU e pico de memória em dados sintéticos sob o orçamento de 0,1 CPU e 512 MB. O armazenamento precisa associar a variante ao mesmo upload, preservar o original, tratar falha parcial e remover órfãos. A URL da variante deve passar pela autorização vigente a cada leitura, inclusive quando o material deixa de estar disponível. Registros antigos continuam com o original. Devin e o responsável precisam aprovar contrato, persistência, orçamento e qualquer plano de backfill.

O redimensionamento no cliente pode auxiliar a prévia, mas persistir uma versão entregue pelo cliente exige validação independente e preservar o original aumenta o upload. CSS, `sizes` e decodificação assíncrona sozinhos conservam os bytes da fonte única. As versões responsivas passam a reduzir bytes quando houver fontes distintas para `srcset`. Gerar uma miniatura em cada GET também disputa recursos com autenticação e reservas no Render. Esta PR aplica apenas o adiamento medido.

## Segurança e compatibilidade

O frontend envia `nosniff`, `X-Frame-Options: DENY`, `strict-origin-when-cross-origin` e CSP com scripts e formulários na própria origem, objetos incorporados, base HTML e ancestrais de frame desabilitados. A política permite os estilos dinâmicos usados por React/CSS 3D, o MP4, VTT e as prévias via blob. O fallback do filme continua como link de navegação externa.

O teste do build local passou primeiro em report-only e depois com a política aplicada. Em ambos, o navegador executou login sintético, prévia de upload, mudança de grade para estante, seta, reprodução com sete legendas e fallback após falha simulada do MP4. Foram registrados zero eventos de violação. O coletor do ensaio report-only ficou no loopback.

O compilador de rotas `@vercel/routing-utils@6.6.1` aceitou a configuração. O matcher cobriu `/`, `/catalogo`, um asset com hash e a legenda. Excluiu `/api`, `/api/v1/auth/refresh`, `/api/docs` e `/api/docs/`. A regra de cache imutável continuou exclusiva de `/assets/`, e o HTML segue com o padrão de revalidação da Vercel. As reescritas da API e Swagger conservam a ordem e os destinos. A validação do matcher é local. Cabeçalhos efetivamente recebidos pela borda exigem conferência pelo responsável em ambiente autorizado. [Configuração da Vercel](https://vercel.com/docs/project-configuration/vercel-json)

O 401 anônimo vem da tentativa de recuperar a sessão pelo cookie HttpOnly no carregamento do shell. Um indicador ausente no armazenamento JavaScript também pode ocorrer com um cookie válido. A recuperação serializada continua consultando o servidor. Upload, autorização de fotos privadas, MIME, limites, invalidação de credenciais após redefinição de senha e regras de disponibilidade conservam a implementação existente. O diff está restrito ao frontend.

## Verificação e reprodução

- `npm ci`, `npm run lint` (os dois projetos TypeScript), `npm run build` e `npm run test:ci` passaram. **44 testes unitários passaram**, zero falhas ou skips.
- `PLAYWRIGHT_CHANNEL=chromium npm run test:browser -- --reporter=line` passou nos projetos demo e API simulada. **113 testes passaram**, zero falhas ou skips. O novo teste acompanha fotos distantes até a decodificação na grade e na estante. A suíte inclui axe, teclado, movimento reduzido, estados de falha, autenticação e áreas privadas.
- Comparação RGBA de cinco pares de screenshots. Estante a 390 e 1440 px, grade a 390 px e Home a 1440 px foram idênticas. Na Home a 390 px, nove pixels diferiram em um nível de canal. [Capturas antes e depois](screenshots/)
- Os commits de implementação passaram por `node scripts/agent-guard.mjs staged`, `git diff --cached --check` e pelo hook de pre-commit. O mesmo guard e a verificação de whitespace são executados no commit de evidências.
- Os arquivos funcionais alterados são `src/components/Shelf3D.tsx`, `src/components/shelf.css`, `src/pages/Catalog.tsx`, `src/pages/collection.css`, `src/pages/CinematicHome.tsx`, `tests/browser/api.spec.mjs` e `vercel.json`. O restante da PR está neste diretório. A validação de backend e banco permanece a do RC anterior.
- Ferramentas efetivamente usadas incluem Git, rg, RTK para status, npm, Vite, TypeScript, Playwright/Chromium, CDP, axe, Lighthouse e o compilador de rotas Vercel. As skills aplicadas foram `repassa-context`, `repassa-implement`, `repassa-verification`, `repassa-motion`, `repassa-browser-qa`, `repassa-auth-security` e `repassa-review`.

Para reproduzir, use uma cópia descartável de cada revisão com a pasta de evidência disponível, execute da raiz e sirva uma revisão por vez. `serve.mjs` usa exclusivamente o build local e os endpoints sintéticos. Os programas sobrescrevem as amostras rotuladas na cópia de trabalho. Instale Lighthouse 12.8.2 em um prefixo temporário separado e aponte `PERF_LH_DIR` para a pasta do pacote. O Playwright usa o Chromium da versão travada no lockfile.

```powershell
npm ci
npm run build
node docs/repassa/evidence/perf-02/serve.mjs
```

Em outro terminal, escolha `before` para a base ou `after` para o código final. Execute em série para evitar competição entre os navegadores.

```powershell
$sample = 'after'
$lab = 'docs/repassa/evidence/perf-02'
node "$lab/lighthouse.mjs" "$lab/lh-$sample.json"
node "$lab/measure.mjs" $sample
node "$lab/shelf-trace.mjs" $sample
# No código final, com os cabeçalhos candidatos de vercel.json
node "$lab/headers.mjs" report-only
node "$lab/headers.mjs" enforce
```

Os pares `lh-before/after.json`, `before/after.json` e `shelf-before/after.json` guardam as amostras individuais. Os traces Chrome comprimidos são gravados no diretório temporário do sistema. As capturas usam exclusivamente a Home aprovada e o catálogo sintético.

**Rollback.** Antes do merge, encerrar a PR preserva a versão atual. Após integração, abrir uma PR de reversão do commit de squash ou do merge do PERF-02, conforme o método adotado. Se os commits individuais tiverem sido preservados, reverter primeiro `22c4e89` e depois `10e5054`. Rodar build, suítes e smoke de cabeçalhos novamente. O rollback exige apenas frontend e configuração estática. Merge e liberação ficam com o responsável.
