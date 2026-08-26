export interface MattermostConfig {
  url: string;
  token: string;
  /** Mattermost username to DM (e.g. hisham) */
  notifyUsername: string;
}

interface MattermostUser {
  id: string;
  username: string;
}

interface MattermostChannel {
  id: string;
}

function baseUrl(url: string): string {
  return url.replace(/\/$/, '');
}

async function mmFetch<T>(cfg: MattermostConfig, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${baseUrl(cfg.url)}/api/v4${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      'Content-Type': 'application/json',
      ...init?.headers,
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Mattermost ${path} failed (${res.status}): ${body.slice(0, 200)}`);
  }
  const text = await res.text();
  if (!text.trim()) {
    return {} as T;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    console.warn(`[endflow] Mattermost ${path} returned non-JSON body: ${text.slice(0, 200)}`);
    return {} as T;
  }
}

async function getBotUserId(cfg: MattermostConfig): Promise<string> {
  const me = await mmFetch<MattermostUser>(cfg, '/users/me');
  return me.id;
}

async function getUserByUsername(cfg: MattermostConfig, username: string): Promise<MattermostUser> {
  return mmFetch<MattermostUser>(cfg, `/users/username/${encodeURIComponent(username)}`);
}

async function getOrCreateDirectChannel(
  cfg: MattermostConfig,
  botUserId: string,
  targetUserId: string,
): Promise<string> {
  const channel = await mmFetch<MattermostChannel>(cfg, '/channels/direct', {
    method: 'POST',
    body: JSON.stringify([botUserId, targetUserId]),
  });
  return channel.id;
}

/** Send a personal DM to the configured notify user. */
export async function sendDirectMessage(cfg: MattermostConfig, message: string): Promise<void> {
  if (!cfg.url || !cfg.token || !cfg.notifyUsername) {
    console.warn('[endflow] Mattermost DM skipped — set MATTERMOST_URL, MATTERMOST_TOKEN, MATTERMOST_NOTIFY_USER');
    return;
  }

  const botUserId = await getBotUserId(cfg);
  const target = await getUserByUsername(cfg, cfg.notifyUsername);
  if (target.id === botUserId) {
    console.warn(
      `[endflow] Mattermost DM skipped — notify user @${cfg.notifyUsername} is the bot itself`,
    );
    return;
  }
  const channelId = await getOrCreateDirectChannel(cfg, botUserId, target.id);

  await mmFetch<{ id: string }>(cfg, '/posts', {
    method: 'POST',
    body: JSON.stringify({ channel_id: channelId, message }),
  });
}

export function isMattermostConfigured(cfg: MattermostConfig): boolean {
  return Boolean(cfg.url && cfg.token && cfg.notifyUsername);
}
