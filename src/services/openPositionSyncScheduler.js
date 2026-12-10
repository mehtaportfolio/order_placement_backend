import cron from 'node-cron';
import { runOpenPositionSync } from '../controllers/buyOrderController.js';

let scheduledTask = null;

export function startOpenPositionSyncScheduler() {
  if (scheduledTask) return scheduledTask;

  scheduledTask = cron.schedule('*/30 * * * *', async () => {
    console.log('[OpenPositionSync] Starting scheduled sync...');
    try {
      const result = await runOpenPositionSync();
      const failedAccounts = result.body.summary?.filter((item) => !item.success) || [];

      if (result.status >= 400 || failedAccounts.length > 0) {
        console.error('[OpenPositionSync] Scheduled sync failed or was partial:', result.body);
        return;
      }

      console.log('[OpenPositionSync] Scheduled sync completed:', result.body.message);
    } catch (error) {
      console.error('[OpenPositionSync] Scheduled sync failed:', error.message);
    }
  }, {
    timezone: 'Asia/Kolkata'
  });

  console.log('[OpenPositionSync] Scheduled every 30 minutes (Asia/Kolkata)');
  return scheduledTask;
}
