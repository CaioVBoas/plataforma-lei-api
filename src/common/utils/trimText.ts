export const trimText = (value: unknown): unknown =>
  typeof value === 'string' ? value.trim() : value;
