import { API_BASE } from './index.js';

/**
 * 获取用户设置
 */
export async function getUserSettings() {
  const userId = sessionStorage.getItem('userId');
  const res = await fetch(`${API_BASE}/settings`, {
    headers: { 'X-User-Id': userId || '' }
  });
  return res.json();
}

/**
 * 更新用户设置
 */
export async function updateUserSettings(settings) {
  const userId = sessionStorage.getItem('userId');
  const res = await fetch(`${API_BASE}/settings`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      'X-User-Id': userId || ''
    },
    body: JSON.stringify(settings),
  });
  return res.json();
}
