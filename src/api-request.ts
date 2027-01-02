import { Capacitor } from '@capacitor/core';

export const API_BASE: string = import.meta.env.VITE_API_BASE
  || (Capacitor.isNativePlatform() ? 'https://fareloch.app/api' : '/api');

const TOKEN_KEY = 'mt_token';

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}

function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// Carries the response body, since some refusals say more than their message.
export class ApiError extends Error {
  constructor(message: string, readonly data: unknown) {
    super(message);
  }
}

async function readResponse<T>(res: Response): Promise<T> {
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(`The server returned an unexpected response (HTTP ${res.status}). Please try again.`);
  }
  if (!res.ok) {
    throw new ApiError(typeof data?.error === 'string' && data.error
      ? data.error
      : `Request failed (HTTP ${res.status}). Please try again.`, data);
  }
  return data;
}

function fetchApi(path: string, options?: RequestInit): Promise<Response> {
  return fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
      ...options?.headers,
    },
    credentials: 'include',
  });
}

export async function request<T>(path: string, options?: RequestInit, canRedirectToLogin = () => true): Promise<T> {
  const res = await fetchApi(path, options);
  if (res.status === 401) {
    if (canRedirectToLogin()) window.location.hash = '#/login';
    throw new Error('Not authenticated');
  }

  return readResponse<T>(res);
}

// Like request() but doesn't redirect to login on 401 (for endpoints that support optional auth)
export async function requestNoAuthRedirect<T>(path: string, options?: RequestInit): Promise<T> {
  return readResponse<T>(await fetchApi(path, options));
}
