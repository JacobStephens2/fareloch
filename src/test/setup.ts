import { vi } from 'vitest';

// Tests run without a Food pack, as the app does when none is published. Tests that need one pass a fake.
vi.mock('../phone-foods', () => ({
  phoneFoods: {
    status: async () => ({ state: 'absent' }),
    search: async () => [],
    barcode: async () => null,
    download: async () => {},
    remove: async () => {},
  },
}));
