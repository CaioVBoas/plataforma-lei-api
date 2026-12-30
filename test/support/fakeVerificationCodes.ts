/** A tabela `verification_codes` em memória, para os testes sem banco. */
export interface CodeRow {
  purpose: string;
  role: string;
  email: string;
  codeHash: string;
  sentAt: Date;
  expiresAt: Date;
  attempts: number;
}

interface Where {
  purpose?: string;
  role?: string;
  email?: string;
  codeHash?: string;
  sentAt?: Date | { lte: Date };
  expiresAt?: { lt: Date };
}

function matches(row: CodeRow, where: Where): boolean {
  const { sentAt, expiresAt, ...equals } = where;
  if (sentAt instanceof Date && row.sentAt.getTime() !== sentAt.getTime()) {
    return false;
  }
  if (sentAt && 'lte' in sentAt && row.sentAt > sentAt.lte) {
    return false;
  }
  if (expiresAt && row.expiresAt >= expiresAt.lt) {
    return false;
  }
  return Object.entries(equals).every(
    ([field, value]) => row[field as keyof CodeRow] === value,
  );
}

export function fakeVerificationCodes() {
  const rows: CodeRow[] = [];
  const find = (where: Where) => rows.filter((row) => matches(row, where));

  return {
    rows,
    createMany({ data }: { data: CodeRow[] }) {
      const added = data.filter(
        ({ purpose, role, email }) => !find({ purpose, role, email }).length,
      );
      rows.push(...added.map((row) => ({ ...row })));
      return Promise.resolve({ count: added.length });
    },
    updateMany({ where, data }: { where: Where; data: Partial<CodeRow> }) {
      const found = find(where);
      found.forEach((row) => Object.assign(row, data));
      return Promise.resolve({ count: found.length });
    },
    updateManyAndReturn({ where }: { where: Where }) {
      const found = find(where);
      found.forEach((row) => (row.attempts += 1));
      return Promise.resolve(found.map((row) => ({ ...row })));
    },
    findUnique({ where }: { where: { purpose_role_email: Where } }) {
      return Promise.resolve(find(where.purpose_role_email)[0] ?? null);
    },
    deleteMany({ where }: { where: Where }) {
      const found = find(where);
      found.forEach((row) => rows.splice(rows.indexOf(row), 1));
      return Promise.resolve({ count: found.length });
    },
  };
}
