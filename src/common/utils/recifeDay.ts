/** Os prazos do PLEI são contados no horário de Recife, não no do servidor. */
const REFERENCE_TIME_ZONE = 'America/Recife';

// `en-CA` formata como `YYYY-MM-DD`.
const format = new Intl.DateTimeFormat('en-CA', {
  timeZone: REFERENCE_TIME_ZONE,
});

export const recifeDay = (date: Date): string => format.format(date);

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: REFERENCE_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
});

/** Hora de um instante, em `HH:mm`. */
export const recifeTime = (date: Date): string => clock.format(date);

/**
 * Dia de uma data pura (prazo de etapa, calendário do semestre). Ela é gravada
 * à meia-noite UTC: convertida para Recife, cairia na véspera.
 */
export const toDay = (date: Date): string => date.toISOString().slice(0, 10);
