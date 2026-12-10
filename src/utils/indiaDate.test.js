import { getIndiaDateString } from './indiaDate.js';

describe('getIndiaDateString', () => {
  it('uses the India calendar date when UTC is still on the previous day', () => {
    expect(getIndiaDateString(new Date('2026-12-10T18:45:00.000Z'))).toBe('2026-12-11');
  });

  it('keeps the India calendar date when UTC is on the same day', () => {
    expect(getIndiaDateString(new Date('2026-12-10T10:00:00.000Z'))).toBe('2026-12-10');
  });
});
