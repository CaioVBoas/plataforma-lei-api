# AGENTS.md

Instruções para quem programa com IA neste repositório (Claude Code, Codex, Cursor e outros). O resto do contexto está no [README](README.md) e em [docs/deploy.md](docs/deploy.md). Este arquivo não repete o que já está lá.

## O que é

API da Plataforma LEI (L.E.I., CIn/UFPE), em NestJS 11, Prisma 7 e PostgreSQL 16. O frontend é o [plataforma-lei-web](https://github.com/CaioVBoas/plataforma-lei-web).

**O fluxo do LEI em um parágrafo.** Uma organização (ONG, órgão público, coletivo ou unidade da UFPE) conta um problema real em linguagem leiga: é a **demanda**. A IA faz a **triagem** e compara a demanda com as ementas, para ordenar o **cardápio** de cada docente e indicar as que mais combinam. O docente envia uma **proposta** com uma **turma**. A organização aceita ou recusa, e cada aceite conta no limite de turmas dela. Depois do aceite, os dois combinam escopo, entregas e datas no **painel**. O registro no SIGAA transforma a proposta em **projeto** e trava o plano. Depois vêm a entrega parcial, a entrega final e a confirmação da organização.

Este é o fluxo decidido. Enquanto os PRs dele não entrarem, a `develop` ainda tem a reserva de 7 dias e publica a demanda sem triagem.

- **Demanda** (`Demand`): o problema trazido pela organização.
- **Triagem**: análise da demanda pela IA antes de ir para o cardápio.
- **Cardápio** (`GET /demands/menu`): demandas que o docente pode levar.
- **Indicação**: demanda sugerida a um docente.
- **Turma** (`Course`): turma do docente no semestre. Nos textos, use "turma", não "disciplina".
- **Proposta** e **Projeto** (`Project`): o mesmo registro. Vira projeto no registro do SIGAA.
- **Painel**: onde os dois lados combinam escopo, entregas e datas.

O glossário completo, com o nome de cada termo no código, está na seção "Glossário do domínio" do README.

## Como trabalhar

- **Entenda antes de mudar.** Leia os arquivos que a tarefa toca e o card do Jira. Se faltar informação que muda o que vai ser feito, pergunte antes de escrever código.
- **Faça um plano antes de tarefas que não são triviais.** Para mudanças em mais de um arquivo, regra de negócio nova ou mudança de contrato com a outra ponta, escreva um plano curto e mostre antes de começar. O plano diz o objetivo, os passos em ordem, os arquivos de cada passo, como verificar cada um e o que fica de fora. Para mudanças grandes, use o OpenSpec (`/opsx:propose`).
- **Trabalhe em passos pequenos.** Um passo por vez, verificado antes do próximo. Se o plano mudar no meio, diga o que mudou e por quê.
- **Use o modelo mais barato que resolve.** Busca no código, leitura de arquivos, resumos e mudanças mecânicas vão para um subagente ou modelo menor (Haiku, Sonnet ou equivalente). Guarde o modelo maior para desenho, regra de negócio e revisão.
- **Não paralelize o que mexe nos mesmos arquivos.** Agentes em paralelo só para tarefas independentes.
- **Verifique antes de dizer que terminou.** Rode os comandos da seção abaixo e diga o resultado. O que não deu para verificar, diga também.
- **Não invente.** Nome de função, rota, campo ou comando só depois de achar no código ou na documentação.

## Comandos

Use Node 22, a mesma versão da CI.

```bash
cp .env.example .env
docker compose up -d postgres   # só o banco
npm install
npx prisma generate
npx prisma migrate deploy
npx prisma db seed
npm run start:dev               # API em http://localhost:3000, Swagger em /docs
```

Antes de dizer que uma tarefa está pronta, os três comandos abaixo têm que passar. A CI roda os mesmos.

```bash
npm run lint:check   # ESLint + Prettier, sem alterar arquivos
npm test             # Jest, sem banco
npm run build
```

`npm run lint` faz o mesmo que `lint:check` e corrige o que for possível.

## Testes

- Todo código novo ou alterado em service, mapper, validação ou DTO vem com teste.
- O teste fica ao lado do arquivo, com o mesmo nome e `.spec.ts` (ex.: `demands.service.spec.ts`).
- Testes unitários não usam banco. O `PrismaService` entra como mock pelo `Test.createTestingModule`, como em `src/modules/skills/skills.service.spec.ts`.
- O nome de cada caso descreve o comportamento em português ("devolve só os nomes, em ordem alfabética").

## Onde fica cada coisa

- `src/modules/<módulo>`: um diretório por módulo de negócio, com `*.module.ts`, `*.controller.ts`, `*.service.ts`, `dto/` e os testes.
- `src/common`: o que os módulos compartilham, como decorators, mappers, exceções e validações.
- `src/database`: o `PrismaService`.
- `prisma/`: schema, migrations e seed.
- `openspec/`: propostas de mudança no formato OpenSpec. Os comandos `/opsx:*` ficam em `.claude/`.

A lista de módulos, rotas e papéis está na seção "Arquitetura" do README.

## Regras de código

- Acesso controlado por `JwtAuthGuard` e `RolesGuard`, com `@Roles(...)` no controller.
- Toda entrada passa por DTO com class-validator. Campos desconhecidos são recusados (`forbidNonWhitelisted`).
- Em código novo, regra de negócio violada responde `422` com `BusinessRuleException`, entrada inválida responde `400` e duplicidade responde `409`. Há services antigos que usam `400` ou `409` para regra de negócio: não mude o status sem ajustar o site.
- O banco usa enums em português (`DOCENTE`) e a API expõe em inglês (`PROFESSOR`). A tradução fica em `src/common/mappers/`.
- Todo endpoint aparece no Swagger, que é o contrato com o frontend. Os ids trafegam como string, exceto em `projects`, onde são números.
- Comentário explica o porquê, não o que o código já diz.

## Banco e migrations

- Para mudar o banco, edite `prisma/schema.prisma`, gere a migration com `npx prisma migrate dev --name <descricao>` e rode `npx prisma generate`.
- Faça commit do schema junto com a pasta nova em `prisma/migrations/`.
- Nunca edite, renomeie ou apague uma migration que já entrou na `develop`. A CI barra. Para corrigir, crie outra.
- O seed tem senha pública e é bloqueado com `APP_ENV=production`. Não tire essa trava.

## Git e PRs

- Branch a partir da `develop`, com o código do Jira no nome (ex.: `PLEI-42`).
- Commits no padrão `tipo(escopo): descrição (PLEI-XX)`, em português. Exemplo: `feat(demands): filtrar por nível (PLEI-42)`.
- PR pequeno, para a `develop`, com uma tarefa por PR. A `main` é produção.
- Nunca faça commit do `.env` nem de segredo real (`JWT_SECRET` de produção, senhas de SMTP, chaves de IA). Variável nova entra no `.env.example` e na tabela do README. Segredo entra vazio; configuração comum pode ter um padrão local.
- A IA só faz commit ou push com autorização explícita de quem está conduzindo a tarefa.
