import { openApi } from '../openapi.js';
import { Router } from 'express';
import trackingRoutes from './tracking.js';
import tokenRoutes from './tokens.js';
import authRoutes from './auth.js';
import foodRoutes from './foods.js';
import mealRoutes from './meals.js';
import recipeRoutes from './recipes.js';
import weightRoutes from './weight.js';
import workoutDayRoutes from './workout-days.js';
import dailyCheckRoutes from './daily-checks.js';

const api = Router();

// API routes
api.get('/openapi.json', (_req, res) => { res.json(openApi); });
api.use(trackingRoutes);
api.use('/auth', authRoutes);
api.use('/tokens', tokenRoutes);
api.use('/foods', foodRoutes);
api.use('/meals', mealRoutes);
api.use('/recipes', recipeRoutes);
api.use('/weight', weightRoutes);
api.use('/workout-days', workoutDayRoutes);
api.use('/daily-checks', dailyCheckRoutes);

// Health check
api.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

export default api;
