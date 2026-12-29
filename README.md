# Plataforma LEI: API

API da plataforma do [**Laboratório de Extensão Inovadora (LEI)**](https://lei.cin.ufpe.br), uma iniciativa do Centro de Informática (CIn) da UFPE coordenada pelos professores Kiev Gama e Cristiano Araújo.

O LEI liga o CIn a outros departamentos da UFPE, a organizações da sociedade civil (ONGs/OSCs) e ao setor público, transformando desafios reais em aprendizado aplicado. A motivação é a curricularização da extensão, exigida pelo MEC. O fluxo: um parceiro traz uma demanda, o laboratório a combina com uma disciplina da graduação e o projeto pode continuar como projeto de extensão.

Este repositório é o backend. O frontend fica em [plataforma-lei-web](https://github.com/CaioVBoas/plataforma-lei-web).

**Neste README:** [Como rodar](#como-rodar) · [Variáveis de ambiente](#variáveis-de-ambiente) · [Testes e qualidade](#testes-e-qualidade) · [Arquitetura](#arquitetura) · [Glossário](#glossário-do-domínio) · [Documentação da API](#documentação-da-api) · [Deploy](#deploy) · [Como contribuir](#como-contribuir)

## Como rodar

Pré-requisitos: Docker (com Docker Compose) e, para desenvolver, Node.js 22, a versão usada no CI e na imagem.

Nos dois modos, comece criando o seu `.env`:

```bash
cp .env.example .env
```

### Opção A: tudo no Docker

Bom para quem só precisa da API no ar, por exemplo para trabalhar no frontend.

```bash
docker compose up --build -d
```

Sobe o PostgreSQL e a API. As migrations são aplicadas a cada início do container. Para subir já com os dados de demonstração:

```bash
RUN_SEED=true docker compose up --build -d
```

### Opção B: API no host, banco no Docker

Bom para desenvolver a API, com recarga automática.

```bash
# 1. Subir apenas o PostgreSQL
docker compose up -d postgres

# 2. Instalar dependências e gerar o Prisma Client
npm install
npx prisma generate

# 3. Aplicar as migrations e o seed
npx prisma migrate deploy
npx prisma db seed

# 4. Iniciar a API em modo watch
npm run start:dev
```

### Conferir se funcionou

- API: `http://localhost:3000`
- Swagger: `http://localhost:3000/docs`
- Saúde: `http://localhost:3000/health` responde `200` com `database: "up"`, ou `503` com `database: "down"`

As opções A e B usam a mesma porta: antes de trocar de A para B, rode `docker compose stop api`. Se a porta 5432 já estiver ocupada, defina `POSTGRES_PORT` no `.env` e ajuste a porta em `DATABASE_URL`.

### Contas de demonstração (somente desenvolvimento)

O seed cria um semestre, uma disciplina, uma demanda publicada e três contas, todas com a senha `Senha123!`:

| Papel | E-mail |
| --- | --- |
| Docente | `paola.accioly@ufpe.br` |
| Organização | `renata.vasconcelos@exemplo.org.br` |
| Organização sem limite de turmas | `marcos.lima@exemplo.org.br` |

Para entrar, use o Swagger ou:

```bash
curl -X POST localhost:3000/auth/login -H 'content-type: application/json' -d '{"email":"paola.accioly@ufpe.br","password":"Senha123!"}'
```

A senha é pública, então o seed é bloqueado quando `APP_ENV=production`: o entrypoint ignora `RUN_SEED` com um aviso, e `npx prisma db seed` falha antes de gravar. Rodar o seed de novo não duplica dados.

> O semestre do seed é 2026.2, com prazo de vínculo em 20/11/2026, que já passou: adotar uma demanda (`POST /projects/adopt`) responde `422`. Para testar esse fluxo localmente, adie o prazo (rodar o seed de novo restaura a data original):
>
> ```bash
> docker compose exec postgres psql -U postgres -d plataforma_lei_db -c "UPDATE academic_calendars SET \"linkDeadline\" = now() + interval '30 days' WHERE semester = '2026.2'"
> ```
>
> Depois, como docente, adote com `{"demandId":1,"courseId":1}`.

### Catálogo de cadeiras

[`prisma/data/courseCatalog.json`](prisma/data/courseCatalog.json) traz as cadeiras dos PPCs de Ciência da Computação (CC), Engenharia da Computação (EC), Sistemas de Informação (SI) e Inteligência Artificial (IA), com ementa, conteúdo programático, carga horária e, para cada curso, período, tipo, requisitos e a página do PDF. Não tem professores nem bibliografia.

- A maioria das cadeiras não tem código nos PPCs: a identificação é a `key`, que não deve mudar depois de importada.
- Quando os cursos divergem na ementa, `syllabus` é nulo e cada texto fica em `syllabusVariants`. O conteúdo programático (`content` e `contentVariants`) segue a mesma regra.
- A importação grava as cadeiras em `catalog_courses` e o vocabulário de competências em `skills`, separada do seed, e pode rodar de novo sem duplicar. Ela não apaga cadeiras que saíram do arquivo.

```bash
npm run catalog:import                                        # no host
docker compose exec api node dist/prisma/importCourseCatalog.js   # no container, inclusive em produção
```

O catálogo dá contexto à [triagem](#triagem). Ainda não se liga às disciplinas (`Course`) nem aparece em endpoints.

## Variáveis de ambiente

O `.env.example` já traz valores que funcionam localmente. Nunca faça commit do `.env`.

| Variável | Para que serve | Obrigatória? | Padrão |
| --- | --- | --- | --- |
| `DATABASE_URL` | Conexão com o PostgreSQL (API, migrations e seed) | Sim. No Docker local, o compose a monta com as variáveis `POSTGRES_*` | nenhum |
| `JWT_SECRET` | Assina os tokens de login | Sim: vazia ou ausente, a API não sobe | nenhum no código; o compose local usa um valor de desenvolvimento |
| `FRONTEND_URL` | Origens aceitas no CORS, separadas por vírgula | Não | `http://localhost:5173`; no compose local, também `http://localhost:8080`; no de produção, `http://localhost` |
| `PORT` | Porta da API (no Docker local, a porta publicada no host) | Não | `3000` |
| `APP_ENV` | `production` bloqueia o seed e o `EXPOSE_DEMO_CODE` | Não | sem valor no código; `development` no compose local; `production` fixo no de produção |
| `RUN_SEED` | `true` roda o seed ao iniciar o container (só no Docker) | Não | `false` |
| `MAIL_ENABLED` | `true` envia e-mails por SMTP; senão, eles só aparecem no log | Em produção, sim: o código de cadastro e de senha só chega por e-mail | `false` |
| `SMTP_HOST` | Servidor SMTP | Com `MAIL_ENABLED=true` | nenhum |
| `SMTP_PORT` | Porta SMTP (`465` usa conexão segura) | Não | `587` |
| `SMTP_USER` / `SMTP_PASS` | Login no SMTP (`SMTP_PASS` é obrigatória se houver `SMTP_USER`) | Não | sem login |
| `MAIL_FROM` | Remetente dos e-mails | Com `MAIL_ENABLED=true` | `no-reply@localhost` no modo log |
| `EXPOSE_DEMO_CODE` | `true` devolve o código de verificação na resposta, para testar sem e-mail | Não. Ignorada com `APP_ENV=production` | `true` no `.env.example`; `false` no compose local |
| `AI_PROVIDER` | Provedor de IA: `gemini` ou `fake` (simulado, sem rede) | Não: vazia, a API sobe e a IA fica indisponível. `fake` é recusado com `APP_ENV=production` | vazia |
| `GEMINI_API_KEY` | Chave do Google AI Studio | Com `AI_PROVIDER=gemini` | nenhum |
| `AI_MODEL` | Modelo do provedor | Não. Prefira uma versão fixa: um apelido `-latest` troca de modelo sozinho | `gemini-3.5-flash-lite` |
| `AI_BASE_URL` | Endereço da API do provedor | Não | o oficial do Gemini (`.../v1beta`) |
| `AI_TIMEOUT_MS` | Prazo de cada tentativa, em milissegundos | Não | `30000` |
| `AI_PRICE_INPUT_PER_MTOK` / `AI_PRICE_OUTPUT_PER_MTOK` | Preço em dólares por milhão de tokens, para calcular o custo registrado | Não. Sem as duas, o custo fica nulo | sem valor |
| `POSTGRES_USER` | Usuário do container do banco | Não | `postgres` |
| `POSTGRES_PASSWORD` | Senha do container do banco | Só em produção | `postgres` no compose local |
| `POSTGRES_DB` | Nome do banco | Não | `plataforma_lei_db` |
| `POSTGRES_PORT` | Porta do banco no host (compose local) | Não | `5432` |

`API_IMAGE` e `API_PORT` só existem na VM: veja [docs/deploy.md](docs/deploy.md).

## Testes e qualidade

| Comando | O que faz |
| --- | --- |
| `npm test` | Testes unitários (Jest); não precisam de banco |
| `npm run test:watch` | Testes unitários em modo watch |
| `npm run test:cov` | Testes com relatório em `coverage/` |
| `npm run test:e2e` | Sobe o app e testa contra um PostgreSQL real, com as migrations aplicadas; precisa de `DATABASE_URL` e `JWT_SECRET`. Apaga no fim só o que criou |
| `npm run lint:check` | ESLint + Prettier, sem alterar arquivos (igual ao CI) |
| `npm run lint` | O mesmo, corrigindo o que for possível |
| `npm run build` | Compila para `dist/` |
| `npm run start:prod` | Executa o que foi compilado |

O [CI](.github/workflows/ci.yml) roda em PRs para `develop` e `main`, em pushes na `develop` e antes de cada deploy. Ele confere lint, testes unitários, build, migrations, e2e e a construção da imagem Docker.

### Mudando o banco

1. Edite `prisma/schema.prisma`.
2. Gere a migration com o banco no ar: `npx prisma migrate dev --name <descricao>`.
3. Atualize o Prisma Client: `npx prisma generate` (o `migrate dev` não faz isso).
4. Faça commit do schema e da pasta criada em `prisma/migrations/`.

**Nunca edite, renomeie ou apague uma migration já mergeada**: o CI barra. Para corrigir, crie uma nova. Não existe migration de "down" no Prisma.

O CI testa as migrations com [`scripts/ci-migrations.sh`](scripts/ci-migrations.sh). Para rodar localmente, faça commit das mudanças e suba o banco da opção B (se você mudou `POSTGRES_PORT`, ajuste a porta abaixo):

```bash
git fetch origin
export CI_PG_URL=postgresql://postgres:postgres@localhost:5432
export BASE_REF=$(git merge-base origin/develop HEAD)

bash scripts/ci-migrations.sh historico  # nenhuma migration antiga mudou
bash scripts/ci-migrations.sh zero       # tudo num banco vazio, schema sem diferenças e seed
bash scripts/ci-migrations.sh upgrade    # migrations novas sobre um banco com dados
```

O script usa bancos próprios (`cimig_zero` e `cimig_upgrade`) e não toca no seu banco de desenvolvimento.

## Arquitetura

- **NestJS 11 + TypeScript**: framework HTTP, organizado em módulos
- **Prisma 7 + PostgreSQL 16**: schema, migrations e acesso ao banco
- **Passport JWT + bcryptjs**: login por token Bearer (validade de 1 dia) e hash de senha
- **class-validator**: validação dos DTOs; campos desconhecidos são recusados
- **zod**: formato da resposta da IA; o mesmo schema gera o JSON Schema enviado ao provedor, valida a resposta e dá o tipo do resultado
- **Swagger**: documentação gerada a partir dos controllers
- **Jest, ESLint e Prettier**: testes e estilo

```text
prisma/          schema, migrations, seed e catálogo de cadeiras
scripts/         checagem de migrations do CI
src/
  main.ts        CORS, validação global e Swagger
  cli/           comandos para o time
  common/        o que os módulos compartilham: decorators, mappers, exceções, validações
  database/      PrismaService
  modules/       um diretório por módulo de negócio
test/            teste e2e
```

### Módulos

Papéis (`Role`): `PROFESSOR` (docente), `ORGANIZATION` (parceiro) e `STUDENT` (estudante).

| Módulo | Prefixo | Responsabilidade | Acesso |
| --- | --- | --- | --- |
| `auth` | `/auth` | Cadastro, login e recuperação de senha por código | Público; `/auth/me` exige login |
| `account` | `/account` | Dados, senha e exclusão da conta do docente | `PROFESSOR` |
| `calendar` | `/calendar` | Semestre atual e seus prazos | Qualquer papel, com login |
| `skills` | `/skills` | Catálogo de competências | Qualquer papel, com login |
| `disciplines` | `/disciplines` | Turmas do docente e co-docentes | `PROFESSOR` |
| `demands` | `/demands` | Cardápio, aviso de liberação e perguntas | `PROFESSOR` |
| `demands` | `/org-portal/demands` | Rascunho, envio e respostas da organização | `ORGANIZATION` |
| `projects` | `/projects` | Adoção e desistência da demanda, plano SIGAA, equipes e etapas | `PROFESSOR` |
| `organizations` | `/organizations` | Catálogo de parceiros; o contato só aparece para quem tem projeto com a organização | `PROFESSOR` |
| `orgProfile` | `/org-portal` | Conta (`/account`), limite de turmas e perfil (`/profile`) da organização | `ORGANIZATION` |
| `org-portal` | `/org-portal/projects` | Acompanhamento dos projetos pela organização | `ORGANIZATION` |
| `ai` | nenhum | Chamada ao provedor de IA e registro de cada tentativa | Só outros módulos |
| `triage` | nenhum | Avalia com IA as demandas enviadas, em segundo plano | Só outros módulos |
| `matchmaking` | nenhum | Compara com IA demandas e turmas, em segundo plano, e indica demandas | Só outros módulos |
| `technicalText` | nenhum | Escreve com IA, em segundo plano, a versão técnica de uma resposta da organização | Só outros módulos |

`GET /` e `GET /health` são públicos e ficam em `src/app.controller.ts`. O acesso é controlado por `JwtAuthGuard` e `RolesGuard`, com `@Roles(...)` no controller. Regra de negócio violada em `projects` responde `422` (`BusinessRuleException`).

O código de verificação ainda não é enviado por e-mail: ele volta na resposta, no campo `demoCode`.

### Inteligência artificial

Os módulos chamam `AiService.run` com o tipo da decisão, a versão e o texto do prompt, a entrada e um schema zod. O serviço valida a resposta, repete até três vezes em falha passageira ou resposta inválida e devolve `{ ok: true, data }` ou `{ ok: false, reason }`. Nenhum outro módulo conhece o provedor.

- Cada tentativa vira uma linha em `ai_runs`, inclusive as que falham. Se a linha não puder ser gravada, o resultado é descartado (`REGISTRO_FALHOU`).
- `input` é gravado e enviado ao provedor: nunca inclua nome, e-mail ou telefone de contato. O texto da organização vai em `input`, nunca em `system`.
- Mude `prompt.version` sempre que mudar o texto do prompt. O texto não é gravado, só a versão.
- O Gemini ignora parte do JSON Schema, como `minLength` e `maxLength`. Quem garante essas regras é a validação na API.
- **No plano gratuito do Gemini, use só demandas fictícias**: o Google pode usar os textos para melhorar os produtos dele.

Para ver o que a IA respondeu sobre uma demanda (não há rota para isso):

```bash
npm run ai:runs -- 12                                    # na sua máquina
docker compose exec api node dist/src/cli/aiRuns.js 12   # no container
```

### Triagem

O envio grava a demanda em `EM_TRIAGEM`, cria uma linha em `triage_jobs` e responde na hora. `TriageQueue` pega uma demanda por vez, `TriageService` decide entre publicar, perguntar e barrar, e `triageOutcome.ts` grava o resultado.

Antes de ligar a IA, rode `npm run catalog:import`: sem o catálogo de cadeiras, nada sai da análise.

1. **Busca:** a IA lê a lista das cadeiras do catálogo, escolhe até 12 e aponta trechos que identificam pessoas.
2. **Decisão:** a IA lê a ementa e o conteúdo completos dessas cadeiras e decide.
3. **Conferência, sem IA:** cadeira fora das candidatas ou com trecho que não é dela é descartada. A altura vem do período das cadeiras que sobraram, por uma regra provisória em `levelOfDemand`. Sem cadeira ou sem competência, a demanda não é publicada. Pedido que a IA considera grande demais vira pergunta, mesmo que ela queira publicar.

- As competências saem de [`skillVocabulary.ts`](src/modules/skills/skillVocabulary.ts), porque demanda e turma combinam pelo nome. `npm run catalog:import` grava a lista em `skills`.
- CPF, telefone e e-mail saem do texto antes da primeira chamada. Nome, endereço e doença de alguém só saem antes da segunda, porque a busca precisa deles para encontrá-los. Achados, saem também do que já estava em `ai_runs`; se nenhuma busca da demanda deu certo, continuam lá.
- `PERSONAL_DATA_POLICY`, em `triage.service.ts`, diz se um texto que identifica alguém volta para a organização ou só é sinalizado.
- Mude `TRIAGE_PROMPT_VERSION` a cada alteração nos prompts ou nos schemas e meça com `npm run ai:eval` ([como usar](test/ai/README.md)).

**Quando dá errado**, a demanda segue em análise e nunca é barrada:

| O que houve | O que a fila faz |
| --- | --- |
| Cota esgotada ou provedor fora do ar | Tenta de novo sem limite, com espera de 1 minuto que dobra até 1 hora. Cota esgotada pausa a fila toda |
| Três respostas que não dá para usar | Para e registra erro no log. A organização não consegue reenviar: destrave com `triage:queue` |
| Sem `AI_PROVIDER`, com `APP_ENV=production` | Não toca nas demandas e registra um erro no log. Anda quando a API reiniciar com a IA configurada |
| Sem `AI_PROVIDER`, fora de produção | Publica sem competências, com aviso no log |
| A API caiu no meio | Outro processo, ou ela mesma ao voltar, retoma em até 2 minutos |
| Retirada, reenviada ou apagada durante a análise | Descarta o resultado antigo |

```bash
npm run triage:queue                                         # demandas paradas
npm run triage:queue -- 12                                   # devolve a 12 à fila
docker compose exec api node dist/src/cli/triageQueue.js 12  # no container
```

Com `AI_PROVIDER=fake`, as respostas simuladas não passam na conferência e as demandas param na fila. Para desenvolver sem chave, deixe a variável vazia.

### Match

`MatchService.match` recebe uma demanda e as turmas de um docente e devolve, por turma, `strength` (`strong`, `good` ou `weak`) e `reason`, uma frase de até 160 caracteres. Ele só avalia: não lê nem grava demanda ou turma. Quem lê e grava é `MatchQueue`, com uma chamada por demanda e docente, das turmas do semestre atual:

- Publicar uma demanda põe na fila todos os docentes com turma. Criar uma turma, ou mudar nome, nível ou competências, apaga o match dela e põe na fila o cardápio inteiro.
- O resultado fica em `demand_matches`. Só é gravado se a demanda segue publicada e a turma não mudou desde o pedido.
- `GET /demands/menu` e `GET /demands/:id` devolvem em `match` a melhor turma do docente. O cardápio vem na ordem forte, bom, sem cálculo e fraco; no empate, a publicação mais recente. Nenhuma rota chama a IA.
- À IA vão título, frase, competências e "O que acontece hoje" sem as pessoas que a triagem encontrou (`anonymousDescription`). O nome da organização e o do ponto focal são trocados por `[organização]`.
- Demanda sem competências não entra: não passou pela triagem.

**Indicação automática.** Match `strong` cria uma indicação com `invitation.automatic: true`, uma vez por demanda e docente, e nunca onde já há indicação do L.E.I. Cada docente vê no máximo três, das demandas mais recentes. Ela some enquanto o match não for forte, a demanda sair do cardápio ou o docente a levar para a turma. Os valores estão em [`automaticInvitations.ts`](src/modules/matchmaking/automaticInvitations.ts). Ainda não há e-mail de aviso.

**Quando dá errado**, ninguém vê erro: sem `match`, o site usa a contagem de competências. Cota e provedor fora do ar tentam de novo como na triagem. Depois de três respostas sem uso, o pedido é descartado com erro no log. Sem `AI_PROVIDER`, nada entra na fila.

**Para recalcular** o cardápio inteiro, depois de ligar a IA ou de mudar o prompt:

```bash
npm run match:recalculate                                  # na sua máquina
docker compose exec api node dist/src/cli/recalculateMatches.js  # no container
```

É uma chamada à IA por demanda do cardápio e docente com turma. Confira a cota antes.

Como o match funciona por dentro:

- A ementa vem do catálogo, pela cadeira com o mesmo nome da turma, sem diferença de acento nem caixa. Quando o texto muda de um curso para outro, só entram os trechos comuns a todos. Sem cadeira ou sem trecho comum, valem as competências e a descrição da turma, e o motivo não pode falar em ementa.
- A IA copia o assunto em que se baseou, e a API confere se ele está na ementa ou nas competências daquela turma e no motivo. Turma que não passa fica sem match.
- O nível não vai à IA: turma abaixo do nível pedido é sempre `weak`.
- Falha da IA volta em `failure`, com `matches` vazio.
- Mude `MATCH_PROMPT_VERSION` a cada alteração no prompt ou na conferência e meça com `npm run ai:eval:match` ([como usar](test/ai/README.md)).

### Versão técnica

`TechnicalTextService.translate` recebe a pergunta do docente e a resposta da organização e devolve a resposta em linguagem técnica, ou `null` quando não há o que traduzir. Responder põe a pergunta na fila de `TechnicalTextQueue`, que grava a versão em `technicalText`.

- `replies[].technicalText` só sai nas rotas do docente. O original vem sempre.
- Responder de novo apaga a versão anterior na mesma transação.
- Falha da IA segue as regras do match. Sem `AI_PROVIDER`, nada entra na fila, e respostas dadas nesse período ficam só com o original.
- Cada termo técnico aponta o trecho da resposta que ele traduz. Número, nome próprio ou termo sem origem na resposta faz a versão ser recusada. A conferência não percebe um sentido trocado: por isso o original aparece sempre, e primeiro.
- CPF, telefone e e-mail saem antes da chamada. As pessoas citadas só são conhecidas depois dela: o serviço as tira do que ficou em `ai_runs`.

## Glossário do domínio

| Termo | Significado | No código |
| --- | --- | --- |
| **Organização / Parceiro** | Quem traz a demanda: ONG, órgão público, unidade da UFPE, empresa ou outro | `Partner` |
| **Limite de turmas** | Com quantas turmas a organização quer trabalhar ao mesmo tempo (1 a 50). Obrigatório no cadastro (`classLimit`); quem se cadastrou antes define uma única vez em `POST /org-portal/account/class-limit`. Depois não muda. Por enquanto só é guardado: a API ainda não o aplica | `Partner.classLimit` |
| **Demanda** | Problema real descrito pela organização. Pode ser rascunho, estar em triagem, ter ajuste pedido ou estar publicada. A organização responde quatro perguntas (o que acontece, quem sofre, o que ajudaria, o que oferece). O envio e a resposta exigem consentimento, gravado com data e versão do texto. O envio passa pela [triagem](#triagem), que escreve título, frase, competências, altura, recorte, riscos e limites. Ela faz no máximo duas perguntas. Demanda devolvida com pergunta é respondida em `POST /org-portal/demands/:id/triage-answer`; pergunta e resposta saem em `clarifications`, para a organização e para o docente | `Demand`, `EtapaSubmissao` |
| **Cardápio** | Demandas publicadas sem projeto em aberto | `GET /demands/menu` |
| **Match Maker** | Sugere demandas para uma turma, comparando competências e nível. A tela e a contagem ficam em `src/domain/matching.ts`, no plataforma-lei-web; a API manda o [match](#match) calculado com IA | (frontend) |
| **Avise-me** | O docente marca uma demanda que está em projeto de outra disciplina e pode desmarcar a qualquer momento. Ainda não há envio de aviso quando ela volta ao cardápio | `POST /demands/:id/watch` |
| **Projeto** | Demanda publicada que o docente levou para uma disciplina. Uma demanda pode gerar vários projetos ao longo do tempo, mas só um em aberto por vez; se dois docentes tentarem ao mesmo tempo, o segundo recebe `422`. Desistir antes do SIGAA ou encerrar o projeto devolve a demanda ao cardápio. A disciplina não tem limite de projetos | `Project` |
| **Etapas** | Marcos do projeto, concluídos em ordem, com prazos calculados do calendário | [`projects.steps.ts`](src/modules/projects/projects.steps.ts) |
| **Plano SIGAA** | Texto da proposta de extensão, pré-preenchido na adoção. Trava quando a etapa do SIGAA é concluída | `ProposalSection`, [`projects.rules.ts`](src/modules/projects/projects.rules.ts) |
| **Co-docente** | Docente já cadastrado que divide a disciplina e seus projetos. Só o responsável pode excluir a disciplina | `CourseProfessor` |

O banco usa enums em português (`DOCENTE`) e a API expõe os papéis em inglês (`PROFESSOR`); a tradução fica em `src/common/mappers/`.

## Documentação da API

O Swagger lista todas as rotas em `http://localhost:3000/docs` (atrás do Nginx, em `/api/docs`). Para testar uma rota protegida, faça `POST /auth/login`, copie o `accessToken` e cole em **Authorize**.

## Deploy

Um push na `main` roda o CI, publica a imagem no GHCR e, se `DEPLOY_ENABLED` for `true`, atualiza a API na VM do CIn. O deploy faz backup do banco antes das migrations e volta sozinho para a versão anterior se a nova não ficar saudável. O banco roda em uma stack separada, que o CD nunca recria.

O passo a passo está em [docs/deploy.md](docs/deploy.md). Se você chegou aqui por uma mensagem do deploy:

- **Migration que falhou**: [como reparar](docs/deploy.md#migration-que-falhou). Não reinicie a API antes disso.
- **Restaurar o dump do deploy**: [como restaurar](docs/deploy.md#restaurar-um-dump).

## Como contribuir

1. Crie uma branch por issue a partir da `develop`, com o código do Jira no nome (ex.: `PLEI-42`).
2. Faça commits no padrão `tipo(escopo): descrição (PLEI-XX)`. Exemplo: `feat(demands): filtrar por nível (PLEI-42)`. Tipos usados: `feat`, `fix`, `chore`, `refactor`, `docs`, `ci`.
3. Antes de enviar, rode `npm run lint:check`, `npm test` e `npm run build`.
4. Abra o PR para a `develop`. A `main` é a versão que vai para produção.
