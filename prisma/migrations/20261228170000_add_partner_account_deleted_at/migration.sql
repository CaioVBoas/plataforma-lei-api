-- "userId" nulo não basta para saber que a organização excluiu a conta: a pré-cadastrada pelo L.E.I. também não tem usuário.
ALTER TABLE "partners" ADD COLUMN "accountDeletedAt" TIMESTAMP(3);
