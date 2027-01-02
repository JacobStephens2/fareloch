import { Capacitor } from '@capacitor/core';
import { createFoodPack } from './food-pack';

// The one Food pack this page uses. The native app has no copy of its own, so it asks Fareloch's site.
export const phoneFoods = createFoodPack({
  baseUrl: Capacitor.isNativePlatform() ? 'https://fareloch.app/foods-pack/' : '/foods-pack/',
});
