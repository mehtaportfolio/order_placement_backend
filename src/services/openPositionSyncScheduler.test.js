import { jest } from '@jest/globals';

const mockSchedule = jest.fn();
const mockRunOpenPositionSync = jest.fn();

jest.unstable_mockModule('node-cron', () => ({
  default: { schedule: mockSchedule },
}));

jest.unstable_mockModule('../controllers/buyOrderController.js', () => ({
  runOpenPositionSync: mockRunOpenPositionSync,
}));

const { startOpenPositionSyncScheduler } = await import('./openPositionSyncScheduler.js');

describe('open position sync scheduler', () => {
  it('schedules a sync every 30 minutes in India time', async () => {
    mockSchedule.mockReturnValue({ stop: jest.fn() });
    mockRunOpenPositionSync.mockResolvedValue({
      status: 200,
      body: { success: true, summary: [], message: 'Sync complete' },
    });
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

    try {
      startOpenPositionSyncScheduler();

      expect(mockSchedule).toHaveBeenCalledWith(
        '*/30 * * * *',
        expect.any(Function),
        { timezone: 'Asia/Kolkata' },
      );

      const scheduledCallback = mockSchedule.mock.calls[0][1];
      await scheduledCallback();
      expect(mockRunOpenPositionSync).toHaveBeenCalledTimes(1);
    } finally {
      logSpy.mockRestore();
    }
  });
});
