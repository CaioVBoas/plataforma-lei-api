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

O seed cria o calendário, uma turma com datas próprias, quatro demandas publicadas (uma livre, uma com proposta esperando resposta, uma em negociação e uma com projeto registrado) e três contas, todas com a senha `Senha123!`:

| Papel                            | E-mail                              |
| -------------------------------- | ----------------------------------- |
| Docente                          | `paola.accioly@ufpe.br`             |
| Organização                      | `renata.vasconcelos@exemplo.org.br` |
| Organização sem limite de turmas | `marcos.lima@exemplo.org.br`        |

Para entrar, use o Swagger ou:

```bash
curl -X POST localhost:3000/auth/login -H 'content-type: application/json' -d '{"email":"paola.accioly@ufpe.br","password":"Senha123!"}'
```

A senha é pública, então o seed é bloqueado quando `APP_ENV=production`: o entrypoint ignora `RUN_SEED` com um aviso, e `npx prisma db seed` falha antes de gravar. Rodar o seed de novo não duplica dados.

> As datas da turma de demonstração são contadas de hoje ou do início do semestre, o que vier depois. Para testar a proposta, como docente, proponha com `{"demandId":1,"courseId":1}` e, como organização, aceite em `POST /org-portal/proposals/:id/accept`.
>
> A docente só ganha as cadeiras aprovadas, necessárias para cadastrar turma nova, se o [catálogo](#catálogo-de-cadeiras) já estiver importado. Importe-o e rode o seed de novo.

### Catálogo de cadeiras

[`prisma/data/courseCatalog.json`](prisma/data/courseCatalog.json) traz as cadeiras dos PPCs de Ciência da Computação (CC), Engenharia da Computação (EC), Sistemas de Informação (SI) e Inteligência Artificial (IA), com ementa, conteúdo programático, carga horária e, para cada curso, período, tipo, requisitos e a página do PDF. Não tem professores nem bibliografia.

- A maioria das cadeiras não tem código nos PPCs: a identificação é a `key`, que não deve mudar depois de importada.
- Quando os cursos divergem na ementa, `syllabus` é nulo e cada texto fica em `syllabusVariants`. O conteúdo programático (`content` e `contentVariants`) segue a mesma regra.
- A importação grava as cadeiras em `catalog_courses` e o vocabulário de competências em `skills`, separada do seed, e pode rodar de novo sem duplicar. Ela não apaga cadeiras que saíram do arquivo.

```bash
npm run catalog:import                                        # no host
docker compose exec api node dist/prisma/importCourseCatalog.js   # no container, inclusive em produção
```

O catálogo dá contexto à [triagem](#triagem). `GET /course-catalog/options` lista as cadeiras para o cadastro do docente. A [turma](#turmas) é criada a partir de uma cadeira aprovada para ele.

## Calendário acadêmico

Os semestres e prazos ficam em [`prisma/data/academicCalendars.json`](prisma/data/academicCalendars.json). Cada item tem `semester` (como `2027.1`), `current` e as datas `AAAA-MM-DD`, nesta ordem: `startsAt`, `linkDeadline`, `midtermAt`, `finalAt`, `endsAt`. Só `startsAt` é obrigatória: as outras quatro vêm todas ou nenhuma, e sem elas cada turma define as suas (`GET /calendar/current` as devolve como `null`). Exatamente um item leva `"current": true`.

Depois de mudar o arquivo:

```bash
npm run calendar:import                                                              # fora do Docker
docker compose exec api node dist/src/modules/calendar/importCalendar.cli.js          # na imagem
```

A importação atualiza cada semestre pelo nome, sem duplicar, e deixa só o marcado como vigente. Um erro no arquivo diz o semestre e a data, e nada é gravado. Semestre que saiu do arquivo continua no banco. Mudar datas não altera as etapas de projetos que já existem. Na imagem, o arquivo vai junto do build: para mudar uma data em produção, gere a imagem de novo. O seed de demonstração usa o mesmo arquivo.

## Turmas

`POST /disciplines` recebe `courseKey` (uma cadeira aprovada para o docente), `students` e `dates` (`linkDeadline`, `midtermAt`, `finalAt` e `endsAt`, em `AAAA-MM-DD`). Nome e código vêm do catálogo, a altura vem do período mais cedo da cadeira (até o 3º, `intro`; até o 6º, `intermediate`; depois, `advanced`; sem período, `intermediate`), a equipe tem até 5 pessoas e as competências começam vazias. Cada docente tem uma turma por cadeira em cada semestre.

- As datas ficam entre o início do semestre e um ano depois dele, nessa ordem. O prazo do SIGAA não pode ser anterior a hoje quando é definido ou mudado.
- O que vale para a turma é a data dela e, sem ela, a do calendário ([`courseDates.ts`](src/modules/calendar/courseDates.ts)). Faltando alguma, propor e aceitar respondem `422`.
- Mudar as datas da turma não altera as etapas de projetos já aceitos.
- Turmas anteriores a este cadastro não têm cadeira: seguem com as datas do calendário, e nome e código continuam editáveis.

## Aceite dos termos

O cadastro de docente e de organização, inclusive o pedido de código, exige `acceptedTermsVersion` igual à versão que `GET /terms` devolve. Sem o campo, `400` com `code: "TERMS_NOT_ACCEPTED"`; com outra versão, `409` com `code: "TERMS_OUTDATED"`. O aceite é gravado com data junto da conta e some com ela. Contas anteriores não são cobradas. A versão vigente está em [`terms.ts`](src/modules/terms/terms.ts), ainda provisória.

## Variáveis de ambiente

O `.env.example` já traz valores que funcionam localmente. Nunca faça commit do `.env`.

| Variável                                               | Para que serve                                                                                                                             | Obrigatória?                                                                                | Padrão                                                                                                        |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                         | Conexão com o PostgreSQL (API, migrations e seed)                                                                                          | Sim. No Docker local, o compose a monta com as variáveis `POSTGRES_*`                       | nenhum                                                                                                        |
| `JWT_SECRET`                                           | Assina os tokens de login                                                                                                                  | Sim: vazia ou ausente, a API não sobe                                                       | nenhum no código; o compose local usa um valor de desenvolvimento                                             |
| `FRONTEND_URL`                                         | Origens aceitas no CORS, separadas por vírgula. A primeira é o endereço do site nos links dos e-mails                                      | Não                                                                                         | `http://localhost:5173`; no compose local, também `http://localhost:8080`; no de produção, `http://localhost` |
| `PORT`                                                 | Porta da API (no Docker local, a porta publicada no host)                                                                                  | Não                                                                                         | `3000`                                                                                                        |
| `APP_ENV`                                              | `production` bloqueia o seed e o `EXPOSE_DEMO_CODE`. Sem IA, só `development` e `test` publicam sem triagem: ausente ou outro valor espera | Não                                                                                         | sem valor no código; `development` no compose local; `production` fixo no de produção                         |
| `RUN_SEED`                                             | `true` roda o seed ao iniciar o container (só no Docker)                                                                                   | Não                                                                                         | `false`                                                                                                       |
| `MAIL_ENABLED`                                         | `true` envia e-mails por SMTP. Senão, os códigos só aparecem no log e os [e-mails de aviso](#e-mails-de-aviso) não entram na fila          | Em produção, sim: o código de cadastro e de senha só chega por e-mail                       | `false`                                                                                                       |
| `SMTP_HOST`                                            | Servidor SMTP                                                                                                                              | Com `MAIL_ENABLED=true`                                                                     | nenhum                                                                                                        |
| `SMTP_PORT`                                            | Porta SMTP (`465` usa conexão segura)                                                                                                      | Não                                                                                         | `587`                                                                                                         |
| `SMTP_USER` / `SMTP_PASS`                              | Login no SMTP (`SMTP_PASS` é obrigatória se houver `SMTP_USER`)                                                                            | Não                                                                                         | sem login                                                                                                     |
| `MAIL_FROM`                                            | Remetente dos e-mails                                                                                                                      | Com `MAIL_ENABLED=true`                                                                     | `no-reply@localhost` no modo log                                                                              |
| `EXPOSE_DEMO_CODE`                                     | `true` devolve o código de verificação na resposta, para testar sem e-mail                                                                 | Não. Ignorada com `APP_ENV=production`                                                      | `true` no `.env.example`; `false` no compose local                                                            |
| `AI_PROVIDER`                                          | Provedor de IA: `gemini` ou `fake` (simulado, sem rede)                                                                                    | Não: vazia, a API sobe e a IA fica indisponível. `fake` é recusado com `APP_ENV=production` | vazia                                                                                                         |
| `GEMINI_API_KEY`                                       | Chave do Google AI Studio                                                                                                                  | Com `AI_PROVIDER=gemini`                                                                    | nenhum                                                                                                        |
| `AI_MODEL`                                             | Modelo do provedor                                                                                                                         | Não. Prefira uma versão fixa: um apelido `-latest` troca de modelo sozinho                  | `gemini-3.5-flash-lite`                                                                                       |
| `AI_BASE_URL`                                          | Endereço da API do provedor                                                                                                                | Não                                                                                         | o oficial do Gemini (`.../v1beta`)                                                                            |
| `AI_TIMEOUT_MS`                                        | Prazo de cada tentativa, em milissegundos                                                                                                  | Não                                                                                         | `30000`                                                                                                       |
| `AI_PRICE_INPUT_PER_MTOK` / `AI_PRICE_OUTPUT_PER_MTOK` | Preço em dólares por milhão de tokens, para calcular o custo registrado                                                                    | Não. Sem as duas, o custo fica nulo                                                         | sem valor                                                                                                     |
| `AUTOMATIC_INVITATION_MIN_STRENGTH`                    | Match mínimo da [indicação automática](#match): `strong` ou `good` (inclui o bom)                                                          | Não. Com outro valor, a API não sobe                                                        | `strong`                                                                                                      |
| `POSTGRES_USER`                                        | Usuário do container do banco                                                                                                              | Não                                                                                         | `postgres`                                                                                                    |
| `POSTGRES_PASSWORD`                                    | Senha do container do banco                                                                                                                | Só em produção                                                                              | `postgres` no compose local                                                                                   |
| `POSTGRES_DB`                                          | Nome do banco                                                                                                                              | Não                                                                                         | `plataforma_lei_db`                                                                                           |
| `POSTGRES_PORT`                                        | Porta do banco no host (compose local)                                                                                                     | Não                                                                                         | `5432`                                                                                                        |

`API_IMAGE` e `API_PORT` só existem na VM: veja [docs/deploy.md](docs/deploy.md).

## Testes e qualidade

| Comando              | O que faz                                                                                                                                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm test`           | Testes unitários (Jest); não precisam de banco                                                                                                   |
| `npm run test:watch` | Testes unitários em modo watch                                                                                                                   |
| `npm run test:cov`   | Testes com relatório em `coverage/`                                                                                                              |
| `npm run test:e2e`   | Sobe o app e testa contra um PostgreSQL real, com as migrations aplicadas; precisa de `DATABASE_URL` e `JWT_SECRET`. Apaga no fim só o que criou |
| `npm run lint:check` | ESLint + Prettier, sem alterar arquivos (igual ao CI)                                                                                            |
| `npm run lint`       | O mesmo, corrigindo o que for possível                                                                                                           |
| `npm run build`      | Compila para `dist/`                                                                                                                             |
| `npm run start:prod` | Executa o que foi compilado                                                                                                                      |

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
prisma/          schema, migrations, seed, catálogo de cadeiras e calendário acadêmico (data/)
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

| Módulo          | Prefixo                                         | Responsabilidade                                                                                  | Acesso                          |
| --------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------- |
| `auth`          | `/auth`                                         | Cadastro, login e recuperação de senha por código                                                 | Público; `/auth/me` exige login |
| `terms`         | `/terms`                                        | Versão vigente dos termos de uso e da política de privacidade                                     | Público                         |
| `account`       | `/account`                                      | Dados, cadeiras, senha e exclusão da conta do docente; situação do cadastro                       | `PROFESSOR` (ver abaixo)        |
| `courseCatalog` | `/course-catalog`                               | Cadeiras do catálogo para o docente escolher no cadastro                                          | Público                         |
| `calendar`      | `/calendar`                                     | Semestre atual e seus prazos                                                                      | Qualquer papel, com login       |
| `skills`        | `/skills`                                       | Catálogo de competências                                                                          | Qualquer papel, com login       |
| `disciplines`   | `/disciplines`                                  | Turmas do docente e co-docentes                                                                   | `PROFESSOR`                     |
| `demands`       | `/demands`                                      | Cardápio, aviso de liberação e perguntas                                                          | `PROFESSOR`                     |
| `demands`       | `/org-portal/demands`                           | Rascunho, envio e respostas da organização                                                        | `ORGANIZATION`                  |
| `projects`      | `/projects`                                     | Proposta e desistência do docente, plano SIGAA, equipes e etapas                                  | `PROFESSOR`                     |
| `organizations` | `/organizations`                                | Catálogo de parceiros; o contato só aparece para o docente que teve uma turma aceita              | `PROFESSOR`                     |
| `orgProfile`    | `/org-portal`                                   | Conta (`/account`), limite de turmas e perfil (`/profile`) da organização                         | `ORGANIZATION`                  |
| `panel`         | `/projects/:id/panel`                           | Painel da proposta: escopo, entregáveis, datas, histórico e pedidos de ajuste resolvidos          | `PROFESSOR`                     |
| `panel`         | `/org-portal/projects/:id/panel`                | O mesmo painel, e a criação de pedidos de ajuste                                                  | `ORGANIZATION`                  |
| `org-portal`    | `/org-portal/projects`, `/org-portal/proposals` | Aceite, recusa e desistência da organização; acompanhamento dos projetos e confirmação da entrega | `ORGANIZATION`                  |
| `ai`            | nenhum                                          | Chamada ao provedor de IA e registro de cada tentativa                                            | Só outros módulos               |
| `triage`        | nenhum                                          | Avalia com IA as demandas enviadas, em segundo plano                                              | Só outros módulos               |
| `matchmaking`   | nenhum                                          | Compara com IA demandas e turmas, em segundo plano, e indica demandas                             | Só outros módulos               |
| `technicalText` | nenhum                                          | Escreve com IA, em segundo plano, a versão técnica de uma resposta da organização                 | Só outros módulos               |
| `notices`       | sem rota                                        | Fila e envio dos [e-mails de aviso](#e-mails-de-aviso)                                            | Interno                         |

`GET /` e `GET /health` são públicos e ficam em `src/app.controller.ts`. O acesso é controlado por `JwtAuthGuard` e `RolesGuard`, com `@Roles(...)` no controller. Regra de negócio violada em `projects` responde `422` (`BusinessRuleException`), assim como enviar demanda sem o limite de turmas.

O código de verificação (cadastro de docente e organização, e recuperação de senha) é enviado por e-mail. Para testar sem e-mail, `EXPOSE_DEMO_CODE=true` também o devolve na resposta, no campo `demoCode`; com `APP_ENV=production`, isso é ignorado.

### Cadastro do docente

O docente escolhe no cadastro as cadeiras que ensina (`courseKeys`, de 1 a 40, sem repetição), tiradas de `GET /course-catalog/options`. A conta nasce `EM_ANALISE` (`Professor.signupStatus`), e cada cadeira tem a sua situação (`ProfessorCatalogCourse.status`). Quem cuida do curso valida cada cadeira; a primeira aprovada libera a conta, e as outras entram conforme forem aprovadas.

A aprovação ainda não tem rota nesta API. Quem fizer essa rota precisa, numa transação só: travar a linha do docente com `FOR UPDATE`, como faz `PUT /account/me/courses`; mudar a situação da cadeira; e só aprovar a conta se a cadeira foi mesmo atualizada, porque o docente pode ter tirado a cadeira nesse meio tempo.

Docente que não está `APROVADO` recebe `403` com "Seu cadastro ainda não foi validado." em toda rota `@Roles(Role.PROFESSOR)`. A trava fica no `RolesGuard`, e a situação é lida do banco a cada pedido. Três rotas da conta são liberadas com `@AllowPendingProfessor()`: `GET /account/me`, `POST /account/me/password` e `POST /account/me/delete`. `PATCH /account/me` e `PUT /account/me/courses` também valem para quem está em análise ou recusado. Recusado ou em análise que troca as cadeiras volta para `EM_ANALISE`.

### Exclusão de conta

Tudo roda em uma transação, e o token antigo deixa de valer na hora.

- **Docente:** foto, telefone, e-mail, senha e nome são apagados. Turmas com co-docente, propostas, projetos e perguntas respondidas ficam, assinados como "Docente que saiu da plataforma". Na turma que fica sem ninguém, a proposta enviada ou em negociação vira `withdrawn` sem motivo, e somem as anotações e o plano que não chegou ao SIGAA. As mensagens e os motivos que o docente escreveu somem em qualquer turma, também nas que têm co-docente: `messageAuthorId` e `endReasonAuthorId` dizem de quem é cada texto. O projeto registrado e não encerrado dessa turma é pausado: ganha `pausedAt`, continua `registered` com o código do SIGAA e o plano, libera o lugar no limite e a demanda volta ao cardápio para outra turma. A pausa não tem volta. Com outro docente na turma, nada muda. No registro anonimizado continuam o departamento (`department`), a pausa (`paused`) e o número de projetos por semestre (`projectsPerSemester`). Se não sobra nada disso, o cadastro inteiro é apagado.
- **Organização:** o login, os dados do representante, a logo, a capa e os motivos que ela escreveu ao recusar ou desistir são apagados. O perfil institucional e as respostas ficam, assinadas como "Representante que saiu da plataforma". As propostas sem resposta viram `withdrawn`, com `endedBy: "organization"` e sem motivo, e o docente continua podendo abri-las. A turma em negociação ou com projeto registrado segue com ele, e os docentes são avisados por e-mail. Em qualquer estágio, o projeto vai para o docente com `organizationDeparted: true`. Nenhuma demanda dela volta ao cardápio, mesmo com lugar no limite: as que não têm turma viram rascunho na hora; as que têm viram rascunho quando a última turma desiste ou encerra. As demandas em análise saem da fila da triagem na mesma transação, e o texto que as chamadas da triagem guardaram em `ai_runs` é apagado, ficando o registro de modelo, tokens e custo. As perguntas e respostas da triagem são apagadas nas demandas sem turma aceita, na hora ou quando a última turma desistir; nas outras, que o docente já leu, ficam. `Partner.accountDeletedAt` marca essas organizações: `userId` nulo sozinho não serve, porque a pré-cadastrada pelo L.E.I. também não tem conta.

Se a API cair no meio de uma chamada à IA, o texto de quem já saiu pode ficar em `ai_runs`. Ao subir, ela apaga o que sobrou de triagem, match e versão técnica de organização e de docente que saíram, sem regravar o que já estava apagado. A versão técnica não guarda o docente: só é apagada nesse passo quando todas as perguntas da demanda são de quem saiu.

Os outros textos livres (demanda, pergunta, resposta, plano registrado) não são reescritos. `Demand.reviewedBy` e `DemandInvitation.fromName` guardam só o nome, e procurar por nome atingiria homônimos: quem fizer a triagem e a indicação deve gravar também o id do autor, para a exclusão poder encontrá-lo.

`withActiveAccount` recusa com `404` a escrita de uma conta excluída durante o pedido. Usam essa proteção a edição de conta e perfil, a troca de senha, o convite de co-docente, toda ação sobre proposta e projeto, criar, editar e excluir turma, perguntar, marcar o aviso, as demandas da organização (salvar, enviar, excluir o rascunho e responder à triagem) a resposta a pergunta e a definição do limite de turmas. Coluna nova com dado pessoal precisa entrar em `AccountService.deleteAccount` ou `OrgProfileService.deleteAccount`.

### Da proposta ao projeto

| De                      | Ação                                     | Quem                   | Para          |
| ----------------------- | ---------------------------------------- | ---------------------- | ------------- |
| `sent`                  | aceitar                                  | organização            | `negotiating` |
| `sent`                  | recusar                                  | organização            | `refused`     |
| `sent`                  | desistir                                 | docente                | `withdrawn`   |
| `negotiating`           | desistir                                 | docente ou organização | `withdrawn`   |
| `sent`                  | excluir a conta                          | organização            | `withdrawn`   |
| `sent` ou `negotiating` | excluir a conta, sem co-docente na turma | docente                | `withdrawn`   |
| `negotiating`           | concluir a etapa `sigaa`                 | docente                | `registered`  |

Nada mais muda de estágio: `registered`, `refused` e `withdrawn` não voltam. O encerramento é a etapa `closing` dentro de `registered`, e a pausa de quem ficou sem docente é o `pausedAt`, também dentro de `registered`. A tabela está em `nextStage`, em [`projects.rules.ts`](src/modules/projects/projects.rules.ts).

Toda ação que mexe num projeto trava antes a linha da organização e relê o projeto e as vagas depois da trava. Sem isso, dois aceites simultâneos passariam do limite. A ordem das travas é uma só em toda a API (conta, turmas, organizações, resto) e está escrita em [`projects.locks.ts`](src/modules/projects/projects.locks.ts); código novo que mude `stage` precisa segui-la.

### Painel da proposta

Existe a partir do aceite e é o mesmo para os dois lados. Os dois editam em `negotiating`; em `registered` ele vira leitura, e nos outros estágios responde `404`.

- **Sem cópia de dados.** `deliverables` é o `agreedDeliverable` do projeto e as datas são o `dueAt` das etapas. Só o `scope` é novo: nasce do `scopeNote` da demanda. O prazo do SIGAA não é editável, e a data de uma etapa concluída não muda.
- **Duas pessoas editando.** O `PATCH` manda a `version` que a pessoa leu e só os campos alterados. Versão velha responde `409` com `code: "PANEL_OUTDATED"` e não grava nada. Pedidos de ajuste não mudam a `version`.
- **Histórico.** Cada campo alterado gera uma linha, na mesma transação. Ela guarda o lado (`teacher` ou `organization`), nunca o nome.
- **Conta excluída.** O escopo, os entregáveis e o histórico (que não tem nomes) ficam com o projeto. Os pedidos de ajuste são texto da organização: somem quando ela exclui a conta e ficam quando quem sai é o docente.

As regras de datas estão em [`panel.rules.ts`](src/modules/panel/panel.rules.ts), e a edição usa a mesma trava das propostas.

### Confirmação da entrega

Depois da etapa `closing`, a organização pode confirmar a entrega uma vez, em `POST /org-portal/projects/:id/confirm-delivery`, com um comentário opcional. A confirmação não trava nada: o lugar da turma já voltou no encerramento. O histórico público da organização mostra o resultado, a adoção e se a entrega foi confirmada. O comentário só vai para a organização e os docentes da turma, e continua no projeto se a conta da organização for excluída. Não se guarda quem confirmou.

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
3. **Conferência, sem IA:** cadeira fora das candidatas ou com trecho que não é dela é descartada. A altura vem da cadeira que o curso oferece mais cedo entre as que sobraram: até o 2º período, início do curso (`levelOfDemand`). Sem cadeira ou sem competência, a demanda não é publicada. Pedido que a IA considera grande demais vira pergunta, mesmo que ela queira publicar.

- As competências saem de [`skillVocabulary.ts`](src/modules/skills/skillVocabulary.ts), porque demanda e turma combinam pelo nome. `npm run catalog:import` grava a lista em `skills`.
- CPF, telefone e e-mail saem do texto antes da primeira chamada. Nome, endereço e doença de alguém só saem antes da segunda, porque a busca precisa deles para encontrá-los. Achados, saem também do que já estava em `ai_runs`; se nenhuma busca da demanda deu certo, continuam lá.
- `PERSONAL_DATA_POLICY`, em `triage.service.ts`, diz se um texto que identifica alguém volta para a organização ou só é sinalizado.
- Mude `TRIAGE_PROMPT_VERSION` a cada alteração nos prompts ou nos schemas e meça com `npm run ai:eval` ([como usar](test/ai/README.md)).

**Quando dá errado**, a demanda segue em análise e nunca é barrada:

| O que houve                                                                               | O que a fila faz                                                                                       |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Cota esgotada ou provedor fora do ar                                                      | Tenta de novo sem limite, com espera de 1 minuto que dobra até 1 hora. Cota esgotada pausa a fila toda |
| Três respostas que não dá para usar                                                       | Para e registra erro no log. A organização não consegue reenviar: destrave com `triage:queue`          |
| Sem `AI_PROVIDER`, com `APP_ENV` diferente de `development` ou `test` (inclusive ausente) | Não toca nas demandas e registra um erro no log. Anda quando a API reiniciar com a IA configurada      |
| Sem `AI_PROVIDER`, com `APP_ENV` `development` ou `test`                                  | Publica sem competências, com aviso no log                                                             |
| A API caiu no meio                                                                        | Outro processo, ou ela mesma ao voltar, retoma em até 2 minutos                                        |
| Retirada, reenviada ou apagada durante a análise                                          | Para de enviar ao provedor e descarta o resultado antigo                                               |

```bash
npm run triage:queue                                         # paradas e esperando demais
npm run triage:queue -- 12                                   # devolve a 12 à fila
docker compose exec api node dist/src/cli/triageQueue.js 12  # no container
```

A listagem tem duas seções. **Paradas** são as que a fila desistiu. **Esperando demais** são as que ainda estão na fila, em análise, com 5 falhas ou mais (`WAITING_TOO_LONG_FAILURES`) ou enviadas há mais de 6 horas (`WAITING_TOO_LONG_HOURS`, em `src/modules/triage/flaggedTriage.ts`). Cada linha traz o id, a data do envio no horário de Recife, o número de falhas e o status da última execução em `ai_runs`. Não aparece nenhum texto da demanda. Com `-- <id>`, a demanda volta à fila nas duas situações: zera as falhas e põe a próxima execução para agora.

Com `AI_PROVIDER=fake`, as respostas simuladas não passam na conferência e as demandas param na fila. Para desenvolver sem chave, deixe a variável vazia.

### E-mails de aviso

Cada aviso nasce como uma linha em `email_notices`, na mesma transação do acontecimento. Um processo em segundo plano, dentro da própria API, envia a fila a cada 30 segundos. O endereço é o de login da conta no momento do envio e nunca fica na fila. Os e-mails não trazem telefone nem e-mail de ninguém: só o texto e o link para a tela.

| Acontecimento                                                                                                                                  | Quem recebe                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Proposta enviada                                                                                                                               | organização                                                                                                               |
| Aceite, recusa e desistência da organização (com o motivo, se houver)                                                                          | docentes da turma                                                                                                         |
| Desistência do docente (com o motivo, se houver), ou exclusão da conta dele com proposta enviada ou em negociação numa turma sem outro docente | organização                                                                                                               |
| A organização excluiu a conta com proposta sem resposta                                                                                        | docentes da turma, um aviso por proposta                                                                                  |
| A organização excluiu a conta com turma em negociação ou projeto registrado, não encerrado nem pausado                                         | docentes da turma, um aviso por projeto                                                                                   |
| O docente excluiu a conta e um projeto registrado ficou sem ninguém na turma, e foi pausado                                                    | organização                                                                                                               |
| Pergunta sobre a demanda                                                                                                                       | organização                                                                                                               |
| Resposta à pergunta                                                                                                                            | quem perguntou                                                                                                            |
| A triagem fez uma pergunta                                                                                                                     | organização                                                                                                               |
| A demanda foi publicada                                                                                                                        | organização                                                                                                               |
| A triagem barrou a demanda ou pediu ajuste, sem o motivo nem o texto da demanda no e-mail                                                      | organização                                                                                                               |
| Demanda marcada com "Avise-me" abriu lugar                                                                                                     | quem marcou                                                                                                               |
| Demanda indicada automaticamente                                                                                                               | o docente indicado                                                                                                        |
| Etapa vencida há até 2 dias, pela data de Recife                                                                                               | docentes da turma, uma vez por etapa. Não vale para proposta sem resposta, recusada, com desistência ou projeto encerrado |

A indicação automática tem assunto próprio, "Uma demanda combina com a sua turma", um aviso por indicação. A indicação feita pelo L.E.I. tem o texto pronto em `Notices.invited`, mas ainda não há rota que a crie. Os três avisos da triagem entram na fila na transação que grava o resultado: resultado descartado não avisa ninguém. A chave é o id da pergunta, ou a demanda com a data do envio, então reenviar e publicar de novo gera aviso novo.

- Vários processos da API podem rodar juntos: cada aviso é reservado com `FOR UPDATE SKIP LOCKED`. Se um processo morrer entre o envio e a gravação de `sentAt`, o aviso volta depois de 5 minutos e o e-mail pode chegar duas vezes.
- Falha no SMTP não afeta a ação da pessoa. O envio é tentado de novo depois de 1, 5 e 25 minutos e então a cada 2 horas, até o aviso completar 48 horas; aí recebe `failedAt`.
- Na hora de enviar, o aviso que deixou de valer é descartado: proposta nova que já foi respondida ou apagada, atraso de etapa concluída ou adiada, pergunta da triagem respondida ou substituída por outro envio, publicação de demanda que saiu do cardápio, organização que saiu quando o projeto já encerrou, foi pausado ou teve desistência, indicação automática que o docente já não vê, e devolução de demanda já reenviada. Se o match daquela indicação está sendo refeito, o aviso espera 5 minutos e é conferido de novo, sem contar como tentativa de envio; a validade de 48 horas continua valendo.
- Avisos enviados ou com falha são apagados depois de 30 dias. Os de uma conta excluída saem na própria exclusão, e ela não entra mais na fila, mesmo quando o cadastro continua anonimizado. Um envio que já estava em andamento ainda pode chegar.
- Aviso com mais de 48 horas não é enviado, e com `MAIL_ENABLED` diferente de `true` nada entra na fila. Ligar o envio depois não dispara avisos antigos.
- Para parar o envio, desligue `MAIL_ENABLED` e reinicie a API.

### Match

`MatchService.match` recebe uma demanda e as turmas de um docente e devolve, por turma, `strength` (`strong`, `good` ou `weak`) e `reason`, uma frase de até 160 caracteres. Ele só avalia: não lê nem grava demanda ou turma. Quem lê e grava é `MatchQueue`, com uma chamada por demanda e docente, das turmas do semestre atual:

- Publicar uma demanda põe na fila todos os docentes com turma. Quando ela volta ao cardápio, entram só os que têm alguma turma do semestre sem match guardado da versão atual do prompt: quem já tem fica com o que tem, sem nova chamada. Criar uma turma, ou mudar nome, nível ou competências, apaga o match dela e põe na fila o cardápio inteiro. Entrar como co-docente também.
- O resultado fica em `demand_matches`. Só é gravado se a demanda segue no cardápio e a turma não mudou desde o pedido. Cardápio é o mesmo de `GET /demands/menu`: publicada e com lugar (`hasSeat`).
- `GET /demands/menu` e `GET /demands/:id` devolvem em `match` a melhor turma do docente. O cardápio vem na ordem forte, bom, sem cálculo e fraco; no empate, a publicação mais recente. Nenhuma rota chama a IA.
- À IA vão título, frase, competências e "O que acontece hoje" sem as pessoas que a triagem encontrou (`anonymousDescription`). O nome da organização e o do ponto focal são trocados por `[organização]`.
- Demanda sem competências não entra: não passou pela triagem.

**Indicação automática.** Match `strong` (ou também `good`, com `AUTOMATIC_INVITATION_MIN_STRENGTH=good`) cria uma indicação com `invitation.automatic: true`, uma vez por demanda e docente, e nunca onde já há indicação do L.E.I. Cada docente vê no máximo três: as vagas são preenchidas primeiro pelos matches fortes e, dentro de cada força, pelas demandas mais recentes. A mensagem é o motivo do match mais forte da demanda. Ela some enquanto o match estiver abaixo do limiar, a demanda sair do cardápio ou o docente a levar para a turma, e a vaga é preenchida na mesma transação com o próximo match no limiar já calculado, sem chamar a IA. Mudar o limiar vale na hora para o que o docente vê; as indicações novas saem quando o match dele for calculado de novo ou uma vaga mudar. Cada indicação manda um [e-mail](#e-mails-de-aviso). Os valores estão em [`automaticInvitations.ts`](src/modules/matchmaking/automaticInvitations.ts).

**Quando dá errado**, ninguém vê erro: sem `match`, o site usa a contagem de competências. Cota e provedor fora do ar tentam de novo como na triagem. Depois de três respostas sem uso, o pedido é descartado com erro no log. Sem `AI_PROVIDER`, nada entra na fila. Antes de cada chamada a fila confere se o pedido ainda faz sentido; se não, ele sai sem contar como falha.

**Quando alguém exclui a conta**, o texto dos registros de match e de versão técnica em `ai_runs` é apagado e ficam modelo, tokens e custo. Do docente saem os pedidos, as indicações e o match das turmas que ficam sem ninguém. Da organização saem os pedidos, os matches, as indicações automáticas, `anonymousDescription` e, nas demandas sem turma aceita, a versão técnica.

**Para recalcular** o cardápio inteiro, depois de ligar a IA ou de mudar o prompt:

```bash
npm run match:recalculate                                  # na sua máquina
docker compose exec api node dist/src/cli/recalculateMatches.js  # no container
```

É uma chamada à IA por demanda do cardápio e docente com turma. Confira a cota antes.

Como o match funciona por dentro:

- A ementa vem do catálogo, pela cadeira da turma. Turma sem cadeira usa a que tem o mesmo nome, sem diferença de acento nem caixa. Quando o texto muda de um curso para outro, só entram os trechos comuns a todos. Sem cadeira ou sem trecho comum, valem as competências e a descrição da turma, e o motivo não pode falar em ementa.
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

| Termo                      | Significado                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | No código                                                                               |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Organização / Parceiro** | Quem traz a demanda: ONG, órgão público, unidade da UFPE, empresa ou outro                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `Partner`                                                                               |
| **Limite de turmas**       | Com quantas turmas a organização quer trabalhar ao mesmo tempo (1 a 50). Obrigatório no cadastro (`classLimit`); quem se cadastrou antes define uma única vez em `POST /org-portal/account/class-limit`. Depois não muda. Sem ele, o envio da demanda (`POST /org-portal/demands/submit`) responde `422`; rascunho, resposta à triagem e demandas já publicadas seguem como estão. Contam as turmas em negociação e os projetos registrados ainda não encerrados, somando todas as demandas. Sem limite definido, vale uma turma por demanda. A regra é `hasSeat`, em [`projects.rules.ts`](src/modules/projects/projects.rules.ts)          | `Partner.classLimit`                                                                    |
| **Demanda**                | Problema real descrito pela organização. Pode ser rascunho, estar em triagem, ter ajuste pedido ou estar publicada. A organização responde quatro perguntas (o que acontece, quem sofre, o que ajudaria, o que oferece). O envio e a resposta exigem consentimento, gravado com data e versão do texto. O envio passa pela [triagem](#triagem), que escreve título, frase, competências, altura, recorte, riscos e limites. Ela faz no máximo duas perguntas. Demanda devolvida com pergunta é respondida em `POST /org-portal/demands/:id/triage-answer`; pergunta e resposta saem em `clarifications`, para a organização e para o docente | `Demand`, `EtapaSubmissao`                                                              |
| **Cardápio**               | Demandas publicadas de organizações com lugar para mais uma turma. Atingido o limite, todas as demandas da organização saem; voltam quando um lugar abre                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `GET /demands/menu`                                                                     |
| **Match Maker**            | Sugere demandas para uma turma, comparando competências e nível. A tela e a contagem ficam em `src/domain/matching.ts`, no plataforma-lei-web; a API manda o [match](#match) calculado com IA                                                                                                                                                                                                                                                                                                                                                                                                                                                | (frontend)                                                                              |
| **Avise-me**               | O docente marca uma demanda fora do cardápio (`full`) e pode desmarcar a qualquer momento. Quando abre um lugar, quem marcou recebe um [e-mail de aviso](#e-mails-de-aviso)                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `POST /demands/:id/watch`                                                               |
| **Proposta**               | O docente oferece uma turma para a demanda. A organização aceita ou recusa. Várias propostas convivem na mesma demanda, e um docente não vê as dos outros. Turma recusada não propõe de novo para a mesma demanda                                                                                                                                                                                                                                                                                                                                                                                                                            | `Project` com `stage` `ENVIADA`, `EM_NEGOCIACAO`, `RECUSADA` ou `DESISTIDA`             |
| **Projeto**                | A proposta que chegou ao registro no SIGAA. É o mesmo registro no banco, que nunca é apagado por recusa ou desistência. A disciplina não tem limite de projetos                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `Project` com `stage` `REGISTRADA`                                                      |
| **Etapas**                 | Marcos do projeto, concluídos em ordem, com prazos calculados das datas da turma a partir do aceite                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | [`projects.steps.ts`](src/modules/projects/projects.steps.ts)                           |
| **Plano SIGAA**            | Texto da proposta de extensão, pré-preenchido no aceite. Trava quando a etapa do SIGAA é concluída                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `ProposalSection`, [`projects.rules.ts`](src/modules/projects/projects.rules.ts)        |
| **Painel**                 | O que os dois lados combinam depois do aceite: escopo, entregáveis e datas, com histórico e pedidos de ajuste da organização                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `PanelChange`, `PanelRequest`, [`panel.service.ts`](src/modules/panel/panel.service.ts) |
| **Co-docente**             | Docente já cadastrado que divide a disciplina e seus projetos. Só o responsável pode excluir a disciplina                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `CourseProfessor`                                                                       |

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
