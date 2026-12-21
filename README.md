# Plataforma LEI — API (Backend NestJS + Prisma + PostgreSQL)

API RESTful do **Laboratório de Experiências Inovadoras (L.E.I. — CIn/UFPE)** responsável pela gestão de usuários (Docentes e Organizações Parceiras), Calendário Acadêmico, Disciplinas, Cardápio de Demandas, Triagem, Reservas e Ciclo de Vida de Projetos em 6 etapas.

---

## 1. Execução Rápida com Docker Compose (Stack Completa Local)

Para subir o PostgreSQL e a API já compilada (com aplicação automática de migrations no entrypoint):

```bash
cp .env.example .env
docker compose up --build -d
```

- **API**: `http://localhost:3000`
- **Healthcheck**: `http://localhost:3000/health`
- **Swagger / OpenAPI**: `http://localhost:3000/docs` (direto na API); atrás do Nginx: `/api/docs`

> Caso queira popular o banco com dados iniciais de demonstração na subida do container, defina `RUN_SEED=true` no `.env` ou execute `npx prisma db seed`.
>
> O seed é bloqueado quando `APP_ENV=production` (o entrypoint ignora `RUN_SEED` com um aviso e a API sobe normalmente; `npx prisma db seed` falha antes de gravar). Localmente use `APP_ENV=development` (padrão do `.env.example`). `JWT_SECRET` é obrigatório: sem ele a API não sobe (o `docker-compose.yml` local já traz um valor de desenvolvimento).
>
> O `/health` consulta o banco: responde `200` com `database: "up"` ou `503` com `database: "down"`.

---

## 2. Desenvolvimento Local (Node.js no Host + Banco no Docker)

```bash
# 1. Subir apenas o container do PostgreSQL
docker compose up -d postgres

# 2. Instalar dependências e gerar o Prisma Client
npm install
npx prisma generate

# 3. Aplicar migrations e seed inicial
npx prisma migrate deploy
npx prisma db seed

# 4. Iniciar a API em modo watch
npm run start:dev
```

---

## 3. Scripts Disponíveis

| Script | Descrição |
| --- | --- |
| `npm run start:dev` | Inicia a API em modo watch |
| `npm run build` | Compila a aplicação para `dist/` |
| `npm run start:prod` | Executa o build de produção (`node dist/src/main.js`) |
| `npm run lint:check` | Valida regras do ESLint + Prettier (usado no CI) |
| `npm run lint` | Corrige problemas de lint automaticamente |
| `npm test` | Executa a suíte de testes unitários com Jest |

---

## 4. Arquitetura de Deploy na VM do CIn (Isolamento Físico de Diretórios)

Para garantir que **nenhum deploy automatizado da API ou do Frontend possa apagar ou afetar o banco de dados**, a infraestrutura na VM do CIn é dividida em **3 diretórios independentes**, comunicando-se pela rede Docker externa `plataforma_lei_net`:

1. **`/srv/plataforma-lei/db/` (Banco de Dados — Isolado do CI/CD)**:
   - Contém `docker-compose.db.yml` e o diretório persistente `/srv/plataforma-lei/db/pgdata`.
   - Inicializado uma única vez na VM:
     ```bash
     docker network create plataforma_lei_net
     mkdir -p /srv/plataforma-lei/db/pgdata
     cd /srv/plataforma-lei/db
     # Copie docker-compose.db.yml e crie o .env com POSTGRES_PASSWORD
     docker compose -f docker-compose.db.yml up -d
     # Diretório de backups pré-deploy (configuração única): troque <usuario-ssh> pelo usuário do secret VM_USER
     mkdir -p /srv/plataforma-lei/db/backups
     chown <usuario-ssh> /srv/plataforma-lei/db/backups && chmod 700 /srv/plataforma-lei/db/backups
     ```
   - A cada deploy, antes das migrations, é gerado um dump em `/srv/plataforma-lei/db/backups/pre-deploy-<data>-<sha>.dump` (os 10 mais recentes são mantidos). Se o dump falhar, o deploy é abortado.
   - Para restaurar um dump (tudo o que foi gravado depois dele deixa de aparecer no sistema). O banco atual é renomeado, não apagado:
     ```bash
     # 1. Conferir se o dump está íntegro; se der erro, pare aqui
     docker exec -i plataforma_lei_postgres pg_restore --list < arquivo.dump > /dev/null && echo "dump ok"
     # 2. Parar a API
     docker stop plataforma_lei_api
     # 3. Guardar o banco atual com outro nome e criar um vazio
     docker exec plataforma_lei_postgres sh -c 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE \"$POSTGRES_DB\" RENAME TO \"${POSTGRES_DB}_antes_restore\"" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
     # 4. Restaurar
     docker exec -i plataforma_lei_postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --exit-on-error' < arquivo.dump
     # 5. Subir a API na versão anterior ao deploy com problema (a `latest` reaplicaria a migration)
     cd /srv/plataforma-lei/api
     API_IMAGE=ghcr.io/caiovboas/plataforma-lei-api:sha-<commit-anterior> docker compose -f docker-compose.prod.yml up -d
     # 6. Gravar essa mesma versão no .env (linha API_IMAGE=...), senão um próximo `up -d` manual volta para a versão antiga do .env
     ```
     Depois de validar o sistema, apague o banco `<nome>_antes_restore`.
