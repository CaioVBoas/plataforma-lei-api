/** Os prazos do PLEI são contados no horário de Recife, não no do servidor. */
const REFERENCE_TIME_ZONE = 'America/Recife';

// `en-CA` formata como `YYYY-MM-DD`.
const format = new Intl.DateTimeFormat('en-CA', {
  timeZone: REFERENCE_TIME_ZONE,
});

export const recifeDay = (date: Date): string => format.format(date);
