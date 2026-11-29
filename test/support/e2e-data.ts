import { RewardPrizeType } from '@prisma/client';

/** Data the e2e database needs besides the system bootstrap of `prisma db seed`; a real database gets it from the Admin. */
export const E2E_GENRES = ['Hành động', 'Kinh dị', 'Tình cảm'];

/** BR-05/BR-09: the default check-in ladder (bonus Coins only); day 7 is the spin milestone. */
export const E2E_REWARD_RULES = [5, 5, 10, 10, 15, 15, 30].map((bonusCoins, index) => ({
  code: `streak_day_${index + 1}`,
  name: `Ngày thứ ${index + 1} trong chuỗi`,
  streakDay: index + 1,
  bonusCoins,
  grantsSpin: index === 6,
}));

/** BR-09: the default reward wheel; each weight is a chance in basis points and they add up to 10 000 (100 %). */
export const E2E_REWARD_PRIZES: {
  code: string;
  name: string;
  type: RewardPrizeType;
  bonusCoins?: number;
  planDays?: number;
  weight: number;
}[] = [
  { code: 'bonus_20', name: '20 Coin thưởng', type: RewardPrizeType.BONUS_COIN, bonusCoins: 20, weight: 5000 },
  { code: 'bonus_50', name: '50 Coin thưởng', type: RewardPrizeType.BONUS_COIN, bonusCoins: 50, weight: 3000 },
  { code: 'bonus_100', name: '100 Coin thưởng', type: RewardPrizeType.BONUS_COIN, bonusCoins: 100, weight: 1200 },
  { code: 'plan_1_day', name: '1 ngày gói Tháng', type: RewardPrizeType.PLAN_DAYS, planDays: 1, weight: 600 },
  { code: 'plan_3_days', name: '3 ngày gói Tháng', type: RewardPrizeType.PLAN_DAYS, planDays: 3, weight: 200 },
];
