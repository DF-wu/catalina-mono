import type { CoreConfig } from "@stanley2058/lilac-utils";

/**
 * Chat access. The allowlist fails closed: an empty `allowedChatIds` means the
 * bot ignores every chat, so a misconfigured deployment is silent rather than
 * open to anyone who finds the bot.
 */
export function isTelegramChatAllowed(input: {
  cfg: CoreConfig;
  chatId: number | string;
}): boolean {
  const allowed = input.cfg.surface.telegram.allowedChatIds;
  if (allowed.length === 0) return false;
  return allowed.includes(String(input.chatId));
}
