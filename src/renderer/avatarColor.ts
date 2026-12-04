/** 头像配色：按 id 哈希取一个稳定的颜色 */
export const AVATAR_COLORS = ['#8b6cf6', '#22c55e', '#3b82f6', '#f97316', '#ec4899', '#06b6d4', '#eab308', '#ef4444'];

export function strHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

export function avatarColor(id: string): string {
  return AVATAR_COLORS[strHash(id) % AVATAR_COLORS.length];
}
