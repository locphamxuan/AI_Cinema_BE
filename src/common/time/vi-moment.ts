import { businessDate } from './business-day';

const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit', minute: '2-digit' });

/** "13/12/2026", Vietnam time. */
export const viDate = (at: Date) => businessDate(at).split('-').reverse().join('/');

/** "14:30 ngày 13/12/2026", Vietnam time. */
export const viMoment = (at: Date) => `${clock.format(at)} ngày ${viDate(at)}`;
