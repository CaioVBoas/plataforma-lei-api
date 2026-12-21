#!/usr/bin/env bash
# Checagens de migrations do CI. Uso: scripts/ci-migrations.sh <historico|zero|upgrade>
#
#   historico  migration que já existia na base não pode ser editada, renomeada nem apagada
#   zero       todas as migrations num banco vazio + schema.prisma sem drift + seed atual
#   upgrade    migrations da base + seed da base, depois as migrations novas + seed atual
#
# Variáveis: CI_PG_URL (servidor Postgres, sem nome de banco, ex.: postgresql://postgres:postgres@localhost:5432)
#            BASE_REF (opcional; padrão HEAD^1, o pai do merge commit do PR ou do push)
# Não existe teste de "down": o Prisma não tem migration reversa, a correção é uma nova migration.
set -uo pipefail

MIGRATIONS=prisma/migrations
BASE_REF="${BASE_REF:-HEAD^1}"

erro() { echo "::error::$*"; }

# Resolve a base; falha se ela não existir, para a checagem nunca passar sem comparar nada.
resolver_base() {
  if ! BASE_SHA=$(git rev-parse --verify -q "${BASE_REF}^{commit}"); then
    erro "Commit base (${BASE_REF}) não encontrado. Confira se o passo de checkout do ci.yml usa fetch-depth: 2."
    return 1
  fi
}

criar_banco() {
  CI_DB="$1" node -e '
    const { Client } = require("pg");
    const c = new Client({ connectionString: process.env.CI_PG_URL + "/postgres" });
    c.connect()
      .then(() => c.query(`DROP DATABASE IF EXISTS ${process.env.CI_DB}`))
      .then(() => c.query(`CREATE DATABASE ${process.env.CI_DB}`))
      .then(() => c.end())
      .catch((e) => { console.error(e.message); process.exit(1); });
  '
}

historico() {
  resolver_base || return 1
  if ! git cat-file -e "${BASE_SHA}:${MIGRATIONS}" 2>/dev/null; then
    echo "Base sem ${MIGRATIONS}: nenhum histórico para proteger."
    return 0
  fi
  local alteradas
  alteradas=$(git diff --no-renames --name-status "$BASE_SHA" HEAD -- "$MIGRATIONS" | grep -v '^A' || true)
  if [ -n "$alteradas" ]; then
    echo "$alteradas"
    erro "Migration que já existia foi editada, renomeada ou apagada (lista acima). Migrations aplicadas não podem mudar: restaure as originais (git checkout origin/develop -- prisma/migrations), apague a pasta renomeada se houver e crie uma NOVA migration com 'npx prisma migrate dev'."
    return 1
  fi
  echo "Histórico de migrations intacto (só arquivos novos desde ${BASE_SHA:0:7})."
}

zero() {
  criar_banco cimig_zero || { erro "Não foi possível criar o banco de teste."; return 1; }
  export DATABASE_URL="$CI_PG_URL/cimig_zero"

  echo "▶ Aplicando todas as migrations num banco vazio..."
  npx prisma migrate deploy || { erro "Alguma migration falhou num banco vazio. Veja o erro acima; corrija o SQL da sua migration nova."; return 1; }

  echo "▶ Conferindo se schema.prisma bate com as migrations (drift)..."
  npx prisma migrate diff --exit-code --from-config-datasource --to-schema prisma/schema.prisma
  case $? in
    0) ;;
    2) erro "schema.prisma tem mudanças sem migration (diferenças acima). Rode 'npx prisma migrate dev --name <descricao>' e commite a migration gerada."; return 1 ;;
    *) erro "O comando de drift falhou por erro (não é drift). Veja a saída acima."; return 1 ;;
  esac

  echo "▶ Rodando o seed atual..."
  npx prisma db seed || { erro "O seed atual falhou num banco recém-migrado. Veja o erro acima."; return 1; }
}

upgrade() {
  resolver_base || return 1
  if ! git cat-file -e "${BASE_SHA}:${MIGRATIONS}" 2>/dev/null; then
    echo "Base sem ${MIGRATIONS}: não há versão anterior para atualizar. Teste de upgrade pulado (o teste 'zero' cobre as migrations)."
    return 0
  fi
  if git diff --quiet "$BASE_SHA" HEAD -- "$MIGRATIONS"; then
    echo "Nenhuma migration mudou em relação à base (${BASE_SHA:0:7}). Teste de upgrade pulado."
    return 0
  fi

  local dir
  dir=$(mktemp -d)
  git archive "$BASE_SHA" | tar -x -C "$dir"
  ln -s "$PWD/node_modules" "$dir/node_modules"

  criar_banco cimig_upgrade || { erro "Não foi possível criar o banco de teste."; return 1; }
  export DATABASE_URL="$CI_PG_URL/cimig_upgrade"

  echo "▶ Versão base: migrations + seed + client gerado da própria base..."
  (
    cd "$dir" || exit 1
    npx prisma migrate deploy && npx prisma generate && npx prisma db seed
  ) || { erro "A versão BASE falhou ao subir. Se a base (develop/main) está quebrada, corrija-a primeiro. Veja o erro acima."; npx prisma generate >/dev/null; return 1; }

  # O client volta para o schema atual antes de qualquer outra coisa (o build e o seed dependem dele).
  npx prisma generate >/dev/null || { erro "prisma generate falhou."; return 1; }

  echo "▶ Aplicando as migrations novas sobre o banco com dados..."
  npx prisma migrate deploy || { erro "Suas migrations novas falharam ao ser aplicadas sobre um banco COM DADOS. Se o SQL está correto, a causa comum é coluna NOT NULL sem DEFAULT numa tabela com linhas, ou UNIQUE/FK que dados existentes violam. Faça em etapas: adicione a coluna anulável, preencha com UPDATE e só então torne obrigatória."; return 1; }

  echo "▶ Rodando o seed atual sobre o banco atualizado..."
  npx prisma db seed || { erro "O seed atual falhou depois do upgrade. Atualize o seed ou a migration para conviverem com dados existentes."; return 1; }
}

case "${1:-}" in
  historico|zero|upgrade) "$1" ;;
  *) echo "Uso: $0 <historico|zero|upgrade>"; exit 64 ;;
esac