2. **`/srv/plataforma-lei/api/` (API NestJS — Alvo do CD deste repositório)**:
   - Contém apenas `docker-compose.prod.yml` e o `.env` de produção da API (`DATABASE_URL`, `JWT_SECRET`, `FRONTEND_URL`); o compose define `APP_ENV=production`, que bloqueia o seed.
   - Atualizado automaticamente via GitHub Actions (`.github/workflows/deploy.yml`) a cada push na `main`.
   - **Versão deployada:** o deploy sobe a tag imutável `sha-<commit>` (nunca `latest`). Depois de saudável, grava `API_IMAGE=...` no `.env` do diretório; assim um `docker compose -f docker-compose.prod.yml up -d` manual na VM mantém a versão em produção. Uma versão que falhou nunca é gravada.
   - **Ordem do deploy:** baixa a imagem nova → backup do banco → aplica as migrations com a imagem nova (um `docker compose run` descartável, com o seed desligado) → troca o compose e o container → espera o status *healthy* do próprio container (`docker compose up -d --wait`, até 120 s). Se o pull, o backup ou a migration falharem, o serviço e os arquivos em execução não são tocados e a versão atual continua no ar. Requer Docker Compose **v2.17.0 ou mais novo** (primeira versão com `--wait-timeout`; confira com `docker compose version`).
   - **Rollback automático:** se a versão nova não ficar saudável (ou o `up` falhar), o script volta para a imagem que **estava rodando antes** (lida do container, não da `latest`) junto com o `docker-compose.prod.yml` anterior (guardado em `docker-compose.prod.yml.prev`), confere se ela ficou saudável e termina com erro. No primeiro deploy não há versão anterior, e o script avisa isso. O rollback não desfaz migrations já aplicadas: se o schema mudou, restaure o dump do deploy (caminho impresso no log), como descrito acima.
   - **Migration que falhou:** o deploy para antes da troca e imprime o caminho do dump. A migration fica marcada como falha no banco (erro `P3009`), e **enquanto isso a API não pode ser reiniciada** (nem pela VM, nem por `restart: always` após um reboot), porque o `migrate deploy` do entrypoint se recusa a subir. Para reparar: (1) inspecione o banco e desfaça à mão o que a migration aplicou pela metade (ou restaure o dump); (2) marque a migration como revertida e só então suba a API:
     ```bash
     cd /srv/plataforma-lei/api
     docker compose -f docker-compose.prod.yml run --rm -T --no-deps --entrypoint npx api prisma migrate resolve --rolled-back <nome-da-migration>
     ```
     Se você restaurou o dump, pule esse comando: o registro da falha não existe mais (ele retornaria `P3011`).

     No **primeiro deploy** ainda não há versão no ar nem compose instalado. Acrescente `API_IMAGE=<imagem do deploy que falhou>` antes do comando e troque `-f docker-compose.prod.yml` por `--project-directory . -f .incoming/docker-compose.prod.yml`.

     Depois, conforme a causa (não edite a migration no código: o CI barra alterações em migrations já mergeadas):
     - **Dados que a migration não aceita** (ex.: valores nulos ou duplicados): ajuste os dados e rode o deploy de novo.
     - **SQL errado:** aplique à mão no banco o SQL correto, que deixe o schema igual ao `schema.prisma`. Em vez de `--rolled-back`, marque a migration como aplicada, usando a imagem do deploy que falhou, e rode o deploy de novo:
       ```bash
       API_IMAGE=ghcr.io/caiovboas/plataforma-lei-api:sha-<commit-que-falhou> docker compose -f docker-compose.prod.yml run --rm -T --no-deps --entrypoint npx api prisma migrate resolve --applied <nome-da-migration>
       ```
   - **Imagens:** após um deploy bem-sucedido, as imagens antigas deste repositório são removidas, mantendo a atual e a anterior.
   - **Visibilidade do pacote (configuração única):** a VM faz o `pull` sem login. Depois do primeiro push, torne o pacote público: *GitHub → perfil/organização → Packages → plataforma-lei-api → Package settings → Change visibility → Public* (repita para `plataforma-lei-web`). Se preferir manter privado, faça na VM um `docker login ghcr.io` único com um PAT com `read:packages`.
   - Os logs dos containers são rotacionados (`json-file`, 3 arquivos de 10 MB). O `docker-compose.db.yml` nunca é tocado pelo CD: para aplicar a rotação no banco, copie o arquivo atualizado para `/srv/plataforma-lei/db/` à mão e rode `docker compose -f docker-compose.db.yml up -d`, o que recria o container e **reinicia o banco por alguns segundos** (faça fora do horário de uso).
3. **`/srv/plataforma-lei/web/` (Frontend Nginx + React — Alvo do CD do repositório web)**:
   - Contém apenas o `docker-compose.prod.yml` do frontend, servindo a SPA na porta `80` e fazendo *reverse proxy* de `/api/*` para `http://plataforma_lei_api:3000/`.

### Secrets Necessários no GitHub (`Settings > Secrets and variables > Actions`)

| Secret | Descrição |
| --- | --- |
| `VM_HOST` | Endereço IP ou hostname da VM do CIn |
| `VM_USER` | Usuário SSH na VM do CIn |
| `VM_SSH_KEY` | Chave privada SSH para conexão na VM |
| `VM_SSH_PORT` | *(Opcional)* Porta SSH (padrão `22`) |
| `VM_API_DIR` | *(Opcional)* Caminho do diretório da API na VM (padrão `/srv/plataforma-lei/api`) |
