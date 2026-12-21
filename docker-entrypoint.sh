#!/bin/sh
set -e

echo "⏳ Aplicando migrations pendentes do Prisma..."
npx prisma migrate deploy

if [ "$RUN_SEED" = "true" ]; then
  if [ "$APP_ENV" = "production" ]; then
    echo "⛔ RUN_SEED ignorado: seed bloqueado em produção (APP_ENV=production)."
  else
    echo "🌱 Executando seed inicial do banco de dados..."
    node dist/prisma/seed.js
  fi
fi

echo "🚀 Iniciando servidor NestJS..."
exec "$@"
