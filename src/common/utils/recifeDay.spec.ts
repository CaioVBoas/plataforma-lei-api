import { recifeDay, recifeTime, toDay } from './recifeDay';

describe('datas em Recife', () => {
  it.each([
    ['2026-12-29T00:30:00Z', '2026-12-28', '21:30'],
    ['2026-12-28T03:30:00Z', '2026-12-28', '00:30'],
    ['2026-12-28T02:59:00Z', '2026-12-27', '23:59'],
  ])('instante %s cai em %s às %s', (instant, day, time) => {
    expect(recifeDay(new Date(instant))).toBe(day);
    expect(recifeTime(new Date(instant))).toBe(time);
  });

  it('data pura continua no próprio dia', () => {
    expect(toDay(new Date('2026-12-28T00:00:00Z'))).toBe('2026-12-28');
  });
});
